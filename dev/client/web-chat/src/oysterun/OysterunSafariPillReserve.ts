import { isOysterunNativeApp, isOysterunTouchPlatform } from './device/OysterunDevice';

// F3 (Owner 2026-12-07, ROUND_20261205): with the keyboard open, iOS Safari floats its address pill over the bottom
// of the page, and the pill takes a tap up to about 22 pt above it. Safari reveals the composer's caret just above the
// visible bottom, so a second tap on the last line of a long draft went to Safari, which closed the keyboard instead of
// showing Paste / Select. A larger gap alone is panned away again, because Safari reveals the caret, not the gap.
// While the composer has the focus in iPhone Safari, its focused gap grows by the reserve (RoomViewFloatingComposer
// CSS) and the window is panned to its end, never past it, whenever the visible area changes: the gap, not the last
// line, then lies under the pill. The App, desktop and Android browsers, and the closed-keyboard layout, are unchanged.
export const OYSTERUN_SAFARI_PILL_RESERVE_PX = 14;
export const OYSTERUN_SAFARI_PILL_RESERVE_VAR = '--oysterun-safari-pill-reserve';
const COMPOSER_SELECTOR = '[data-editable-name="RoomInput"]';

export function isOysterunIOSWebBrowser(nav: Navigator = navigator): boolean {
  if (isOysterunNativeApp() || !isOysterunTouchPlatform(nav)) return false;
  return /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

export function panOysterunComposerAbovePill(win: Window = window): boolean {
  const doc = win.document;
  const viewport = win.visualViewport;
  if (!viewport || !doc.activeElement?.matches?.(COMPOSER_SELECTOR)) return false;
  const end = doc.documentElement.scrollHeight - viewport.height;
  if (end - win.scrollY <= 1) return false;
  win.scrollTo(0, end);
  return true;
}

export function installOysterunSafariPillReserve(win: Window = window): () => void {
  if (!isOysterunIOSWebBrowser(win.navigator)) return () => undefined;
  const doc = win.document;
  const viewport = win.visualViewport;
  doc.documentElement.style.setProperty(OYSTERUN_SAFARI_PILL_RESERVE_VAR, `${OYSTERUN_SAFARI_PILL_RESERVE_PX}px`);
  const pan = () => {
    panOysterunComposerAbovePill(win);
  };
  viewport?.addEventListener('resize', pan);
  viewport?.addEventListener('scroll', pan);
  doc.addEventListener('focusin', pan, true);
  return () => {
    doc.documentElement.style.removeProperty(OYSTERUN_SAFARI_PILL_RESERVE_VAR);
    viewport?.removeEventListener('resize', pan);
    viewport?.removeEventListener('scroll', pan);
    doc.removeEventListener('focusin', pan, true);
  };
}
