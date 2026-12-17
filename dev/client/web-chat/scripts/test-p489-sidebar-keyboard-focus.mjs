// P489: after Cmd+Shift+E every sidebar row reached by a key shows the focus
// ring, also in WebKit, where a scripted focus never counts as keyboard focus;
// a mouse or touch press leaves no ring (Owner decision 1, "B").
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const webChat = path.resolve(import.meta.dirname, '..');
const compiled = path.join(process.env.TMPDIR || '/tmp', `p489-sidebar-keyboard-focus-${process.pid}.mjs`);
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
  focusOysterunDrawerOnOpen,
} = await import(pathToFileURL(compiled).href);

function sidebar() {
  const { window } = new JSDOM(`
    <textarea id="composer"></textarea>
    <aside>
      <button data-oysterun-sidebar-item="all">All Sessions</button>
      <button data-oysterun-sidebar-item="session:one">One</button>
      <button data-oysterun-sidebar-item="tag:work">work</button>
      <button data-oysterun-sidebar-item="group:stopped">Stopped</button>
      <button id="actions">•••</button>
    </aside>`);
  const doc = window.document;
  const item = (key) => doc.querySelector(`[data-oysterun-sidebar-item="${key}"]`);
  const marked = () => [...doc.querySelectorAll(`[${MARK}="true"]`)].map((node) => node.textContent);
  const press = (element) =>
    element.dispatchEvent(new window.Event('pointerdown', { bubbles: true, cancelable: true }));
  const focus = createOysterunSidebarKeyboardFocus(doc);
  const uninstall = focus.install();
  return { window, doc, item, marked, press, focus, uninstall };
}

test('Cmd+Shift+E then Up marks each item it reaches, one at a time', () => {
  const { doc, item, marked, press, focus } = sidebar();
  press(doc.getElementById('composer'));
  doc.getElementById('composer').focus();
  // Cmd+Shift+E right after a click in the composer: the case WebKit drew no ring.
  focus.fromKey();
  focus.focus(item('session:one'));
  assert.equal(doc.activeElement, item('session:one'));
  assert.deepEqual(marked(), ['One']);
  // The first Up reaches All Sessions; nothing is focused between them.
  focus.fromKey(item('session:one'));
  focus.focus(item('all'));
  assert.equal(doc.activeElement, item('all'));
  assert.deepEqual(marked(), ['All Sessions']);
});

test('tag and Stopped rows are marked; Space keeps the ring on the row it toggles', () => {
  const { doc, item, marked, focus } = sidebar();
  focus.fromKey();
  focus.focus(item('tag:work'));
  assert.deepEqual(marked(), ['work']);
  focus.fromKey(item('tag:work'));
  assert.deepEqual(marked(), ['work']);
  focus.fromKey(item('tag:work'));
  focus.focus(item('group:stopped'));
  assert.equal(doc.activeElement, item('group:stopped'));
  assert.deepEqual(marked(), ['Stopped']);
});

test('a row focused with the mouse first gets the ring with its first key', () => {
  const { doc, item, marked, press, focus } = sidebar();
  press(item('tag:work'));
  item('tag:work').focus();
  assert.deepEqual(marked(), []);
  focus.fromKey(item('tag:work'));
  assert.deepEqual(marked(), ['work']);
  assert.equal(doc.activeElement, item('tag:work'));
});

test('a click on the row that has keyboard focus removes its ring; focus stays', () => {
  const { doc, item, marked, press, focus } = sidebar();
  focus.fromKey();
  focus.focus(item('tag:work'));
  press(item('tag:work'));
  assert.equal(doc.activeElement, item('tag:work'));
  assert.deepEqual(marked(), []);
});

test('Tab into the sidebar marks the item it reaches; a mouse focus is not marked', () => {
  const { window, doc, item, marked, press } = sidebar();
  press(item('all'));
  item('all').focus();
  assert.deepEqual(marked(), []);
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  item('session:one').focus();
  assert.deepEqual(marked(), ['One']);
});

test('a mouse or touch press removes the ring and later scripted focus stays unmarked', () => {
  const { doc, item, marked, press, focus } = sidebar();
  focus.fromKey();
  focus.focus(item('session:one'));
  press(item('session:one'));
  assert.deepEqual(marked(), []);
  // A list change after the click moves focus by script, not by a key.
  focus.focus(item('all'));
  assert.equal(doc.activeElement, item('all'));
  assert.deepEqual(marked(), []);
});

test('Escape leaves no ring, focus moving out of the sidebar removes it, leaving the window keeps it', () => {
  const { window, doc, item, marked, focus } = sidebar();
  focus.fromKey();
  focus.focus(item('session:one'));
  // Leaving the window: focusout on the element that stays active.
  item('session:one').dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
  assert.deepEqual(marked(), ['One']);
  doc.getElementById('composer').focus();
  assert.deepEqual(marked(), []);
  focus.focus(item('session:one'));
  focus.fromKey(null);
  item('session:one').blur();
  assert.deepEqual(marked(), []);
});

