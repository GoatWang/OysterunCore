import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `p504-page-scroll-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunTimelineKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const dom = new JSDOM(`<!doctype html><div id="viewport">
  <article id="above" data-oysterun-message-focusable="true"></article>
  <article id="top" data-oysterun-message-focusable="true"></article>
  <article id="middle" data-oysterun-message-focusable="true"></article>
  <article id="bottom" data-oysterun-message-focusable="true"></article>
  <article id="below" data-oysterun-message-focusable="true"></article>
</div>`);
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;

const {
  getOysterunPageScrollFocusMessage,
  getOysterunTimelinePageScrollTop,
  isOysterunMessageMenuOpen,
  shouldHandleOysterunTimelinePageKey,
} = await import(`${pathToFileURL(compiled).href}?p504=${Date.now()}`);

assert.equal(getOysterunTimelinePageScrollTop(300, 2000, 600, 'down'), 500);
assert.equal(getOysterunTimelinePageScrollTop(300, 2000, 600, 'up'), 100);
assert.equal(getOysterunTimelinePageScrollTop(0, 2000, 600, 'up'), 0, 'top stops');
assert.equal(getOysterunTimelinePageScrollTop(1400, 2000, 600, 'down'), 1400, 'bottom stops');

const viewport = document.querySelector('#viewport');
viewport.getBoundingClientRect = () => ({ top: 100, bottom: 700 });
const boxes = {
  above: { top: 20, bottom: 90 },
  top: { top: 80, bottom: 160 },
  middle: { top: 200, bottom: 300 },
  bottom: { top: 650, bottom: 740 },
  below: { top: 710, bottom: 800 },
};
const messages = Object.entries(boxes).map(([id, rect]) => {
  const message = document.querySelector(`#${id}`);
  message.getBoundingClientRect = () => rect;
  return message;
});
assert.equal(
  getOysterunPageScrollFocusMessage(messages, viewport, 'down').id,
  'middle',
  'down chooses the first fully visible message',
);
assert.equal(
  getOysterunPageScrollFocusMessage(messages, viewport, 'up').id,
  'middle',
  'up chooses the last fully visible message',
);
document.querySelector('#middle').getBoundingClientRect = () => ({ top: 50, bottom: 750 });
assert.equal(
  getOysterunPageScrollFocusMessage([document.querySelector('#middle')], viewport, 'down').id,
  'middle',
  'an oversized partly visible message remains the focus target',
);

const key = (overrides = {}) => ({
  altKey: false,
  ctrlKey: false,
  isComposing: false,
  key: 'j',
  metaKey: false,
  shiftKey: false,
  ...overrides,
});
assert.equal(shouldHandleOysterunTimelinePageKey(key()), true);
assert.equal(shouldHandleOysterunTimelinePageKey(key({ key: 'k' })), true);
for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
  assert.equal(shouldHandleOysterunTimelinePageKey(key({ [modifier]: true })), false, modifier);
}
assert.equal(shouldHandleOysterunTimelinePageKey(key({ isComposing: true })), false, 'IME composition');
assert.equal(shouldHandleOysterunTimelinePageKey(key({ key: 'd' })), false, 'd is not added');
assert.equal(shouldHandleOysterunTimelinePageKey(key({ key: 'u' })), false, 'u is not added');

assert.equal(isOysterunMessageMenuOpen(), false, 'no menu is initially open');
const realMenu = document.createElement('div');
realMenu.setAttribute('data-oysterun-message-menu-open', 'true');
document.body.append(realMenu);
assert.equal(isOysterunMessageMenuOpen(), true, 'the real message-menu marker blocks page keys');
realMenu.remove();

const timeline = readFileSync(path.join(webChat, 'src/app/features/room/RoomTimeline.tsx'), 'utf8');
const shortcuts = readFileSync(path.join(webChat, 'src/oysterun/OysterunShortcutController.tsx'), 'utf8');
assert.match(timeline, /isOysterunMessageFocusTarget\(focused\)/, 'only a focused message enters the handler');
assert.match(timeline, /isOysterunMessageMenuOpen\(\)[\s\S]*oysterun-shortcut-palette/, 'the actual open message menu and Cmd+P block j\/k');
assert.match(
  readFileSync(path.join(webChat, 'src/app/features/room/message/Message.tsx'), 'utf8'),
  /data-oysterun-message-menu-open="true"/,
  'the rendered message-menu component owns the open marker',
);
assert.match(timeline, /scrollTo\(\{ top: nextScrollTop, behavior: 'instant' \}\)/);
assert.match(timeline, /requestAnimationFrame[\s\S]*getOysterunPageScrollFocusMessage/);
assert.match(timeline, /reachedOlderEdge[\s\S]*handlePaginatorEnd\(true\)/, 'k loads older history');
assert.match(timeline, /focusOysterunMessage\([\s\S]*false/, 'focus does not add a second scroll');
assert.match(shortcuts, /detail: 'Then j\/k scroll 1\/3 page'/);
assert.match(shortcuts, /shortcut: `\$\{primaryLabel\}1 · j\/k`/);

console.log('P504 timeline page-scroll cases passed.');
