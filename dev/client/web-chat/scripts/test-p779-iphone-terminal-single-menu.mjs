// P779 (Owner 2026-12-07, Option 1): iPhone Terminal word selection & copy shows
// the native edit menu strictly once per gesture, removes Cut, clears selection
// after Copy, pauses mirror cleanup while finger is down, and shows the arrow
// pad only once the finger starts sliding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = new URL('..', import.meta.url).pathname;
const read = (p) => readFileSync(join(root, p), 'utf8');

test('native OysterunEditMenuPlugin presents strictly once per gesture, cancels stale polls, and filters out Cut', () => {
  const swift = read('ios/App/App/MainViewController.swift');
  const pluginStart = swift.indexOf('@objc(OysterunEditMenuPlugin)');
  assert.ok(pluginStart > 0, 'OysterunEditMenuPlugin must exist');
  const plugin = swift.slice(pluginStart);

  // Single presentation: no 0.35 s menuSettleDelay retry.
  assert.doesNotMatch(plugin, /menuSettleDelay/);
  const presentMethod = plugin.slice(plugin.indexOf('private func presentWhenSelected'), plugin.indexOf('static func removingCut'));
  assert.equal(presentMethod.match(/menu\.presentEditMenu\(/g)?.length, 1, 'presentEditMenu called exactly once');

  // Monotonic requestId cancels earlier pending poll loops on new present() or dismiss().
  assert.match(plugin, /private var requestId: UInt64 = 0/);
  assert.match(plugin, /self\.requestId &\+= 1/);
  assert.match(presentMethod, /guard self\.requestId == requestId else \{ return \}/);
  assert.match(plugin, /CAPPluginMethod\(name: "dismiss", returnType: CAPPluginReturnPromise\)/);
  assert.match(plugin, /@objc func dismiss\(_ call: CAPPluginCall\)/);

  // Conforms to UIEditMenuInteractionDelegate and filters out Cut recursively.
  assert.match(plugin, /UIEditMenuInteraction\(delegate: self\)/);
  assert.match(plugin, /extension OysterunEditMenuPlugin: UIEditMenuInteractionDelegate/);
  assert.match(plugin, /willPresentMenuFor/);
  assert.match(plugin, /willDismissMenuFor/);
  assert.match(plugin, /UIResponderStandardEditActions\.cut\(_:\)/);
  assert.match(plugin, /UIMenu\(children: Self\.removingCut\(from: suggestedActions\)\)/);
});

test('web TerminalSurface implements Option 1 gesture ownership, mirror pause, slide-only cue, handle drag menu, and post-Copy clear', () => {
  const surface = read('src/oysterun/surfaces/terminal/TerminalSurface.tsx');

  // RC-4: touchActiveRef pauses MIRROR_IDLE_MS while finger is down.
  assert.match(surface, /const touchActiveRef = useRef\(false\);/);
  assert.match(surface, /if \(touchActiveRef\.current\) return;/);
  assert.match(surface, /if \(!touchActiveRef\.current && textarea && textarea\.selectionStart === textarea\.selectionEnd\) endMirror\(\);/);

  // RC-3b: active selection handle returns early before gesture.begin / holdTimer.
  assert.match(surface, /if \(!isOysterunIOSApp\(\) \|\| onHandle\) return;/);

  // RC-2: iOS App claims touchstart for both blank cells and words (leaving only handles to WebKit).
  assert.match(surface, /if \(isOysterunIOSApp\(\) && input && event\.cancelable && !\(startedWithSelection && onHandle\)\) \{[\s\S]*?event\.preventDefault\(\);/);

  // RC-3a: handle drag end (via touchend or WebKit touchcancel + selectionchange) presents menu once if non-empty.
  assert.match(surface, /const scheduleHandleDragMenu = \(delayMs: number\) => \{[\s\S]*?selectionAnchorPoint\(selected\)[\s\S]*?presentOysterunEditMenu\(\{ x: anchor\.x, y: anchor\.y, caret: false \}\)/);
  assert.match(surface, /if \(handleDragActive && isOysterunIOSApp\(\)\) \{\s*scheduleHandleDragMenu\(220\);\s*return;\s*\}/);

  // RC-5: arrow cue is NOT shown on long-press, only when cue.direction !== null (slide).
  const longPressBlock = surface.slice(surface.indexOf("if (event.type === 'long-press')"), surface.indexOf("else if (event.type === 'cue')"));
  assert.doesNotMatch(longPressBlock, /setArrowCue\(/, 'long-press must not mount arrow cue before slide');
  const cueBlock = surface.slice(surface.indexOf("else if (event.type === 'cue')"), surface.indexOf("else if (event.type === 'arrow')"));
  assert.match(cueBlock, /if \(event\.cue\.direction !== null\)/, 'arrow cue mounts only on slide');

  // Post-Copy clear in iOS App.
  assert.match(surface, /if \(isOysterunIOSApp\(\) && event\.type === 'copy'\) \{\s*dismissOysterunEditMenu\(\)\.catch\(\(\) => undefined\);\s*window\.setTimeout\(\(\) => endMirror\(\), 0\);/);
});

test('mounted TerminalSurface runtime: single menu across 0.5s/3s holds, slide-only arrows, paused handle drag, post-Copy clear, and non-iOS isolation', async () => {
  const fixture = mkdtempSync(join(root, 'node_modules/.p779-mounted-'));
  const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
    url: 'https://p779.test/app/terminal',
    pretendToBeVisual: true,
  });
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle']) {
    Object.defineProperty(globalThis, name, { configurable: true, value: name === 'window' ? dom.window : dom.window[name] });
  }
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.requestAnimationFrame = (fn) => { fn(0); return 1; };
  globalThis.requestAnimationFrame = window.requestAnimationFrame;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const deviceState = { iosApp: true, touch: true, presents: [], dismisses: 0 };
  globalThis.__p779Device = deviceState;

  class FakeWebSocket {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { globalThis.__p779Ws = this; }
    send(data) { this.sent.push(data); }
    close() {}
  }
  globalThis.WebSocket = FakeWebSocket;
  window.WebSocket = FakeWebSocket;

  const virtual = {
    '@xterm/xterm': `
      const lines = ['alphaWord betaWord gammaWord', 'prompt line', '% '];
      export class Terminal {
        constructor() {
          globalThis.__p779Term = this;
          this.cols = 40; this.rows = 10;
          this.options = { fontFamily: 'monospace' };
          this.modes = { applicationCursorKeysMode: false };
          this.buffer = {
            active: {
              length: lines.length, viewportY: 0, cursorY: 2,
              getLine(i) {
                const text = lines[i];
                if (text === undefined) return null;
                return { isWrapped: false, translateToString() { return text; } };
              },
            },
          };
          this.parser = { registerCsiHandler() { return { dispose() {} }; } };
          this.unicode = {};
          this._core = { _oscLinkService: { getLinkData() {} }, coreService: { onUserInput() { return { dispose() {} }; } } };
        }
        loadAddon() {}
        open(el) {
          this.element = document.createElement('div');
          this.element.className = 'xterm';
          const screen = document.createElement('div');
          screen.className = 'xterm-screen';
          screen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });
          Object.defineProperty(screen, 'offsetWidth', { value: 400 });
          Object.defineProperty(screen, 'offsetHeight', { value: 200 });
          this.textarea = document.createElement('textarea');
          this.textarea.className = 'xterm-helper-textarea';
          this.element.append(screen, this.textarea);
          el.append(this.element);
        }
        registerLinkProvider() { return { dispose() {} }; }
        attachCustomKeyEventHandler() {}
        onData(fn) { this._onData = fn; return { dispose() {} }; }
        onBinary() { return { dispose() {} }; }
        onRender() { return { dispose() {} }; }
        onSelectionChange() { return { dispose() {} }; }
        hasSelection() { return false; }
        onWriteParsed() { return { dispose() {} }; }
        write() {}
        reset() {}
        resize() {}
        scrollLines() {}
        clearSelection() {}
        focus() { this.textarea?.focus(); }
        paste() {}
        dispose() {}
      }`,
    '@xterm/addon-fit': `export class FitAddon { fit() {} proposeDimensions() { return { cols: 40, rows: 10 }; } }`,
    '@xterm/addon-unicode11': `export class Unicode11Addon {}`,
    'host-client': `
      const terminal = { terminal_id: 't1', state: 'running', cwd: '/', exit_code: null, error: '', name: 'Shell 1', started_at: '2026-01-01T00:00:00Z', last_activity_at: '2026-01-01T00:00:00Z', process_running: false, process_name: '', device_count: 1, slot: 1 };
      export async function requestOysterunSessionSurface(p) { if (p === '/terminal/start') return { terminal }; if (p === '/terminal/list') return { terminals: [terminal] }; return {}; }
      export function getOysterunTerminalStreamProtocols() { return ['oysterun-terminal-v1']; }
      export function subscribeOysterunSessionCollectionChange() { return () => {}; }
      export function getOysterunHostSessionBrowserPathOrTargetFallback(t) { return t; }`,
    'device': `
      const d = globalThis.__p779Device;
      export function isOysterunNativeApp() { return Boolean(d.iosApp); }
      export function isOysterunAndroidApp() { return false; }
      export function isOysterunAndroidBrowser() { return false; }
      export function isOysterunTouchPlatform() { return Boolean(d.touch); }
      export function isOysterunIOSApp() { return Boolean(d.iosApp); }
      export function presentOysterunEditMenu(p) { d.presents.push(p); return Promise.resolve(); }
      export function dismissOysterunEditMenu() { d.dismisses += 1; return Promise.resolve(); }
      export function allowOysterunProgrammaticKeyboard() { return Promise.resolve(); }`,
    'notice': `export function showOysterunShellNotice() {} export function resolveOysterunShellNotice() {}`,
    'utility': `import React from 'react'; export function UtilityShell(p) { return React.createElement('main', null, p.children); } export function utilityErrorMessage(e) { return String(e?.message || e); }`,
  };
  const plugin = {
    name: 'p779-mocks',
    setup(b) {
      for (const [p, contents] of Object.entries(virtual)) {
        b.onResolve({ filter: new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }, () => ({ path: p, namespace: 'p779' }));
        b.onLoad({ filter: /.*/, namespace: 'p779' }, (args) => ({ contents: virtual[args.path], loader: 'js' }));
      }
      b.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path: 'host-client', namespace: 'p779' }));
      b.onResolve({ filter: /OysterunDevice$/ }, () => ({ path: 'device', namespace: 'p779' }));
      b.onResolve({ filter: /OysterunShellNotice$/ }, () => ({ path: 'notice', namespace: 'p779' }));
      b.onResolve({ filter: /StandaloneUtilitySurfaces$/ }, () => ({ path: 'utility', namespace: 'p779' }));
    },
  };

  try {
    const entry = join(fixture, 'entry.tsx');
    const outfile = join(fixture, 'bundle.cjs');
    const runnerSrc = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { TerminalSurface } from ${JSON.stringify(join(root, 'src/oysterun/surfaces/terminal/TerminalSurface.tsx'))};
      export async function mount() {
        const rootEl = document.getElementById('app');
        const r = createRoot(rootEl);
        r.render(React.createElement(TerminalSurface, { sessionId: 's1', sessionName: 'S1', onBack: () => {} }));
        await new Promise((res) => setTimeout(res, 50));
        return () => r.unmount();
      }
    `;
    const fs = await import('node:fs');
    fs.writeFileSync(entry, runnerSrc, 'utf8');
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/*'],
      loader: { '.css': 'empty' },
      plugins: [plugin],
    });
    const unmount = await createRequire(import.meta.url)(outfile).mount();
    try {
      const container = document.querySelector('.terminal-screen');
      const textarea = document.querySelector('textarea.xterm-helper-textarea');
      assert.ok(container && textarea, 'terminal container and textarea mounted');
      container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });
      textarea.focus();

      const makeTouch = (type, x, y, extra = {}) => {
        const evt = new Event(type, { bubbles: true, cancelable: true });
        evt.touches = type === 'touchend' || type === 'touchcancel' ? [] : [{ clientX: x, clientY: y }];
        evt.changedTouches = [{ clientX: x, clientY: y }];
        Object.defineProperty(evt, 'timeStamp', { value: extra.timeStamp ?? performance.now() });
        return evt;
      };

      // 1. iOS App word hold (500 ms): touchstart prevented, arrow cue NOT shown, menu presented once.
      const t0 = performance.now();
      const startWord = makeTouch('touchstart', 30, 10, { timeStamp: t0 });
      container.dispatchEvent(startWord);
      assert.equal(startWord.defaultPrevented, true, 'iOS App must preventDefault touchstart on words');
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(document.querySelector('.terminal-arrow-cue'), null, 'arrow cue must not appear while stationary');
      container.dispatchEvent(makeTouch('touchend', 30, 10, { timeStamp: t0 + 500 }));
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(deviceState.presents.length, 1, 'word hold presents menu strictly once');
      assert.equal(deviceState.presents[0].caret, false);
      assert.equal(textarea.selectionStart, 0);
      assert.equal(textarea.selectionEnd, 9);

      // 2. Paused handle drag (> 500 ms on right handle at x=90, y=10): no arrow cue, no arrows, 1 menu on release.
      deviceState.presents.length = 0;
      const wsSentBefore = globalThis.__p779Ws.sent.length;
      const handleStart = makeTouch('touchstart', 90, 10);
      container.dispatchEvent(handleStart);
      assert.equal(handleStart.defaultPrevented, false, 'handle touchstart stays with WebKit');
      await new Promise((r) => setTimeout(r, 520));
      assert.equal(document.querySelector('.terminal-arrow-cue'), null, 'paused handle hold must not show arrow cue');
      // Simulate WebKit extending selection to 'alphaWord betaWord' [0, 18]
      textarea.setSelectionRange(0, 18);
      container.dispatchEvent(makeTouch('touchmove', 160, 10));
      container.dispatchEvent(makeTouch('touchend', 160, 10));
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(globalThis.__p779Ws.sent.length, wsSentBefore, 'handle drag must not send arrow keys');
      assert.equal(deviceState.presents.length, 1, 'handle drag end presents menu strictly once');

      // 2b. WebKit handle drag claiming touch via touchcancel + selectionchange: still opens menu once after settling.
      deviceState.presents.length = 0;
      container.dispatchEvent(makeTouch('touchstart', 180, 10));
      container.dispatchEvent(makeTouch('touchcancel', 180, 10));
      textarea.setSelectionRange(0, 18);
      document.dispatchEvent(new Event('selectionchange'));
      await new Promise((r) => setTimeout(r, 280));
      assert.equal(deviceState.presents.length, 1, 'touchcancel + selectionchange handle drag presents menu once');

      // 3. Copy in iOS App: copies text, calls dismissOysterunEditMenu, clears selection back to resting cursor.
      let copied = '';
      const copyEvt = new Event('copy', { bubbles: true, cancelable: true });
      copyEvt.clipboardData = { setData(_t, v) { copied = v; } };
      textarea.dispatchEvent(copyEvt);
      assert.equal(copied, 'alphaWord betaWord');
      assert.ok(deviceState.dismisses >= 1, 'Copy dismisses native edit menu');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(textarea.selectionStart, textarea.selectionEnd, 'selection cleared after Copy');

      // 4. Long hold (2.2 s > MIRROR_IDLE_MS 2.0 s): mirror stays intact while finger is down, menu opens once.
      deviceState.presents.length = 0;
      const tLong = performance.now();
      container.dispatchEvent(makeTouch('touchstart', 120, 10, { timeStamp: tLong }));
      await new Promise((r) => setTimeout(r, 2200));
      assert.equal(textarea.selectionStart, 10, 'betaWord still selected after 2.2 s hold');
      assert.equal(textarea.selectionEnd, 18, 'mirror was not wiped while finger was down');
      assert.equal(document.querySelector('.terminal-arrow-cue'), null, 'no arrow cue during 2.2 s stationary hold');
      container.dispatchEvent(makeTouch('touchend', 120, 10, { timeStamp: tLong + 2200 }));
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(deviceState.presents.length, 1, '2.2 s hold presents menu strictly once');

      // 5. Hold + slide (away from existing selection handles): arrow cue appears ONLY after slide, arrows sent, 0 menus on release.
      deviceState.presents.length = 0;
      const tSlide = performance.now();
      container.dispatchEvent(makeTouch('touchstart', 260, 10, { timeStamp: tSlide }));
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(document.querySelector('.terminal-arrow-cue'), null, 'no arrow cue before slide');
      container.dispatchEvent(makeTouch('touchmove', 300, 10, { timeStamp: tSlide + 520 }));
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(document.querySelector('.terminal-arrow-cue'), 'arrow cue appears once finger slides');
      container.dispatchEvent(makeTouch('touchend', 300, 10, { timeStamp: tSlide + 550 }));
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(deviceState.presents.length, 0, 'slide-to-arrows must not open edit menu');

      // 6. Non-iOS-App (Android / mobile browser): word touchstart is NOT prevented.
      deviceState.iosApp = false;
      const nonIosStart = makeTouch('touchstart', 30, 10);
      container.dispatchEvent(nonIosStart);
      assert.equal(nonIosStart.defaultPrevented, false, 'non-iOS App must not preventDefault word touchstart');
      container.dispatchEvent(makeTouch('touchend', 30, 10));
    } finally {
      unmount();
    }
  } finally {
    dom.window.close();
    rmSync(fixture, { recursive: true, force: true });
  }
});
