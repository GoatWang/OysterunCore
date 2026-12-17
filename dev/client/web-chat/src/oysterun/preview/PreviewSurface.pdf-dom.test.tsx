// P588 (Owner-approved design, posts/preview-mail-final-ui-20261116): PDF in File Preview, with a fake pdf engine.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';
import { OysterunPreviewSurface } from './PreviewSurface';
import type { PdfEngine, PdfEngineDocument } from './PdfPreview';

const dom = new JSDOM('<div id="mount"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
const scrolled: string[] = [];
dom.window.HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
  scrolled.push(this.dataset.oysterunPdfPage ? `page ${this.dataset.oysterunPdfPage}` : this.className);
};
// The file area is 800 px wide (jsdom has no layout).
Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 800 });
// P588 F1: a controllable IntersectionObserver, so a test can scroll pages into and out of the near-view window.
type FakeEntry = { target: Element; isIntersecting: boolean };
const observers: Array<{ callback: (entries: FakeEntry[]) => void; targets: Set<Element> }> = [];
class FakeIntersectionObserver {
  record: { callback: (entries: FakeEntry[]) => void; targets: Set<Element> };
  constructor(callback: (entries: FakeEntry[]) => void) {
    this.record = { callback, targets: new Set() };
    observers.push(this.record);
  }
  observe(target: Element) { this.record.targets.add(target); }
  unobserve(target: Element) { this.record.targets.delete(target); }
  disconnect() {
    this.record.targets.clear();
    observers.splice(observers.indexOf(this.record), 1);
  }
}
Object.assign(globalThis, { IntersectionObserver: FakeIntersectionObserver });
Object.assign(dom.window, { IntersectionObserver: FakeIntersectionObserver });
const scrollWindow = (visible: number[]) => {
  for (const observer of [...observers]) {
    observer.callback([...observer.targets].map((target) => ({
      target,
      isIntersecting: visible.includes(Number((target as HTMLElement).dataset.oysterunPdfPage)),
    })));
  }
};
const { createRoot } = await import('react-dom/client');
const { act, Simulate } = await import('react-dom/test-utils');

const PAGES = [['Release workflow', 'beta branch'], ['no match here'], ['Beta landing', 'then beta again']];
const drawn = { renders: [] as number[], releases: [] as number[], aborted: [] as number[], hang: new Set<number>() };
// P597 follow-up: off-screen draws (a sharper redraw after a zoom) in flight at the same time, and their page order.
const offscreen = { now: 0, max: 0, pages: [] as number[] };
const fakeEngine = (opened: { count: number; destroyed: number }): PdfEngine => ({
  async open(data) {
    assert.ok(data instanceof Uint8Array);
    opened.count += 1;
    const doc: PdfEngineDocument = {
      pageCount: PAGES.length,
      async page(pageNumber) {
        const items = PAGES[pageNumber - 1];
        return {
          width: 400,
          height: 520,
          async render(canvas, scale, signal) {
            drawn.renders.push(pageNumber);
            if (!canvas.isConnected) {
              offscreen.now += 1;
              offscreen.max = Math.max(offscreen.max, offscreen.now);
              offscreen.pages.push(pageNumber);
              try {
                await new Promise((resolve) => setTimeout(resolve, 5));
              } finally {
                offscreen.now -= 1;
              }
            }
            if (drawn.hang.has(pageNumber)) {
              // Like a pdf.js render task still running: it ends only when cancelled.
              await new Promise<void>((_, reject) => {
                signal.addEventListener('abort', () => {
                  drawn.aborted.push(pageNumber);
                  reject(new Error('Rendering cancelled, page ' + pageNumber));
                });
              });
            }
            canvas.width = Math.floor(400 * scale);
            canvas.height = Math.floor(520 * scale);
          },
          release() {
            drawn.releases.push(pageNumber);
          },
          async textItems() {
            return items;
          },
          async renderText(container) {
            const spans = items.map((text) => {
              const span = document.createElement('span');
              span.textContent = text;
              return span;
            });
            container.replaceChildren(...spans);
            return spans;
          },
        };
      },
      destroy() {
        opened.destroyed += 1;
      },
    };
    return doc;
  },
});

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const file = (size = 35_000) => ({
  path: '/docs/release-workflow.pdf', name: 'release-workflow.pdf', size_bytes: size, content: '',
  preview_kind: 'pdf' as const, content_type: 'application/pdf', text_available: false,
});
async function mount(options: { size?: number; open?: PdfEngine['open']; download?: () => Promise<{ blob: Blob; contentType: string }> } = {}) {
  const opened = { count: 0, destroyed: 0 };
  const downloads: string[] = [];
  const engine = fakeEngine(opened);
  if (options.open) engine.open = options.open;
  const request = {
    read: async () => file(options.size),
    readFullText: async () => '',
    save: async () => {},
    download: options.download ?? (async (path: string) => {
      downloads.push(path);
      return { blob: new Blob([new Uint8Array([37, 80, 68, 70])]), contentType: 'application/pdf' };
    }),
    resolveAssetUrl: () => '',
  };
  const container = document.getElementById('mount')!;
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <OysterunPreviewSurface
        route={{ path: '/docs/release-workflow.pdf', mode: 'rendered', sessionId: 's1' }}
        request={request}
        navigation={{ replaceMode: () => {}, returnToSource: () => {}, insertPath: () => {} }}
        clipboard={{ writeText: async () => {} }}
        renderer={{ renderMarkdown: () => null }}
        pdfEngine={engine}
      />
    );
    await settle();
  });
  const labels = () => Array.from(document.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') || b.textContent?.trim());
  const click = async (label: string) => {
    const target = Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label);
    assert.ok(target, label);
    await act(async () => { Simulate.click(target); await settle(); });
  };
  return { root, opened, downloads, labels, click, unmount: () => act(() => root.unmount()) };
}

