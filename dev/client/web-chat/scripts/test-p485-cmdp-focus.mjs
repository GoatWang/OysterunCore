// P485: after a Cmd+P switch from A to B the sidebar shows B (its row, or the
// collapsed group header it is in, scrolled into view) and the keyboard focus is
// in B's composer; the sidebar ring ends once the composer has the focus
// (R1109 walk fix, Owner D2 "A"). A closed sidebar stays closed; choosing the
// current Session settles at once without a reload (P241).
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `p485-cmdp-focus-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(webChat, 'src/oysterun/OysterunSidebarKeyboardFocus.ts')],
  outfile: compiled,
  bundle: true,
  format: 'esm',
  platform: 'node',
});
const {
  OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE: MARK,
  createOysterunPaletteSwitch,
  createOysterunSidebarKeyboardFocus,
  settleOysterunPaletteSwitch,
} = await import(pathToFileURL(compiled).href);

function page({ composer = true } = {}) {
  const { window } = new JSDOM(`
    <aside>
      <button data-oysterun-sidebar-item="session:a">A</button>
      <button data-oysterun-sidebar-item="session:b">B</button>
      <button data-oysterun-sidebar-item="tag:work">work</button>
    </aside>
    <main>${composer ? '<div data-editable-name="RoomInput" tabindex="0">composer</div>' : ''}</main>`);
  const doc = window.document;
  const scrolled = [];
  for (const item of doc.querySelectorAll('[data-oysterun-sidebar-item]')) {
    item.scrollIntoView = () => scrolled.push(item.textContent);
  }
  const keyboardFocus = createOysterunSidebarKeyboardFocus(doc);
  keyboardFocus.install();
  const focused = [];
  const item = (key) => doc.querySelector(`[data-oysterun-sidebar-item="${key}"]`);
  const marked = () => [...doc.querySelectorAll(`[${MARK}="true"]`)].map((node) => node.textContent);
  const settle = (key, sidebarOpen, frame) =>
    settleOysterunPaletteSwitch({
      doc,
      sidebarOpen,
      entryItem: key ? item(key) : null,
      keyboardFocus,
      focusComposer: (composer) => {
        focused.push('composer');
        composer.focus({ preventScroll: true });
      },
      frame,
    });
  return { window, doc, item, marked, scrolled, focused, keyboardFocus, settle };
}

test('the switch settles only when the chosen Session commits', () => {
  const tracker = createOysterunPaletteSwitch();
  assert.equal(tracker.select('b', 'a'), false, 'A to B waits for the switch');
  assert.equal(tracker.committed('a'), false, 'still on A');
  assert.equal(tracker.committed('b'), true, 'B committed');
  assert.equal(tracker.committed('b'), false, 'settles once');
  assert.equal(tracker.select('a', 'a'), true, 'P241: the current Session settles at once');
  assert.equal(tracker.committed('a'), false);
});

test('a switch that ends elsewhere never takes the focus later', () => {
  const tracker = createOysterunPaletteSwitch();
  tracker.select('b', 'a');
  assert.equal(tracker.committed('c'), false, 'another Session committed (the switch failed or was replaced)');
  assert.equal(tracker.committed('b'), false, 'a later open of B by other means is not a Cmd+P switch');
});

test('sidebar open: B is scrolled into view; the composer has the focus and no sidebar ring remains', () => {
  const p = page();
  p.settle('session:b', true);
  assert.deepEqual(p.marked(), [], 'R1109 D2: the ring ends when the composer takes the focus');
  assert.deepEqual(p.scrolled, ['B']);
  assert.equal(p.doc.activeElement.getAttribute('data-editable-name'), 'RoomInput');
  assert.deepEqual(p.focused, ['composer']);
});

test('B folded in a collapsed group: the group header is scrolled to (P459), nothing expands, no ring', () => {
  const p = page();
  p.settle('tag:work', true);
  assert.deepEqual(p.scrolled, ['work']);
  assert.deepEqual(p.marked(), []);
  assert.equal(p.doc.activeElement.getAttribute('data-editable-name'), 'RoomInput');
});

test('sidebar closed: nothing is marked or opened; only the composer takes the focus', () => {
  const p = page();
  p.settle('session:b', false);
  assert.deepEqual(p.marked(), []);
  assert.deepEqual(p.scrolled, []);
  assert.equal(p.doc.activeElement.getAttribute('data-editable-name'), 'RoomInput');
});

test('one ring at a time: switches leave no ring, Cmd+Shift+E lands on the row and rings it', () => {
  const p = page();
  p.settle('session:a', true);
  p.settle('session:b', true);
  assert.deepEqual(p.marked(), [], 'no ring while the composer has the focus');
  p.item('session:a').dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }));
  assert.deepEqual(p.marked(), []);
  p.settle('session:b', true);
  p.keyboardFocus.fromKey();
  p.keyboardFocus.focus(p.item('session:b'));
  assert.equal(p.doc.activeElement, p.item('session:b'));
  assert.deepEqual(p.marked(), ['B']);
  p.keyboardFocus.fromKey(p.item('session:b'));
  p.keyboardFocus.focus(p.item('session:a'));
  assert.deepEqual(p.marked(), ['A'], 'Up moves the single ring');
});

test('the composer mounts a few frames later: focus follows once it exists, bounded', () => {
  const p = page({ composer: false });
  const queue = [];
  p.settle('session:b', true, (callback) => queue.push(callback));
  assert.equal(queue.length, 1, 'waits a frame');
  queue.shift()();
  const composer = p.doc.createElement('div');
  composer.setAttribute('data-editable-name', 'RoomInput');
  composer.tabIndex = 0;
  p.doc.querySelector('main').append(composer);
  assert.deepEqual(p.marked(), ['B'], 'until the composer exists the sidebar keeps its place');
  queue.shift()();
  assert.equal(p.doc.activeElement, composer);
  assert.deepEqual(p.marked(), [], 'the ring ends once the composer has the focus');
  const never = page({ composer: false });
  const frames = [];
  never.settle('session:b', true, (callback) => frames.push(callback));
  let runs = 0;
  while (frames.length) {
    frames.shift()();
    runs += 1;
  }
  assert.ok(runs < 40, 'gives up when no Chat appears');
});
