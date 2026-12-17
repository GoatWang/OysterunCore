import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import crypto from 'node:crypto';
import React from 'react';
import { JSDOM } from 'jsdom';
import parse from 'html-react-parser';
import originalDOM from './__fixtures__/standalone-original-search.json';
import { OysterunPreviewSurface } from './PreviewSurface';
import { standalonePreviewPresentation } from '../surfaces/preview/standalonePreviewPresentation';
import { standalonePreviewParser } from '../surfaces/preview/standalonePreviewParser';
import { renderStandaloneMarkdown } from '../surfaces/preview/standalonePreviewMarkdown.mjs';
import { sanitizeCustomHtml } from '../../app/utils/sanitize';

const dom = new JSDOM('<div id="mount"></div>', { url: 'http://localhost/', runScripts: 'outside-only' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
const { createRoot } = await import('react-dom/client');
const { act, Simulate } = await import('react-dom/test-utils');
const originalSource = fs.readFileSync('dev/client/web/src/preview-search.mjs', 'utf8');
assert.equal(crypto.createHash('sha256').update(originalSource).digest('hex'), originalDOM.originalSearchSHA256);
const baseline = new JSDOM('', { runScripts: 'outside-only' });
baseline.window.HTMLElement.prototype.scrollIntoView = function () {};
baseline.window.eval(originalSource);
const content = '# P273 saved baseline\n\nAlpha saved target.\nalpha second target.\n\n[Sibling](page.html)\n\n[Folder](nested/)\n';
const request = { read: async () => ({ path: '/notes.md', name: 'notes.md', content, size_bytes: 105, preview_kind: 'markdown' as const, language: 'markdown', text_available: true }), readFullText: async () => content, save: async () => {}, download: async () => ({ blob: new Blob(), contentType: 'text/markdown' }), resolveAssetUrl: () => '' };
const renderer = { renderMarkdown: (input: any) => parse(sanitizeCustomHtml(renderStandaloneMarkdown(input.content)), standalonePreviewParser(input.query ? new RegExp(input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), input.caseSensitive ? 'g' : 'gi') : undefined, input.currentMatch)) };
const navigation = { replaceMode: () => {}, returnToSource: () => {}, insertPath: () => {} };
const snapshot = (root: Element) => ({ marks: Array.from(root.querySelectorAll('mark.pf-match')).map(e => e.textContent), current: Array.from(root.querySelectorAll('mark.pf-match')).findIndex(e => e.classList.contains('pf-current')) });
const original = (mode: 'rendered' | 'raw', query: string, caseSensitive = false) => {
  const root = baseline.window.document.createElement('div'); root.innerHTML = originalDOM[mode];
  // P587: the file details moved from the page into the ⋯ menu, so they are no longer searched.
  root.querySelector('.file-preview-meta-row')?.remove();
  const search = (baseline.window as any).previewSearch;
  const result = search.search(root, query, { caseSensitive });
  return { root, search, result };
};
async function mount(mode: 'rendered' | 'raw', standalone = true) {
 const root = createRoot(document.getElementById('mount')!);
 await act(async () => { root.render(<OysterunPreviewSurface route={{ path: '/notes.md', mode }} request={request} navigation={navigation} clipboard={{ writeText: async () => {} }} renderer={renderer} presentation={standalone ? standalonePreviewPresentation : undefined} />); });
 const click = (label: string) => { const b = Array.from(document.querySelectorAll('button')).find(e => e.textContent?.trim() === label || e.getAttribute('aria-label') === label); assert.ok(b); act(() => Simulate.click(b)); };
 click('Find');
 const input = document.querySelector('input')!;
 const query = (value: string) => act(() => { input.value = value; Simulate.change(input); });
 return { root, click, input, query, count: () => document.querySelector('[data-oysterun-preview-search-count]')?.textContent, snapshot: () => snapshot(document.querySelector('[data-oysterun-preview-path]')!) };
}
for (const mode of ['rendered', 'raw'] as const) {
 for (const query of ['Markdown', 'page.html', '#', 'alpha', 'a']) {
  test(`standalone ${mode} count/current/next/previous matches immutable original for ${query}`, async () => {
   const expected = original(mode, query); const candidate = await mount(mode);
   candidate.query(query);
   try {
    assert.equal(candidate.count(), expected.result.matchCount ? `1 of ${expected.result.matchCount}` : '0 of 0');
    assert.deepEqual(candidate.snapshot(), snapshot(expected.root));
    for (const [label, direction] of [['Next match', 1], ['Previous match', -1]] as const) {
     candidate.click(label); expected.search.navigate(expected.root, direction);
     assert.deepEqual(candidate.snapshot(), snapshot(expected.root));
    }
   } finally { act(() => candidate.root.unmount()); }
  });
 }
}
test('standalone case/Enter/Escape and button refocus preserve original search ordering', async () => {
 const candidate = await mount('rendered'); candidate.query('alpha');
 try {
  act(() => Simulate.keyDown(candidate.input, { key: 'c', altKey: true }));
  assert.equal(candidate.count(), '1 of 1'); assert.deepEqual(candidate.snapshot(), snapshot(original('rendered', 'alpha', true).root));
  candidate.click('Aa'); assert.equal(document.activeElement, candidate.input); assert.equal(candidate.count(), '1 of 2');
  act(() => Simulate.keyDown(candidate.input, { key: 'Enter' })); assert.equal(candidate.count(), '2 of 2'); assert.equal(candidate.snapshot().current, 1);
  act(() => Simulate.keyDown(candidate.input, { key: 'Escape' })); assert.equal(document.querySelector('input'), null); assert.deepEqual(candidate.snapshot().marks, []);
 } finally { act(() => candidate.root.unmount()); }
});
// ROUND_20261028 design 2: the Session's Rendered Markdown counts the hits on screen (the Chat
// parser's preview highlights; PreviewSurface.session-search.test.tsx renders that pipeline), so a
// link target found only in the source is 0 of 0; metadata labels are still not searched.
test('default Session counts rendered hits on screen and excludes standalone metadata highlights', async () => {
 const candidate = await mount('rendered', false);
 try {
  candidate.query('page.html'); assert.ok(document.body.textContent?.includes('0 of 0')); assert.equal(candidate.snapshot().marks.length, 0);
  candidate.query('Markdown'); assert.ok(document.body.textContent?.includes('0 of 0')); assert.equal(candidate.snapshot().marks.length, 0);
 } finally { act(() => candidate.root.unmount()); }
});

test('standalone binary presentation keeps original unavailable copy class and action boundaries', async () => {
 const root = createRoot(document.getElementById('mount')!);
 const binaryRequest = { ...request, read: async () => ({ path: '/unsupported.bin', name: 'unsupported.bin', content: '', size_bytes: 14, preview_kind: 'unsupported' as const, text_available: false, unsupported_reason: 'Binary file preview is not supported: unsupported.bin' }) };
 await act(async () => { root.render(<OysterunPreviewSurface route={{ path: '/unsupported.bin', mode: 'rendered' }} request={binaryRequest} navigation={navigation} clipboard={{ writeText: async () => {} }} renderer={renderer} presentation={standalonePreviewPresentation} />); });
 try {
  assert.equal(document.querySelector('.empty-copy')?.textContent, 'Binary file preview is not supported: unsupported.bin');
  // P587: the toolbar has only back and ⋯; Download and Copy Path are in the menu.
  const labels = () => Array.from(document.querySelectorAll('button')).map(e => e.getAttribute('aria-label') || e.textContent?.trim());
  assert.deepEqual(labels(), ['Go back', 'More actions']);
  act(() => Simulate.click(document.querySelector('[aria-label="More actions"]')!));
  assert.deepEqual(labels(), ['Go back', 'More actions', 'Download', 'Copy Path']); assert.equal(document.querySelector('iframe,textarea,input'), null);
 } finally { act(() => root.unmount()); }
});

// P587 follow-up (Owner walk 2026-11-17): closing the search bar removes every highlight and the current-match focus; the
// keyword stays, and reopening the bar shows it and highlights again. Both Preview routes, Rendered and Raw.
for (const standalone of [false, true]) {
 for (const mode of ['rendered', 'raw'] as const) {
  test(`P587 close search: ${standalone ? 'standalone' : 'Session'} ${mode} drops highlights, keeps the keyword, reopen highlights again`, async () => {
   const candidate = await mount(mode, standalone); candidate.query('alpha');
   const marks = () => document.querySelectorAll('[data-oysterun-preview-path] mark').length;
   try {
    assert.ok(marks() > 0, 'highlighted while open');
    candidate.click(standalone ? 'Close search' : 'Close find');
    assert.equal(document.querySelector('input[placeholder="Find in preview"]'), null);
    assert.equal(marks(), 0, 'no highlight or focus after close');
    assert.equal(document.querySelectorAll('mark.pf-current, [data-oysterun-preview-search-current="true"]').length, 0);
    candidate.click('Find');
    const reopened = document.querySelector<HTMLInputElement>('input[placeholder="Find in preview"]')!;
    assert.equal(reopened.value, 'alpha', 'the keyword is kept');
    assert.ok(marks() > 0, 'highlighted again after reopening');
    act(() => Simulate.keyDown(reopened, { key: 'Escape' }));
    assert.equal(marks(), 0, 'Escape closes the same way');
   } finally { act(() => candidate.root.unmount()); }
  });
 }
}

// W6A (Owner walk 2026-11-17, iPhone App + hardware keyboard): Esc in the find field closes it the way Done does. The field
// is blurred before it leaves (so iOS closes its keyboard), Esc does no default editing, the keyword is unchanged, and a
// document scroll the keyboard left behind is put back so the header returns; with no such scroll nothing is scrolled.
for (const standalone of [false, true]) {
 test(`W6A Esc close: ${standalone ? 'standalone' : 'Session'} blurs first, keeps the keyword, restores the document scroll`, async () => {
  const scrolls: Array<[number, number]> = [];
  const originalScrollTo = window.scrollTo;
  window.scrollTo = ((x: number, y: number) => { scrolls.push([x, y]); }) as typeof window.scrollTo;
  const candidate = await mount('rendered', standalone);
  try {
   candidate.query('alpha');
   let focusedAtBlur: string | undefined;
   candidate.input.focus();
   candidate.input.addEventListener('blur', () => { focusedAtBlur = candidate.input.isConnected ? 'mounted' : 'gone'; });
   Object.defineProperty(window, 'scrollY', { configurable: true, value: 48 });
   const escape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
   act(() => { candidate.input.dispatchEvent(escape); });
   assert.equal(escape.defaultPrevented, true, 'Esc does no default editing');
   assert.equal(focusedAtBlur, 'mounted', 'the field is blurred before it unmounts');
   assert.equal(document.querySelector('input[placeholder="Find in preview"]'), null);
   assert.deepEqual(scrolls, [[0, 0]], 'the scroll the keyboard left behind is put back');
   Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
   candidate.click('Find');
   const reopened = document.querySelector<HTMLInputElement>('input[placeholder="Find in preview"]')!;
   assert.equal(reopened.value, 'alpha', 'Esc leaves the keyword unchanged');
   assert.equal(reopened.getAttribute('autocorrect'), 'off');
   assert.equal(reopened.getAttribute('autocapitalize'), 'off');
   assert.equal(reopened.getAttribute('spellcheck'), 'false');
   scrolls.length = 0;
   candidate.click(standalone ? 'Close search' : 'Close find');
   assert.deepEqual(scrolls, [], 'no document scroll: nothing is scrolled');
  } finally {
   act(() => candidate.root.unmount());
   window.scrollTo = originalScrollTo;
   delete (window as any).scrollY;
  }
 });
}

// P597 (Owner 2026-11-17, Q1 = A; walk round 2): pinch, trackpad pinch and ⌘= / ⌘− / ⌘0 magnify only the previewed
// content, like Safari's pinch: a scale of the laid-out content (no CSS zoom, no re-wrap) from its top-left corner, with
// the scroll position keeping the point under the fingers in place. The toolbar keeps its size, the page is never zoomed,
// no zoom control is shown, and each file opens at 100%.
async function mountZoom(path = '/notes.md', mode: 'rendered' | 'raw' | 'edit' = 'rendered') {
  const root = createRoot(document.getElementById('mount')!);
  const render = async (nextPath: string, nextMode: 'rendered' | 'raw' | 'edit') => {
    await act(async () => { root.render(<OysterunPreviewSurface route={{ path: nextPath, mode: nextMode }} request={request} navigation={navigation} clipboard={{ writeText: async () => {} }} renderer={renderer} />); });
  };
  await render(path, mode);
  const content = () => document.querySelector<HTMLElement>('[data-oysterun-preview-zoom]')!;
  const key = (init: KeyboardEventInit) => {
    const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => { window.dispatchEvent(event); });
    return event;
  };
  const touch = (type: string, points: Array<[number, number]>) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'touches', { value: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
    act(() => { content().parentElement!.dispatchEvent(event); });
    return event;
  };
  // The scale shown on the content right now, and the zoom applied when the last gesture ended.
  const scale = () => content().style.transform;
  return { root, render, content, key, touch, scale, zoom: () => content().getAttribute('data-oysterun-preview-zoom') };
}
// A 400 x 600 scroll area whose content starts at its top-left corner (jsdom has no layout).
function layOut(area: HTMLElement, content: () => HTMLElement) {
  const at = { top: 0, left: 0 };
  Object.defineProperty(area, 'scrollTop', { configurable: true, get: () => at.top, set: (value: number) => { at.top = value; } });
  Object.defineProperty(area, 'scrollLeft', { configurable: true, get: () => at.left, set: (value: number) => { at.left = value; } });
  const rect = (left: number, top: number) => ({ left, top, right: left + 400, bottom: top + 600, width: 400, height: 600, x: left, y: top, toJSON: () => ({}) });
  area.getBoundingClientRect = () => rect(0, 0);
  const element = content();
  element.getBoundingClientRect = () => rect(-at.left, -at.top);
  return at;
}

