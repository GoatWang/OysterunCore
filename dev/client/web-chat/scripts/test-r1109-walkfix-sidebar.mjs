// ROUND_20261109 walk fixes for the Chat sidebar (Owner 2026-11-10):
// 1. P485 D2 "A": after a switch that puts the focus in the composer (Cmd+P),
//    the sidebar ring ends; Cmd+Shift+E still lands on the current row and
//    rings it then. Cmd+P matching and order are not touched.
// 2. P488 B1/A1: on the phone overlay drawer, tapping the row of the Session
//    already open closes the sidebar like any other row, without navigating.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `r1109-walkfix-sidebar-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunSidebarKeyboardFocus.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});
const {
  OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE: MARK,
  createOysterunSidebarKeyboardFocus,
  settleOysterunPaletteSwitch,
} = await import(pathToFileURL(compiled).href);

function page() {
  const { window } = new JSDOM(`
    <aside>
      <button data-oysterun-sidebar-item="session:a">A</button>
      <button data-oysterun-sidebar-item="session:b">B</button>
      <button data-testid="row-actions">more</button>
    </aside>
    <main><div data-editable-name="RoomInput" tabindex="0">composer</div></main>`);
  const doc = window.document;
  for (const node of doc.querySelectorAll('button')) node.scrollIntoView = () => {};
  const keyboardFocus = createOysterunSidebarKeyboardFocus(doc);
  keyboardFocus.install();
  const item = (key) => doc.querySelector(`[data-oysterun-sidebar-item="${key}"]`);
  const composer = doc.querySelector('[data-editable-name="RoomInput"]');
  const marked = () => [...doc.querySelectorAll(`[${MARK}="true"]`)].map((node) => node.textContent);
  const cmdP = (key) => settleOysterunPaletteSwitch({
    doc, sidebarOpen: true, entryItem: item(key), keyboardFocus,
    focusComposer: (element) => element.focus({ preventScroll: true }),
  });
  const cmdShiftE = (key) => { keyboardFocus.fromKey(); keyboardFocus.focus(item(key)); };
  return { window, doc, item, composer, marked, cmdP, cmdShiftE, keyboardFocus };
}

test('1: after Cmd+P the caret is in the composer and the sidebar shows no ring', () => {
  const p = page();
  p.cmdP('session:b');
  assert.equal(p.doc.activeElement, p.composer);
  assert.deepEqual(p.marked(), []);
});

test('1: Cmd+Shift+E afterwards lands on that row and shows the ring then', () => {
  const p = page();
  p.cmdP('session:b');
  p.cmdShiftE('session:b');
  assert.equal(p.doc.activeElement, p.item('session:b'));
  assert.deepEqual(p.marked(), ['B']);
});

test('1: any move of the focus back to the composer ends the ring (repeated cycles)', () => {
  const p = page();
  for (let cycle = 0; cycle < 2; cycle += 1) {
    p.cmdShiftE('session:a');
    assert.deepEqual(p.marked(), ['A']);
    p.composer.focus();
    assert.deepEqual(p.marked(), [], `cycle ${cycle}`);
    p.cmdP('session:b');
    assert.deepEqual(p.marked(), []);
  }
});

test('1: keyboard moves inside the sidebar keep one ring on the focused item (P489 unchanged)', () => {
  const p = page();
  p.cmdShiftE('session:a');
  p.keyboardFocus.fromKey(p.item('session:a'));
  p.keyboardFocus.focus(p.item('session:b'));
  assert.deepEqual(p.marked(), ['B']);
  p.doc.querySelector('[data-testid="row-actions"]').focus();
  assert.deepEqual(p.marked(), [], 'a non-item control does not keep a row ring');
  p.item('session:a').dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }));
  p.item('session:a').focus();
  assert.deepEqual(p.marked(), [], 'a pointer focus never draws the ring');
});

test('2: the open Session row closes the phone overlay; desktop and other rows unchanged', () => {
  const source = readFileSync(path.join(webChat, 'src/oysterun/OysterunSessionSwitcher.tsx'), 'utf8');
  const selectRow = source.slice(source.indexOf('const selectRow = '), source.indexOf('// P485: after a Cmd+P switch the sidebar shows'));
  assert.match(selectRow,
    /if \(outcome === SESSION_CHAT_NAVIGATION_OUTCOMES\.NOOP_EQUIVALENT\) \{[\s\S]*?if \(!desktop\) close\(false\);\s*return;\s*\}/,
    'same Session: overlay closes, no onSelectSession (no navigation, no reload)');
  const noop = selectRow.slice(selectRow.indexOf('NOOP_EQUIVALENT) {'), selectRow.indexOf('return;') + 7)
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(noop, /onSelectSession|navigate|reload|scroll/);
  assert.match(selectRow, /CROSS_SESSION_TRANSITION\) return;\s*if \(!desktop\) close\(false\);[\s\S]*onSelectSession\(row\.session_id\)/,
    'another Session: unchanged');
  assert.match(
    source,
    /const desktop =\s*screenSize === ScreenSize\.Desktop \|\|\s*\(screenSize === ScreenSize\.Tablet &&\s*isOysterunPinnedSidebarLayout\(viewportSize\.width, viewportSize\.height\)\);/,
    'the wide fixed sidebar never closes on a row tap'
  );
});

