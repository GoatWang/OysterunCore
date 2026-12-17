#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = process.env.P399_WALK_SOURCE_ROOT || webRoot;
const read = (relative) => readFileSync(resolve(sourceRoot, relative), 'utf8');
const controller = read('src/oysterun/OysterunShortcutController.tsx');
const roomInput = read('src/app/features/room/RoomInput.tsx');
const keyboardCompiled = resolve(
  process.env.TMPDIR || '/tmp',
  `r1028-p399-shortcut-keyboard-${process.pid}.mjs`
);

await build({
  entryPoints: [resolve(sourceRoot, 'src/oysterun/OysterunShortcutKeyboard.ts')],
  outfile: keyboardCompiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const { blurOysterunFocusedTextControlOnEscape } = await import(
  `${pathToFileURL(keyboardCompiled).href}?r1028=${Date.now()}`
);

test('Escape fallback runs in bubble phase after component handlers', () => {
  assert.match(controller, /const blurUnhandledEscape = \(event: KeyboardEvent\) =>/);
  assert.match(controller, /document\.addEventListener\('keydown', blurUnhandledEscape\);/);
  assert.doesNotMatch(
    controller,
    /document\.addEventListener\('keydown', blurUnhandledEscape, true\)/
  );
  assert.doesNotMatch(
    controller,
    /blurOysterunFocusedTextControlOnEscape\(event\)[\s\S]{0,120}event\.preventDefault\(\)/
  );
});

test('Escape fallback leaves handled or already-closed text controls alone', () => {
  let blurred = 0;
  const ownerDocument = { activeElement: null };
  const input = {
    blur: () => {
      blurred += 1;
    },
    matches: () => true,
    ownerDocument,
  };
  ownerDocument.activeElement = input;
  const event = {
    altKey: false,
    ctrlKey: false,
    defaultPrevented: true,
    key: 'Escape',
    metaKey: false,
    shiftKey: false,
    target: input,
  };
  assert.equal(blurOysterunFocusedTextControlOnEscape(event), false);
  ownerDocument.activeElement = null;
  assert.equal(
    blurOysterunFocusedTextControlOnEscape({ ...event, defaultPrevented: false }),
    false
  );
  assert.equal(blurred, 0);
});

test('Safari modifier shortcuts normalize Process and Dead keys instead of dropping keyCode 229', () => {
  assert.match(controller, /shouldIgnoreOysterunShortcutEvent\(event\)/);
  assert.match(controller, /getOysterunShortcutKey\(event\)/);
  assert.doesNotMatch(controller, /event\.isComposing \|\| event\.keyCode === 229/);
});

test('Safari consumes exactly the candidate-confirming Enter after compositionend', () => {
  assert.match(roomInput, /routeCPostCompositionEnterGuardRef\.current\.consume\(evt\)/);
  assert.match(roomInput, /routeCPostCompositionEnterGuardRef\.current\.record\(evt\.timeStamp\)/);
});
