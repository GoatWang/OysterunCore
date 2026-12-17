import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const webChat = path.resolve(import.meta.dirname, '..');
const read = (relative) => readFileSync(path.join(webChat, relative), 'utf8');
const compiled = path.join(process.env.TMPDIR || '/tmp', 'p462-timeline-keyboard-test.mjs');

await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunTimelineKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const dom = new JSDOM(`<!doctype html><div id="viewport">
  <article data-oysterun-message-focusable="true" data-message-item="9">nine</article>
  <article data-oysterun-message-focusable="true" data-message-item="3"><span>three</span></article>
  <article data-oysterun-message-focusable="true" data-message-item="7">seven</article>
</div>`);
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.MouseEvent = dom.window.MouseEvent;

const {
  getOysterunFocusableMessages,
  getOysterunLastVisibleMessage,
  isOysterunMessageFocusTarget,
  notifyOysterunMessageMenuClosed,
  openOysterunFocusedMessageMenu,
  OYSTERUN_MESSAGE_MENU_CLOSED_EVENT,
  shouldContinueOysterunMessageFocusFollower,
} = await import(`${pathToFileURL(compiled).href}?p462=${Date.now()}`);

const viewport = document.querySelector('#viewport');
const messages = getOysterunFocusableMessages(viewport);
assert.deepEqual(messages.map((message) => message.dataset.messageItem), ['3', '7', '9']);

viewport.getBoundingClientRect = () => ({ top: 100, bottom: 500 });
messages[0].getBoundingClientRect = () => ({ top: 20, bottom: 90, left: 0, right: 100, width: 100, height: 70 });
messages[1].getBoundingClientRect = () => ({ top: 120, bottom: 200, left: 0, right: 100, width: 100, height: 80 });
messages[2].getBoundingClientRect = () => ({ top: 400, bottom: 480, left: 0, right: 100, width: 100, height: 80 });
assert.equal(getOysterunLastVisibleMessage(messages, viewport), messages[2]);
assert.equal(isOysterunMessageFocusTarget(messages[1]), true);
assert.equal(isOysterunMessageFocusTarget(messages[1].querySelector('span')), false);
const composer = document.createElement('textarea');
document.body.append(composer);
assert.equal(
  shouldContinueOysterunMessageFocusFollower(document.body, document.body, new Set([messages[1]])),
  true,
  'virtualization may temporarily move focus to body',
);
assert.equal(
  shouldContinueOysterunMessageFocusFollower(messages[1], document.body, new Set([messages[1]])),
  true,
  'the follower may keep its own target focused',
);
assert.equal(
  shouldContinueOysterunMessageFocusFollower(composer, document.body, new Set([messages[1]])),
  false,
  'the follower stops after the user focuses the composer',
);

let contextMenus = 0;
let contextMenuPointerType;
messages[1].addEventListener('contextmenu', (event) => {
  contextMenus += 1;
  contextMenuPointerType = event.pointerType;
  event.preventDefault();
});
document.elementFromPoint = () => messages[1];
openOysterunFocusedMessageMenu(messages[1]);
assert.equal(contextMenus, 1, 'Enter helper opens the existing message context menu path');
assert.equal(contextMenuPointerType, 'mouse', 'keyboard menu fallback survives touch filtering');
const link = document.createElement('a');
link.href = 'https://example.test/';
messages[1].append(link);
document.elementFromPoint = () => link;
openOysterunFocusedMessageMenu(messages[1]);
assert.equal(contextMenus, 2, 'a centred link falls back to the message menu target');
const trigger = document.createElement('button');
trigger.setAttribute('data-oysterun-message-menu-trigger', 'true');
let triggerClicks = 0;
trigger.addEventListener('click', () => {
  triggerClicks += 1;
});
messages[1].append(trigger);
openOysterunFocusedMessageMenu(messages[1]);
assert.equal(triggerClicks, 1, 'touch layouts use the existing menu button instead of right-click');

let closedEventId;
window.addEventListener(OYSTERUN_MESSAGE_MENU_CLOSED_EVENT, (event) => {
  closedEventId = event.detail.eventId;
});
notifyOysterunMessageMenuClosed('$message');
assert.equal(closedEventId, '$message', 'all menu-close paths notify the focus return owner');

