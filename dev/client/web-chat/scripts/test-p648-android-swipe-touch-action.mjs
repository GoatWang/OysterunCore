// P648: in the Android App the page pans only vertically, so the WebView no longer cancels a sideways drag and the
// right swipe opens the Session drawer (useOysterunCapacitorSwipeBack.ts installOysterunAndroidSwipeTouchAction).
// P794 (Owner 2026-12-10 "both A"): Chrome on Android gets the same; iPhone and desktop keep the default; the drawer's
// Session list does not scroll sideways, so a left swipe on it closes the drawer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

function loadSwipe({ android, ios = false, androidBrowser = false }) {
  const { window } = new JSDOM('<!doctype html><html><body></body></html>');
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(source('oysterun/useOysterunCapacitorSwipeBack.ts'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      module,
      exports: module.exports,
      window,
      document: window.document,
      require: (id) =>
        id === 'react'
          ? { useEffect() {}, useRef: (value) => ({ current: value }) }
          : id === './device/OysterunDevice'
          ? {
              isOysterunAndroidApp: () => android,
              isOysterunAndroidBrowser: () => androidBrowser,
              isOysterunIOSApp: () => ios,
              isOysterunTouchPlatform: () => android || ios || androidBrowser,
            }
          : id === '../../../connectivity/phone-chat-swipe.mjs'
          ? { isPhoneBrowserEdgeSwipeStart: () => false, phoneChatSwipeAction: () => 'none' }
          : (() => {
              throw new Error(`unexpected import ${id}`);
            })(),
    }
  );
  return { ...module.exports, document: window.document };
}

test('the Android App page pans only vertically and keeps pinch zoom', () => {
  const k = loadSwipe({ android: true });
  assert.equal(k.OYSTERUN_ANDROID_PAGE_TOUCH_ACTION, 'pan-y pinch-zoom');
  k.installOysterunAndroidSwipeTouchAction();
  assert.equal(k.document.documentElement.style.touchAction, 'pan-y pinch-zoom');
  assert.equal(k.document.body.style.touchAction, 'pan-y pinch-zoom');
});

test('P794: Chrome and other browsers on Android get the same pan-y pinch-zoom', () => {
  const k = loadSwipe({ android: false, androidBrowser: true });
  k.installOysterunAndroidSwipeTouchAction();
  assert.equal(k.document.documentElement.style.touchAction, 'pan-y pinch-zoom');
  assert.equal(k.document.body.style.touchAction, 'pan-y pinch-zoom');
});

test('the iPhone App, iPhone browsers and desktop browsers keep the default touch behaviour', () => {
  for (const platform of [{ android: false, ios: true }, { android: false }, { android: false, androidBrowser: false }]) {
    const k = loadSwipe(platform);
    k.installOysterunAndroidSwipeTouchAction();
    // jsdom has no touch-action property: unset reads undefined.
    assert.notEqual(k.document.documentElement.style.touchAction, k.OYSTERUN_ANDROID_PAGE_TOUCH_ACTION, JSON.stringify(platform));
    assert.notEqual(k.document.body.style.touchAction, k.OYSTERUN_ANDROID_PAGE_TOUCH_ACTION, JSON.stringify(platform));
  }
});

test('the Chat client installs it at start, next to the Android back key', () => {
  assert.match(
    source('matrix-entry.tsx'),
    // Other start-up installs (P677 composer reveal) may sit between the two.
    /installOysterunAndroidBackKey\(\);\n(?:install\w+\(\);\n){0,4}installOysterunAndroidSwipeTouchAction\(\);/
  );
});

// P794: which browsers count as Android browsers (the real OysterunDevice module, Capacitor reporting web or native).
function loadDevice(native) {
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(source('oysterun/device/OysterunDevice.ts'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      module,
      exports: module.exports,
      require: (id) =>
        id === '@capacitor/core'
          ? { Capacitor: { isNativePlatform: () => native, getPlatform: () => (native ? 'android' : 'web') }, registerPlugin: () => ({}) }
          : id === 'react'
          ? { useEffect() {}, useState: (value) => [value, () => {}] }
          : id === './OysterunDevicePolicy'
          ? {}
          : (() => {
              throw new Error(`unexpected import ${id}`);
            })(),
    }
  );
  return module.exports;
}

test('P794: Android browser detection — Android Chrome yes; iPhone, desktop, Desktop-site mode and the App no', () => {
  const web = loadDevice(false);
  const is = (userAgent) => web.isOysterunAndroidBrowser({ userAgent });
  assert.equal(is('Mozilla/5.0 (Linux; Android 17; Pixel 9 Pro XL) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36'), true);
  assert.equal(is('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'), true, 'Android tablet');
  assert.equal(is('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0 Mobile/15E148 Safari/604.1'), false);
  assert.equal(is('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'), false);
  assert.equal(is('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'), false, 'Chrome Desktop site mode');
  assert.equal(loadDevice(true).isOysterunAndroidBrowser({ userAgent: 'Mozilla/5.0 (Linux; Android 17; Pixel) wv' }), false, 'the App is not a browser');
});

test('P794: the drawer Session list scrolls only vertically (overflow-x hidden), so a left swipe on it closes the drawer', () => {
  const styles = source('oysterun/OysterunSessionSwitcher.css.ts');
  const scroll = styles.match(/export const Scroll = style\(\{([\s\S]*?)\n\}\);/)?.[1];
  assert.ok(scroll, 'Scroll style');
  assert.match(scroll, /overflowY: 'auto'/);
  assert.match(scroll, /overflowX: 'hidden'/);
});
