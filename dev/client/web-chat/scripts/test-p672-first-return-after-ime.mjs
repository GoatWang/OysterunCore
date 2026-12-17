#!/usr/bin/env node
// P672: the first touch Return after an input-method candidate is chosen inserts a newline; only the key that
// confirmed the composition (Safari re-dispatches it after compositionend) is consumed.
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `p672-first-return-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunShortcutKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});
const { createOysterunPostCompositionEnterGuard } = await import(pathToFileURL(compiled).href);

const guard = createOysterunPostCompositionEnterGuard();

// Real iPhone order (Simulator capture, Zhuyin ㄎㄜˇㄧ + tap on the candidate 可以): compositionend, no keydown for the
// tap; the Owner's Return came about 0.35 s later as an ordinary Enter (keyCode 13).
guard.record(12693);
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 13043 }), false, 'Return 350 ms after a candidate tap');
guard.record(12693);
assert.equal(guard.consume({ key: 'Enter', keyCode: 229, timeStamp: 13043 }), false, 'a later key is the user’s own key');
// iOS reports keydown timeStamp 0 in the Simulator; React then supplies Date.now().
guard.record(12693);
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: Date.now() }), false);

// Real Safari/Zhuyin (P399 capture): the confirming Enter arrives after compositionend with an earlier timestamp.
guard.record(36748);
assert.equal(guard.consume({ key: 'Enter', keyCode: 229, timeStamp: 36716 }), true, 'confirming Enter consumed');
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 36802 }), false, 'the next Enter works');
// Under load the re-dispatched key keeps a press time far before compositionend (P623: 273 ms).
guard.record(5000);
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 4727 }), true);
// Within the 100 ms forward margin, and just outside it.
guard.record(1000);
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 1099 }), true);
guard.record(1000);
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 1100 }), false);
// Any other key first disarms the guard.
guard.record(1000);
assert.equal(guard.consume({ key: 'a', keyCode: 65, timeStamp: 1010 }), false);
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 1020 }), false);
// A new composition clears it.
guard.record(1000);
guard.reset();
assert.equal(guard.consume({ key: 'Enter', keyCode: 13, timeStamp: 1001 }), false);

console.log('P672 first Return after an input-method candidate passed');
