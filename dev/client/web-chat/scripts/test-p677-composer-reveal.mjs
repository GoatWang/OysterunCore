// P677: in the iPhone App a composer focused by the page itself (not a finger tap) is moved above the keyboard or the
// ∧∨✓ bar. The page says where the composer ends and asks the App once for a focus without a touch; the native
// keyboard plugin compares that edge with the keyboard and scrolls only by a positive overlap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';

const root = new URL('..', import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), 'utf8');

function load() {
  const dom = new JSDOM(
    '<!doctype html><body><div data-oysterun-editor-frame id=frame><div contenteditable=true data-editable-name="RoomInput" id=composer>x</div></div>' +
      '<div contenteditable=true data-editable-name="Other" id=other></div><input id=field><button id=button>b</button></body>',
    { url: 'https://h.test/app/sessions/s1/chat' }
  );
  const { window } = dom;
  window.document.getElementById('frame').getBoundingClientRect = () => ({ bottom: 844, top: 790 });
  window.document.getElementById('composer').getBoundingClientRect = () => ({ bottom: 830, top: 800 });
  window.requestAnimationFrame = (callback) => {
    callback(0);
    return 1;
  };
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(read('src/oysterun/OysterunComposerReveal.ts'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText,
    {
      module,
      exports: module.exports,
      window,
      document: window.document,
      require: (id) => {
        if (id === './device/OysterunDevice') return { isOysterunIOSApp: () => true, revealOysterunComposer: async () => {} };
        throw new Error(`unexpected import ${id}`);
      },
    }
  );
  let clock = 10_000;
  const reveals = [];
  module.exports.installOysterunComposerReveal(window, async () => reveals.push(clock), () => clock);
  return {
    window,
    doc: window.document,
    reveals,
    advance: (ms) => {
      clock += ms;
    },
    ...module.exports,
  };
}

test('the page tells the App where the focused chat composer frame ends, and nothing otherwise', () => {
  const p = load();
  assert.equal(p.window.__oysterunComposerRevealBottom(), null, 'no focus');
  p.doc.getElementById('composer').focus();
  assert.equal(p.window.__oysterunComposerRevealBottom(), 844, 'the frame bottom, not the text line');
  Object.defineProperty(p.window, 'scrollY', { value: 394, configurable: true });
  assert.equal(p.window.__oysterunComposerRevealBottom(), 1238, 'document points: after the App scrolled the page');
  Object.defineProperty(p.window, 'scrollY', { value: 0, configurable: true });
  p.doc.getElementById('other').focus();
  assert.equal(p.window.__oysterunComposerRevealBottom(), null, 'another editor');
  p.doc.getElementById('field').focus();
  assert.equal(p.window.__oysterunComposerRevealBottom(), null, 'an input');
});

test('a focus the page gives by itself asks the App once; a finger on the composer does not', () => {
  const p = load();
  p.doc.getElementById('composer').focus();
  assert.equal(p.reveals.length, 1, 'programmatic focus (voice stop, Refer, reply, shortcut, Session switch)');
  p.doc.getElementById('button').focus();
  p.doc.getElementById('composer').dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }));
  p.advance(100);
  p.doc.getElementById('composer').focus();
  assert.equal(p.reveals.length, 1, 'tap: iOS moves the composer itself');
  p.doc.getElementById('button').focus();
  p.advance(p.OYSTERUN_COMPOSER_TOUCH_FOCUS_MS + 1);
  p.doc.getElementById('composer').focus();
  assert.equal(p.reveals.length, 2, 'a later focus without a touch asks again');
  p.doc.getElementById('other').focus();
  p.doc.getElementById('field').focus();
  assert.equal(p.reveals.length, 2, 'other fields never ask');
});

