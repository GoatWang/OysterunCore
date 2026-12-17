import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

// P665: the "•••" Session action menu draws its ring only from the keyboard marker (no hover ring, also in WebKit
// where a scripted focus is not :focus-visible). Arrow keys mark exactly the item they move to; a pointer press ends
// the ring.

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p665.test/app' });
const doc = dom.window.document;
const { createOysterunSidebarKeyboardFocus, OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE: MARK } = await import(
  '../src/oysterun/OysterunSidebarKeyboardFocus'
);

const menu = doc.createElement('div');
menu.setAttribute('role', 'menu');
const items = ['Copy Reference', 'Rename', 'Mark as unread', 'Stop'].map((label) => {
  const button = doc.createElement('button');
  button.setAttribute('role', 'menuitem');
  button.setAttribute('data-oysterun-keyboard-ring', 'true');
  button.textContent = label;
  menu.append(button);
  return button;
});
doc.body.append(menu);
const focus = createOysterunSidebarKeyboardFocus(doc);
const uninstall = focus.install();
const marked = () => items.filter((item) => item.getAttribute(MARK) === 'true').map((item) => item.textContent);
// As the menu's ↑↓/Home/End handler: fromKey(), then focus(next item).
const arrowTo = (index: number) => {
  focus.fromKey();
  focus.focus(items[index]);
};

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

check('a menu opened by the mouse has no ring until a key moves', () => {
  doc.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
  items[0].focus();
  assert.deepEqual(marked(), []);
});
check('↓ marks only the item it moves to', () => {
  arrowTo(1);
  assert.deepEqual(marked(), ['Rename']);
  assert.equal(doc.activeElement, items[1]);
  arrowTo(2);
  assert.deepEqual(marked(), ['Mark as unread']);
  arrowTo(3);
  assert.deepEqual(marked(), ['Stop']);
});
check('a pointer press ends the ring', () => {
  doc.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
  assert.deepEqual(marked(), []);
});
check('after a mouse click, ↑ marks the item again (keyboard use resumes)', () => {
  arrowTo(0);
  assert.deepEqual(marked(), ['Copy Reference']);
});
uninstall();

check('the menu handler and styles follow the marker rule', () => {
  const src = resolve(import.meta.dirname, '../src/oysterun');
  const switcher = readFileSync(resolve(src, 'OysterunSessionSwitcher.tsx'), 'utf8');
  assert.match(switcher, /sidebarKeyboardFocus\.fromKey\(\);\s*sidebarKeyboardFocus\.focus\(items\[nextIndex\]\);/);
  assert.equal((switcher.match(/role="menuitem"\s*data-oysterun-keyboard-ring="true"/g) || []).length, 4, 'all four menu item kinds');
  const css = readFileSync(resolve(src, 'OysterunSessionSwitcher.css.ts'), 'utf8');
  const menuItem = css.slice(css.indexOf('export const ActionMenuButton = style('), css.indexOf('export const ActionMenuButtonDanger'));
  assert.doesNotMatch(menuItem, /'&:hover, &:focus-visible'/);
  assert.match(menuItem, /'&\[data-oysterun-sidebar-keyboard-focus="true"\]': \{\s*outline: '2px solid/);
  assert.match(menuItem, /'\(hover: hover\)': \{\s*selectors: \{ '&:hover': \{ background:/);
  assert.doesNotMatch(menuItem.slice(menuItem.indexOf("'(hover: hover)'")), /outline/, 'hover never draws a ring');
});
console.log(`# pass ${passed}`);