const timeline = read('src/app/features/room/RoomTimeline.tsx');
const controller = read('src/oysterun/OysterunShortcutController.tsx');
const roomView = read('src/app/features/room/RoomView.tsx');
const roomInput = read('src/app/features/room/RoomInput.tsx');
const shortcutKeyboard = read('src/oysterun/OysterunShortcutKeyboard.ts');
const hostClient = read('src/oysterun/OysterunHostClient.ts');
assert.match(controller, /id: 'jump-latest', label: 'Jump to Latest'/);
assert.match(controller, /id: 'focus-messages', label: 'Focus Messages'/);
assert.match(controller, /key === '1'.*onComposerPage/s, 'Cmd/Ctrl+1 is Chat-only');
assert.match(timeline, /event\.altKey[\s\S]*handleRouteCHostOwnerNeighborNavigation/);
assert.match(timeline, /document\.activeElement[\s\S]*isOysterunMessageFocusTarget/);
assert.match(timeline, /scrollToItem\(targetItem[\s\S]*focusPagedNeighbor/, 'ArrowDown advances the virtual window at every drawn-window boundary');
assert.match(timeline, /targetEventId = target\?\.getAttribute\('data-message-id'\)/, 'paged Arrow navigation follows the selected event ID after item numbers change');
assert.match(timeline, /getRouteCRawTimelineEventAtIndex\(timeline\.linkedTimelines, targetItem\)[\s\S]*targetEventId = candidate\.getId\(\)/, 'Arrow navigation selects its neighbor by stable event ID instead of virtualized DOM position');
assert.match(timeline, /messageFocusFollowerGenerationRef/, 'a newer keyboard target cancels an older focus follower');
assert.match(timeline, /isOysterunMessageFocusTarget\(document\.activeElement\)[\s\S]*followerOwnedElements\.add\(document\.activeElement\)/, 'a delayed follower never adopts the composer as an owned focus target');
assert.match(timeline, /targetItem <= 10[\s\S]*handlePaginatorEnd\(true\)/, 'ArrowUp preloads the next remote window before focus reaches its edge');
assert.match(timeline, /focusOysterunMessageWhenDrawn[\s\S]*OYSTERUN_MESSAGE_FOCUS_FOLLOWER_MS/, 'focus waits a bounded time for a paged target, not a frame count');
assert.doesNotMatch(timeline, /remainingFrames|framesLeft/, 'a slow page cannot use up the follower limit');
assert.match(timeline, /stableFocusedFrames >= 4/, 'focus waits for a paged target to remain stable');
assert.match(timeline, /target === lastFocusedTarget && target\.isConnected/, 'focus follows a paged target when virtualization replaces its node');
assert.match(timeline, /Math\.abs\(item - targetItem\)/, 'completed-message navigation falls back to the nearest drawn message');
assert.match(timeline, /keyboardMenuReturnFocusRef[\s\S]*event\.key !== 'Escape'/);
assert.match(timeline, /event\.key === 'Enter' \|\| event\.key === ' '/, 'Enter and Space share the existing message-menu path');
assert.match(timeline, /applePlatform[\s\S]*event\.metaKey : event\.ctrlKey/, 'message edge shortcuts use Command on Apple and Control elsewhere');
assert.match(timeline, /event\.key === 'ArrowDown'[\s\S]*handleJumpToLatest\(\)[\s\S]*range-at-end/, 'primary+Down uses the existing latest path and focuses the latest drawn message');
assert.match(timeline, /getOysterunFirstMessageEventId\(\)[\s\S]*handleOpenEvent\(targetEventId\)[\s\S]*data-message-id/, 'primary+Up loads the Host-provided first event and focuses it');
assert.match(hostClient, /after_seq: '0'[\s\S]*limit: '1'[\s\S]*\/session\/messages/, 'oldest-message navigation asks the Host for exactly its first event');
assert.doesNotMatch(roomView, /shouldFocusMessageField|isKeyHotkey\('mod\+v'|ReactEditor\.focus/, 'Chat no longer redirects typing or paste to the composer');
assert.match(
  roomInput,
  /if \(\s*autocompleteQuery &&\s*routeCComposerTakesEscape\(autocompleteQuery, routeCCommandMenuVisibleRef\.current\)\s*\) \{\s*evt\.preventDefault\(\)[\s\S]*setAutocompleteQuery\(undefined\)[\s\S]*setRouteCAtMode\('path'\)[\s\S]*return/,
  'Escape closes only a visible/dismissible autocomplete, restores path mode, and does not blur',
);
assert.match(roomInput, /if \(replyDraft\) \{\s*evt\.preventDefault\(\)/, 'first Escape closes the reply bar without blurring');
assert.match(shortcutKeyboard, /data-oysterun-message-focusable/, 'unhandled Escape blurs a focused message as well as a composer');
assert.match(timeline, /else void handleOpenEvent\(targetEventId\)/, 'pointer buttons keep their non-blocking navigation behavior');
assert.match(read('src/app/features/room/RoomTimeline.css.ts'), /data-oysterun-message-keyboard-focus="true"/, 'the focus ring follows the keyboard marker');
assert.doesNotMatch(read('src/app/features/room/RoomTimeline.css.ts'), /:focus-visible/, ':focus-visible is false after a mouse action');
assert.match(timeline, /setAttribute\(OYSTERUN_MESSAGE_KEYBOARD_FOCUS_ATTRIBUTE, 'true'\)[\s\S]*message\.focus/, 'keyboard focus sets the marker');
assert.match(timeline, /'pointerdown', leaveKeyboardFocus, true/, 'a pointer action clears the marker and ends the follower');
assert.match(read('src/app/features/room/message/Message.tsx'), /handleOpenMenu[\s\S]*if \(menuAnchor\) \{\s*closeMenu\(\)/, 'Enter and Space close an open menu through the trigger');
const message = read('src/app/features/room/message/Message.tsx');
assert.match(message, /messageLayout === MessageLayout\.Modern && pointerHover/, 'keyboard focus does not expose the sender raw ID');

console.log('P462 timeline keyboard unit cases passed.');
