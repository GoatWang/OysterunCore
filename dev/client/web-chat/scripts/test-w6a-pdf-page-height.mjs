import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { chromium } from 'playwright';

// W6A (Owner walk 2026-11-17, iPhone PDF Preview): pdf.js appends a text-measuring canvas to <body> the first time it
// draws a text layer, and relies on its own pdf_viewer.css to hide it. With the built app CSS that canvas must take no
// space, so a screen-high app stays exactly screen high (no 20px document scroll that pushes the header off the phone).
const chat = path.resolve(import.meta.dirname, '..');
const assets = path.join(chat, 'dist/assets');
const builtCss = fs
  .readdirSync(assets)
  .filter((name) => name.endsWith('.css'))
  .map((name) => fs.readFileSync(path.join(assets, name), 'utf8'));
assert.ok(builtCss.length > 0, `no built CSS in ${assets}; build the web chat first`);
const executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

test('pdf.js still appends its hiddenCanvasElement canvas to <body>', () => {
  const pdfjs = fs.readFileSync(path.join(chat, 'node_modules/pdfjs-dist/build/pdf.mjs'), 'utf8');
  assert.match(pdfjs, /canvas\.className = "hiddenCanvasElement";\s*document\.body\.append\(canvas\);/);
});

test('W6A: with the built CSS the pdf.js canvas adds no height at 390 and 1280 wide', async () => {
  const browser = await chromium.launch({ executablePath });
  try {
    for (const [width, height] of [[390, 844], [1280, 800]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.setContent(`<!doctype html><html><head><style>${builtCss.join('\n')}</style></head>
        <body style="margin:0"><div style="height:100vh"></div></body></html>`);
      const measured = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.className = 'hiddenCanvasElement';
        document.body.append(canvas);
        canvas.getContext('2d', { alpha: false });
        return { scrollHeight: document.scrollingElement.scrollHeight, innerHeight, display: getComputedStyle(canvas).display };
      });
      assert.equal(measured.display, 'none', `${width}: the canvas is hidden`);
      assert.equal(measured.scrollHeight, measured.innerHeight, `${width}: the page is exactly screen high`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