test('only the iPhone App installs it; the editor frame carries the marker', () => {
  const source = read('src/oysterun/OysterunComposerReveal.ts');
  assert.match(source, /if \(isOysterunIOSApp\(\)\) installOysterunComposerReveal\(\);/);
  assert.match(read('src/matrix-entry.tsx'), /installOysterunComposerRevealInApp\(\);/);
  assert.match(read('src/app/components/editor/Editor.tsx'), /<div className=\{css\.Editor\} ref=\{ref\} data-oysterun-editor-frame="">/);
  const device = read('src/oysterun/device/OysterunDevice.ts');
  assert.match(device, /export async function revealOysterunComposer\(\): Promise<void> \{\s*if \(!isOysterunIOSApp\(\)\) return;/);
});

test('native: the keyboard plugin uses public sources first, validates dismissal/horizontal bounds, passes focus gen, and rate-limits Release logs', () => {
  const swift = read('ios/App/App/OysterunKeyboardPlugin.swift');
  const codeOnly = swift.replace(/\/\/[^\n]*/g, '');
  assert.match(swift, /CAPPluginMethod\(name: "revealComposer", returnType: CAPPluginReturnPromise\)/);
  assert.match(
    swift,
    /UIResponder\.keyboardWillShowNotification,\s*UIResponder\.keyboardDidShowNotification,\s*UIResponder\.keyboardWillChangeFrameNotification,\s*UIResponder\.keyboardDidChangeFrameNotification/
  );
  assert.match(swift, /OysterunKeyboardGuideTrackerView/);
  assert.match(swift, /host\.keyboardLayoutGuide\.followsUndockedKeyboard = true/);
  assert.match(swift, /tracker\.onHeightChange = \{[\s\S]{0,160}trigger: "guideLayout"/, 're-measures on guide height changes after timers');
  assert.doesNotMatch(
    codeOnly,
    /window\.keyboardLayoutGuide\.layoutFrame/,
    'unconstrained window.keyboardLayoutGuide is always .zero on iOS 26'
  );
  // Private-class probes run only as fallback when public sources returned nil, with App Review risk comment.
  assert.match(swift, /App Review/);
  assert.match(
    swift,
    /if eventTop == nil && guideTop == nil \{[\s\S]{0,220}accessoryTopInWebView[\s\S]{0,220}windowAccessoryTopInWebView/
  );
  // Proper two-step window -> screen -> webView conversion and horizontal intersection check.
  assert.match(swift, /window\.convert\(inWindow, to: window\.screen\.coordinateSpace\)/);
  assert.match(swift, /intersectsComposerHorizontally/);
  // Never scroll beyond computed scrollRoom.
  assert.match(swift, /scrollDelta = min\(overlap, scrollRoom\)/);
  assert.doesNotMatch(codeOnly, /effectiveScrollRoom/);
  // Dismissal: DidHide re-evaluates all sources; nil keyboardTop clears existing lift.
  assert.match(
    swift,
    /if hidden \{[\s\S]{0,450}self\.revealComposerAboveKeyboard\(duration: 0\.25, trigger: notification\.name\.rawValue\)/
  );
  assert.match(
    swift,
    /guard let keyboardTop else \{[\s\S]{0,240}if currentLift > 0 \{[\s\S]{0,160}__oysterunSetComposerKeyboardLift\?\.\(0, \\\(focusGen\)\)/
  );
  // Focus generation token passed on every lift write (no untagged async no-focus clear in Swift).
  assert.match(swift, /window\.__oysterunSetComposerKeyboardLift\?\.\(\\\(Int\(nextLift\)\), \\\(focusGen\)\)/);
  assert.doesNotMatch(codeOnly, /__oysterunSetComposerKeyboardLift\?\.\(0\)/, 'no untagged async clear in Swift');
  // Diagnostics: full JS diag only in DEBUG; Release logs at most once per focus generation.
  assert.match(swift, /#if DEBUG[\s\S]{0,500}window\.__oysterunComposerRevealLastDiag=[\s\S]{0,160}#else[\s\S]{0,160}lastLoggedFocusGeneration/);
  assert.match(swift, /self\.keyboardFrame = nil/, 'a hidden keyboard is forgotten');
  const floatingCss = read('src/app/features/room/RoomViewFloatingComposer.css.ts');
  // F3 (7c027131a): the focused gap also holds iPhone Safari's pill reserve (0 px elsewhere, including the App).
  assert.match(
    floatingCss,
    /height:\s*'calc\(10px \+ var\(--oysterun-composer-keyboard-lift, 0px\) \+ var\(--oysterun-safari-pill-reserve, 0px\)\)'/
  );
});

// Walk C23 (ROUND_20261129): Refer Message puts a long reference above a two-line draft. The composer frame is moved above
// the ∧∨✓ bar, but its own scroll area stayed at the top, so the caret and the draft lines were below the area's bottom.
function loadArea({ caretTop, scrollHeight, clientHeight = 410, areaTop = 0 }) {
  const p = load();
  const doc = p.doc;
  const frame = doc.getElementById('frame');
  const composer = doc.getElementById('composer');
  const area = doc.createElement('div');
  area.setAttribute('data-oysterun-editor-scroll', '');
  frame.replaceChild(area, composer);
  area.appendChild(composer);
  composer.innerHTML = '<p id=ref>[Referenced message](https://h.test/x)</p><p id=line1>第一行</p><p id=line2>second line</p>';
  let scrollTop = 0;
  Object.defineProperty(area, 'scrollTop', { get: () => scrollTop, set: (v) => (scrollTop = v), configurable: true });
  Object.defineProperty(area, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(area, 'clientHeight', { value: clientHeight, configurable: true });
  area.getBoundingClientRect = () => ({ top: areaTop, bottom: areaTop + clientHeight, height: clientHeight });
  // The caret's rect follows the area's scroll position, as in the page.
  const caretRect = () => ({ top: areaTop + caretTop - scrollTop, bottom: areaTop + caretTop + 22 - scrollTop, height: 22 });
  doc.createRange = () => ({ setStart() {}, getBoundingClientRect: caretRect });
  const placeCaret = () => {
    const sel = p.window.getSelection();
    sel.removeAllRanges();
    const range = new p.window.Range();
    range.setStart(doc.getElementById('line1').firstChild, 0);
    sel.addRange(range);
  };
  return { ...p, area, placeCaret, scrollTop: () => scrollTop };
}

test('C23: after Refer Message the caret and the draft after it are scrolled into the composer area, the page is not', () => {
  // Beta numbers from the Simulator: area 410 high, content 488, caret line (第一行) at 431 in the content.
  const p = loadArea({ caretTop: 431, scrollHeight: 488 });
  p.placeCaret();
  p.doc.getElementById('composer').focus();
  assert.equal(p.scrollTop(), 488 - 410, 'scrolled to the end: reference tail, caret line and second line visible');
  assert.equal(p.reveals.length, 1, 'the App is still asked to move the frame above the keyboard');
  assert.equal(p.window.scrollY ?? 0, 0, 'the page itself is not scrolled');
});

test('C23 through the menu: a touch on Refer Message (not the composer) still brings the caret in; the App checks the frame even without a viewport resize', () => {
  const p = loadArea({ caretTop: 431, scrollHeight: 488 });
  p.doc.getElementById('button').dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }));
  p.advance(100);
  p.placeCaret();
  p.doc.getElementById('composer').focus();
  assert.equal(p.scrollTop(), 78, 'caret area scrolled');
  assert.equal(p.reveals.length, 1, 'Refer is a programmatic composer focus');
});

test('a long text after the caret keeps the caret on the area last line; a visible caret and a finger on the composer change nothing', () => {
  const long = loadArea({ caretTop: 431, scrollHeight: 1400 });
  long.placeCaret();
  long.doc.getElementById('composer').focus();
  assert.equal(long.scrollTop(), 431 + 22 - 410, 'caret on the last visible line');

  const visible = loadArea({ caretTop: 100, scrollHeight: 488 });
  visible.placeCaret();
  visible.doc.getElementById('composer').focus();
  assert.equal(visible.scrollTop(), 0, 'caret already visible: nothing moves');

  const finger = loadArea({ caretTop: 431, scrollHeight: 488 });
  finger.doc.getElementById('line2').dispatchEvent(new finger.window.Event('pointerdown', { bubbles: true }));
  finger.advance(100);
  finger.placeCaret();
  finger.doc.getElementById('composer').focus();
  assert.equal(finger.scrollTop(), 0, 'a finger tap on the composer is left to iOS');
  assert.equal(finger.reveals.length, 0);
  assert.match(read('src/app/components/editor/Editor.tsx'), /className=\{css\.EditorTextareaScroll\}\s*data-oysterun-editor-scroll=""/);
});

test('C23: once the keyboard opened by the focus has resized the page, the App is asked again (never for a finger on the composer)', () => {
  const p = loadArea({ caretTop: 431, scrollHeight: 488 });
  const viewport = new p.window.EventTarget();
  Object.defineProperty(p.window, 'visualViewport', { value: viewport, configurable: true });
  const timers = [];
  p.window.setTimeout = (callback, ms) => timers.push({ callback, ms });
  p.doc.getElementById('button').dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }));
  p.advance(100);
  p.placeCaret();
  p.doc.getElementById('composer').focus();
  assert.equal(p.reveals.length, 1);
  viewport.dispatchEvent(new p.window.Event('resize'));
  assert.equal(p.reveals.length, 2, 'the App measures the composer again with the keyboard up');
  viewport.dispatchEvent(new p.window.Event('resize'));
  assert.equal(p.reveals.length, 2, 'once');
  assert.deepEqual(timers.map((t) => t.ms), [
    p.OYSTERUN_COMPOSER_KEYBOARD_MID_SETTLE_MS,
    p.OYSTERUN_COMPOSER_KEYBOARD_SETTLE_MS,
  ]);

  const late = loadArea({ caretTop: 431, scrollHeight: 488 });
  const lateViewport = new late.window.EventTarget();
  Object.defineProperty(late.window, 'visualViewport', { value: lateViewport, configurable: true });
  late.window.setTimeout = (callback) => callback();
  late.doc.getElementById('button').dispatchEvent(new late.window.Event('pointerdown', { bubbles: true }));
  late.advance(100);
  late.doc.getElementById('composer').focus();
  lateViewport.dispatchEvent(new late.window.Event('resize'));
  assert.equal(late.reveals.length, 3, 'also remeasure mid-transition and at settle when only the accessory appears without resizing the viewport');

  const finger = loadArea({ caretTop: 431, scrollHeight: 488 });
  const fingerViewport = new finger.window.EventTarget();
  Object.defineProperty(finger.window, 'visualViewport', { value: fingerViewport, configurable: true });
  finger.doc.getElementById('line2').dispatchEvent(new finger.window.Event('pointerdown', { bubbles: true }));
  finger.advance(100);
  finger.doc.getElementById('composer').focus();
  fingerViewport.dispatchEvent(new finger.window.Event('resize'));
  assert.equal(finger.reveals.length, 0, 'finger tap: unchanged');
});

test('real-phone floating gap projection: projects settled composer bottom mid-transition and clears lift on blur', () => {
  const p = load();
  const doc = p.doc;
  const frame = doc.getElementById('frame');
  const composer = doc.getElementById('composer');
  const layer = doc.createElement('div');
  layer.setAttribute('data-testid', 'oysterun-routec-floating-composer');
  const gap = doc.createElement('div');
  gap.setAttribute('data-testid', 'oysterun-routec-floating-composer-gap');
  doc.body.replaceChild(layer, frame);
  layer.appendChild(frame);
  layer.appendChild(gap);

  // Page height 812 (iPhone 16 Pro below 62 pt status bar). Unfocused gap = 44 px -> frame bottom = 768.
  let gapHeight = 44;
  gap.getBoundingClientRect = () => ({ height: gapHeight, top: 812 - gapHeight, bottom: 812 });
  frame.getBoundingClientRect = () => ({ bottom: 812 - gapHeight, top: 812 - gapHeight - 48, left: 16, right: 386 });

  composer.focus();
  // At t=0ms (gap still 44px, lift=0), settled bottom is projected to 812 - 10 = 802 immediately!
  const m0 = { ...p.window.__oysterunComposerRevealMetrics() };
  assert.equal(m0.bottom, 802);
  assert.equal(m0.left, 16);
  assert.equal(m0.right, 386);
  assert.equal(m0.lift, 0);
  assert.ok(m0.gen > 0);

  // Native applies 66 px CSS lift with matching focus generation token.
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(66, m0.gen), true);
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '66px');

  // Mid-transition (gap currently 55px on its way to 76px): settled bottom is ALREADY 736 -> zero overshoot!
  gapHeight = 55;
  assert.deepEqual({ ...p.window.__oysterunComposerRevealMetrics() }, { bottom: 736, left: 16, right: 386, lift: 66, gen: m0.gen });

  // Settled (gap reached 76px): settled bottom is still 736.
  gapHeight = 76;
  assert.deepEqual({ ...p.window.__oysterunComposerRevealMetrics() }, { bottom: 736, left: 16, right: 386, lift: 66, gen: m0.gen });

  // Blur clears CSS lift immediately.
  p.doc.getElementById('button').focus();
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '');
  assert.equal(p.window.__oysterunComposerRevealMetrics(), null);
});