test('P588 PDF toolbar: page box, search and ⋯; no Rendered/Raw/Edit; continuous pages', async () => {
  const view = await mount();
  assert.deepEqual(view.labels(), ['Go back', 'Find', 'More actions']);
  assert.equal(document.querySelector<HTMLInputElement>('input[aria-label="Page number"]')?.value, '1');
  assert.match(document.body.textContent ?? '', /\/ 3/);
  assert.match(document.querySelector('h1')?.textContent ?? '', /release-workflow\.pdf.*PDF · 34 KB/);
  assert.equal(document.querySelectorAll('[data-oysterun-pdf-page]').length, 3, 'every page is in the scroll');
  assert.deepEqual(view.downloads, ['/docs/release-workflow.pdf'], 'the bytes come from the download route');
  await view.click('More actions');
  assert.deepEqual(
    Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim()),
    ['Download', 'Copy Path', 'Insert path to prompt']
  );
  assert.equal(document.querySelector('[data-oysterun-preview-metadata] span:last-child')?.textContent, 'PDF · 3 pages · 34 KB');
  await view.unmount();
  assert.equal(view.opened.destroyed, 1, 'leaving closes the document');
});

test('P588 PDF search counts matches on every page and draws the current one on its page', async () => {
  const view = await mount();
  await view.click('Find');
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Find in preview"]')!;
  await act(async () => { input.value = 'beta'; Simulate.change(input); await settle(); });
  const count = () => document.querySelector('[data-oysterun-preview-search-count]')?.textContent;
  assert.equal(count(), '1 of 3');
  assert.equal(document.querySelector('[data-oysterun-pdf-page="1"] mark.pf-current')?.textContent, 'beta');
  scrolled.length = 0;
  await view.click('Next match');
  assert.equal(count(), '2 of 3');
  assert.ok(scrolled.includes('page 3'), 'the match page comes into view');
  assert.equal(document.querySelector('[data-oysterun-pdf-page="3"] mark.pf-current')?.textContent, 'Beta');
  assert.equal(document.querySelector('[data-oysterun-pdf-page="1"] mark.pf-current'), null);
  await act(async () => { Simulate.keyDown(input, { key: 'c', altKey: true }); await settle(); });
  assert.equal(count(), '1 of 2', '⌥C: match case');
  await view.unmount();
});

test('P587 follow-up: closing PDF search removes the marks; reopening shows the keyword and marks again', async () => {
  const view = await mount();
  await view.click('Find');
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Find in preview"]')!;
  await act(async () => { input.value = 'beta'; Simulate.change(input); await settle(); });
  assert.ok(document.querySelectorAll('[data-oysterun-pdf-page] mark').length > 0);
  await view.click('Close find');
  assert.equal(document.querySelectorAll('[data-oysterun-pdf-page] mark').length, 0, 'no highlight after close');
  await view.click('Find');
  const reopened = document.querySelector<HTMLInputElement>('input[placeholder="Find in preview"]')!;
  assert.equal(reopened.value, 'beta');
  await act(async () => { await settle(); });
  assert.equal(document.querySelector('[data-oysterun-pdf-page="1"] mark.pf-current')?.textContent, 'beta');
  await view.unmount();
});

