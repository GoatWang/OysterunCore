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
  `r1028-p399-recheck-keyboard-${process.pid}.mjs`
);

await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunShortcutKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});

const { createOysterunPostCompositionEnterGuard, focusOysterunComposerElement } = await import(
  `${pathToFileURL(compiled).href}?r1028=${Date.now()}`
);

const guard = createOysterunPostCompositionEnterGuard();
guard.reset();
guard.markComposingKeyDown({ key: 'Enter' });
guard.record(2000);
assert.equal(
  guard.consume({ key: 'Enter', timeStamp: 2001 }),
  true,
  'Safari must consume the post-composition keydown even when the physical Enter was first seen while composing'
);
assert.equal(
  guard.consume({ key: 'Enter', timeStamp: 2002 }),
  false,
  'only the candidate-confirming Enter is consumed'
);

let focusCalls = 0;
let rangeSelected = false;
let rangeCollapsed = false;
let removedRanges = 0;
let addedRanges = 0;
const selection = {
  anchorNode: null,
  removeAllRanges: () => {
    removedRanges += 1;
  },
  addRange: () => {
    addedRanges += 1;
  },
};
const range = {
  selectNodeContents: () => {
    rangeSelected = true;
  },
  collapse: (toStart) => {
    rangeCollapsed = toStart === false;
  },
};
const ownerDocument = {
  activeElement: null,
  createRange: () => range,
  getSelection: () => selection,
};
const composer = {
  contains: () => false,
  focus: () => {
    focusCalls += 1;
    ownerDocument.activeElement = composer;
  },
  ownerDocument,
};

assert.equal(focusOysterunComposerElement(composer), true);
assert.equal(focusCalls, 1);
assert.equal(rangeSelected, true);
assert.equal(rangeCollapsed, true);
assert.equal(removedRanges, 1);
assert.equal(addedRanges, 1);

const controller = read('src/oysterun/OysterunShortcutController.tsx');
assert.match(controller, /focusOysterunComposerElement\(composer\)/);

const switcherStyles = read('src/oysterun/OysterunSessionSwitcher.css.ts');
assert.match(
  switcherStyles,
  /export const RowMain = style\([\s\S]*?'&\[data-oysterun-sidebar-keyboard-focus="true"\]'/,
  'Session rows reached by a key have a visible Safari focus style (P489: from the keyboard marker)'
);

console.log('ROUND_20261028 P399 recheck regressions passed');
