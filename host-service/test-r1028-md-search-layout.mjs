// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// ROUND_20261028 design 2 (Owner C23 item 6): in the Session file preview, a search hit in
// rendered Markdown stays inside its sentence instead of becoming its own full-width row.
// The Session preview renders Markdown with the Chat pipeline (parseBlockMD/parseInlineMD,
// sanitize, the Chat HTML parser with preview highlights); those real modules produce the DOM.
// The preview's real style rules come from PreviewSurface.css.ts, evaluated with a recorder in
// place of @vanilla-extract/css. Chrome lays them out. Not HP evidence.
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
  rules.push({ selector, declarations });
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
import * as previewCss from './src/oysterun/preview/PreviewSurface.css';
import { __rules } from '@vanilla-extract/css';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import parse from 'html-react-parser';
import { parseBlockMD, parseInlineMD } from './src/app/plugins/markdown';
import { sanitizeCustomHtml } from './src/app/utils/sanitize';
import { LINKIFY_OPTS, getReactCustomHtmlParser } from './src/app/plugins/react-custom-html-parser';
const UNITLESS = new Set(['lineHeight', 'fontWeight', 'zIndex', 'opacity', 'flex', 'flexGrow', 'flexShrink', 'order']);
const kebab = (key) => key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
export const css = () => __rules
  .map(({ selector, declarations }) => selector + '{' + Object.entries(declarations)
    .map(([key, value]) => kebab(key) + ':' + (typeof value === 'number' && !UNITLESS.has(key) ? value + 'px' : value))
    .join(';') + '}')
  .join('\\n');
