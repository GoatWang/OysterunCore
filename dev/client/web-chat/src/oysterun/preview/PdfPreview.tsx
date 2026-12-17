import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { findPdfMatches, type PdfMatch } from './pdfSearch';
import { oysterunTranslateUserError } from '../oysterunUserError';

// P588 (Owner-approved design, posts/preview-mail-final-ui-20261116): a PDF in File Preview scrolls page after page,
// opens fitted to the width, and is searchable through its text layer. P597: the Preview magnifies the laid-out pages
// (a scale, so the text layer and search marks stay on the text); when a zoom ends the visible pages are drawn again with
// that many more pixels, off screen, and swapped in in one frame - the layout never changes, so nothing jumps.

// iPhone WebKit refuses a canvas larger than about 16.7 million pixels; a magnified page is drawn at most this large.
const MAX_CANVAS_PIXELS = 16_000_000;
/** The pixel scale for a page: its CSS scale x the zoom, within the canvas limit (the engine adds the device ratio). */
export function pdfPixelScale(width: number, height: number, scale: number, zoom: number, ratio = window.devicePixelRatio || 1): number {
  const wanted = scale * zoom;
  const limit = Math.sqrt(MAX_CANVAS_PIXELS / (width * height)) / ratio;
  return Math.max(scale, Math.min(wanted, limit));
}

export type PdfEnginePage = {
  /** Page size at scale 1, in CSS pixels. */
  width: number;
  height: number;
  /** Draws the page; aborting `signal` cancels a draw still running (the page left the view). */
  render(canvas: HTMLCanvasElement, scale: number, signal: AbortSignal): Promise<void>;
  /** The page's text items, in drawing order. */
  textItems(): Promise<string[]>;
  /** Draws the invisible, selectable text layer; returns one element per text item, in the same order. */
  renderText(container: HTMLElement, scale: number): Promise<HTMLElement[]>;
  /** Frees the page's decoded resources once it is no longer drawn. */
  release(): void;
};
export type PdfEngineDocument = {
  pageCount: number;
  page(pageNumber: number): Promise<PdfEnginePage>;
  destroy(): void;
};
export type PdfEngine = { open(data: Uint8Array): Promise<PdfEngineDocument> };

