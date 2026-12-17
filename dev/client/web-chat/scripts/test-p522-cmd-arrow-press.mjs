import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import vm from 'node:vm';

// P522: a hardware Cmd+Arrow that reaches the end of the responder chain makes iOS 26 UIKit call WebKit's legacy
// cursor-move method, and WebKit stops the App. MainViewController does not pass those presses on. Native code cannot
// run here; this pins the guard's exact scope (Simulator and device checks are in the phase evidence).
const chat = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const swift = readFileSync(join(chat, 'ios/App/App/MainViewController.swift'), 'utf8');
const method = (name) => {
  const start = swift.indexOf(`override func ${name}(`);
  assert.ok(start >= 0, `${name} is overridden`);
  return swift.slice(start, swift.indexOf('\n    }\n', start));
};

test('Cmd+Arrow presses are withheld from UIKit (began and ended); the page is asked to move the caret', () => {
  const began = method('pressesBegan');
  assert.match(began, /keyboardPlugin\.noteHardwareKeyPress\(\)[\s\S]*if let press = presses\.first\(where: Self\.isCommandArrow\), let key = press\.key \{\s*moveCaretInPage\(key\)\s*return\s*\}\s*super\.pressesBegan\(presses, with: event\)/);
  const ended = method('pressesEnded');
  assert.match(ended, /if presses\.contains\(where: Self\.isCommandArrow\) \{ return \}\s*\n\s*super\.pressesEnded\(presses, with: event\)/);
  const start = swift.indexOf('private func moveCaretInPage(');
  const body = swift.slice(start, swift.indexOf('\n    }\n', start));
  assert.match(body, /webView\?\.evaluateJavaScript\("window\.__oysterunAppCommandArrow\?\.\('\\\(name\)', \\\(extend\)\)"/);
  assert.match(body, /modifierFlags\.contains\(\.shift\)/);
});

test('only Command plus one of the four arrow keys matches; every other key still reaches super', () => {
  const start = swift.indexOf('private static func isCommandArrow(');
  const body = swift.slice(start, swift.indexOf('\n    }\n', start));
  assert.match(body, /key\.modifierFlags\.contains\(\.command\)/);
  const codes = [...body.matchAll(/\.keyboard(\w+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(codes, ['DownArrow', 'LeftArrow', 'RightArrow', 'UpArrow']);
  assert.doesNotMatch(swift, /pressesCancelled|pressesChanged/, 'no other press phase is intercepted');
  assert.doesNotMatch(swift, /method_exchangeImplementations|_moveTo/, 'public API only, no swizzle');
});

// The page side: the real OysterunAppCommandArrow.ts, compiled and run in a DOM (WebKit's Selection.modify is recorded).
function load({ app = true } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="ce" contenteditable="true">x</div><textarea id="ta"></textarea><input id="in"><button id="b">b</button></body>', { url: 'https://host.test/app' });
  const win = dom.window;
  const modifies = [];
  win.Selection.prototype.modify = function (...args) { modifies.push(args); };
  const source = readFileSync(join(chat, 'src/oysterun/OysterunAppCommandArrow.ts'), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module, exports: module.exports, window: win,
    require(id) {
      if (id === './device/OysterunDevice') return { isOysterunIOSApp: () => app };
      if (id === './OysterunKeyboardCloseScrollReset') return { isOysterunTextField: (e) => !!e && (e.getAttribute('contenteditable') === 'true' || /^(INPUT|TEXTAREA)$/.test(e.tagName)) /* jsdom has no isContentEditable */ };
      throw Error('unexpected ' + id);
    },
  });
  module.exports.installOysterunAppCommandArrow(win);
  const press = (id, key, extend = false) => {
    win.document.getElementById(id).focus();
    return win.__oysterunAppCommandArrow ? win.__oysterunAppCommandArrow(key, extend) : undefined;
  };
  return { win, modifies, press };
}

test('App: Cmd+Arrow in a contenteditable moves by line/document boundary; Shift extends', () => {
  const p = load();
  assert.equal(p.press('ce', 'ArrowLeft'), true);
  assert.equal(p.press('ce', 'ArrowRight'), true);
  assert.equal(p.press('ce', 'ArrowUp'), true);
  assert.equal(p.press('ce', 'ArrowDown', true), true);
  assert.deepEqual(JSON.parse(JSON.stringify(p.modifies)), [
    ['move', 'backward', 'lineboundary'],
    ['move', 'forward', 'lineboundary'],
    ['move', 'backward', 'documentboundary'],
    ['extend', 'forward', 'documentboundary'],
  ]);
});

test('App: Cmd+Arrow in a textarea and an input moves the caret', () => {
  const p = load();
  const ta = p.win.document.getElementById('ta');
  ta.value = 'one\ntwo words\nthree';
  ta.setSelectionRange(8, 8);
  p.press('ta', 'ArrowLeft');
  assert.equal(ta.selectionStart, 4);
  ta.setSelectionRange(8, 8);
  p.press('ta', 'ArrowRight');
  assert.equal(ta.selectionStart, 13);
  p.press('ta', 'ArrowUp');
  assert.equal(ta.selectionStart, 0);
  p.press('ta', 'ArrowDown');
  assert.equal(ta.selectionStart, ta.value.length);
  ta.setSelectionRange(8, 8);
  p.press('ta', 'ArrowRight', true);
  assert.deepEqual([ta.selectionStart, ta.selectionEnd], [8, 13]);
  const input = p.win.document.getElementById('in');
  input.value = 'abcdef';
  input.setSelectionRange(3, 3);
  p.press('in', 'ArrowLeft');
  assert.equal(input.selectionStart, 0);
});

test('unchanged: no page hook outside the App; nothing moves outside a text field or for other keys', () => {
  assert.equal(load({ app: false }).press('ce', 'ArrowDown'), undefined, 'no hook in browsers');
  const p = load();
  assert.equal(p.press('b', 'ArrowDown'), false, 'a focused button (timeline navigation) is left alone');
  assert.equal(p.press('ce', 'KeyK'), false);
  assert.equal(p.modifies.length, 0);
});

// W6D (ROUND_20261117 Owner walk): Cmd+Left outside a text field goes back one in-app page, as in a desktop browser.
// React Router keeps the entry position in history.state.idx; the native side already forwards every Cmd+Arrow here.
async function afterTraversal(win) {
  await new Promise((resolveWait) => win.setTimeout(resolveWait, 20));
}
function withPages(p, count) {
  for (let idx = 1; idx < count; idx += 1) p.win.history.pushState({ idx, key: `k${idx}` }, '', `/app/page-${idx}`);
}

test('W6D App: Cmd+Left with no text field focused goes back one in-app page', async () => {
  const p = load();
  p.win.history.replaceState({ idx: 0, key: 'k0' }, '', '/app/sessions');
  withPages(p, 3);
  assert.equal(p.win.location.pathname, '/app/page-2');
  assert.equal(p.press('b', 'ArrowLeft'), true);
  await afterTraversal(p.win);
  assert.equal(p.win.location.pathname, '/app/page-1');
  assert.equal(p.press('b', 'ArrowLeft'), true);
  await afterTraversal(p.win);
  assert.equal(p.win.location.pathname, '/app/sessions');
  assert.equal(p.modifies.length, 0);
});

test('W6D App: on the first in-app page Cmd+Left does nothing (never leaves the App pages)', async () => {
  const p = load();
  p.win.history.replaceState({ idx: 0, key: 'k0' }, '', '/app/sessions');
  assert.equal(p.press('b', 'ArrowLeft'), false);
  p.win.history.replaceState(null, '', '/app/sessions');
  assert.equal(p.press('b', 'ArrowLeft'), false, 'no router position recorded');
  await afterTraversal(p.win);
  assert.equal(p.win.location.pathname, '/app/sessions');
});

test('W6D App: in a text field Cmd+Left still moves the caret and never goes back', async () => {
  const p = load();
  p.win.history.replaceState({ idx: 0, key: 'k0' }, '', '/app/sessions');
  withPages(p, 2);
  const ta = p.win.document.getElementById('ta');
  ta.value = 'one\ntwo words';
  ta.setSelectionRange(8, 8);
  assert.equal(p.press('ta', 'ArrowLeft'), true);
  assert.equal(ta.selectionStart, 4);
  assert.equal(p.press('ce', 'ArrowLeft'), true);
  await afterTraversal(p.win);
  assert.equal(p.win.location.pathname, '/app/page-1', 'no navigation from a text field');
});

test('W6D App: only plain Cmd+Left goes back; Shift+Cmd+Left and the other Cmd+Arrows do nothing outside text fields', async () => {
  const p = load();
  p.win.history.replaceState({ idx: 0, key: 'k0' }, '', '/app/sessions');
  withPages(p, 2);
  assert.equal(p.press('b', 'ArrowLeft', true), false);
  for (const key of ['ArrowRight', 'ArrowUp', 'ArrowDown']) assert.equal(p.press('b', key), false, key);
  await afterTraversal(p.win);
  assert.equal(p.win.location.pathname, '/app/page-1');
});
