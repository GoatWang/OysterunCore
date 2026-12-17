#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const read = (relative) => readFileSync(path.join(webChat, relative), 'utf8');
const compiled = path.join(
  process.env.TMPDIR || '/tmp',
  `r1028-safari-ime-real-${process.pid}.mjs`
);

await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunShortcutKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const { createOysterunPostCompositionEnterGuard, isOysterunComposerFocusShortcut } = await import(
  `${pathToFileURL(compiled).href}?r1028=${Date.now()}`
);

// Real Safari 26.1 + Apple's installed Traditional Chinese Zhuyin, captured through a
// CGEvent HID key press in the task-owned fixture on 2026-11-01. The produced character
// changes, while the physical Backquote code remains stable.
const zhuyinCtrlBackquote = {
  altKey: false,
  code: 'Backquote',
  ctrlKey: true,
  key: '·',
  keyCode: 192,
  metaKey: false,
  shiftKey: false,
};
assert.equal(isOysterunComposerFocusShortcut(zhuyinCtrlBackquote), true);
assert.equal(isOysterunComposerFocusShortcut({ ...zhuyinCtrlBackquote, ctrlKey: false }), false);
assert.equal(isOysterunComposerFocusShortcut({ ...zhuyinCtrlBackquote, code: 'KeyA' }), false);

// Real Safari/Zhuyin dispatch order. The confirming keydown is delivered after compositionend,
// but WebKit preserves an earlier native timestamp and reports keyCode 229 with isComposing=false.
const guard = createOysterunPostCompositionEnterGuard();
guard.record(36748);
assert.equal(
  guard.consume({ key: 'Enter', keyCode: 229, timeStamp: 36716 }),
  true,
  'the IME-owned Enter is consumed even though its timestamp precedes compositionend'
);
assert.equal(
  guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 36802 }),
  false,
  'the following ordinary Enter remains available to send'
);

const controller = read('src/oysterun/OysterunShortcutController.tsx');
assert.match(controller, /isOysterunComposerFocusShortcut\(event\)/);
assert.doesNotMatch(controller, /event\.key === '`'/);

const roomInput = read('src/app/features/room/RoomInput.tsx');
const consumeIndex = roomInput.indexOf('routeCPostCompositionEnterGuardRef.current.consume(evt)');
const composingIndex = roomInput.indexOf('routeCCompositionActiveRef.current || isComposing(evt)');
assert.notEqual(consumeIndex, -1);
assert.notEqual(composingIndex, -1);
assert.ok(
  consumeIndex < composingIndex,
  'the real post-composition keydown is consumed before generic composition checks can return'
);
assert.doesNotMatch(roomInput, /<form|onSubmit=/, 'RoomInput has no separate form-submit route');

console.log('ROUND_20261028 real Safari Zhuyin regressions passed');
