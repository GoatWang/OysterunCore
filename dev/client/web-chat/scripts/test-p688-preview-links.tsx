import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

// P688: links inside a file preview follow the chat link rules (P613 + P687).
// Markdown: the preview content is wrapped in the chat link handlers, so a
// same-Host App page changes in place, a website, another Host and an external
// URL open a new tab, and a modifier click opens a new tab. HTML: the Host
// bridge posts a clicked link, and the page opens it only for its own preview
// frame, a real user click and an http(s) address.

const ORIGIN = 'https://p688.test';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${ORIGIN}/app/sessions/a/file-preview` });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: dom.window.navigator.userAgent } });
(dom.window as unknown as { fetch: unknown }).fetch = () => Promise.reject(new Error('no network in this test'));
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
}
globals.location = dom.window.location;
const opened: string[] = [];
(dom.window as unknown as { open: unknown }).open = (url: string) => {
  opened.push(String(url));
  return null;
};

const React = (await import('react')).default;
const TestRenderer = (await import('react-test-renderer')).default;
const { MemoryRouter, useLocation } = await import('react-router-dom');
const { renderToStaticMarkup } = await import('react-dom/server');
const { RenderBody } = await import('../src/app/components/message/RenderBody');
const { getReactCustomHtmlParser } = await import('../src/app/plugins/react-custom-html-parser');
const { useOysterunInlineLinkHandlers } = await import('../src/oysterun/useOysterunInlineLinkHandlers');
const { readOysterunPreviewFrameLink, withOysterunPreviewLinkBridge, OYSTERUN_PREVIEW_LINK_MESSAGE } = await import(
  '../src/oysterun/preview/previewFrameLinks'
);

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const MD = [
  `[scheduler](${ORIGIN}/app/scheduler)`,
  '',
  '[mail](/app/mail)',
  '',
  `[other session](${ORIGIN}/app/sessions/b/chat)`,
  '',
  `[explorer](${ORIGIN}/app/sessions/b/explorer?path=docs)`,
  '',
  `[site](${ORIGIN}/sites/agents/page.html#sec2)`,
  '',
  '[relsite](/sites/agents/)',
  '',
  '[external](https://example.com/x)',
  '',
  '[other host](https://other.example/app/scheduler)',
].join('\n');

// As PreviewSurfaceRoute's Session renderer draws the Markdown body.
const mx = { getRoom: () => undefined, getUserId: () => '@owner:p688.test' } as never;
const linkifyOpts = { ignoreTags: ['a'] };
const markup = renderToStaticMarkup(
  <RenderBody
    body={MD}
    customBody={undefined}
    htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:p688.test', { linkifyOpts })}
    linkifyOpts={linkifyOpts}
  />
);
const container = document.createElement('div');
container.innerHTML = markup;
document.body.appendChild(container);
const anchor = (text: string) => {
  const found = Array.from(container.querySelectorAll('a')).find((a) => a.textContent === text);
  assert.ok(found, `link ${text} is drawn: ${markup}`);
  return found;
};

let handlers: ReturnType<typeof useOysterunInlineLinkHandlers> | undefined;
let currentPath = '';
function Probe() {
  handlers = useOysterunInlineLinkHandlers();
  const location = useLocation();
  currentPath = `${location.pathname}${location.search}${location.hash}`;
  return null;
}
const START = '/app/sessions/a/file-preview?path=links.md';
const tree = TestRenderer.create(
  <MemoryRouter initialEntries={[START]}>
    <Probe />
  </MemoryRouter>
);

const click = async (text: string, init: { metaKey?: boolean; button?: number } = {}) => {
  opened.length = 0;
  const target = anchor(text);
  let prevented = false;
  await TestRenderer.act(async () => {
    handlers!.onClick({
      target,
      currentTarget: container,
      button: init.button ?? 0,
      metaKey: !!init.metaKey,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {},
    } as never);
  });
  const result = { path: currentPath, opened: [...opened], prevented, target: target.getAttribute('target') };
  if (currentPath !== START) {
    await TestRenderer.act(async () => {
      tree.update(
        <MemoryRouter initialEntries={[START]} key={Math.random()}>
          <Probe />
        </MemoryRouter>
      );
    });
  }
  return result;
};

await check('Markdown preview: same-Host App pages change in place', async () => {
  for (const [text, path] of [
    ['scheduler', '/app/scheduler'],
    ['mail', '/app/mail'],
    ['other session', '/app/sessions/b/chat'],
    ['explorer', '/app/sessions/b/explorer?path=docs'],
  ]) {
    const r = await click(text);
    assert.equal(r.path, path, text);
    assert.deepEqual(r.opened, [], text);
  }
});

await check('Markdown preview: a website opens in a new tab with path, query and #hash (P687)', async () => {
  const r = await click('site');
  assert.equal(r.path, START);
  assert.deepEqual(r.opened, [`${ORIGIN}/sites/agents/page.html#sec2`]);
  const rel = await click('relsite');
  assert.equal(rel.path, START);
  assert.deepEqual(rel.opened, [`${ORIGIN}/sites/agents/`]);
});

