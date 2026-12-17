import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';
import parse from 'html-react-parser';
import { OysterunPreviewSurface } from './PreviewSurface';
import { parseBlockMD, parseInlineMD } from '../../app/plugins/markdown';
import { sanitizeCustomHtml } from '../../app/utils/sanitize';
import { LINKIFY_OPTS, getReactCustomHtmlParser } from '../../app/plugins/react-custom-html-parser';

// ROUND_20261028 design 2 (Owner C23 item 6, Q2 A): the Session file preview's Markdown search.
// The renderer is the Session's Chat pipeline (parseBlockMD/parseInlineMD, sanitize, the Chat HTML
// parser with preview highlights) without the Matrix room.
const dom = new JSDOM('<div id="mount"></div>', { url: 'http://localhost/', runScripts: 'outside-only' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
const scrolled: Element[] = [];
dom.window.HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: Element) {
  scrolled.push(this);
};
const { createRoot } = await import('react-dom/client');
const { act, Simulate } = await import('react-dom/test-utils');

const content =
  '# P434 note\n\nThis deterministic file has a [link](https://example.com/docs) and plain text.\nSecond line of the same note.\n';
const request = {
  read: async () => ({ path: '/note.md', name: 'note.md', content, size_bytes: content.length, preview_kind: 'markdown' as const, language: 'markdown', text_available: true }),
  readFullText: async () => content,
  save: async () => {},
  download: async () => ({ blob: new Blob(), contentType: 'text/markdown' }),
  resolveAssetUrl: () => '',
};
const matrixClient = { getRoom: () => undefined, getUserId: () => '@preview:test' } as never;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sessionRenderer = {
  renderMarkdown: (input: { content: string; query: string; caseSensitive: boolean; currentMatch: number }) =>
    parse(
      sanitizeCustomHtml(parseBlockMD(input.content, parseInlineMD)),
      getReactCustomHtmlParser(matrixClient, undefined, {
        linkifyOpts: LINKIFY_OPTS,
        highlightRegex: input.query ? new RegExp(escapeRegExp(input.query), input.caseSensitive ? 'g' : 'gi') : undefined,
        highlightCurrentMatch: input.currentMatch,
      })
    ),
};
// Like the app's navigation, a mode change replaces the route (?mode=raw), which re-reads the file.
function Harness({ initialMode }: { initialMode: 'rendered' | 'raw' }) {
  const [route, setRoute] = React.useState({ path: '/note.md', mode: initialMode });
  const navigation = React.useMemo(
    () => ({
      replaceMode: (next: { path: string; mode: 'rendered' | 'raw' }) => setRoute({ path: next.path, mode: next.mode }),
      returnToSource: () => {},
      insertPath: () => {},
    }),
    []
  );
  return (
    <OysterunPreviewSurface route={route} request={request} navigation={navigation as never}
      clipboard={{ writeText: async () => {} }} renderer={sessionRenderer} />
  );
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

async function mountSession(mode: 'rendered' | 'raw' = 'rendered') {
  const root = createRoot(document.getElementById('mount')!);
  await act(async () => {
    root.render(<Harness initialMode={mode} />);
  });
  await settle();
  const button = (label: string) =>
    Array.from(document.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label || element.getAttribute('aria-label') === label
    );
  const click = (label: string) => {
    const target = button(label);
    assert.ok(target, `button ${label}`);
    act(() => Simulate.click(target));
  };
  click('Find');
  const input = () => document.querySelector<HTMLInputElement>('input[placeholder="Find in preview"]');
  const query = (value: string) =>
    act(() => {
      const element = input()!;
      element.value = value;
      Simulate.change(element);
    });
  const count = () =>
    Array.from(document.querySelectorAll('span')).find((span) => /^\d+ of \d+$/.test(span.textContent?.trim() ?? ''))?.textContent?.trim();
  return { root, click, input, query, count };
}

test('Rendered counts only the hits on screen: "#" and a link target are found in Raw Text', async () => {
  const view = await mountSession();
  try {
    view.query('determini');
    assert.equal(view.count(), '1 of 1');
    view.query('#');
    assert.equal(view.count(), '0 of 0', 'the heading marker is not on screen');
    assert.equal(document.querySelectorAll('[data-oysterun-preview-search-match="true"]').length, 0);
    view.query('example.com');
    assert.equal(view.count(), '0 of 0', 'the link target is not on screen');
    view.query('e');
    const marks = document.querySelectorAll('[data-oysterun-preview-search-match="true"]').length;
    assert.ok(marks > 5);
    assert.equal(view.count(), `1 of ${marks}`);
  } finally {
    act(() => view.root.unmount());
  }
});

test('previous/next scrolls the current hit into view', async () => {
  const view = await mountSession();
  try {
    view.query('e');
    scrolled.length = 0;
    view.click('Next match');
    assert.match(view.count() ?? '', /^2 of \d+$/);
    const last = scrolled.at(-1);
    assert.ok(last, 'scrolled to a hit');
    assert.equal(last!.getAttribute('data-oysterun-preview-search-current'), 'true');
    const hits = Array.from(document.querySelectorAll('[data-oysterun-preview-search-match="true"]'));
    assert.equal(hits.indexOf(last!), 1);
  } finally {
    act(() => view.root.unmount());
  }
});

test('Owner Q2 A: switching Rendered and Raw Text keeps the search and finds it again; Edit closes it', async () => {
  const view = await mountSession();
  try {
    view.query('#');
    assert.equal(view.count(), '0 of 0');
    view.click('Raw');
    await settle();
    assert.equal(view.input()?.value, '#', 'the search stays open with its text');
    assert.equal(view.count(), '1 of 1', 'Raw Text finds the heading marker');
    view.click('Rendered');
    await settle();
    assert.equal(view.input()?.value, '#');
    assert.equal(view.count(), '0 of 0');
    view.click('Edit');
    assert.equal(view.input(), null, 'Edit has no search bar');
  } finally {
    act(() => view.root.unmount());
  }
});