test('P588 the page box jumps to a page and ignores a page outside the document', async () => {
  const view = await mount();
  const box = document.querySelector<HTMLInputElement>('input[aria-label="Page number"]')!;
  scrolled.length = 0;
  // Typing and Enter are separate events (a render in between), as in the browser.
  await act(async () => { Simulate.focus(box); await settle(); });
  await act(async () => { box.value = '3'; Simulate.change(box); await settle(); });
  await act(async () => { Simulate.keyDown(box, { key: 'Enter' }); await settle(); });
  assert.deepEqual(scrolled, ['page 3']);
  scrolled.length = 0;
  // Typing and Enter are separate events (a render in between), as in the browser.
  await act(async () => { Simulate.focus(box); await settle(); });
  await act(async () => { box.value = '9'; Simulate.change(box); await settle(); });
  await act(async () => { Simulate.keyDown(box, { key: 'Enter' }); await settle(); });
  assert.deepEqual(scrolled, []);
  await view.unmount();
});

test('P588 loading, a broken PDF and a PDF over the 50 MiB limit show a clear message', async () => {
  let release: (value: { blob: Blob; contentType: string }) => void = () => {};
  const pending = await mount({ download: () => new Promise((resolve) => { release = resolve; }) });
  assert.match(document.body.textContent ?? '', /Loading PDF…/);
  await act(async () => { release({ blob: new Blob(["x"]), contentType: 'application/pdf' }); await settle(); });
  assert.doesNotMatch(document.body.textContent ?? '', /Loading PDF…/);
  await pending.unmount();

  const broken = await mount({ open: async () => { throw new Error('Invalid PDF structure.'); } });
  assert.equal(document.querySelector('[role="alert"]')?.textContent, 'PDF preview unavailableInvalid PDF structure.');
  assert.ok(broken.labels().includes('More actions'), 'Download stays available in the menu');
  await broken.unmount();

  const large = await mount({ size: 60 * 1024 * 1024 });
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /Files larger than 50 MiB cannot be previewed or downloaded here\./);
  assert.deepEqual(large.downloads, []);
  await large.unmount();
});

test('P588 F1: a page that leaves the near-view window releases its canvas and text layer, and redraws on return', async () => {
  const view = await mount();
  const canvas = (page: number) => document.querySelector<HTMLCanvasElement>(`[data-oysterun-pdf-page="${page}"] canvas`)!;
  const textSpans = (page: number) => document.querySelectorAll(`[data-oysterun-pdf-page="${page}"] span`).length;
  drawn.renders.length = 0;
  drawn.releases.length = 0;
  await act(async () => { scrollWindow([1, 2]); await settle(); });
  assert.ok(canvas(1).width > 0 && canvas(2).width > 0, 'pages 1 and 2 drawn');
  assert.equal(canvas(3).width, 0, 'page 3 not drawn yet');
  await act(async () => { scrollWindow([3]); await settle(); });
  assert.equal(canvas(1).width, 0, 'page 1 released');
  assert.equal(canvas(1).height, 0);
  assert.equal(textSpans(1), 0, 'its text layer cleared');
  assert.ok(drawn.releases.includes(1) && drawn.releases.includes(2), 'pdf page resources freed');
  assert.ok(canvas(3).width > 0 && textSpans(3) > 0, 'page 3 drawn');
  assert.equal(
    [...document.querySelectorAll<HTMLCanvasElement>('[data-oysterun-pdf-page] canvas')].filter((c) => c.width > 0).length,
    1,
    'only the pages in the window stay drawn'
  );
  await act(async () => { scrollWindow([1]); await settle(); });
  assert.ok(canvas(1).width > 0 && textSpans(1) > 0, 'page 1 drawn again on return');
  assert.equal(canvas(3).width, 0);
  await view.unmount();
});

// Deterministic waits (no fixed timer ticks): flush promise jobs inside act until the condition holds, with a bound.
const flushUntil = async (condition: () => boolean, label: string) => {
  for (let step = 0; step < 500 && !condition(); step += 1) {
    await act(async () => { await Promise.resolve(); });
  }
  assert.ok(condition(), `timed out waiting: ${label}`);
};

