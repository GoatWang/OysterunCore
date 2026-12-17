// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// ROUND_20261028 (Owner, case 13 recheck): on the Session File Preview page the header, the
// connection row and the notification prompt stay at the top in order while the page scrolls; they
// never slide under one another. The real PreviewSurface renders under jsdom with a status region
// using the real row classes; Chrome lays the markup out with the real preview rules (PreviewSurface
// .css.ts through a recorder in place of @vanilla-extract/css) and the real SessionSurfaceStatus.css.
// Not HP evidence.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { build } = await import(pathToFileURL(webChatRequire.resolve('esbuild')).href);

const recorder = `
const rules = [];
let next = 0;
const record = (selector, body) => {
  const declarations = {};
  for (const [key, value] of Object.entries(body || {})) {
    if (key === 'selectors' || key === '@media' || key === '@supports' || key === 'vars') continue;
    declarations[key] = value;
  }
  rules.push({ selector, declarations, media: body && body['@media'] });
};
export const style = (body) => {
  next += 1;
  const name = 've' + next;
  record('.' + name, body);
  return name;
};
// Like vanilla-extract, a class name interpolated into a global selector means that class.
export const globalStyle = (selector, body) => record(selector.replace(/(?<![.\\w-])(ve\\d+)\\b/g, '.$1'), body);
export const keyframes = () => 've-keyframes';
export const createVar = () => '--ve-var';
export const fallbackVar = (...values) => values[values.length - 1];
export const styleVariants = (map) => Object.fromEntries(Object.keys(map).map((key) => [key, style(map[key])]));
export const __rules = rules;
`;
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { __rules } from '@vanilla-extract/css';
import { OysterunPreviewSurface } from './src/oysterun/preview/PreviewSurface';
const UNITLESS = new Set(['lineHeight', 'fontWeight', 'zIndex', 'opacity', 'flex', 'flexGrow', 'flexShrink', 'order']);
const kebab = (key) => key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
const block = (declarations) => Object.entries(declarations)
  .map(([key, value]) => kebab(key) + ':' + (typeof value === 'number' && !UNITLESS.has(key) ? value + 'px' : value))
  .join(';');
export const css = () => __rules.map(({ selector, declarations, media }) => {
  let text = selector + '{' + block(declarations) + '}';
  for (const [query, nested] of Object.entries(media || {})) text += '@media ' + query + '{' + selector + '{' + block(nested) + '}}';
  return text;
}).join('\\n');
const content = '# Header overlap note\\n\\n' + Array.from({ length: 120 }, (_, i) => 'Line ' + (i + 1) + ' of a long note.').join('\\n');
const request = {
  read: async () => ({ path: '/note.md', name: 'note.md', content, size_bytes: content.length, preview_kind: 'markdown', language: 'markdown', text_available: true }),
  readFullText: async () => content,
  save: async () => {},
  download: async () => ({ blob: new Blob(), contentType: 'text/markdown' }),
  resolveAssetUrl: () => '',
};
const statusRegion = (prompt) => React.createElement(React.Fragment, null,
  React.createElement('div', { className: 'oysterun-session-connection oysterun-session-connection-connected' },
    React.createElement('span', { className: 'oysterun-session-connection-dot' }), React.createElement('span', null, 'Connected'), React.createElement('span', null, 'Local address')),
  prompt ? React.createElement('div', { className: 'oysterun-session-notification' },
    React.createElement('div', { className: 'oysterun-session-notification-copy' }, React.createElement('strong', null, 'Enable Oysterun notifications?'), React.createElement('p', null, 'Oysterun can notify this browser.'))) : null);