test('P597 ⌘= / ⌘− / ⌘0 magnify only the content (a scale, never CSS zoom); 100% to 400%; no zoom control', async () => {
  const view = await mountZoom();
  try {
    const zoomIn = view.key({ key: '=', metaKey: true });
    assert.equal(zoomIn.defaultPrevented, true, 'the page is not zoomed by the browser');
    assert.equal(view.zoom(), '1.25');
    assert.equal(view.scale(), 'scale(1.25)');
    assert.equal(view.content().style.transformOrigin, '0 0', 'magnified from the top-left corner');
    assert.doesNotMatch(view.content().getAttribute('style') ?? '', /zoom|font-size|width/, 'no reflow: only the scale changes');
    assert.equal(view.key({ key: '+', ctrlKey: true, shiftKey: true }).defaultPrevented, true);
    assert.equal(view.zoom(), '1.563');
    view.key({ key: '-', metaKey: true }); view.key({ key: '-', metaKey: true });
    assert.equal(view.zoom(), '1');
    assert.equal(view.scale(), '', 'no scale at 100%');
    view.key({ key: '-', metaKey: true });
    assert.equal(view.zoom(), '1', 'not smaller than 100%, as in Safari');
    for (let i = 0; i < 20; i += 1) view.key({ key: '=', metaKey: true });
    assert.equal(view.zoom(), '4', 'at most 400%');
    view.key({ key: '0', metaKey: true });
    assert.equal(view.zoom(), '1');
    const bar = document.querySelector<HTMLElement>('[data-oysterun-preview-top-bar]')!;
    assert.equal(bar.getAttribute('style'), null, 'the toolbar is never scaled');
    assert.equal(document.body.textContent?.match(/\d+\s*%/), null, 'no percentage shown');
    assert.equal(Array.from(document.querySelectorAll('button')).filter((b) => /zoom|^[+−-]$/i.test(`${b.getAttribute('aria-label') ?? ''}${b.textContent?.trim()}`)).length, 0, 'no zoom buttons');
    assert.equal(view.key({ key: 'f', metaKey: true }).defaultPrevented, true, '⌘F still opens search');
    assert.equal(view.key({ key: '=' }).defaultPrevented, false, 'a plain = is typing, not zoom');
  } finally { act(() => view.root.unmount()); }
  const outside = new window.KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true });
  window.dispatchEvent(outside);
  assert.equal(outside.defaultPrevented, false, 'outside Preview (Chat) ⌘= is the browser\'s again');
});