test('P588: a page that leaves before its first draw finishes cancels that draw and redraws cleanly on return', async () => {
  const view = await mount();
  const page3 = () => document.querySelector('[data-oysterun-pdf-page="3"]')!;
  drawn.renders.length = 0;
  drawn.aborted.length = 0;
  // Page 3's draws stay pending (like a pdf.js render task still running) until they are cancelled.
  drawn.hang.add(3);
  act(() => { scrollWindow([3]); });
  await flushUntil(() => drawn.renders.includes(3), 'page 3 draw started');
  assert.equal(page3().querySelector('canvas')!.width, 0, 'page 3 is not drawn while its draw is still running');
  assert.deepEqual(drawn.aborted, [], 'nothing cancelled while the page is in view');
  // Leave the view: every page-3 draw still running is cancelled.
  act(() => { scrollWindow([1]); });
  await flushUntil(
    () => drawn.aborted.filter((page) => page === 3).length === drawn.renders.filter((page) => page === 3).length,
    'every running page-3 draw cancelled'
  );
  assert.ok(drawn.aborted.includes(3), 'leaving the view cancels the running draw');
  // Return: the page draws cleanly, with no error placeholder from the cancelled draw.
  drawn.hang.delete(3);
  act(() => { scrollWindow([3]); });
  await flushUntil(() => page3().querySelector('canvas')!.width > 0, 'page 3 drawn on return');
  assert.equal(page3().querySelector('[role="alert"]'), null, 'no error placeholder after the cancelled draw');
  await view.unmount();
});

// P597 (walk round 2): a PDF is magnified like the text - the laid-out pages are scaled, so the text layer and the search
// marks stay on the text and the layout never changes; when a zoom ends each drawn page is drawn again with that many
// more pixels off screen and swapped in at once: no blank frame, no scroll jump.
const swaps: number[] = [];
dom.window.HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement) {
  const canvas = this;
  return { drawImage: () => { swaps.push(canvas.width); } } as unknown as CanvasRenderingContext2D;
} as unknown as typeof dom.window.HTMLCanvasElement.prototype.getContext;

test('P597 PDF zoom: ⌘= magnifies the pages without changing their layout, then draws them sharper in place; ⌘0 back', async () => {
  const view = await mount();
  try {
    const page1 = () => document.querySelector<HTMLElement>('[data-oysterun-pdf-page="1"]')!;
    const canvas1 = () => page1().querySelector('canvas')!;
    const content = document.querySelector<HTMLElement>('[data-oysterun-preview-zoom]')!;
    const key = async (init: KeyboardEventInit) => {
      const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      await act(async () => { window.dispatchEvent(event); await settle(); });
      // The zoom is applied when that act ends; the fake off-screen draw then takes 5 ms (see `offscreen`).
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); await settle(); });
      return event;
    };
    assert.equal(page1().style.width, '764px', 'fitted: (800 - 2 x 18) px');
    assert.equal(canvas1().width, 764);
    const widths: string[] = [];
    new window.MutationObserver((records) => records.forEach(() => widths.push(canvas1().getAttribute('width') ?? ''))).observe(canvas1(), { attributes: true, attributeFilter: ['width'] });
    swaps.length = 0;
    assert.equal((await key({ key: '=', metaKey: true })).defaultPrevented, true);
    assert.equal(content.style.transform, 'scale(1.25)', 'magnified');
    assert.equal(page1().style.width, '764px', 'the layout is unchanged (nothing jumps)');
    assert.equal(canvas1().style.width, '764px');
    const sharp = Math.floor(400 * ((764 / 400) * 1.25));
    assert.equal(canvas1().width, sharp, 'drawn with 125% of the pixels');
    assert.deepEqual(swaps, [sharp], 'the sharper bitmap is copied in once');
    assert.ok(!widths.includes('0'), `never a blank (0-wide) canvas while swapping: ${widths.join(',')}`);
    await view.click('Find');
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Find in preview"]')!;
    await act(async () => { input.value = 'beta'; Simulate.change(input); await settle(); });
    assert.equal(document.querySelector('[data-oysterun-pdf-page="1"] mark.pf-current')?.textContent, 'beta', 'the mark is in the magnified text layer');
    await key({ key: '0', metaKey: true });
    assert.equal(content.style.transform, '');
    assert.equal(canvas1().width, 764, 'back to the fitted pixels');
  } finally {
    await view.unmount();
  }
});