export async function render(prompt) {
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);
  await act(async () => {
    root.render(React.createElement(OysterunPreviewSurface, {
      route: { path: '/note.md', mode: 'raw' },
      request,
      navigation: { replaceMode() {}, returnToSource() {}, insertPath() {} },
      clipboard: { writeText: async () => {} },
      renderer: { renderMarkdown: ({ content }) => React.createElement('div', null, content) },
      statusRegion: statusRegion(prompt),
    }));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const html = mount.innerHTML;
  act(() => root.unmount());
  mount.remove();
  return html;
}
`;
const bundled = await build({
  stdin: { contents: entry, resolveDir: webChatRoot, loader: 'ts' },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  // P588: the PDF preview library uses top-level await, which the CJS bundle cannot hold; it is not rendered here.
  external: ['react', 'react-dom', 'react-dom/*', 'react/jsx-runtime', 'pdfjs-dist', 'pdfjs-dist/*'],
  logLevel: 'error',
  plugins: [
    {
      name: 'r1028-style-recorder',
      setup(builder) {
        builder.onResolve({ filter: /^@vanilla-extract\/css$/ }, () => ({ path: 'recorder', namespace: 'r1028' }));
        builder.onLoad({ filter: /.*/, namespace: 'r1028' }, () => ({ contents: recorder, loader: 'js' }));
        builder.onResolve({ filter: /\.css$/ }, (args) =>
          existsSync(path.resolve(args.resolveDir, `${args.path}.ts`)) ? undefined : { path: args.path, namespace: 'r1028-empty' }
        );
        builder.onLoad({ filter: /.*/, namespace: 'r1028-empty' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
// Written next to the web client so its dependencies resolve (generated, untracked).
const bundleFile = path.join(webChatRoot, '.r1028-header-banner-overlap.cjs');
writeFileSync(bundleFile, bundled.outputFiles[0].text);
const { JSDOM } = webChatRequire('jsdom');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const { css, render } = webChatRequire(bundleFile);
const statusCss = readFileSync(path.join(webChatRoot, 'src/oysterun/surfaces/SessionSurfaceStatus.css'), 'utf8');

const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
test.after(() => browser.close());

async function measure({ width, prompt }) {
  const markup = await render(prompt);
  const tab = await browser.newPage({ viewport: { width, height: 420 } });
  await tab.setContent(`<!doctype html><html><head><style>* { box-sizing: border-box; } body { margin: 0; font: 14px system-ui; }
${css()}
${statusCss}
</style></head><body><div style="height:420px;display:flex">${markup}</div></body></html>`);
  const result = await tab.evaluate(() => {
    const root = document.querySelector('[data-oysterun-preview-path]');
    const header = root.querySelector('header');
    const rows = [...root.querySelectorAll('.oysterun-session-connection, .oysterun-session-notification')];
    const box = (element) => element.getBoundingClientRect();
    const before = rows.map((row) => box(row).top);
    // P587: the page itself no longer scrolls; only the file area below the top rows does (its scroll box holds the
    // content box).
    const scroller = root.querySelector('[data-oysterun-preview-zoom]').parentElement;
    root.scrollTop = 60;
    scroller.scrollTop = 60;
    const headerBox = box(header);
    const topBar = header.parentElement;
    const backdrop = getComputedStyle(topBar).backgroundColor;
    return {
      pageScrolled: root.scrollTop,
      scrolled: scroller.scrollTop,
      scrollerOverflow: getComputedStyle(scroller).overflowY,
      // The top block sits outside the scrolling file area, above it, with an opaque backdrop.
      backdropOpaque: !topBar.contains(scroller) && !scroller.contains(topBar) && /^rgb\(/.test(backdrop),
      backdrop,
      scrollerTop: Math.round(box(scroller).top),
      rows: rows.map((row, index) => {
        const rowBox = box(row);
        return { moved: Math.round(rowBox.top - before[index]), top: Math.round(rowBox.top), bottom: Math.round(rowBox.bottom), headerBottom: Math.round(headerBox.bottom), underHeader: rowBox.top < headerBox.bottom - 1 };
      }),
    };
  });
  await tab.close();
  return result;
}

for (const width of [1280, 390]) {
  for (const prompt of [true, false]) {
    test(`File Preview at ${width}px ${prompt ? 'with' : 'without'} the notification prompt: the top rows stay in order while the page scrolls`, async () => {
      const result = await measure({ width, prompt });
      assert.equal(result.pageScrolled, 0, 'the page itself does not scroll (P587)');
      assert.equal(result.scrollerOverflow, 'auto', 'the file area scrolls');
      assert.equal(result.scrolled, 60, 'the file area scrolled');
      assert.equal(result.rows.length, prompt ? 2 : 1);
      assert.ok(result.backdropOpaque, `the top block is outside the scrolled file area with an opaque backdrop (${result.backdrop})`);
      let previousBottom = result.rows[0].headerBottom;
      for (const row of result.rows) {
        assert.equal(row.moved, 0, `a top row stays in place (${JSON.stringify(result)})`);
        assert.equal(row.underHeader, false, `a top row is not under the header (${JSON.stringify(result)})`);
        assert.ok(row.top >= previousBottom - 1, `rows follow one another (${JSON.stringify(result)})`);
        previousBottom = row.top;
      }
      const lastRow = result.rows[result.rows.length - 1];
      assert.ok(result.scrollerTop >= Math.max(lastRow.bottom, lastRow.headerBottom) - 1, `the scrolled file area starts below the top rows (${JSON.stringify(result)})`);
    });
  }
}
