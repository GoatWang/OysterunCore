// P618 (Owner 2026-11-20, as Termius): in the phone Terminal a long press then slide sends arrows (P415) and never also
// opens the sidebar or goes back; a still long press selects text and shows the menu, keyboard up or down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), 'utf8');

test('the Terminal claims the finger at its long press; the sidebar swipe then does nothing until the next touch', () => {
  const swipe = read('src/oysterun/useOysterunCapacitorSwipeBack.ts');
  assert.match(swipe, /export function claimOysterunTouchGesture\(\): void \{\s*touchClaimed = true;\s*\}/);
  assert.match(swipe, /const handlePointerDown = \(evt: PointerEvent\) => \{\s*touchClaimed = false;/, 'cleared at the next touch');
  assert.match(swipe, /if \(touchClaimed \|\| shouldSuppressForSelection\(\)\) \{\s*resetSwipe\(\);\s*return;/, 'no open, close or back');
  const terminal = read('src/oysterun/surfaces/terminal/TerminalSurface.tsx');
  assert.match(terminal, /if \(event\.type === 'long-press'\) \{\s*longPressed = true;[\s\S]{0,200}claimOysterunTouchGesture\(\);/);
  assert.match(terminal, /onHandle = Boolean\(input && (?:point && )?onInputSelectionHandle\(input, point\.clientX, point\.clientY\)\);[\s\S]{0,160}claimOysterunTouchGesture\(\);/, 'a touch while a selection is open never opens the sidebar');
});

test('the edit menu is asked through the device layer, only in the iOS App', () => {
  const device = read('src/oysterun/device/OysterunDevice.ts');
  assert.match(device, /const EditMenu = registerPlugin<EditMenuPlugin>\('OysterunEditMenu'\);/);
  assert.match(device, /export async function presentOysterunEditMenu\(point: \{ x: number; y: number; caret\?: boolean \}\): Promise<void> \{\s*if \(!isOysterunIOSApp\(\)\) return;/);
});

test('native: WebKit content view edit menu at the page point, no deprecated UIMenuController, single presentation (P779)', () => {
  const swift = read('ios/App/App/MainViewController.swift');
  assert.match(swift, /bridge\?\.registerPluginInstance\(OysterunEditMenuPlugin\(\)\)/);
  assert.match(swift, /public let jsName = "OysterunEditMenu"/);
  assert.match(swift, /guard #available\(iOS 16\.0, \*\) else \{/);
  assert.match(swift, /content\.addInteraction\(menu\)/);
  assert.match(swift, /menu\.presentEditMenu\(with: UIEditMenuConfiguration\(identifier: nil, sourcePoint: point\)\)/);
  assert.match(swift, /let selected = \(content as\? UITextInput\)\?\.selectedTextRange\.map \{ caret \|\| !\$0\.isEmpty \} \?\? false\s*guard selected else \{/);
  // P779: 0.35 s retry removed so each gesture presents the menu strictly once.
  assert.doesNotMatch(swift, /menuSettleDelay/);
  assert.doesNotMatch(swift, /UIMenuController/);
});

test('P779: presentWhenSelected calls presentEditMenu exactly once for both blank and word holds', () => {
  const swift = read('ios/App/App/MainViewController.swift');
  const method = swift.slice(swift.indexOf('private func presentWhenSelected'), swift.indexOf('static func removingCut'));
  assert.equal(method.match(/menu\.presentEditMenu\(/g)?.length, 1);
  assert.doesNotMatch(method, /menuSettleDelay/);
});

test('correction 1: the hold is timed from the touch itself, so a touch the busy page gets late is still a hold', () => {
  const terminal = read('src/oysterun/surfaces/terminal/TerminalSurface.tsx');
  assert.match(terminal, /holdStartedAt = event\.timeStamp;\s*holdTimer = window\.setTimeout\(\(\) => gesture\.holdElapsed\(\), Math\.max\(0, LONG_PRESS_MS - \(performance\.now\(\) - event\.timeStamp\)\)\);/);
  assert.match(terminal, /window\.clearTimeout\(holdTimer\);\s*\/\/[^\n]*\n\s*if \(gesture\.state === 'pending' && event\.timeStamp - holdStartedAt >= LONG_PRESS_MS\) gesture\.holdElapsed\(\);\s*const point = event\.changedTouches\[0\];/);
});

test('P756: a still hold on blank space (keyboard up) puts the caret there and the App shows the menu with Paste', () => {
  const terminal = read('src/oysterun/surfaces/terminal/TerminalSurface.tsx');
  assert.match(terminal, /if \(end <= start\) start = end = caretCol;/);
  assert.match(terminal, /presentOysterunEditMenu\(\{ x: anchor\.x, y: anchor\.y, caret: anchor\.start === anchor\.end \}\)/);
  const swift = read('ios/App/App/MainViewController.swift');
  assert.match(swift, /caret = call\.getBool\("caret"\) \?\? false/);
});

test('P779: iOS App typing touches on both blank cells and words belong to Terminal, leaving only selection handles to WebKit', () => {
  const terminal = read('src/oysterun/surfaces/terminal/TerminalSurface.tsx');
  assert.match(terminal, /isOysterunIOSApp\(\) && input && event\.cancelable && !\(startedWithSelection && onHandle\)/);
  assert.match(terminal, /if \(anchor\) tapOffset = anchor\.start === anchor\.end \? anchor\.start : anchor\.caret;\s*event\.preventDefault\(\);/);
  assert.match(terminal, /if \(mode === 'pending' && tapOffset !== null\) \{\s*typingInput\(\)\?\.setSelectionRange\(tapOffset, tapOffset\)/);
});

test('P756 / P779: active selection handles exit early without starting holdTimer, while non-handle touches start a new hold', () => {
  const source = read('src/oysterun/surfaces/terminal/TerminalSurface.tsx');
  const start = source.slice(source.indexOf('if (startedWithSelection)'), source.indexOf('const onMove', source.indexOf('if (startedWithSelection)')));
  assert.match(start, /onInputSelectionHandle[\s\S]*?claimOysterunTouchGesture\(\);[\s\S]*?if \(!isOysterunIOSApp\(\) \|\| onHandle\) return;\s*}/);
  assert.match(start, /!startedWithSelection && onSelectionHandle[\s\S]*?gesture\.begin/);
  assert.match(source, /gesture\.move\(point\.clientX, point\.clientY\);\s*if \(startedWithSelection.*'scroll'/);
});