export const contentClass = previewCss.Content;
const matrixClient = { getRoom: () => undefined, getUserId: () => '@preview:test' };
export const html = (markdown, query, current) => renderToStaticMarkup(
  React.createElement(React.Fragment, null, parse(
    sanitizeCustomHtml(parseBlockMD(markdown, parseInlineMD)),
    getReactCustomHtmlParser(matrixClient, undefined, {
      linkifyOpts: LINKIFY_OPTS,
      highlightRegex: new RegExp(query, 'gi'),
      highlightCurrentMatch: current,
    })
  ))
);
`;
const bundled = await build({
  stdin: { contents: entry, resolveDir: webChatRoot, loader: 'ts' },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime', 'html-react-parser'],
  logLevel: 'error',
  plugins: [
    {
      name: 'r1028-style-recorder',
      setup(builder) {
        builder.onResolve({ filter: /^@vanilla-extract\/css$/ }, () => ({ path: 'recorder', namespace: 'r1028' }));
        builder.onLoad({ filter: /.*/, namespace: 'r1028' }, () => ({ contents: recorder, loader: 'js' }));
        builder.onResolve({ filter: /CustomHtml\.css$/ }, () => ({
          path: path.join(webChatRoot, 'src/oysterun/preview/react-custom-html-parser.test.css.ts'),
        }));
        // Plain stylesheets (code highlighting) play no part in this layout.
        builder.onResolve({ filter: /\.css$/ }, (args) =>
          /CustomHtml\.css$/.test(args.path) || existsSync(path.resolve(args.resolveDir, `${args.path}.ts`))
            ? undefined
            : { path: args.path, namespace: 'r1028-empty' }
        );
        builder.onLoad({ filter: /.*/, namespace: 'r1028-empty' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
// Written next to the web client so its dependencies resolve (generated, untracked).
const bundleFile = path.join(webChatRoot, '.r1028-md-search-layout.cjs');
(await import('node:fs')).writeFileSync(bundleFile, bundled.outputFiles[0].text);
const { css, contentClass, html } = webChatRequire(bundleFile);

const markdown = '# P434 note\n\nThis deterministic file has a [link](https://example.com/docs) and plain text.\nSecond line of the same note.\n';
const page = (body) => `<!doctype html><html><head><style>* { box-sizing: border-box; } body { margin: 0; font: 15px/1.4 system-ui; }
${css()}
</style></head><body><div class="${contentClass}" style="width:${body.width}px"><div class="markdown-doc">${body.html}</div></div></body></html>`;

const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
test.after(() => browser.close());

const measure = async (width, query, current = 0) => {
  const tab = await browser.newPage({ viewport: { width: width + 40, height: 800 } });
  await tab.setContent(page({ width, html: html(markdown, query, current) }));
  const result = await tab.evaluate(() => {
    const doc = document.querySelector('.markdown-doc');
    const hits = [...doc.querySelectorAll('[data-oysterun-preview-search-match="true"]')];
    const docWidth = doc.getBoundingClientRect().width;
    return hits.map((hit) => {
      const box = hit.getBoundingClientRect();
      // The text right before the hit, on the same line when the hit stays in its sentence.
      const before = hit.previousSibling;
      let beforeTop = null;
      if (before && before.nodeType === 3 && before.textContent.trim()) {
        const range = document.createRange();
        range.setStart(before, before.textContent.length - 1);
        range.setEnd(before, before.textContent.length);
        beforeTop = range.getBoundingClientRect().top;
      }
      return {
        text: hit.textContent,
        current: hit.getAttribute('data-oysterun-preview-search-current'),
        widthShare: box.width / docWidth,
        top: box.top,
        beforeTop,
      };
    });
  });
  await tab.close();
  return result;
};

test('the preview rules are applied (recorder sanity)', () => {
  // P651 made the File Preview rule `div.markdown-doc` so it wins over the Mail and standalone-preview
  // `.markdown-doc { display: grid }` rules around it; design 2 needs that rule's block flow.
  assert.match(css(), new RegExp(`\\.${contentClass} div\\.markdown-doc\\{display:block;`));
});

test('design 2: a rendered Markdown hit stays inside its sentence (desktop and phone width)', async () => {
  for (const width of [1100, 350]) {
    const hits = await measure(width, 'determini');
    assert.equal(hits.length, 1, `one hit at ${width}px`);
    const [hit] = hits;
    assert.equal(hit.current, 'true');
    assert.ok(hit.widthShare < 0.5, `the hit is a word, not a full-width row (${width}px: ${hit.widthShare.toFixed(2)})`);
    assert.ok(hit.beforeTop !== null && Math.abs(hit.beforeTop - hit.top) < 3,
      `the hit is on the same line as the text before it (${width}px: ${hit.beforeTop} vs ${hit.top})`);
  }
});

test('design 2: a line that follows a link keeps its own line', async () => {
  const tab = await browser.newPage({ viewport: { width: 1140, height: 800 } });
  await tab.setContent(page({ width: 1100, html: html(markdown, 'zzz-no-hit', 0) }));
  const tops = await tab.evaluate(() => {
    const doc = document.querySelector('.markdown-doc');
    const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
    const topOf = (prefix) => {
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent.trimStart().startsWith(prefix)) {
          const range = document.createRange();
          range.setStart(node, node.textContent.indexOf(prefix));
          range.setEnd(node, node.textContent.indexOf(prefix) + 1);
          return range.getBoundingClientRect().top;
        }
      }
      return null;
    };
    const link = doc.querySelector('a').getBoundingClientRect().top;
    return { link, second: topOf('Second line') };
  });
  await tab.close();
  assert.ok(tops.second !== null && tops.second > tops.link + 5, `the second line starts below the link line (${JSON.stringify(tops)})`);
});

test('design 2: many hits ("e") stay in place; only the current one is marked current', async () => {
  const hits = await measure(1100, 'e', 2);
  assert.ok(hits.length >= 8);
  assert.deepEqual(hits.map((hit) => hit.current).filter((value) => value === 'true').length, 1);
  assert.equal(hits[2].current, 'true');
  for (const hit of hits) assert.ok(hit.widthShare < 0.2, `every hit is inline (${hit.widthShare.toFixed(2)})`);
});
