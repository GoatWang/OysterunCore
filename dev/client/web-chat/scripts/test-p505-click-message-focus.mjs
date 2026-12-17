import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { webkit } from 'playwright';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `p505-click-message-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunTimelineKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const dom = new JSDOM(`<!doctype html>
  <article id="message" data-oysterun-message-focusable="true" data-message-item="1">
    <span id="text">text</span>
    <a id="link" href="#target">link</a>
    <button id="button">button</button>
    <img id="image" alt="image">
    <pre id="code"><code>code</code></pre>
  </article>
  <article id="next-message" data-oysterun-message-focusable="true" data-message-item="2">next</article>
  <textarea id="composer"></textarea>`);
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.Node = dom.window.Node;

const { getOysterunFocusableMessages, getOysterunPointerFocusMessage } = await import(
  `${pathToFileURL(compiled).href}?p505=${Date.now()}`
);
const message = document.querySelector('#message');
for (const id of ['text', 'link', 'button', 'image', 'code']) {
  assert.equal(
    getOysterunPointerFocusMessage(document.querySelector(`#${id}`), 'mouse', 'Caret'),
    message,
    `mouse click on ${id} selects the containing message`,
  );
}
assert.equal(getOysterunPointerFocusMessage(document.querySelector('#text'), 'pen', 'Caret'), message);
assert.equal(
  getOysterunPointerFocusMessage(document.querySelector('#text'), 'touch', 'Caret'),
  undefined,
  'a finger tap never shows the ring',
);
assert.equal(
  getOysterunPointerFocusMessage(document.querySelector('#text'), 'mouse', 'Range'),
  undefined,
  'dragged text selection is left intact',
);
assert.equal(
  getOysterunPointerFocusMessage(document.querySelector('#composer'), 'mouse', 'Caret'),
  undefined,
  'clicking the composer is outside the timeline message',
);
const clickedMessage = getOysterunPointerFocusMessage(document.querySelector('#text'), 'mouse', 'Caret');
const focusableMessages = getOysterunFocusableMessages();
assert.equal(
  focusableMessages[focusableMessages.indexOf(clickedMessage) + 1]?.id,
  'next-message',
  'keyboard movement continues from the clicked message',
);

let linkClicks = 0;
let buttonClicks = 0;
document.querySelector('#link').addEventListener('click', (event) => {
  event.preventDefault();
  linkClicks += 1;
});
document.querySelector('#button').addEventListener('click', () => {
  buttonClicks += 1;
});
document.querySelector('#link').click();
document.querySelector('#button').click();
assert.equal(linkClicks, 1, 'link action remains available');
assert.equal(buttonClicks, 1, 'button action remains available');

const timeline = readFileSync(
  path.join(webChat, 'src/app/features/room/RoomTimeline.tsx'),
  'utf8',
);
assert.match(
  timeline,
  /messagePointerTypeRef\.current \|\|\s*\(event instanceof PointerEvent \? event\.pointerType : ''\)/,
  'pointerdown type wins over WebKit synthetic click type',
);
assert.match(
  timeline,
  /window\.setTimeout\(\(\) => \{[\s\S]*window\.getSelection\(\)\?\.type/,
  'selection is checked after click dispatch has collapsed an existing range',
);
assert.match(timeline, /document\.addEventListener\('click', focusPointerClickedMessage, true\)/);
assert.match(
  timeline,
  /setTimeout\([\s\S]*focusOysterunMessage\(message, false\)/,
  'pointer focus preserves the timeline scroll position',
);
assert.match(
  timeline,
  /const focusMessages = \(\) => \{[\s\S]*focusOysterunMessage\(getOysterunLastVisibleMessage/,
  'keyboard focus entry keeps the default ensure-visible behavior',
);
assert.match(timeline, /'pointerdown', leaveKeyboardFocus, true/);

const browser = await webkit.launch({ headless: true });
try {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.setContent('<button id="tap">tap</button><script>window.types=[]; for (const type of ["pointerdown", "click"]) document.addEventListener(type, (event) => window.types.push([type, event.pointerType]), true);</script>');
  await page.locator('#tap').tap();
  assert.deepEqual(
    await page.evaluate(() => window.types),
    [['pointerdown', 'touch'], ['click', 'mouse']],
    'WebKit touch uses touch pointerdown followed by a synthetic mouse click',
  );
} finally {
  await browser.close();
}

console.log('P505 click-message focus cases passed.');