test('regression 1 (stale lift write, editor unmount, Session switch): delayed/untagged writes are rejected and lift resets', async () => {
  const p = load();
  const doc = p.doc;
  const room = doc.createElement('div');
  room.setAttribute('data-oysterun-room-id', '!room-a:test');
  const frame = doc.getElementById('frame');
  const composer = doc.getElementById('composer');
  doc.body.replaceChild(room, frame);
  room.appendChild(frame);

  // Focus #1 (programmatic): capture its generation token.
  composer.focus();
  const m1 = p.window.__oysterunComposerRevealMetrics();
  assert.ok(m1 && m1.gen > 0);

  // Blur (focusout) clears lift; a delayed native write from focus #1 MUST be rejected while blurred.
  doc.getElementById('button').focus();
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(35, m1.gen), false, 'delayed write while blurred rejected');
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(35), false, 'untagged non-zero write rejected');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '');

  // Next focus (#2): delayed write carrying focus #1's stale generation MUST NOT pollute focus #2!
  composer.focus();
  const m2 = p.window.__oysterunComposerRevealMetrics();
  assert.notEqual(m2.gen, m1.gen, 'new focus gets a new generation token');
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(35, m1.gen), false, 'stale gen from focus #1 rejected during focus #2');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '');
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(48, m2.gen), true, 'current gen accepted');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '48px');

  // Session switch (room ID attribute change without blur): MutationObserver resets lift and invalidates token.
  room.setAttribute('data-oysterun-room-id', '!room-b:test');
  await Promise.resolve();
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '', 'Session switch clears lift');
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(48, m2.gen), false, 'pre-switch gen rejected after Session switch');

  // Re-focus in new Session, apply lift, then remove focused editor directly from DOM (no focusout in WebKit).
  const m3 = p.window.__oysterunComposerRevealMetrics();
  assert.ok(m3 && m3.gen > m2.gen);
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(35, m3.gen), true);
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '35px');
  frame.remove();
  await Promise.resolve();
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '', 'editor unmount clears lift');
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(35, m3.gen), false, 'post-unmount delayed write rejected');
});