test('P597 two-finger pinch follows the fingers (scale + pan) and is applied when it ends; Safari page gestures are cancelled', async () => {
  const view = await mountZoom();
  try {
    const at = layOut(view.content().parentElement!, view.content);
    assert.equal(view.touch('touchstart', [[100, 300]]).defaultPrevented, false);
    assert.equal(view.touch('touchmove', [[100, 200]]).defaultPrevented, false, 'one finger scrolls the content');
    view.touch('touchend', []);
    at.top = 100;
    view.touch('touchstart', [[150, 300], [250, 300]]);
    const move = view.touch('touchmove', [[100, 300], [300, 300]]);
    assert.equal(move.defaultPrevented, true, 'the pinch does not reach the page');
    assert.equal(view.scale(), 'scale(2)', 'the content follows the fingers');
    assert.equal(view.zoom(), '1', 'applied only when the pinch ends (no render per frame)');
    assert.deepEqual([at.left, at.top], [200, 500], 'the point between the fingers stays between them');
    view.touch('touchmove', [[150, 250], [350, 250]]);
    assert.deepEqual([at.left, at.top], [150, 550], 'moving both fingers pans the magnified content with them');
    view.touch('touchend', [[150, 250]]);
    assert.equal(view.zoom(), '2');
    view.touch('touchstart', [[100, 300], [300, 300]]);
    view.touch('touchmove', [[150, 300], [250, 300]]);
    view.touch('touchend', []);
    assert.equal(view.zoom(), '1', 'pinching in zooms back out');
    const gesture = new window.Event('gesturestart', { cancelable: true });
    act(() => { document.dispatchEvent(gesture); });
    assert.equal(gesture.defaultPrevented, true, 'Safari: no page zoom while Preview is open');
  } finally { act(() => view.root.unmount()); }
  const after = new window.Event('gesturestart', { cancelable: true });
  document.dispatchEvent(after);
  assert.equal(after.defaultPrevented, false, 'Chat keeps its own gesture handling');
});

