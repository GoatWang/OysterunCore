import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

// P510 (Owner 2026-11-12): the composer focus is beta.38's again. The page is never moved by us on focus (no page shift,
// no height cap, no inner scroll; iOS alone moves it, as for a tap). On a phone the keyboard focus (Ctrl+`, Cmd+P) puts
// the caret at the end of a composer that holds text; an empty composer (placeholder) keeps its caret.
const webChat = path.resolve(import.meta.dirname, '..');
const read = (relative) => readFileSync(path.join(webChat, relative), 'utf8');
const compiled = path.join(process.env.TMPDIR || '/tmp', `p510-composer-focus-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunShortcutKeyboard.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});
const { focusOysterunComposerElement } = await import(`${pathToFileURL(compiled).href}?focus=${Date.now()}`);

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

function setup({ coarse, text }) {
  const dom = new JSDOM('<!doctype html><body><div id="c" contenteditable="true"></div></body>');
  const { document } = dom.window;
  dom.window.matchMedia = () => ({ matches: coarse });
  const composer = document.getElementById('c');
  if (text) composer.innerHTML = `<p><span>${text}</span></p>`;
  else composer.innerHTML = '<p><span data-slate-placeholder="true" contenteditable="false">Send a message...</span><span>﻿</span></p>';
  const calls = [];
  const atFocus = [];
  const realFocus = composer.focus.bind(composer);
  composer.focus = (options) => {
    calls.push(options);
    const selection = document.getSelection();
    atFocus.push(selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null);
    realFocus(options);
  };
  const putCaret = (node, offset) => {
    const selection = document.getSelection();
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  };
  const caret = () => {
    const selection = document.getSelection();
    return { node: selection.anchorNode, offset: selection.anchorOffset };
  };
  return { dom, document, composer, calls, atFocus, putCaret, caret };
}

check('phone, composer with text: the caret is at the end before the focus (iOS then reveals it smoothly)', () => {
  // Moved after the focus, iOS reveals the caret at once (a jump, Simulator recordings 2026-11-12); placed before the
  // focus, iOS reveals it with the keyboard's own movement. The page itself is not scrolled (preventScroll).
  const t = setup({ coarse: true, text: 'line one line two' });
  const textNode = t.composer.querySelector('span').firstChild;
  t.putCaret(textNode, 2);
  assert.equal(focusOysterunComposerElement(t.composer), true);
  assert.deepEqual(t.calls, [{ preventScroll: true }]);
  const range = t.atFocus[0];
  const end = t.document.createRange();
  end.selectNodeContents(t.composer);
  end.collapse(false);
  assert.equal(range.compareBoundaryPoints(t.dom.window.Range.START_TO_START, end), 0, 'caret at the end');
});

check('phone, empty composer (placeholder): no caret-at-end handling when the caret is already inside', () => {
  const t = setup({ coarse: true });
  const zws = t.composer.querySelectorAll('span')[1].firstChild;
  t.putCaret(zws, 0);
  // (jsdom itself moves the selection to the editable's start on focus; a browser keeps it.)
  const selection = t.document.getSelection();
  let rangeChanges = 0;
  const addRange = selection.addRange.bind(selection);
  selection.addRange = (range) => {
    rangeChanges += 1;
    addRange(range);
  };
  assert.equal(focusOysterunComposerElement(t.composer), true);
  assert.deepEqual(t.calls, [{ preventScroll: true }]);
  assert.equal(rangeChanges, 0, 'the placeholder composer keeps its caret');
});

check('desktop, composer with text: unchanged (preventScroll, caret kept where it was)', () => {
  const t = setup({ coarse: false, text: 'line one line two' });
  const textNode = t.composer.querySelector('span').firstChild;
  t.putCaret(textNode, 2);
  const selection = t.document.getSelection();
  let rangeChanges = 0;
  const addRange = selection.addRange.bind(selection);
  selection.addRange = (range) => {
    rangeChanges += 1;
    addRange(range);
  };
  assert.equal(focusOysterunComposerElement(t.composer), true);
  assert.deepEqual(t.calls, [{ preventScroll: true }]);
  assert.equal(rangeChanges, 0, 'the desktop keeps the caret where it was');
});

check('wiring: no page shift, height cap or reveal is installed; Refer Message focuses as in beta.38', () => {
  assert.doesNotMatch(read('src/app/features/room/RoomInput.tsx'), /OysterunComposerKeyboardReveal|installOysterunComposerKeyboardReveal/);
  assert.equal(existsSync(path.join(webChat, 'src/oysterun/OysterunComposerKeyboardReveal.ts')), false);
  assert.doesNotMatch(read('src/app/components/editor/Editor.tsx'), /data-oysterun-editor-root/);
  assert.doesNotMatch(read('src/oysterun/OysterunReferenceComposer.tsx'), /preventScroll|focusOysterunComposerNatively/);
});

console.log(`${cases}/${cases} P510 composer focus checks passed`);
