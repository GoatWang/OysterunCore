import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

// ROUND_20261109 Owner final case 17 (2026-11-11): Enter or Space on a focused message toggles its menu. The second press
// closed only a short message's menu (its ⋮ is on screen and toggles); a tall message whose ⋮ is off screen opened the
// menu again through its context menu.
const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `r1109-menu-toggle-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunTimelineKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const dom = new JSDOM('<!doctype html><main></main>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
const keyboard = await import(`${pathToFileURL(compiled).href}?toggle=${Date.now()}`);
const { isOysterunMessageMenuOpenFor, requestOysterunMessageMenuClose, subscribeOysterunMessageMenuCloseRequest } =
  keyboard;
assert.equal(typeof isOysterunMessageMenuOpenFor, 'function', 'the timeline can tell whose menu is open');

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

check('the open menu is found for its own message only', () => {
  document.body.innerHTML =
    '<div data-oysterun-message-menu-open="true" data-oysterun-message-menu-event-id="$long03"></div>';
  assert.equal(isOysterunMessageMenuOpenFor('$long03'), true);
  assert.equal(isOysterunMessageMenuOpenFor('$short'), false, 'another message: Enter opens its own menu as before');
  assert.equal(isOysterunMessageMenuOpenFor(undefined), false);
  document.body.innerHTML = '';
  assert.equal(isOysterunMessageMenuOpenFor('$long03'), false, 'no menu open: Enter opens');
});

check('a close request closes only that message menu, and stops after unsubscribe', () => {
  const closed = [];
  const stopLong = subscribeOysterunMessageMenuCloseRequest('$long03', () => closed.push('long03'));
  const stopShort = subscribeOysterunMessageMenuCloseRequest('$short', () => closed.push('short'));
  requestOysterunMessageMenuClose('$long03');
  assert.deepEqual(closed, ['long03']);
  stopLong();
  requestOysterunMessageMenuClose('$long03');
  assert.deepEqual(closed, ['long03']);
  stopShort();
});

const timeline = readFileSync(path.join(webChat, 'src/app/features/room/RoomTimeline.tsx'), 'utf8');
check('wiring: Enter/Space on the focused message closes its own open menu before any open', () => {
  const branch = timeline.slice(timeline.indexOf("(event.key === 'Enter' || event.key === ' ')"));
  const close = branch.indexOf('requestOysterunMessageMenuClose(eventId)');
  const open = branch.indexOf('openOysterunFocusedMessageMenu(focused, scrollRef.current)');
  assert.ok(close > 0 && open > close, 'close is checked before the open');
  assert.match(branch.slice(0, close), /isOysterunMessageMenuOpenFor\(eventId\)/);
  assert.match(branch.slice(0, close), /keyboardMenuReturnFocusRef\.current = focused/, 'focus returns to the message');
});

const message = readFileSync(path.join(webChat, 'src/app/features/room/message/Message.tsx'), 'utf8');
check('wiring: both message menus carry their event id and close on request while open', () => {
  assert.equal((message.match(/data-oysterun-message-menu-event-id=\{mEvent\.getId\(\)\}/g) || []).length, 2);
  assert.equal(
    (message.match(/menuAnchor \? subscribeOysterunMessageMenuCloseRequest\(mEvent\.getId\(\), closeMenu\)/g) || [])
      .length,
    2,
  );
});

console.log(`${cases}/${cases} message menu toggle checks passed`);
