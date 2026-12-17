import { OysterunArrow, OysterunMoreButton } from '../OysterunControls';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as defaultCss from './PreviewSurface.css';
import { useOysterunPreviewFrameLinks, withOysterunPreviewLinkBridge } from './previewFrameLinks';
import {
  buildPreviewFile,
  countPreviewMatches,
  formatPreviewBytes,
  getPreviewDownloadBlock,
  getPreviewKindLabel,
  isRenderedPreviewKind,
  normalizePreviewMode,
  OYSTERUN_PREVIEW_DOWNLOAD_LIMIT_LABEL,
} from './model';
import type {
  OysterunPreviewFile,
  OysterunPreviewMode,
  OysterunPreviewNotice,
  OysterunPreviewSurfaceProps,
} from './types';
import { PdfPreview, type PdfEngine } from './PdfPreview';
import { usePreviewContentZoom } from './previewContentZoom';
import { parsePdfPageInput } from './pdfSearch';
import { showOysterunShellNotice } from '../OysterunShellNotice';
import { oysterunTranslateUserError } from '../oysterunUserError';
import { saveOysterunFile, shareOysterunFileInIOSApp } from '../OysterunSaveFile';
import { isOysterunIOSApp } from '../device/OysterunDevice';

const highlightedText = (
  content: string,
  query: string,
  caseSensitive: boolean,
  currentMatch: number
): React.ReactNode => {
  if (!query) return content;
  const source = caseSensitive ? content : content.toLocaleLowerCase();
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  const output: React.ReactNode[] = [];
  let cursor = 0;
  let match = 0;
  while (cursor <= source.length - needle.length) {
    const index = source.indexOf(needle, cursor);
    if (index === -1) break;
    if (index > cursor) output.push(content.slice(cursor, index));
    output.push(
      <mark
        className={`pf-match${match === currentMatch ? ' pf-current' : ''}`}
        key={`${index}:${match}`}
      >
        {content.slice(index, index + query.length)}
      </mark>
    );
    match += 1;
    cursor = index + Math.max(query.length, 1);
  }
  output.push(content.slice(cursor));
  return output;
};

// P587: the ⋯ menu's file line, e.g. "Markdown · 15 KB" (the language only when it says more than the kind).
// Text Preview searches Markdown and code; P588 adds the PDF text layer.
const isSearchableFile = (file: OysterunPreviewFile | undefined): boolean =>
  Boolean(file && ((file.textAvailable && ['markdown', 'code'].includes(file.previewKind)) || file.previewKind === 'pdf'));

function previewMenuDetails(file: OysterunPreviewFile, pdfPages = 0): string {
  const kind = getPreviewKindLabel(file.previewKind);
  if (file.previewKind === 'pdf') {
    return [kind, ...(pdfPages ? [`${pdfPages} ${pdfPages === 1 ? 'page' : 'pages'}`] : []), formatPreviewBytes(file.sizeBytes)]
      .join(' · ');
  }
  const language = file.language && file.language.toLowerCase() !== kind.toLowerCase() ? [file.language] : [];
  return [kind, ...language, formatPreviewBytes(file.sizeBytes), ...(file.truncated ? ['preview truncated'] : [])]
    .join(' · ');
}

// P587: the toolbar and ⋯ menu icons (stroke icons from the approved design).
const ICON_PATHS = {
  eye: ['M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z', 'M12 9.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z'],
  code: ['m8 7-5 5 5 5M16 7l5 5-5 5'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'm13.5 6.5 4 4'],
  find: ['M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z', 'm15 15 5 5'],
  more: ['M5 12h.01M12 12h.01M19 12h.01'],
  up: ['m6 15 6-6 6 6'],
  down: ['m6 9 6 6 6-6'],
  close: ['M6 6l12 12M18 6 6 18'],
  copy: ['M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2'],
  download: ['M12 4v11m-5-5 5 5 5-5M5 20h14'],
  folder: ['M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z'],
  insert: ['M4 12h12m-4-4 4 4-4 4M20 5v14'],
} as const;

function PreviewIcon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="16" height="16" fill="none"
      stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name].map((d) => <path d={d} key={d} />)}
    </svg>
  );
}