/** pdf.js (already bundled with the web client; its worker is served next to the Chat assets). */
export const pdfjsEngine: PdfEngine = {
  async open(data) {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL.replace(/\/+$/, '')}/pdf.worker.min.js`;
    const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
    return {
      pageCount: doc.numPages,
      async page(pageNumber) {
        const page = await doc.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const textContent = async () => {
          const content = await page.getTextContent();
          return { content, items: content.items.filter((item) => 'str' in item) as Array<{ str: string }> };
        };
        return {
          width: base.width,
          height: base.height,
          async render(canvas, scale, signal) {
            const ratio = window.devicePixelRatio || 1;
            const viewport = page.getViewport({ scale: scale * ratio });
            canvas.width = Math.floor(viewport.width);
            canvas.height = Math.floor(viewport.height);
            const context = canvas.getContext('2d');
            if (!context) throw new Error('This browser cannot draw the PDF page.');
            const task = page.render({ canvasContext: context, viewport });
            // A page that leaves before its draw finishes cancels it, so a redraw on return never meets pdf.js's
            // "canvas in use" error.
            const cancel = () => task.cancel();
            signal.addEventListener('abort', cancel, { once: true });
            try {
              await task.promise;
            } finally {
              signal.removeEventListener('abort', cancel);
            }
          },
          async textItems() {
            return (await textContent()).items.map((item) => item.str);
          },
          async renderText(container, scale) {
            const { content } = await textContent();
            container.replaceChildren();
            container.style.setProperty('--scale-factor', String(scale));
            const textDivs: HTMLElement[] = [];
            await pdfjs.renderTextLayer({
              textContentSource: content,
              container,
              viewport: page.getViewport({ scale }),
              textDivs,
            }).promise;
            return textDivs;
          },
          release() {
            page.cleanup();
          },
        };
      },
      destroy() {
        void doc.destroy();
      },
    };
  },
};

// The design's page width: fitted to the file area, at most 820 px on a wide screen.
const PAGE_MAX_WIDTH = 820;
const PAGE_GAP = 18;

type PdfClasses = Record<
  'PdfBody' | 'PdfPage' | 'PdfCanvas' | 'PdfTextLayer' | 'PdfPagePlaceholder' | 'PdfStatus' | 'PdfLoadBar' | 'Empty',
  string
>;

export type PdfPreviewProps = {
  load(): Promise<Blob>;
  engine?: PdfEngine;
  classes: PdfClasses;
  scrollRoot: React.RefObject<HTMLElement>;
  query: string;
  caseSensitive: boolean;
  currentMatch: number;
  onMatchCount(count: number): void;
  onPages(current: number, total: number): void;
  /** Page-box jumps: a new `request` value scrolls to `page`. */
  jump: { page: number; request: number };
  /** P597: the Preview's content zoom (1 = fitted to the width); pages are magnified, then drawn this sharp. */
  zoom: number;
};

/** One redraw at a time for the whole document: each page drawn sharper after a zoom needs a full-size off-screen
 * canvas, so with several pages at once (up to 3 x 16 M pixels next to the 3 on screen) the total canvas memory could
 * pass what iPhone WebKit allows. The page nearest the middle of the view goes first. */
export type PdfSharpenQueue = {
  add(element: () => HTMLElement | null, run: (signal: AbortSignal) => Promise<void>): () => void;
};
export function createPdfSharpenQueue(view: () => HTMLElement | null): PdfSharpenQueue {
  type Job = { element: () => HTMLElement | null; run: (signal: AbortSignal) => Promise<void>; controller: AbortController };
  const waiting = new Set<Job>();
  let running: Job | undefined;
  const distance = (job: Job) => {
    const element = job.element();
    const area = view();
    if (!element || !area) return Number.POSITIVE_INFINITY;
    const box = element.getBoundingClientRect();
    const middle = area.getBoundingClientRect();
    return Math.abs((box.top + box.bottom) / 2 - (middle.top + middle.bottom) / 2);
  };
  const next = () => {
    if (running || waiting.size === 0) return;
    const job = [...waiting].reduce((best, candidate) => (distance(candidate) < distance(best) ? candidate : best));
    waiting.delete(job);
    running = job;
    job
      .run(job.controller.signal)
      .catch(() => undefined)
      .finally(() => {
        running = undefined;
        next();
      });
  };
  return {
    add(element, run) {
      const job: Job = { element, run, controller: new AbortController() };
      waiting.add(job);
      queueMicrotask(next);
      return () => {
        waiting.delete(job);
        job.controller.abort();
      };
    },
  };
}

function PdfPageView({
  doc,
  pageNumber,
  scale,
  zoom,
  fallbackSize,
  visible,
  matches,
  currentMatch,
  scrollToCurrent,
  classes,
  register,
  sharpen,
}: {
  doc: PdfEngineDocument;
  pageNumber: number;
  scale: number;
  /** The Preview's content zoom: the page is drawn with this many more pixels (its layout size stays `scale`). */
  zoom: number;
  fallbackSize: { width: number; height: number };
  visible: boolean;
  matches: Array<PdfMatch & { index: number }>;
  currentMatch: number;
  scrollToCurrent: React.MutableRefObject<number>;
  classes: PdfClasses;
  register(pageNumber: number, element: HTMLDivElement | null): void;
  sharpen: PdfSharpenQueue;
}) {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [error, setError] = useState('');
  const [textDivs, setTextDivs] = useState<HTMLElement[]>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const originals = useRef<string[]>([]);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const drawn = useRef<{ page: PdfEnginePage; pixelScale: number }>();
  const pageRef = useRef<HTMLDivElement | null>(null);
  // Bumped when a first draw finishes, so a zoom that settled while it was drawing still sharpens it.
  const [drawCount, setDrawCount] = useState(0);

  useEffect(() => {
    if (!visible || !scale) return undefined;
    let active = true;
    let drawnPage: PdfEnginePage | undefined;
    const drawing = new AbortController();
    // Taken now: when the Preview closes React has already cleared the refs before this cleanup runs, and the canvas
    // must still give back its memory.
    const canvas = canvasRef.current;
    const text = textRef.current;
    setError('');
    (async () => {
      const page = await doc.page(pageNumber);
      if (!active) return;
      drawnPage = page;
      setSize({ width: page.width, height: page.height });
      if (!canvas || !text) return;
      const pixelScale = pdfPixelScale(page.width, page.height, scale, zoomRef.current);
      await page.render(canvas, pixelScale, drawing.signal);
      if (!active) return;
      drawn.current = { page, pixelScale };
      setDrawCount((count) => count + 1);
      const divs = await page.renderText(text, scale);
      if (!active) return;
      originals.current = divs.map((div) => div.textContent ?? '');
      setTextDivs(divs);
    })().catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'This page could not be drawn.');
    });
    return () => {
      active = false;
      drawing.abort();
      drawn.current = undefined;
      // A page that leaves the near-view window, is redrawn at a new width or closes with the Preview gives back its
      // canvas memory and text layer; a long PDF keeps only the pages around the view drawn (iPhone WebKit limits total
      // canvas memory).
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      text?.replaceChildren();
      originals.current = [];
      setTextDivs(undefined);
      drawnPage?.release();
    };
  }, [doc, pageNumber, scale, visible]);

  // A new zoom: draw the page again with that many pixels off screen and swap the bitmap in at once (the old, scaled
  // bitmap stays on screen until then; no blank frame, no layout change). Pages take turns (`sharpen`), so at most
  // one off-screen canvas exists.
  useEffect(() => {
    const current = drawn.current;
    const canvas = canvasRef.current;
    if (!current || !canvas) return undefined;
    const pixelScale = pdfPixelScale(current.page.width, current.page.height, scale, zoom);
    if (pixelScale === current.pixelScale) return undefined;
    return sharpen.add(
      () => pageRef.current,
      async (signal) => {
        if (signal.aborted || drawn.current !== current) return;
        const offscreen = document.createElement('canvas');
        try {
          await current.page.render(offscreen, pixelScale, signal);
          if (signal.aborted || drawn.current !== current) return;
          canvas.width = offscreen.width;
          canvas.height = offscreen.height;
          canvas.getContext('2d')?.drawImage(offscreen, 0, 0);
          current.pixelScale = pixelScale;
        } finally {
          offscreen.width = 0;
          offscreen.height = 0;
        }
      }
    );
  }, [drawCount, scale, sharpen, zoom]);

  // Search marks inside the text layer; the current one is orange, as in the text Preview.
  useLayoutEffect(() => {
    if (!textDivs) return;
    textDivs.forEach((div, item) => {
      div.textContent = originals.current[item] ?? '';
    });
    const byItem = new Map<number, Array<PdfMatch & { index: number }>>();
    for (const match of matches) {
      byItem.set(match.item, [...(byItem.get(match.item) ?? []), match]);
    }
    let current: HTMLElement | undefined;
    for (const [item, itemMatches] of byItem) {
      const div = textDivs[item];
      const text = originals.current[item];
      if (!div || text === undefined) continue;
      const parts: Node[] = [];
      let cursor = 0;
      for (const match of itemMatches) {
        parts.push(document.createTextNode(text.slice(cursor, match.start)));
        const mark = document.createElement('mark');
        mark.className = match.index === currentMatch ? 'pf-match pf-current' : 'pf-match';
        mark.textContent = text.slice(match.start, match.end);
        if (match.index === currentMatch) current = mark;
        parts.push(mark);
        cursor = match.end;
      }
      parts.push(document.createTextNode(text.slice(cursor)));
      div.replaceChildren(...parts);
    }
    if (current && scrollToCurrent.current === currentMatch) {
      scrollToCurrent.current = -1;
      current.scrollIntoView({ block: 'center' });
    }
  }, [currentMatch, matches, scrollToCurrent, textDivs]);

  const shown = size ?? fallbackSize;
  const width = Math.round(shown.width * scale);
  const height = Math.round(shown.height * scale);
  return (
    <div
      className={classes.PdfPage}
      data-oysterun-pdf-page={pageNumber}
      ref={(element) => {
        pageRef.current = element;
        register(pageNumber, element);
      }}
      style={{ width, height }}
    >
      {/* 0 x 0 until drawn (a canvas defaults to 300 x 150): only drawn pages hold canvas memory. React sets these
          once at mount, so the drawn size is not reset on re-render. */}
      <canvas aria-hidden="true" className={classes.PdfCanvas} height={0} ref={canvasRef} style={{ width, height }} width={0} />
      <div className={classes.PdfTextLayer} ref={textRef} />
      {!textDivs && !error && <div className={classes.PdfPagePlaceholder}>Page {pageNumber}</div>}
      {error && <div className={classes.PdfPagePlaceholder} role="alert">Page {pageNumber}: {error}</div>}
    </div>
  );
}

export function PdfPreview({
  load,
  engine = pdfjsEngine,
  classes,
  scrollRoot,
  query,
  caseSensitive,
  currentMatch,
  onMatchCount,
  onPages,
  jump,
  zoom,
}: PdfPreviewProps) {
  const [doc, setDoc] = useState<PdfEngineDocument>();
  const [error, setError] = useState('');
  const [firstSize, setFirstSize] = useState<{ width: number; height: number }>();
  const [areaWidth, setAreaWidth] = useState(0);
  const [visiblePages, setVisiblePages] = useState<ReadonlySet<number>>(new Set([1]));
  const [pageTexts, setPageTexts] = useState<string[][]>();
  const pageElements = useRef(new Map<number, HTMLDivElement>());
  const sharpen = useMemo(() => createPdfSharpenQueue(() => scrollRoot.current), [scrollRoot]);
  const scrollToCurrent = useRef(-1);

  // Open the document from the downloaded bytes.
  useEffect(() => {
    let active = true;
    let opened: PdfEngineDocument | undefined;
    setDoc(undefined);
    setError('');
    (async () => {
      const blob = await load();
      const data = new Uint8Array(await blob.arrayBuffer());
      const next = await engine.open(data);
      if (!active) {
        next.destroy();
        return;
      }
      opened = next;
      const first = await next.page(1);
      if (!active) return;
      setFirstSize({ width: first.width, height: first.height });
      setDoc(next);
    })().catch((cause: unknown) => {
      if (!active) return;
      const code =
        (cause as { code?: unknown; data?: { code?: unknown; error_code?: unknown } } | null)?.code ||
        (cause as { data?: { code?: unknown; error_code?: unknown } } | null)?.data?.code ||
        (cause as { data?: { error_code?: unknown } } | null)?.data?.error_code;
      if (code === 'file_download_size_limit') {
        setError('Files larger than 50 MiB cannot be previewed or downloaded here.');
        return;
      }
      setError(
        oysterunTranslateUserError(cause, {
          isUpload: false,
          fallback: 'This PDF could not be opened.',
        })
      );
    });
    return () => {
      active = false;
      opened?.destroy();
    };
  }, [engine, load]);

  useEffect(() => {
    onPages(doc ? 1 : 0, doc?.pageCount ?? 0);
  }, [doc, onPages]);

  // Fit to the file area's width: the Preview's scroll area.
  useLayoutEffect(() => {
    const body = scrollRoot.current;
    if (!body) return undefined;
    const measure = () => setAreaWidth(body.clientWidth);
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [doc, scrollRoot]);
  const scale = useMemo(() => {
    if (!firstSize || !areaWidth) return 0;
    return Math.min(areaWidth - 2 * PAGE_GAP, PAGE_MAX_WIDTH) / firstSize.width;
  }, [areaWidth, firstSize]);

  // Draw only the pages near the visible area; report the page at the top of the view.
  useEffect(() => {
    const root = scrollRoot.current;
    if (!doc || !root || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((previous) => {
          const next = new Set(previous);
          for (const entry of entries) {
            const page = Number((entry.target as HTMLElement).dataset.oysterunPdfPage);
            if (entry.isIntersecting) next.add(page);
            else next.delete(page);
          }
          return next;
        });
      },
      { root, rootMargin: '800px 0px' }
    );
    pageElements.current.forEach((element) => observer.observe(element));
    const reportPage = () => {
      const top = root.getBoundingClientRect().top + root.clientHeight * 0.3;
      let current = 1;
      pageElements.current.forEach((element, page) => {
        if (element.getBoundingClientRect().top <= top) current = Math.max(current, page);
      });
      onPages(current, doc.pageCount);
    };
    root.addEventListener('scroll', reportPage, { passive: true });
    return () => {
      observer.disconnect();
      root.removeEventListener('scroll', reportPage);
    };
  }, [doc, onPages, scale, scrollRoot]);

  // Page box: go to the page.
  useEffect(() => {
    if (!jump.request) return;
    pageElements.current.get(jump.page)?.scrollIntoView({ block: 'start' });
  }, [jump]);

  // Search: read every page's text once, on the first query.
  useEffect(() => {
    if (!doc || !query || pageTexts) return undefined;
    let active = true;
    (async () => {
      const texts: string[][] = [];
      for (let page = 1; page <= doc.pageCount; page += 1) {
        texts.push(await (await doc.page(page)).textItems());
        if (!active) return;
      }
      setPageTexts(texts);
    })().catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : 'The PDF text could not be read.');
    });
    return () => {
      active = false;
    };
  }, [doc, pageTexts, query]);
  const matches = useMemo(
    () => (pageTexts ? findPdfMatches(pageTexts, query, caseSensitive) : []),
    [caseSensitive, pageTexts, query]
  );
  useEffect(() => {
    onMatchCount(matches.length);
  }, [matches.length, onMatchCount]);
  // Previous/next: bring the match's page into view; the page scrolls the mark to the middle once it is drawn.
  useEffect(() => {
    const match = matches[currentMatch];
    if (!match) return;
    scrollToCurrent.current = currentMatch;
    setVisiblePages((previous) => new Set(previous).add(match.page));
    pageElements.current.get(match.page)?.scrollIntoView({ block: 'center' });
  }, [currentMatch, matches]);
  const matchesByPage = useMemo(() => {
    const byPage = new Map<number, Array<PdfMatch & { index: number }>>();
    matches.forEach((match, index) => {
      byPage.set(match.page, [...(byPage.get(match.page) ?? []), { ...match, index }]);
    });
    return byPage;
  }, [matches]);

  if (error) {
    return (
      <div className={classes.Empty} role="alert">
        <strong>PDF preview unavailable</strong>
        <div>{error}</div>
      </div>
    );
  }
  return (
    <div className={classes.PdfBody} data-oysterun-pdf-preview="true">
      {!doc && (
        <>
          <div className={classes.PdfLoadBar} aria-hidden="true" />
          <div className={classes.PdfStatus} role="status">Loading PDF…</div>
        </>
      )}
      {doc && firstSize && scale > 0 &&
        Array.from({ length: doc.pageCount }, (_, index) => index + 1).map((pageNumber) => (
          <PdfPageView
            classes={classes}
            currentMatch={currentMatch}
            doc={doc}
            fallbackSize={firstSize}
            key={pageNumber}
            matches={matchesByPage.get(pageNumber) ?? []}
            pageNumber={pageNumber}
            sharpen={sharpen}
            register={(page, element) => {
              if (element) pageElements.current.set(page, element);
              else pageElements.current.delete(page);
            }}
            scale={scale}
            zoom={zoom}
            scrollToCurrent={scrollToCurrent}
            visible={visiblePages.has(pageNumber)}
          />
        ))}
    </div>
  );
}
