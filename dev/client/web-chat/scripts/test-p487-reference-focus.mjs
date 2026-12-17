import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { settleOysterunComposerFocus } from '../src/oysterun/OysterunSidebarKeyboardFocus.ts';

const switcher = await readFile(
  new URL('../src/oysterun/OysterunSessionSwitcher.tsx', import.meta.url),
  'utf8'
);

const referenceAction = switcher.slice(
  switcher.indexOf('const inserted = dispatchSessionReference'),
  switcher.indexOf('<span className={css.ActionMenuLabel}>Reference</span>')
);

assert.match(referenceAction, /if \(!inserted\)[\s\S]*showActionNotice[\s\S]*return;/);
assert.match(referenceAction, /closeRowActions\(false\);/);
assert.match(referenceAction, /if \(!desktop\) close\(false\);/);
assert.match(
  referenceAction,
  /settleOysterunComposerFocus\(\{ focusComposer: focusOysterunComposerElement \}\);/
);
assert.ok(
  referenceAction.indexOf('if (!inserted)') < referenceAction.indexOf('if (!desktop) close(false)'),
  'failure must return before drawer collapse'
);

const composer = {};
let queries = 0;
let focused;
const frames = [];
settleOysterunComposerFocus({
  doc: {
    querySelector(selector) {
      assert.equal(selector, '[data-editable-name="RoomInput"]');
      queries += 1;
      return queries === 3 ? composer : null;
    },
  },
  focusComposer(element) {
    focused = element;
  },
  frame(callback) {
    frames.push(callback);
  },
  frames: 4,
});
assert.equal(focused, undefined);
frames.shift()();
assert.equal(focused, undefined);
frames.shift()();
assert.equal(focused, composer);

console.log('P487 successful Reference drawer/focus checks passed.');