// The phone layout moves Rendered|Raw and Edit to a second row and the search into that row (P587 design).
const PHONE_LAYOUT_QUERY = '(max-width: 599px), (max-height: 479px)';
function usePhoneLayout(): boolean {
  const supported = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  const [phone, setPhone] = useState(() => supported && window.matchMedia(PHONE_LAYOUT_QUERY).matches);
  useEffect(() => {
    if (!supported) return undefined;
    const query = window.matchMedia(PHONE_LAYOUT_QUERY);
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [supported]);
  return phone;
}

function Unavailable({ title, message, classes = defaultCss, messageClassName }: { title: string; message: string; classes?: typeof defaultCss; messageClassName?: string }) {
  const css = classes;
  return (
    <div className={css.Empty}>
      <strong>{title}</strong>
      <div className={messageClassName}>{message}</div>
    </div>
  );
}

export function OysterunPreviewSurface({
  route,
  request,
  navigation,
  clipboard,
  renderer,
  statusRegion,
  presentation,
  onNotice,
  onFrameLink,
  pdfEngine,
}: OysterunPreviewSurfaceProps & { pdfEngine?: PdfEngine }) {
  // P587: both entry points share the toolbar design; the standalone presentation adds its original content
  // classes (code theme, Markdown styles) to the shared ones.
  const css = useMemo(() => {
    if (!presentation) return defaultCss;
    const merged: Record<string, string> = { ...defaultCss };
    for (const [key, value] of Object.entries(presentation.classNames)) {
      merged[key] = merged[key] ? `${merged[key]} ${value}` : value;
    }
    return merged as typeof defaultCss & Record<string, string>;
  }, [presentation]);
  const TitleTag = presentation ? 'strong' : 'h1';
  const errorMessage = (cause: unknown, fallback: string): string => {
    if (cause instanceof Error && presentation?.formatError) {
      return oysterunTranslateUserError(presentation.formatError(cause), { fallback });
    }
    return oysterunTranslateUserError(cause, { fallback });
  };
  const [file, setFile] = useState<OysterunPreviewFile>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<OysterunPreviewMode>(route.mode);
  const [editContent, setEditContent] = useState('');
  const [editOriginal, setEditOriginal] = useState('');
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [currentMatch, setCurrentMatch] = useState(0);
  // P587 follow-up (Owner walk 2026-11-17): closing the search bar removes the highlights and the current-match focus;
  // the keyword stays in the bar and highlights again when the bar is reopened.
  const highlightQuery = searchOpen ? query : '';
  const [menuOpen, setMenuOpen] = useState(false);
  const [pdfMatchCount, setPdfMatchCount] = useState(0);
  const [pdfPages, setPdfPages] = useState({ current: 0, total: 0 });
  const [pdfJump, setPdfJump] = useState({ page: 1, request: 0 });
  const [pageInput, setPageInput] = useState('');
  const onPdfPages = useCallback((current: number, total: number) => setPdfPages({ current, total }), []);
  const menuRef = useRef<HTMLDivElement>(null);
  const htmlFrameRef = useRef<HTMLIFrameElement>(null);
  useOysterunPreviewFrameLinks(htmlFrameRef, onFrameLink);
  const phone = usePhoneLayout();
  const codeRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [renderedMatchCount, setRenderedMatchCount] = useState(0);
  const searchVisibleContent = Boolean(presentation?.searchVisibleContent);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const lifetimeRef = useRef(0);
  const searchPathRef = useRef<string>();
  const editReadRef = useRef(0);
  const saveRef = useRef(0);
  // P621: a downloaded file iOS did not let the page share yet (the tap had expired); the next Download shares it.
  const iosShareKeptRef = useRef<{ path: string; blob: Blob } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      lifetimeRef.current += 1;
      editReadRef.current += 1;
      saveRef.current += 1;
    };
  }, []);

  const notify = useCallback(
    (notice: OysterunPreviewNotice) => {
      showOysterunShellNotice(notice.message, { error: notice.error === true });
      onNotice?.(notice);
    },
    [onNotice]
  );

  useEffect(() => {
    if (error) showOysterunShellNotice(error, { error: true });
  }, [error]);

  useEffect(() => {
    let active = true;
    const lifetime = lifetimeRef.current + 1;
    lifetimeRef.current = lifetime;
    editReadRef.current += 1;
    saveRef.current += 1;
    setLoading(true);
    setError('');
    setSaving(false);
    // Owner Q2 A: the Rendered/Raw Text switch changes route.mode only and keeps the search;
    // another file starts without one.
    if (searchPathRef.current !== route.path) {
      searchPathRef.current = route.path;
      setSearchOpen(false);
      setQuery('');
    }
    setCurrentMatch(0);
    request
      .read(route.path)
      .then((response) => {
        if (!active || !mountedRef.current || lifetimeRef.current !== lifetime) return;
        const nextFile = buildPreviewFile(route.path, response, request);
        const nextMode = normalizePreviewMode(route.mode, nextFile);
        setFile(nextFile);
        setMode(nextMode);
        setEditContent(nextFile.content);
        setEditOriginal(nextFile.content);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active || !mountedRef.current || lifetimeRef.current !== lifetime) return;
        setFile(undefined);
        setError(errorMessage(cause, 'Preview could not be loaded'));
        setLoading(false);
      });
    return () => {
      active = false;
      if (lifetimeRef.current === lifetime) lifetimeRef.current += 1;
      editReadRef.current += 1;
      saveRef.current += 1;
    };
  }, [request, route.mode, route.path]);

  // The editor opens at the top of the file, not at the scroll position of the view it came from.
  useEffect(() => {
    if (mode === 'edit' && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [mode]);

  useEffect(() => {
    if (mode === 'rendered' && file?.previewKind === 'code' && codeRef.current) {
      renderer.highlightCode?.(codeRef.current);
    }
  }, [file, mode, renderer]);

  const searchableContent = file?.textAvailable ? file.content : '';
  const sourceMatchCount = useMemo(
    () => countPreviewMatches(searchableContent, highlightQuery, caseSensitive),
    [caseSensitive, highlightQuery, searchableContent]
  );

  // The original standalone searches text nodes in the displayed content, including
  // metadata. Count the actual React marks, so hidden Markdown syntax/URL targets
  // cannot create counter entries with no rendered match. The Session's Rendered
  // Markdown counts its highlights on screen too (ROUND_20261028 design 2): "#" or a
  // link target found only in the source is searched in Raw Text.
  const sessionRenderedMarkdown =
    !searchVisibleContent && mode === 'rendered' && file?.previewKind === 'markdown';
  useLayoutEffect(() => {
    if (!searchVisibleContent && !sessionRenderedMarkdown) return;
    const selector = searchVisibleContent
      ? 'mark.pf-match'
      : '[data-oysterun-preview-search-match="true"]';
    const count = contentRef.current?.querySelectorAll(selector).length ?? 0;
    if (count !== renderedMatchCount) setRenderedMatchCount(count);
  });
  const isPdf = file?.previewKind === 'pdf';
  // P597: pinch, trackpad pinch and ⌘= / ⌘− / ⌘0 zoom only the content; every file opens at 100%.
  const contentZoom = usePreviewContentZoom(bodyRef, contentRef, route.path);
  const matchCount = isPdf
    ? pdfMatchCount
    : searchVisibleContent || sessionRenderedMarkdown ? renderedMatchCount : sourceMatchCount;
  // P587: the file details moved into the ⋯ menu, so only the file content is searched.
  const contentCurrentMatch = currentMatch;

  // Previous/next scrolls the current match to the middle (the Session as the standalone).
  useEffect(() => {
    if (!highlightQuery) return;
    contentRef.current
      ?.querySelector<HTMLElement>('mark.pf-current, [data-oysterun-preview-search-current="true"]')
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [searchVisibleContent, highlightQuery, caseSensitive, currentMatch, matchCount, file, mode]);

  useEffect(() => {
    setCurrentMatch(0);
  }, [caseSensitive, query]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    const searchKeys = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLocaleLowerCase();
      if (key !== 'f' && key !== 'g') return;
      if (!isSearchableFile(file) || mode === 'edit') return;
      event.preventDefault();
      if (key === 'f') {
        setSearchOpen(true);
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      // P587: ⌘G / ⇧⌘G go to the next / previous match, as in VS Code and the browser.
      if (!searchOpen) {
        setSearchOpen(true);
        return;
      }
      moveSearchRef.current(event.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', searchKeys);
    return () => window.removeEventListener('keydown', searchKeys);
  }, [file, mode, searchOpen]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOutside = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.parentElement?.contains(target)) return;
      setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', closeOutside);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('pointerdown', closeOutside);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen]);

  const changeMode = useCallback(
    (nextMode: OysterunPreviewMode) => {
      if (!file) return;
      const normalized = normalizePreviewMode(nextMode, file);
      const editRead = editReadRef.current + 1;
      editReadRef.current = editRead;
      // Owner Q2 A: Rendered <-> Raw Text keeps the search and finds it again in the new
      // view; Edit has no search bar.
      setCurrentMatch(0);
      if (normalized === 'edit') {
        setSearchOpen(false);
        setQuery('');
        if (!file.truncated) {
          setEditContent(file.content);
          setEditOriginal(file.content);
          setMode('edit');
          return;
        }
        const lifetime = lifetimeRef.current;
        setLoading(true);
        setError('');
        const enter = async () => {
          const content = await request.readFullText(file.path);
          if (
            !mountedRef.current ||
            lifetimeRef.current !== lifetime ||
            editReadRef.current !== editRead
          ) {
            return;
          }
          setEditContent(content);
          setEditOriginal(content);
          setMode('edit');
          setLoading(false);
        };
        enter().catch((cause: unknown) => {
          if (
            !mountedRef.current ||
            lifetimeRef.current !== lifetime ||
            editReadRef.current !== editRead
          ) {
            return;
          }
          setError(errorMessage(cause, 'Could not open editor'));
          setLoading(false);
        });
        return;
      }
      setMode(normalized);
      navigation.replaceMode({ ...route, mode: normalized, path: file.path });
    },
    [file, navigation, request, route]
  );

  const copyContent = useCallback(async () => {
    if (!file?.textAvailable || copying) return;
    setCopying(true);
    try {
      const content = file.truncated ? await request.readFullText(file.path) : file.content;
      await clipboard.writeText(content);
      notify({ message: 'Content copied.' });
    } catch (cause) {
      notify({
        message: errorMessage(cause, 'Could not copy content'),
        error: true,
      });
    } finally {
      setCopying(false);
    }
  }, [clipboard, copying, file, notify, request]);

  const copyPath = useCallback(async () => {
    const path = file?.path || route.path;
    if (!path) return;
    try {
      await clipboard.writeText(path);
      notify({ message: 'Path copied.' });
    } catch (cause) {
      notify({
        message: errorMessage(cause, 'Could not copy path'),
        error: true,
      });
    }
  }, [clipboard, file, notify, route.path]);

  const download = useCallback(async () => {
    if (!file || downloading) return;
    const block = getPreviewDownloadBlock({
      loading,
      error,
      path: file.path,
      sizeBytes: file.sizeBytes,
    });
    if (block) {
      notify({
        message:
          block === 'file_download_size_limit'
            ? `Download unavailable: files larger than ${OYSTERUN_PREVIEW_DOWNLOAD_LIMIT_LABEL} are blocked.`
            : 'This file cannot be downloaded from preview right now.',
        error: true,
      });
      return;
    }
    // P621 (Owner 2026-11-29, option C): iOS offers the share sheet only on a secure page, so the iPhone App on the
    // Host's Direct http address says why instead of downloading (the old blob download does nothing there).
    if (isOysterunIOSApp() && !window.isSecureContext) {
      notify({
        message: 'To download files on iPhone, open Oysterun using its secure (HTTPS) address.',
        error: true,
      });
      return;
    }
    setDownloading(true);
    try {
      // P621: the iPhone App shares the file (iOS share sheet); a file kept after iOS asked for another tap is shared
      // at once, without downloading it again.
      const kept = iosShareKeptRef.current?.path === file.path ? iosShareKeptRef.current.blob : null;
      const blob = kept ?? (await request.download(file.path)).blob;
      iosShareKeptRef.current = null;
      if (isOysterunIOSApp()) {
        const shared = await shareOysterunFileInIOSApp(blob, file.name);
        if (shared === 'shared') {
          notify({ message: 'Download started.' });
          return;
        }
        if (shared === 'cancelled') return;
        if (shared === 'needs_tap') {
          iosShareKeptRef.current = { path: file.path, blob };
          notify({ message: 'The file is ready. Tap Download again to save it.' });
          return;
        }
      }
      const saved = await saveOysterunFile(blob, file.name);
      notify({
        message: saved.where === 'downloads' ? `Saved to Downloads: ${saved.filename}` : 'Download started.',
      });
    } catch (cause) {
      notify({
        message: errorMessage(cause, 'Could not download file'),
        error: true,
      });
    } finally {
      setDownloading(false);
    }
  }, [downloading, error, file, loading, notify, request]);

  // P588: the PDF viewer reads the bytes through the authenticated download route (Direct and Managed alike), with
  // the same 50 MiB limit as Download.
  const loadPdf = useCallback(async () => {
    if (!file) throw new Error('No file is open.');
    if (getPreviewDownloadBlock({ loading: false, error: '', path: file.path, sizeBytes: file.sizeBytes })) {
      throw Object.assign(
        new Error('Files larger than 50 MiB cannot be previewed or downloaded here.'),
        { code: 'file_download_size_limit' }
      );
    }
    return (await request.download(file.path)).blob;
  }, [file, request]);

  const saveEdit = useCallback(async () => {
    if (!file || saving || editContent === editOriginal) return;
    const lifetime = lifetimeRef.current;
    const save = saveRef.current + 1;
    saveRef.current = save;
    const isCurrent = () =>
      mountedRef.current && lifetimeRef.current === lifetime && saveRef.current === save;
    setSaving(true);
    try {
      await request.save(file.path, editContent);
    } catch (cause) {
      if (!isCurrent()) return;
      notify({ message: errorMessage(cause, 'Save failed'), error: true });
      setSaving(false);
      return;
    }
    if (!isCurrent()) return;
    try {
      const response = await request.read(file.path);
      if (!isCurrent()) return;
      const nextFile = buildPreviewFile(file.path, response, request);
      setFile(nextFile);
      setMode(normalizePreviewMode('rendered', nextFile));
      setEditContent(nextFile.content);
      setEditOriginal(nextFile.content);
      notify({ message: 'File saved' });
    } catch (cause) {
      if (!isCurrent()) return;
      setFile(undefined);
      setError(errorMessage(cause, 'Preview could not be loaded'));
    } finally {
      if (isCurrent()) setSaving(false);
    }
  }, [editContent, editOriginal, file, notify, request, saving]);

  const cancelEdit = useCallback(() => {
    if (!file) return;
    editReadRef.current += 1;
    setEditContent(editOriginal);
    setMode(isRenderedPreviewKind(file.previewKind) ? 'rendered' : 'raw');
  }, [editOriginal, file]);

  // The keyword (and the case option) stay for the next open on both Preview routes; the highlights go with the bar.
  // W6A (Owner walk, iPhone App + hardware keyboard): blur the field before it goes, so iOS closes its keyboard instead of
  // leaving the page where the keyboard pushed it.
  const closeSearch = () => {
    searchInputRef.current?.blur();
    setSearchOpen(false);
  };
  // W6A: the Preview scrolls inside its own body, never the document; a document scroll the keyboard left behind is put
  // back after the bar closes, so the header and bars return to where they were before the search.
  const searchWasOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = searchWasOpenRef.current;
    searchWasOpenRef.current = searchOpen;
    if (searchOpen || !wasOpen) return;
    if (window.scrollY || document.scrollingElement?.scrollTop) window.scrollTo(0, 0);
  }, [searchOpen]);

  const moveSearch = (direction: -1 | 1) => {
    if (!matchCount) return;
    setCurrentMatch((current) => (current + direction + matchCount) % matchCount);
  };
  const moveSearchRef = useRef(moveSearch);
  moveSearchRef.current = moveSearch;

  const renderContent = () => {
    if (!file) return null;
    if (mode === 'edit') {
      return (
        <div className={css.Edit}>
          <textarea
            aria-label="File content"
            id="file-preview-edit-textarea"
            className={css.Textarea}
            disabled={saving}
            onChange={(event) => setEditContent(event.currentTarget.value)}
            value={editContent}
          />
        </div>
      );
    }
    if (file.previewKind === 'unsupported') {
      return (
        <Unavailable classes={css} messageClassName={presentation?.classNames.EmptyCopy}
          title="Preview unavailable"
          message={file.unsupportedReason || 'Preview is not available for this file.'}
        />
      );
    }
    if (mode === 'raw' || file.previewKind === 'text') {
      return (
        <div className={css.Card}>
          {file.content ? (
            <div className={css.RawLines}>
              {/* P587: line numbers in their own column, so search and copy see only the file text. */}
              <pre aria-hidden="true" className={css.LineNumbers}>
                {Array.from({ length: file.content.split('\n').length }, (_, index) => index + 1).join('\n')}
              </pre>
              <pre className={css.Raw}>
                {highlightedText(file.content, highlightQuery, caseSensitive, contentCurrentMatch)}
              </pre>
            </div>
          ) : (
            <pre className={css.Raw} />
          )}
          {!file.content && <div className={presentation?.classNames.EmptyText}>This file is empty.</div>}
        </div>
      );
    }
    if (file.previewKind === 'markdown') {
      return (
        <div className="markdown-doc">
          {renderer.renderMarkdown({
            content: file.content,
            assetUrl: file.assetUrl,
            linkAnnotations: file.linkAnnotations,
            query: highlightQuery,
            caseSensitive,
            currentMatch: contentCurrentMatch,
          })}
        </div>
      );
    }
    if (file.previewKind === 'html') {
      return file.assetUrl ? (
        <div className={css.Card}>
          <div className={css.HtmlShell}>
            <iframe
              className={css.HtmlFrame}
              referrerPolicy="no-referrer"
              ref={htmlFrameRef}
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
              src={onFrameLink ? withOysterunPreviewLinkBridge(file.assetUrl) : file.assetUrl}
              title={file.name}
            />
          </div>
        </div>
      ) : (
        <Unavailable classes={css} messageClassName={presentation?.classNames.EmptyCopy}
          title="HTML preview unavailable"
          message="The HTML file could not be opened with its local asset root."
        />
      );
    }
    if (file.previewKind === 'pdf') {
      return (
        <PdfPreview
          caseSensitive={caseSensitive}
          classes={css}
          currentMatch={contentCurrentMatch}
          engine={pdfEngine}
          jump={pdfJump}
          load={loadPdf}
          onMatchCount={setPdfMatchCount}
          onPages={onPdfPages}
          query={highlightQuery}
          scrollRoot={bodyRef}
          zoom={contentZoom}
        />
      );
    }
    if (file.previewKind === 'image') {
      return file.assetUrl ? (
        <div className={css.Card}>
          <div className={css.ImageShell}>
            <img
              alt={file.name || 'Preview image'}
              className={css.Image}
              decoding="async"
              loading="eager"
              src={file.assetUrl}
            />
          </div>
        </div>
      ) : (
        <Unavailable classes={css} messageClassName={presentation?.classNames.EmptyCopy}
          title="Image preview unavailable"
          message="The image file could not be opened through the local asset route."
        />
      );
    }
    if (file.previewKind === 'code') {
      return (
        <div className={css.Card}>
          <pre className={css.Code}>
            {renderer.renderCode ? renderer.renderCode({
              content: file.content, language: file.language, query: highlightQuery, caseSensitive,
              currentMatch: contentCurrentMatch,
            }) : <code className={file.language ? `language-${file.language}` : ''} ref={codeRef}>
              {highlightedText(file.content, highlightQuery, caseSensitive, contentCurrentMatch)}
            </code>}
          </pre>
          {!file.content && <div className={presentation?.classNames.EmptyText}>This file is empty.</div>}
        </div>
      );
    }
    return null;
  };

  const canSearch = isSearchableFile(file);
  const downloadBlock = getPreviewDownloadBlock({
    loading,
    error,
    path: file?.path || route.path,
    sizeBytes: file?.sizeBytes || 0,
  });
  const ready = Boolean(file && !loading && !error);
  const showModes = Boolean(file?.textAvailable && ready);
  const editing = mode === 'edit';
  const dirty = editContent !== editOriginal;
  const searchShown = searchOpen && canSearch && !editing;
  const fileName =
    file?.name || (presentation ? route.path.split('/').pop() || 'File Preview' : loading ? 'Loading file…' : 'File Preview');
  const filePath = file?.path || route.path;

  const modeButtons = showModes && file ? (
    <>
      {isRenderedPreviewKind(file.previewKind) && (
        <div className={css.Segmented} role="group" aria-label="Preview mode">
          <button
            aria-pressed={mode === 'rendered'}
            className={mode === 'rendered' ? css.ActiveModeButton : css.ModeButton}
            onClick={() => changeMode('rendered')}
            type="button"
          >
            {!phone && <PreviewIcon name="eye" />}Rendered
          </button>
          <button
            aria-pressed={mode === 'raw'}
            className={mode === 'raw' ? css.ActiveModeButton : css.ModeButton}
            onClick={() => changeMode('raw')}
            type="button"
          >
            {!phone && <PreviewIcon name="code" />}Raw
          </button>
        </div>
      )}
      {!isRenderedPreviewKind(file.previewKind) && (
        <div className={css.Segmented} role="group" aria-label="Preview mode">
          <button
            aria-pressed={mode === 'raw'}
            className={mode === 'raw' ? css.ActiveModeButton : css.ModeButton}
            onClick={() => changeMode('raw')}
            type="button"
          >
            Raw
          </button>
        </div>
      )}
      <button
        aria-label="Edit"
        aria-pressed={editing}
        className={editing ? css.ActiveToolButton : css.ToolButton}
        onClick={() => changeMode('edit')}
        title="Edit"
        type="button"
      >
        <PreviewIcon name="edit" />
        {!phone && 'Edit'}
      </button>
    </>
  ) : null;

  // P588: the PDF page box — the current page, editable to jump; "/ total" after it.
  const pageBox = isPdf && ready && pdfPages.total > 0 ? (
    <span className={css.PageBox}>
      <input
        aria-label="Page number"
        className={css.PageInput}
        inputMode="numeric"
        onBlur={() => setPageInput('')}
        onChange={(event) => setPageInput(event.currentTarget.value)}
        onFocus={(event) => {
          setPageInput(String(pdfPages.current));
          event.currentTarget.select();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setPageInput('');
            event.currentTarget.blur();
          }
          if (event.key !== 'Enter') return;
          const page = parsePdfPageInput(event.currentTarget.value, pdfPages.total);
          if (page) setPdfJump((previous) => ({ page, request: previous.request + 1 }));
          setPageInput('');
          event.currentTarget.blur();
        }}
        value={pageInput || String(pdfPages.current)}
      />
      <span>/ {pdfPages.total}</span>
    </span>
  ) : null;

  const findWidget = searchShown ? (
    <div className={phone ? css.FindRow : css.Find} data-oysterun-preview-find="true" role="search">
      <input
        aria-label={presentation ? 'Search keyword' : 'Find in preview'}
        type={presentation ? 'text' : undefined}
        autoComplete="off"
        // W6A: no iOS text prediction or correction in the find field, so a hardware-keyboard Esc cannot revert typed text.
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className={css.SearchInput}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.altKey && event.key.toLocaleLowerCase() === 'c') {
            event.preventDefault();
            setCaseSensitive((value) => !value);
          }
          if (event.key === 'Enter') moveSearch(event.shiftKey ? -1 : 1);
          if (event.key === 'Escape') {
            event.preventDefault();
            closeSearch();
          }
        }}
        placeholder="Find in preview"
        ref={searchInputRef}
        value={query}
      />
      {!phone && (
        <button
          aria-label={presentation ? 'Toggle case sensitive' : 'Match case'}
          aria-pressed={caseSensitive}
          className={caseSensitive ? css.ActiveFindButton : css.FindButton}
          onClick={() => {
            setCaseSensitive((value) => !value);
            searchInputRef.current?.focus();
          }}
          title="Match case (⌥C)"
          type="button"
        >
          Aa
        </button>
      )}
      <span className={css.SearchCount} data-oysterun-preview-search-count="true">
        {matchCount ? `${currentMatch + 1}${phone ? '/' : ' of '}${matchCount}` : phone ? '0/0' : '0 of 0'}
      </span>
      <button
        aria-label="Previous match"
        className={css.FindButton}
        onClick={() => moveSearch(-1)}
        title="Previous (⇧Enter / ⇧⌘G)"
        type="button"
      >
        <PreviewIcon name="up" />
      </button>
      <button
        aria-label="Next match"
        className={css.FindButton}
        onClick={() => moveSearch(1)}
        title="Next (Enter / ⌘G)"
        type="button"
      >
        <PreviewIcon name="down" />
      </button>
      <button
        aria-label={presentation ? 'Close search' : 'Close find'}
        className={phone ? css.FindDoneButton : css.FindButton}
        onClick={closeSearch}
        title="Close (Esc)"
        type="button"
      >
        {phone ? 'Done' : <PreviewIcon name="close" />}
      </button>
    </div>
  ) : null;

  const menuItems = file && ready ? [
    ...(file.textAvailable
      ? [{ key: 'copy-content', icon: 'copy' as const, label: copying ? 'Copying...' : 'Copy Content',
          disabled: copying, run: copyContent }]
      : []),
    { key: 'download', icon: 'download' as const, label: downloading ? 'Downloading...' : 'Download',
      disabled: Boolean(downloadBlock) || downloading, run: download },
    { key: 'copy-path', icon: 'folder' as const, label: 'Copy Path', disabled: !route.path, run: copyPath },
    ...(route.sessionId
      ? [{ key: 'insert-path', icon: 'insert' as const, label: 'Insert path to prompt', disabled: false,
          run: () => navigation.insertPath(file.path || route.path, route) }]
      : []),
  ] : presentation && error && route.path
    ? [{ key: 'copy-path', icon: 'folder' as const, label: 'Copy Path', disabled: false, run: copyPath }]
    : [];

  return (
    <section
      className={css.Root}
      data-oysterun-preview-path={filePath}
      data-oysterun-preview-surface={presentation ? "standalone" : "chat"}
    >
      <div className={css.TopBar} data-oysterun-preview-top-bar="true">
        {/* P587: one toolbar row — file name and path, Rendered|Raw, Edit, search and ⋯; no zoom controls
            (P597: pinch and the zoom keys zoom only the content, see previewContentZoom). */}
        <header className={`${css.Header} oysterun-preview-topbar`}>
          <OysterunArrow
            aria-label="Go back"
            className={css.BackButton}
            onClick={() => {
              navigation.returnToSource(route);
            }}
            type="button" />
          <div className={css.NameBlock}>
            <TitleTag className={css.Title} title={fileName}>
              {fileName}
              {isPdf && file && <span className={css.KindBadge}>PDF · {formatPreviewBytes(file.sizeBytes)}</span>}
            </TitleTag>
            {!phone && (
              <p className={css.Subtitle} id={presentation ? 'file-preview-subtitle' : undefined} title={filePath}>
                {/* Left-to-right marks keep the path's own order inside the right-aligned cut. */}
                {filePath ? `\u200E${filePath}\u200E` : 'Fetching file content for preview.'}
              </p>
            )}
          </div>
          {!phone && modeButtons}
          {!phone && (showModes || pageBox) && canSearch && <span className={css.Separator} aria-hidden="true" />}
          {!phone && pageBox}
          {canSearch && ready && (
            <button
              aria-label="Find"
              aria-pressed={searchShown}
              className={searchShown ? css.ActiveToolButton : css.ToolButton}
              disabled={editing}
              onClick={() => (searchShown ? searchInputRef.current?.focus() : setSearchOpen(true))}
              title="Find (⌘F)"
              type="button"
            >
              <PreviewIcon name="find" />
            </button>
          )}
          {menuItems.length > 0 && (
            <div className={css.MenuAnchor}>
              <OysterunMoreButton
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                aria-label="More actions"
                className={menuOpen ? css.ActiveToolButton : css.ToolButton}
                onClick={() => setMenuOpen((open) => !open)}
                title="More"
                type="button"
               />
              {menuOpen && (
                <div className={css.Menu} ref={menuRef} role="menu">
                  {menuItems.map((item) => (
                    <button
                      className={css.MenuItem}
                      disabled={item.disabled}
                      key={item.key}
                      onClick={() => {
                        setMenuOpen(false);
                        void item.run();
                      }}
                      role="menuitem"
                      type="button"
                    >
                      <PreviewIcon name={item.icon} />
                      {item.label}
                    </button>
                  ))}
                  {file && (
                    <div className={css.MenuInfo} data-oysterun-preview-metadata="true">
                      <span>{file.path}</span>
                      <span>{previewMenuDetails(file, pdfPages.total)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </header>
        {statusRegion}
        {phone &&
          (searchShown
            ? findWidget
            : (modeButtons || pageBox) && <div className={css.SubRow}>{modeButtons}{pageBox}</div>)}
        {editing && ready && (
          <div className={css.EditBar}>
            <strong>Editing</strong>
            {dirty && <span className={css.EditBarNote}>· unsaved changes</span>}
            <span className={css.Grow} />
            <button className={css.Button} disabled={saving} onClick={cancelEdit} type="button">
              Cancel
            </button>
            <button
              className={css.PrimaryButton}
              disabled={saving || !dirty}
              onClick={saveEdit}
              type="button"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        )}
      </div>
      <div className={css.Body} ref={bodyRef}>
        {!phone && findWidget && <div className={css.FindDock}>{findWidget}</div>}
        {loading && (presentation ? <div className={css.Content}><div className={css.Empty}>Loading preview…</div></div> : <div className={css.Empty}>Loading preview…</div>)}
        {/* P786: a read or editor-open failure is shown only as the page-top notice (P449 A48); the body stays blank. */}
        {presentation && error && <div className={css.Content} />}
        {file && !loading && !error && (
          <div
            className={isPdf ? css.PdfContent : css.Content}
            data-oysterun-preview-zoom={contentZoom}
            ref={contentRef}
          >
            {renderContent()}
          </div>
        )}
      </div>
    </section>
  );
}
