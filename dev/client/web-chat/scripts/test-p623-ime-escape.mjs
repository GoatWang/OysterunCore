#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const controller = readFileSync(resolve(webRoot, 'src/oysterun/OysterunShortcutController.tsx'), 'utf8');
const keyboardCompiled = resolve(process.env.TMPDIR || '/tmp', `p623-shortcut-keyboard-${process.pid}.mjs`);

await build({
  entryPoints: [resolve(webRoot, 'src/oysterun/OysterunShortcutKeyboard.ts')],
  outfile: keyboardCompiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const { isOysterunInputMethodEscape } = await import(`${pathToFileURL(keyboardCompiled).href}?p623=${Date.now()}`);

// Real macOS Traditional Chinese Zhuyin (ㄋㄧˇ, Space opens the candidate window), captured on 2026-11-22 in
// Chrome 158 and Safari through CGEvent key presses.
test('Escape with the candidate window open belongs to the input method', () => {
  const chrome = { isComposing: true, keyCode: 229, timeStamp: 10163 };
  const safari = { isComposing: true, keyCode: 229, timeStamp: 7684 };
  assert.equal(isOysterunInputMethodEscape(chrome, undefined), true);
  assert.equal(isOysterunInputMethodEscape(safari, undefined), true);
});

test('the Escape re-dispatched after compositionend belongs to the input method', () => {
  // Chrome: compositionend 11785, then keydown Escape keyCode 27 isComposing=false timeStamp 11777.
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 11777 }, 11785), true);
  // Safari: compositionend 8939, then keydown Escape keyCode 27 isComposing=false timeStamp 8934.
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 8934 }, 8939), true);
  // Safari under load (Engineer check): compositionend 28761, re-dispatched Escape timeStamp 28488 (273 ms earlier),
  // repeated with the same timeStamp; 14164 against 14252 (88 ms) in another run.
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 28488 }, 28761), true);
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 14164 }, 14252), true);
});

test('an ordinary Escape still blurs', () => {
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 5000 }, undefined), false);
  // Chrome: Enter committed the text (compositionend 11785), Escape pressed later at 14919.
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 14919 }, 11785), false);
  // Safari: the next deliberate Escape after the composition ended (1946 ms later) blurs, also when repeated.
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 30707 }, 28761), false);
  // Just outside the window after compositionend.
  assert.equal(isOysterunInputMethodEscape({ isComposing: false, keyCode: 27, timeStamp: 11885 }, 11785), false);
});

test('the document Escape fallback skips input-method Escapes and tracks compositionend', () => {
  assert.match(
    controller,
    /if \(isInsideTerminalScreen\(event\.target\)\) return;\s*if \(isOysterunInputMethodEscape\(event, compositionEndedAt\)\) return;\s*blurOysterunFocusedTextControlOnEscape\(event\);/
  );
  assert.match(controller, /document\.addEventListener\('compositionend', recordCompositionEnd, true\);/);
  assert.match(controller, /document\.removeEventListener\('compositionend', recordCompositionEnd, true\);/);
});