test('P597 trackpad pinch (ctrl + wheel) magnifies at once and is applied when the pinch stops; a plain wheel scrolls', async () => {
  const view = await mountZoom();
  try {
    const plain = new window.WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true });
    act(() => { view.content().dispatchEvent(plain); });
    assert.equal(plain.defaultPrevented, false);
    const pinch = new window.WheelEvent('wheel', { deltaY: -50, ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { view.content().dispatchEvent(pinch); });
    assert.equal(pinch.defaultPrevented, true);
    assert.equal(view.scale(), 'scale(1.649)');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    assert.equal(view.zoom(), '1.649');
  } finally { act(() => view.root.unmount()); }
});

test('P597 the zoom stays for Rendered / Raw / Edit of the same file and resets to 100% for another file', async () => {
  const view = await mountZoom('/notes.md', 'rendered');
  try {
    view.key({ key: '=', metaKey: true });
    await view.render('/notes.md', 'raw');
    assert.equal(view.zoom(), '1.25', 'Raw keeps it');
    assert.equal(view.scale(), 'scale(1.25)');
    await view.render('/notes.md', 'edit');
    assert.equal(view.scale(), 'scale(1.25)', 'Edit keeps it');
    assert.ok(view.content().querySelector('textarea'), 'the editor is the magnified content');
    await view.render('/other.md', 'rendered');
    assert.equal(view.zoom(), '1', 'another file opens at 100%');
    assert.equal(view.scale(), '');
  } finally { act(() => view.root.unmount()); }
});

test('P597 the zoom keys keep the top-left of the view in place', async () => {
  const view = await mountZoom();
  try {
    const at = layOut(view.content().parentElement!, view.content);
    at.top = 100;
    view.key({ key: '=', metaKey: true });
    assert.deepEqual([at.left, at.top], [0, 125], 'the line at the top of the view stays at the top');
    view.key({ key: '0', metaKey: true });
    assert.deepEqual([at.left, at.top], [0, 100]);
  } finally { act(() => view.root.unmount()); }
});
