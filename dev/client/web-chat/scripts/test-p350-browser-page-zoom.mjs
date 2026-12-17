// P350: the in-app browser (an iframe of the App document) gets pinch zoom by lifting the App viewport's
// maximum-scale while the Browser surface is open; leaving restores the App's exact value. No other screen changes.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';

const root = new URL('..', import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), 'utf8');
const moduleSource = read('src/oysterun/OysterunBrowserPageZoom.ts');
const exportsObject = {};
vm.runInNewContext(
  ts.transpileModule(moduleSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText,
  { exports: exportsObject, document: undefined }
);
const { allowOysterunBrowserPageZoom, zoomableOysterunViewportContent } = exportsObject;
let cases = 0;
const check = (name, fn) => {
  fn();
  cases += 1;
  console.log('PASS ' + name);
};

const indexHtml = read('index.html');
const appViewport = /<meta\s+name="viewport"\s+content="([^"]+)"/.exec(indexHtml.replace(/\n\s*/g, ' '))?.[1];

check('the App viewport (index.html) still forbids zoom for every screen', () => {
  assert.equal(appViewport, 'width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content');
});

check('the Browser surface viewport drops only the zoom limit', () => {
  assert.equal(
    zoomableOysterunViewportContent(appViewport),
    'width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content'
  );
  assert.equal(
    zoomableOysterunViewportContent('width=device-width,user-scalable=no, maximum-scale=1'),
    'width=device-width'
  );
});

check('allow lifts the limit on the real viewport meta and the restore puts back the exact value', () => {
  const dom = new JSDOM(indexHtml);
  const meta = () => dom.window.document.querySelector('meta[name="viewport"]').getAttribute('content');
  const restore = allowOysterunBrowserPageZoom(dom.window.document);
  assert.equal(meta(), 'width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content');
  restore();
  assert.equal(meta(), appViewport);
  // StrictMode remount (allow, restore, allow, restore) ends on the App value.
  const first = allowOysterunBrowserPageZoom(dom.window.document);
  first();
  const second = allowOysterunBrowserPageZoom(dom.window.document);
  second();
  assert.equal(meta(), appViewport);
});

check('a document without the viewport meta fails loudly', () => {
  const dom = new JSDOM('<!doctype html><head></head>');
  assert.throws(() => allowOysterunBrowserPageZoom(dom.window.document), /viewport meta is missing/);
});

check('only the Browser surface lifts the limit, from a mount effect with the restore as cleanup', () => {
  const browser = read('src/oysterun/surfaces/standalone/BrowserSurface.tsx');
  assert.match(browser, /useEffect\(\(\) => allowOysterunBrowserPageZoom\(\), \[\]\);/);
  // P597 (Owner 2026-11-17): Preview zooms only its content, so the Preview page keeps the App's fixed viewport again
  // (P587 had lifted it there).
  const preview = read('src/oysterun/surfaces/preview/PreviewSurfaceRoute.tsx');
  assert.doesNotMatch(preview, /allowOysterunBrowserPageZoom|usePreviewPageZoom/);
  const users = [];
  const walk = (dir) => {
    for (const name of readdirSync(join(root, dir))) {
      const path = join(dir, name);
      if (statSync(join(root, path)).isDirectory()) walk(path);
      else if (/\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.|component\.test/.test(name)) {
        const text = read(path);
        if (/allowOysterunBrowserPageZoom\(|meta\[name="viewport"\]|name=viewport/.test(text)) users.push(path);
      }
    }
  };
  walk('src');
  assert.deepEqual(users.sort(), [
    'src/oysterun/OysterunBrowserPageZoom.ts',
    'src/oysterun/surfaces/standalone/BrowserSurface.tsx',
  ]);
});

console.log(`P350 in-app browser page zoom ${cases}/${cases} PASS`);