await check('Markdown preview: Cmd and middle click open App pages in a new tab', async () => {
  const meta = await click('scheduler', { metaKey: true });
  assert.equal(meta.path, START);
  assert.deepEqual(meta.opened, [`${ORIGIN}/app/scheduler`]);
  const middle = await click('other session', { button: 1 });
  assert.equal(middle.path, START);
  assert.deepEqual(middle.opened, [`${ORIGIN}/app/sessions/b/chat`]);
});

await check('Markdown preview: external and other-Host links keep the new-tab default', async () => {
  for (const text of ['external', 'other host']) {
    const r = await click(text);
    assert.equal(r.path, START, text);
    assert.equal(r.prevented, false, text);
    assert.equal(r.target, '_blank', text);
  }
});

await check('the Session and standalone Markdown renderers are wrapped in the chat link handlers', () => {
  const route = readFileSync(resolve(import.meta.dirname, '../src/oysterun/surfaces/preview/PreviewSurfaceRoute.tsx'), 'utf8');
  assert.match(route, /function PreviewMarkdownLinks[^]*useOysterunInlineLinkHandlers\(\)[^]*onClick=\{onClick\}/);
  const renderer = route.slice(route.indexOf('const createPreviewRenderer'), route.indexOf('function SessionPreviewSurfaceRoute'));
  assert.match(renderer, /<PreviewMarkdownLinks>\s*<RenderBody[^]*<\/PreviewMarkdownLinks>/);
});

await check('HTML preview: the frame address asks the Host for the link bridge', () => {
  assert.equal(withOysterunPreviewLinkBridge('/dev/fs/k/a.html'), '/dev/fs/k/a.html?oysterun_preview=links');
  assert.equal(withOysterunPreviewLinkBridge('/dev/fs/k/a.html?v=1'), '/dev/fs/k/a.html?v=1&oysterun_preview=links');
  const surface = readFileSync(resolve(import.meta.dirname, '../src/oysterun/preview/PreviewSurface.tsx'), 'utf8');
  // The shared surface asks for the bridge only when its route opens the links; the sandbox is unchanged.
  assert.match(
    surface,
    /ref=\{htmlFrameRef\}\s*sandbox="allow-scripts allow-forms allow-modals allow-popups"\s*src=\{onFrameLink \? withOysterunPreviewLinkBridge\(file\.assetUrl\) : file\.assetUrl\}/
  );
  assert.match(surface, /useOysterunPreviewFrameLinks\(htmlFrameRef, onFrameLink\)/);
  const route = readFileSync(resolve(import.meta.dirname, '../src/oysterun/surfaces/preview/PreviewSurfaceRoute.tsx'), 'utf8');
  assert.equal(route.match(/onFrameLink=\{openPreviewFrameLink\}/g)?.length, 2, 'Session and standalone preview');
  assert.match(route, /openOysterunSameHostLink\(link\.href, !isOysterunNativeApp\(\) && link\.newTab\)/);
});

await check('HTML preview: only a user click from this preview frame with an http(s) address is opened', () => {
  const frame = {} as Window;
  const other = {} as Window;
  const msg = (data: unknown, source: unknown = frame) => ({ data, source }) as never;
  const link = { type: OYSTERUN_PREVIEW_LINK_MESSAGE, href: `${ORIGIN}/app/scheduler`, newTab: false };
  assert.deepEqual(readOysterunPreviewFrameLink(msg(link), frame, true), { href: `${ORIGIN}/app/scheduler`, newTab: false });
  assert.deepEqual(readOysterunPreviewFrameLink(msg({ ...link, newTab: true }), frame, true), {
    href: `${ORIGIN}/app/scheduler`,
    newTab: true,
  });
  assert.equal(readOysterunPreviewFrameLink(msg(link, other), frame, true), undefined, 'another window');
  assert.equal(readOysterunPreviewFrameLink(msg(link), null, true), undefined, 'no preview frame');
  assert.equal(readOysterunPreviewFrameLink(msg(link), frame, false), undefined, 'no user activation');
  assert.equal(readOysterunPreviewFrameLink(msg({ ...link, type: 'x' }), frame, true), undefined, 'other message');
  assert.equal(readOysterunPreviewFrameLink(msg({ ...link, href: 'javascript:alert(1)' }), frame, true), undefined);
  assert.equal(readOysterunPreviewFrameLink(msg({ ...link, href: 'mailto:a@b.c' }), frame, true), undefined);
  assert.equal(readOysterunPreviewFrameLink(msg({ ...link, href: 'not a url' }), frame, true), undefined);
  assert.equal(readOysterunPreviewFrameLink(msg(null), frame, true), undefined);
});

tree.unmount();
console.log(`# pass ${passed}`);
