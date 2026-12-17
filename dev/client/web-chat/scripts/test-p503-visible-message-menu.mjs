import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `p503-message-menu-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunTimelineKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const dom = new JSDOM('<!doctype html><main id="viewport"><article id="message"></article></main>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.MouseEvent = dom.window.MouseEvent;
const {
  holdOysterunTimelineScrollPosition,
  getOysterunMessageMenuAnchor,
  isOysterunMessagePartlyVisible,
  openOysterunFocusedMessageMenu,
} = await import(
  `${pathToFileURL(compiled).href}?p503=${Date.now()}`
);

const viewport = document.querySelector('#viewport');
const message = document.querySelector('#message');
viewport.getBoundingClientRect = () => ({
  top: 100,
  bottom: 700,
  left: 0,
  right: 500,
  width: 500,
  height: 600,
});
const anchorFor = (top, bottom) => {
  message.getBoundingClientRect = () => ({
    top,
    bottom,
    left: 20,
    right: 480,
    width: 460,
    height: bottom - top,
  });
  return getOysterunMessageMenuAnchor(message, viewport);
};
assert.deepEqual(anchorFor(-400, 200), { x: 250, y: 150 }, 'only the long message bottom is visible');
assert.deepEqual(anchorFor(-100, 1000), { x: 250, y: 400 }, 'only the long message middle is visible');
assert.deepEqual(anchorFor(650, 1200), { x: 250, y: 675 }, 'only the long message top is visible');
assert.deepEqual(anchorFor(200, 300), { x: 250, y: 250 }, 'short message keeps its centre anchor');
assert.equal(anchorFor(710, 800), undefined, 'an off-screen message has no keyboard anchor');
anchorFor(-400, 200);
assert.equal(isOysterunMessagePartlyVisible(message, viewport), true, 'visible bottom intersects');
anchorFor(650, 1200);
assert.equal(isOysterunMessagePartlyVisible(message, viewport), true, 'visible top intersects');
anchorFor(710, 800);
assert.equal(isOysterunMessagePartlyVisible(message, viewport), false, 'off-screen message does not intersect');

let menuPoint;
let menuCount = 0;
message.addEventListener('contextmenu', (event) => {
  menuCount += 1;
  menuPoint = { x: event.clientX, y: event.clientY };
  event.preventDefault();
});
document.elementFromPoint = () => message;
viewport.scrollTop = 321;
anchorFor(-100, 1000);
openOysterunFocusedMessageMenu(message, viewport);
assert.equal(menuCount, 1);
assert.deepEqual(menuPoint, { x: 250, y: 400 });

assert.equal(viewport.scrollTop, 321, 'opening the keyboard menu does not scroll');
const releaseScrollHold = holdOysterunTimelineScrollPosition(viewport);
viewport.scrollTop = 999;
viewport.dispatchEvent(new window.Event('scroll'));
assert.equal(viewport.scrollTop, 321, 'deferred menu focus cannot move the timeline');
releaseScrollHold();

const trigger = document.createElement('button');
trigger.setAttribute('data-oysterun-message-menu-trigger', 'true');
message.append(trigger);
let triggerClicks = 0;
trigger.addEventListener('click', () => {
  triggerClicks += 1;
});
anchorFor(200, 300);
trigger.getBoundingClientRect = () => ({ top: 220, bottom: 240, left: 440, right: 460, width: 20, height: 20 });
openOysterunFocusedMessageMenu(message, viewport);
assert.equal(triggerClicks, 1, 'a visible short-message option button keeps its existing path');
assert.equal(menuCount, 1);

anchorFor(-100, 1000);
trigger.getBoundingClientRect = () => ({ top: 900, bottom: 920, left: 440, right: 460, width: 20, height: 20 });
openOysterunFocusedMessageMenu(message, viewport);
assert.equal(triggerClicks, 1, 'an off-screen option button is not the keyboard anchor');
assert.equal(menuCount, 2);
assert.deepEqual(menuPoint, { x: 250, y: 400 });

const timeline = readFileSync(path.join(webChat, 'src/app/features/room/RoomTimeline.tsx'), 'utf8');
assert.match(timeline, /openOysterunFocusedMessageMenu\(focused, scrollRef\.current\)/);
assert.match(timeline, /keyboardMenuReturnFocusRef\.current = focused/);
assert.match(
  timeline,
  /window\.addEventListener\('keydown', preserveKeyboardMenuScroll, true\)/,
  'the scroll hold starts at window capture before the menu focus trap receives the key',
);
const scrollGuardDefinition = timeline.indexOf('const preserveKeyboardMenuScroll');
const scrollGuardListener = timeline.indexOf(
  "window.addEventListener('keydown', preserveKeyboardMenuScroll, true)",
);
assert.ok(scrollGuardDefinition >= 0 && scrollGuardListener > scrollGuardDefinition);
const scrollGuardSource = timeline.slice(
  scrollGuardDefinition,
  timeline.indexOf('const handleMessageKey', scrollGuardDefinition),
);
assert.doesNotMatch(
  scrollGuardSource,
  /keyboardMenuReturnFocusRef/,
  'arrow-key scroll hold covers pointer-, context-, and keyboard-opened message menus',
);
assert.ok(
  scrollGuardListener - scrollGuardDefinition < 20_000,
  'the scroll guard is declared in the keyboard listener effect that installs it',
);
const messageComponent = readFileSync(
  path.join(webChat, 'src/app/features/room/message/Message.tsx'),
  'utf8',
);
assert.equal(
  messageComponent.match(/preventScroll: routeCChatShell/g)?.length,
  2,
  'both real message-menu FocusTraps move focus without scrolling Route C chat',
);
assert.match(
  timeline,
  /restoreMessageFocus[\s\S]*isOysterunMessagePartlyVisible\(target, root\)[\s\S]*handleMessageMenuClosed[\s\S]*isOysterunMessagePartlyVisible\(target, root\)/,
  'Escape and component-close restore focus without scrolling a partly visible message',
);

console.log('P503 visible keyboard-menu cases passed.');
