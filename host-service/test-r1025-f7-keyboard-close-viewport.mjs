// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

// R1025-F7: after the phone keyboard closes, the page keeps its full height and is not left scrolled.
// The React Host pages and Chat Session Profile use the real
// OysterunKeyboardCloseScrollReset module (bundled for Chrome), which
//    puts the window back at the top once a text field lost focus and no other text field has it.
// Not HP evidence; WebKit's stale scroll offset itself is proven only in the Simulator HP.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const matrixEntrySource = readFileSync(path.join(webChatRoot, 'src/matrix-entry.tsx'), 'utf8');

// Bundled on first use, so a missing module fails only the web-chat tests.
let moduleScript;
async function scrollResetModule() {
  if (moduleScript) return moduleScript;
  const { build } = await import(pathToFileURL(webChatRequire.resolve('esbuild')).href);
  const bundled = await build({
    entryPoints: [path.join(webChatRoot, 'src/oysterun/OysterunKeyboardCloseScrollReset.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'F7',
    target: 'es2020',
  });
  moduleScript = bundled.outputFiles[0].text;
  return moduleScript;
}

const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
test.after(() => browser.close());

test('R1025-F7 web-chat: matrix-entry installs the keyboard-close scroll reset once', () => {
  assert.ok(
    matrixEntrySource.includes(
      "import { installOysterunKeyboardCloseScrollReset } from './oysterun/OysterunKeyboardCloseScrollReset';"
    )
  );
  assert.equal(matrixEntrySource.split('installOysterunKeyboardCloseScrollReset();').length - 1, 1);
});

async function scrollResetPage() {
  const page = await browser.newPage({ viewport: { width: 402, height: 820 } });
  await page.setContent('<!doctype html><html><body><input id="a"><textarea id="b"></textarea><div id="c" contenteditable="true">c</div><button id="btn">ok</button></body></html>');
  await page.addScriptTag({ content: await scrollResetModule() });
  await page.evaluate(() => {
    window.__scrolls = [];
    window.scrollTo = (...args) => window.__scrolls.push(args);
    F7.installOysterunKeyboardCloseScrollReset(window);
  });
  return page;
}
let F7_SETTLE_MS = 450;
const settle = (page) => page.waitForTimeout(F7_SETTLE_MS + 150);

test('R1025-F7 web-chat: the window is put back at the top after the keyboard closes', async () => {
  const page = await scrollResetPage();
  F7_SETTLE_MS = await page.evaluate(() => F7.OYSTERUN_KEYBOARD_CLOSE_SETTLE_MS);
  for (const id of ['#a', '#b', '#c']) {
    await page.evaluate(() => { window.__scrolls = []; });
    await page.focus(id);
    await page.evaluate(() => document.activeElement.blur());
    assert.deepEqual(await page.evaluate(() => window.__scrolls), [], `${id}: not before the keyboard has closed`);
    await settle(page);
    assert.deepEqual(await page.evaluate(() => window.__scrolls), [[0, 0]], `${id}: reset once after it closed`);
  }
  await page.close();
});

test('R1025-F7 web-chat: no reset while a text field keeps the keyboard, or for a button', async () => {
  const page = await scrollResetPage();
  // Focus moves from one text field to another: the keyboard stays open.
  await page.focus('#a');
  await page.focus('#b');
  await settle(page);
  assert.deepEqual(await page.evaluate(() => window.__scrolls), []);
  // A button losing focus had no keyboard.
  await page.evaluate(() => document.activeElement.blur());
  await settle(page);
  await page.evaluate(() => { window.__scrolls = []; });
  await page.focus('#btn');
  await page.evaluate(() => document.activeElement.blur());
  await settle(page);
  assert.deepEqual(await page.evaluate(() => window.__scrolls), []);
  await page.close();
});
