// P635: in the Android App a reply counts as read only while the App's window has the focus (recents overview and
// notification shade keep the page visible and focused).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (path) => readFileSync(join(root, path), 'utf8');

async function loadModule() {
  const fixture = mkdtempSync(join(root, 'node_modules/.p635-'));
  try {
    const out = join(fixture, 'focus.mjs');
    await build({
      entryPoints: [join(root, 'src/oysterun/OysterunNativeWindowFocus.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      outfile: out,
      logLevel: 'silent',
    });
    return await import(out);
  } finally {
    // The module is already imported; the file is not needed any more.
    process.on('exit', () => rmSync(fixture, { recursive: true, force: true }));
  }
}

function installDom({ visibility = 'visible', hasFocus = true } = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://task.invalid/app', runScripts: 'outside-only' });
  const state = { visibility, hasFocus };
  Object.defineProperty(dom.window.document, 'visibilityState', { get: () => state.visibility });
  dom.window.document.hasFocus = () => state.hasFocus;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  return { dom, state };
}

// The exact script MainActivity.onWindowFocusChanged sends to the page, for a given focus.
function nativeScript(hasFocus) {
  const java = read('android/app/src/main/java/com/oysterun/app/MainActivity.java');
  const match = java.match(/evaluateJavascript\(\s*("window\.__oysterunNativeWindowFocused="[\s\S]*?\+ hasFocus \+[\s\S]*?"\}\}\)\)"),\s*null/);
  assert.ok(match, 'MainActivity sends the window focus to the page');
  const expression = match[1].replace(/\s*\+\s*hasFocus\s*\+\s*/g, ` + ${hasFocus} + `).replace(/\n\s*/g, ' ');
  // eslint-disable-next-line no-new-func
  return new Function(`return ${expression};`)();
}

test('reader focus needs a visible, focused page and the native window focus', async () => {
  const { dom, state } = installDom();
  const focus = await loadModule();
  assert.equal(focus.oysterunPageHasReaderFocus(), true, 'browser / iPhone: no native event, page decides');

  const events = [];
  dom.window.addEventListener(focus.OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, (event) => events.push(event.detail.focused));
  dom.window.eval(nativeScript(false));
  assert.deepEqual(events, [false]);
  assert.equal(focus.isOysterunNativeWindowFocused(), false);
  assert.equal(
    focus.oysterunPageHasReaderFocus(),
    false,
    'recents overview / notification shade: page still visible and focused, but not read'
  );

  dom.window.eval(nativeScript(true));
  assert.deepEqual(events, [false, true]);
  assert.equal(focus.oysterunPageHasReaderFocus(), true, 'back in the App');

  state.visibility = 'hidden';
  assert.equal(focus.oysterunPageHasReaderFocus(), false, 'Home / another App: hidden page');
  state.visibility = 'visible';
  state.hasFocus = false;
  assert.equal(focus.oysterunPageHasReaderFocus(), false, 'desktop: another window has the focus');
});

test('every read decision in the Chat uses the reader focus', () => {
  const timeline = read('src/app/features/room/RoomTimeline.tsx');
  assert.match(timeline, /documentHasFocus: document\.hasFocus\(\) && isOysterunNativeWindowFocused\(\),/);
  assert.match(timeline, /dispatchEpoch !== eligibilityEpoch \|\|\s*!oysterunPageHasReaderFocus\(\)/);
  assert.match(timeline, /if \(!oysterunPageHasReaderFocus\(\)\) \{\s*eligibilityEpoch \+= 1;/);
  assert.match(timeline, /window\.addEventListener\(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, eligibilityChange\)/);
  assert.match(timeline, /window\.removeEventListener\(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, eligibilityChange\)/);
  // P783: the read decision also requires the Chat to be the shown page; reader focus is still required.
  assert.match(timeline, /if \(chatVisibleRef\.current && oysterunPageHasReaderFocus\(\) && \(!unreadInfo \|\| mEvt\.getSender\(\) === mx\.getUserId\(\)\)\)/);
  assert.match(timeline, /if \(oysterunPageHasReaderFocus\(\)\) \{\s*tryAutoMarkAsRead\(\);/);
  // The only bare document.hasFocus() left is the diagnostic field and the visibility probe's own input.
  const bare = timeline.match(/document\.hasFocus\(\)/g) ?? [];
  assert.equal(bare.length, 2, 'diagnostics plus the ack decision input combined with the native focus');

  const hook = read('src/app/hooks/useDocumentFocusChange.ts');
  assert.match(hook, /let localFocus = oysterunPageHasReaderFocus\(\);/);
  assert.match(hook, /window\.addEventListener\(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, handleFocus\)/);
  assert.match(hook, /window\.removeEventListener\(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT, handleFocus\)/);
});

test('the iPhone App tells the page its active state the same way', () => {
  const ios = read('ios/App/App/MainViewController.swift');
  assert.match(ios, /installWindowFocusSignal\(\)/);
  assert.match(ios, /UIApplication\.willResignActiveNotification, false\), \(UIApplication\.didBecomeActiveNotification, true\)/);
  assert.match(ios, /window\.__oysterunNativeWindowFocused=\\\(focused\);window\.dispatchEvent\(new CustomEvent\('oysterun-native-window-focus'/);
});