test('regression 2 (dismissal & stale zero): old zero or untagged clear cannot erase a newer 42 px lift; current-focus dismissal and unfocused cleanup still clear', async () => {
  const p = load();
  const doc = p.doc;
  const room = doc.createElement('div');
  room.setAttribute('data-oysterun-room-id', '!room-a:test');
  const frame = doc.getElementById('frame');
  const composer = doc.getElementById('composer');
  doc.body.replaceChild(room, frame);
  room.appendChild(frame);

  // Session A focus gets gen1 and 35 px lift.
  composer.focus();
  const m1 = p.window.__oysterunComposerRevealMetrics();
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(35, m1.gen), true);
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '35px');

  // Switch to Session B -> clears old 35 px lift; new focus gets gen2 and 42 px lift.
  room.setAttribute('data-oysterun-room-id', '!room-b:test');
  await Promise.resolve();
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '');
  const m2 = p.window.__oysterunComposerRevealMetrics();
  assert.ok(m2 && m2.gen > m1.gen);
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(42, m2.gen), true);
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '42px');

  // Delayed zero carrying Session A's old generation MUST be rejected and preserve Session B's 42 px lift.
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(0, m1.gen), false, 'stale old-gen zero rejected');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '42px');

  // Delayed untagged zero (e.g. from an earlier no-focus read) MUST also be rejected while Session B is focused.
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(0), false, 'untagged zero rejected while focused');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '42px');

  // Valid dismissal for the currently active focus (gen2) clears cleanly.
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(0, m2.gen), true, 'current-gen dismissal clears');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '');

  // Editor unmount -> new editor focus with 42 px lift -> old editor's zero is rejected.
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(42, m2.gen), true);
  frame.remove();
  await Promise.resolve();
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '');
  const frame2 = doc.createElement('div');
  frame2.setAttribute('data-oysterun-editor-frame', '');
  frame2.getBoundingClientRect = () => ({ bottom: 844, top: 790, left: 16, right: 386 });
  const composer2 = doc.createElement('div');
  composer2.setAttribute('contenteditable', 'true');
  composer2.setAttribute('data-editable-name', 'RoomInput');
  composer2.textContent = 'new';
  frame2.appendChild(composer2);
  room.appendChild(frame2);
  composer2.focus();
  const m3 = p.window.__oysterunComposerRevealMetrics();
  assert.ok(m3 && m3.gen > m2.gen);
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(42, m3.gen), true);
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(0, m2.gen), false, 'removed-editor old-gen zero rejected');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '42px');

  // When genuinely unfocused, untagged clear still cleans any residual CSS property.
  doc.getElementById('button').focus();
  doc.documentElement.style.setProperty('--oysterun-composer-keyboard-lift', '12px');
  assert.equal(p.window.__oysterunSetComposerKeyboardLift(0), true, 'unfocused untagged clear cleans residual lift');
  assert.equal(doc.documentElement.style.getPropertyValue('--oysterun-composer-keyboard-lift'), '');
});