test('only sidebar items are marked: the row menu button is not', () => {
  const { doc, marked, focus } = sidebar();
  focus.fromKey(doc.getElementById('actions'));
  focus.focus(doc.getElementById('actions'));
  assert.equal(doc.activeElement, doc.getElementById('actions'));
  assert.deepEqual(marked(), []);
});

test('after uninstall a press no longer clears the marker', () => {
  const { item, marked, press, focus, uninstall } = sidebar();
  focus.fromKey();
  focus.focus(item('all'));
  uninstall();
  press(item('all'));
  assert.deepEqual(marked(), ['All Sessions']);
});

function overlay() {
  const { window } = new JSDOM(`
    <button id="trigger">Sessions</button>
    <aside id="drawer">
      <button id="search">Search all Sessions</button>
      <button data-oysterun-sidebar-item="all">All Sessions</button>
      <button data-oysterun-sidebar-item="tag:work">work</button>
    </aside>`);
  const doc = window.document;
  return { doc, drawer: doc.getElementById('drawer'), row: doc.querySelector('[data-oysterun-sidebar-item="tag:work"]') };
}

test('C17: Cmd+Shift+E opening the phone overlay ends on the entry row when the opening focus runs last', () => {
  const { doc, drawer, row } = overlay();
  doc.getElementById('trigger').focus();
  const focus = createOysterunSidebarKeyboardFocus(doc);
  focus.install();
  // The entry row two frames after opening...
  focus.fromKey();
  focus.focus(row);
  // ...then the overlay's own opening task (the failing order, 2/17 in Chrome).
  focusOysterunDrawerOnOpen(drawer);
  assert.equal(doc.activeElement, row);
  assert.equal(row.getAttribute(MARK), 'true');
});

test('C17: the entry row also wins when the opening focus runs first', () => {
  const { doc, drawer, row } = overlay();
  doc.getElementById('trigger').focus();
  const focus = createOysterunSidebarKeyboardFocus(doc);
  focus.install();
  focusOysterunDrawerOnOpen(drawer);
  assert.equal(doc.activeElement.id, 'search');
  focus.fromKey();
  focus.focus(row);
  assert.equal(doc.activeElement, row);
  assert.equal(row.getAttribute(MARK), 'true');
});

test('opening the overlay by tap still focuses its first button', () => {
  const { doc, drawer } = overlay();
  doc.getElementById('trigger').focus();
  focusOysterunDrawerOnOpen(drawer);
  assert.equal(doc.activeElement.id, 'search');
  focusOysterunDrawerOnOpen(null);
});

// P421: the OYSTERUN block header and its tiles replace the All Sessions row.
test('the built page draws the ring only from the marker on the block header and tiles, tag/Stopped and Session rows', () => {
  const assets = path.join(webChat, 'dist/assets');
  const css = fs
    .readdirSync(assets)
    .filter((name) => name.endsWith('.css'))
    .map((name) => fs.readFileSync(path.join(assets, name), 'utf8'))
    .join('\n');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) =>
    selector.includes(`[${MARK}=true]`) || selector.includes(`[${MARK}="true"]`)
  );
  // P421 (Verifier F2): the header ☰ and its menu items, the Keyboard shortcuts link and the table's ✕ too.
  // P665: and the Session action menu items.
  assert.equal(rules.length, 9, 'one rule each for the block header, tiles, ☰, ☰ items, shortcuts link, table ✕, group headers, Session rows and Session action menu items');
  for (const [, selector, body] of rules) {
    // The Session action menu uses the shared menu colour variable, #88b9e7 too.
    assert.match(body, /outline:2px solid (#88b9e7|var\(--oysterun-session-action-focus\))/, selector);
    const owner = selector.trim().match(/^\.([\w-]+)/)[1];
    // No :focus or :focus-visible ring: a click would leave it (Chrome keeps
    // :focus-visible on a keyboard-focused row that is then clicked).
    assert.ok(!new RegExp(`\\.${owner}:focus`).test(css), `${owner} has no :focus or :focus-visible ring`);
    // C18: iOS keeps :hover on the last tapped row, so hover draws only where a
    // real pointer hovers.
    // The block header, like the RUNNING SESSIONS label it matches, has no hover.
    if (css.includes(`.${owner}:hover`)) {
      assert.match(css, new RegExp(`@media \\(hover:\\s?hover\\)\\{[^@]*\\.${owner}:hover[,{]`), `${owner} hover only under (hover: hover)`);
    }
    assert.ok(!new RegExp(`(^|[},])\\.${owner}:hover[,{]`).test(css.replace(/@media \(hover:\s?hover\)\{[^@]*/g, '')), `${owner} has no hover ring outside (hover: hover)`);
    // P665: hover only shades; an outline on hover is a second ring beside the keyboard one.
    for (const [, hoverSelector, hoverBody] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!new RegExp(`\\.${owner}:hover`).test(hoverSelector)) continue;
      assert.ok(!/outline:(?!none)/.test(hoverBody), `${owner}:hover draws no outline`);
    }
    // ...and the browser's own focus outline is off.
    assert.match(css, new RegExp(`\\.${owner}\\{[^}]*outline:none`), `${owner} turns the browser outline off`);
  }
});