test('P597 PDF trackpad pinch: magnified at once; at the end the sharp redraw keeps the layout and the scroll position', async () => {
  const view = await mount();
  try {
    const page1 = () => document.querySelector<HTMLElement>('[data-oysterun-pdf-page="1"]')!;
    const content = document.querySelector<HTMLElement>('[data-oysterun-preview-zoom]')!;
    const area = content.parentElement!;
    const at = { top: 0, left: 0 };
    Object.defineProperty(area, 'scrollTop', { configurable: true, get: () => at.top, set: (value: number) => { at.top = value; } });
    Object.defineProperty(area, 'scrollLeft', { configurable: true, get: () => at.left, set: (value: number) => { at.left = value; } });
    const rect = (left: number, top: number) => ({ left, top, right: left + 800, bottom: top + 600, width: 800, height: 600, x: left, y: top, toJSON: () => ({}) });
    area.getBoundingClientRect = () => rect(0, 0);
    content.getBoundingClientRect = () => rect(-at.left, -at.top);
    const before = drawn.renders.filter((page) => page === 1).length;
    const pinch = new window.WheelEvent('wheel', { deltaY: -50, ctrlKey: true, clientX: 100, clientY: 100, bubbles: true, cancelable: true });
    await act(async () => { content.dispatchEvent(pinch); await settle(); });
    assert.equal(pinch.defaultPrevented, true);
    assert.equal(content.style.transform, 'scale(1.649)', 'magnified at once');
    assert.deepEqual([Math.round(at.left), Math.round(at.top)], [65, 65], 'the point under the cursor stays under it');
    assert.equal(drawn.renders.filter((page) => page === 1).length, before, 'not redrawn while pinching');
    const anchored = { ...at };
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); await settle(); });
    // The zoom applied in that act starts the sharp redraw when it ends; the fake off-screen draw takes 5 ms.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); await settle(); });
    assert.equal(content.getAttribute('data-oysterun-preview-zoom'), '1.649');
    assert.equal(drawn.renders.filter((page) => page === 1).length, before + 1, `drawn sharp once at the end: ${drawn.renders.join(',')} swaps ${swaps.join(',')}`);
    assert.equal(page1().querySelector('canvas')!.width, Math.floor(400 * ((764 / 400) * 1.649)));
    assert.equal(page1().style.width, '764px', 'no layout change at the end');
    assert.deepEqual(at, anchored, 'no scroll jump when the sharp pages come in');
    assert.equal(content.style.transform, 'scale(1.649)', 'still magnified the same');
  } finally {
    await view.unmount();
  }
});

test('P597 PDF zoom with three pages drawn: one off-screen canvas at a time, nearest the middle of the view first', async () => {
  const view = await mount();
  try {
    await act(async () => { scrollWindow([1, 2, 3]); await settle(); });
    const content = document.querySelector<HTMLElement>('[data-oysterun-preview-zoom]')!;
    const box = (top: number, height: number) => ({ left: 0, right: 800, top, bottom: top + height, width: 800, height, x: 0, y: top, toJSON: () => ({}) });
    content.parentElement!.getBoundingClientRect = () => box(800, 600);
    [[1, 0], [2, 420], [3, 840]].forEach(([page, top]) => {
      document.querySelector<HTMLElement>(`[data-oysterun-pdf-page="${page}"]`)!.getBoundingClientRect = () => box(top, 400);
    });
    const canvases = [1, 2, 3].map((page) => document.querySelector<HTMLCanvasElement>(`[data-oysterun-pdf-page="${page}"] canvas`)!);
    assert.deepEqual(canvases.map((canvas) => canvas.width), [764, 764, 764], 'three pages drawn');
    Object.assign(offscreen, { now: 0, max: 0, pages: [] });
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true }));
      await settle();
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); await settle(); });
    const sharp = Math.floor(400 * ((764 / 400) * 1.25));
    assert.deepEqual(canvases.map((canvas) => canvas.width), [sharp, sharp, sharp], 'every drawn page is drawn sharper');
    assert.equal(offscreen.max, 1, 'never more than one off-screen canvas');
    assert.deepEqual(offscreen.pages, [3, 2, 1], 'the page nearest the middle of the view first');
  } finally {
    await view.unmount();
  }
});

test('P597 closing a zoomed PDF gives back every page canvas', async () => {
  const view = await mount();
  await act(async () => { scrollWindow([1, 2]); await settle(); });
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true }));
    await settle();
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); await settle(); });
  const canvases = [...document.querySelectorAll<HTMLCanvasElement>('[data-oysterun-pdf-page] canvas')].filter((canvas) => canvas.width > 0);
  assert.ok(canvases.length >= 2, `drawn pages hold canvas memory: ${canvases.length}`);
  await view.unmount();
  assert.deepEqual(canvases.map((canvas) => [canvas.width, canvas.height]), canvases.map(() => [0, 0]), 'all zeroed when the Preview closes');
});
