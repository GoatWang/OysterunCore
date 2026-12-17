import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// F3 (ROUND_20261205): in iPhone Safari, while the composer has the focus, the focused gap holds the pill reserve and
// the window is panned to its end, so Safari's floating address pill lies over the gap, not the composer's last line.
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro XL) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

function page(userAgent: string, touch: boolean) {
  const dom = new JSDOM('<body><div data-editable-name="RoomInput" tabindex="0"></div><input id="other"></body>');
  const win = dom.window as unknown as Window & typeof globalThis;
  Object.defineProperty(win.navigator, 'userAgent', { configurable: true, value: userAgent });
  Object.defineProperty(win.navigator, 'maxTouchPoints', { configurable: true, value: touch ? 5 : 0 });
  win.matchMedia = ((query: string) => ({ matches: touch && query === '(pointer: coarse)' })) as typeof win.matchMedia;
  const viewport = new win.EventTarget() as VisualViewport & { height: number };
  viewport.height = 746;
  Object.defineProperty(win, 'visualViewport', { configurable: true, value: viewport });
  Object.defineProperty(win.document.documentElement, 'scrollHeight', { configurable: true, value: 746 });
  let scrollY = 0;
  const scrolls: number[] = [];
  Object.defineProperty(win, 'scrollY', { configurable: true, get: () => scrollY });
  win.scrollTo = ((_x: number, y: number) => {
    scrolls.push(y);
    scrollY = y;
  }) as typeof win.scrollTo;
  // jsdom's style object drops custom properties; record what the page sets on the root instead.
  const rootVars = new Map<string, string>();
  const rootStyle = win.document.documentElement.style;
  rootStyle.setProperty = ((name: string, value: string) => void rootVars.set(name, value)) as typeof rootStyle.setProperty;
  rootStyle.removeProperty = ((name: string) => {
    rootVars.delete(name);
    return '';
  }) as typeof rootStyle.removeProperty;
  for (const key of ['window', 'navigator', 'document']) {
    Object.defineProperty(globalThis, key, { configurable: true, value: (win as unknown as Record<string, unknown>)[key] });
  }
  return { dom, win, viewport, scrolls, rootVars };
}

const { installOysterunSafariPillReserve, OYSTERUN_SAFARI_PILL_RESERVE_VAR, OYSTERUN_SAFARI_PILL_RESERVE_PX } =
  await import('../src/oysterun/OysterunSafariPillReserve');

{
  const { dom, win, viewport, scrolls, rootVars } = page(IPHONE, true);
  const dispose = installOysterunSafariPillReserve(win);
  assert.equal(rootVars.get(OYSTERUN_SAFARI_PILL_RESERVE_VAR), `${OYSTERUN_SAFARI_PILL_RESERVE_PX}px`);
  // Keyboard opens while another field has the focus: no pan.
  (win.document.getElementById('other') as HTMLElement).focus();
  viewport.height = 417;
  viewport.dispatchEvent(new win.Event('resize'));
  assert.deepEqual(scrolls, []);
  // The composer has the focus: the visible area is panned to the page end (746 - 417), never past it.
  (win.document.querySelector('[data-editable-name="RoomInput"]') as HTMLElement).focus();
  assert.deepEqual(scrolls, [329]);
  viewport.dispatchEvent(new win.Event('scroll'));
  viewport.dispatchEvent(new win.Event('resize'));
  assert.deepEqual(scrolls, [329], 'already at the end: no further scroll');
  // Safari's own caret reveal pans back up: put the end back.
  Object.defineProperty(win, 'scrollY', { configurable: true, value: 300 });
  viewport.dispatchEvent(new win.Event('scroll'));
  assert.deepEqual(scrolls, [329, 329]);
  dispose();
  assert.equal(rootVars.has(OYSTERUN_SAFARI_PILL_RESERVE_VAR), false);
  dom.window.close();
}

for (const [label, userAgent, touch] of [
  ['Android Chrome', ANDROID, true],
  ['desktop', DESKTOP, false],
] as const) {
  const { dom, win, viewport, scrolls, rootVars } = page(userAgent, touch);
  installOysterunSafariPillReserve(win);
  assert.equal(rootVars.has(OYSTERUN_SAFARI_PILL_RESERVE_VAR), false, label);
  (win.document.querySelector('[data-editable-name="RoomInput"]') as HTMLElement).focus();
  viewport.height = 417;
  viewport.dispatchEvent(new win.Event('resize'));
  assert.deepEqual(scrolls, [], label);
  dom.window.close();
}

// The reserve is part of the focused gap only; the closed-keyboard (unfocused) gap is unchanged; the page installs it.
const css = readFileSync(new URL('../src/app/features/room/RoomViewFloatingComposer.css.ts', import.meta.url), 'utf8');
assert.match(css, /height: 'calc\(env\(safe-area-inset-bottom, 0px\) \+ 10px\)'/);
assert.match(css, /calc\(10px \+ var\(--oysterun-composer-keyboard-lift, 0px\) \+ var\(--oysterun-safari-pill-reserve, 0px\)\)/);
const entry = readFileSync(new URL('../src/matrix-entry.tsx', import.meta.url), 'utf8');
assert.match(entry, /\ninstallOysterunSafariPillReserve\(\);/);
console.log('F3 Safari pill reserve: ok');
