import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { deriveSessionSwitcherViewportBounds } from '../../connectivity/session-switcher-state.mjs';

// P535 (Owner 2026-11-14, walk case 21): on a phone the open sidebar drawer covers the whole screen height (its own
// ☰ ↻ ✕ bar is the top, below the iOS safe area; the page title bar and |< are under it); the width is unchanged.
// A tablet drawer still starts below the 56px title bar; the desktop sidebar is unchanged.
const src = path.resolve(import.meta.dirname, '../src/oysterun');
const component = readFileSync(path.join(src, 'OysterunSessionSwitcher.tsx'), 'utf8');
const styles = readFileSync(path.join(src, 'OysterunSessionSwitcher.css.ts'), 'utf8');

test('the bounds a tablet uses are unchanged; a phone drawer takes no measured top or height', () => {
  assert.deepEqual(
    deriveSessionSwitcherViewportBounds({ viewport: { offsetTop: 0, height: 1024 }, innerHeight: 1024 }),
    { top: 56, height: 968, bottomInset: 0 },
  );
  // The iOS App's visual viewport is shorter than the page (measured: drawer ended 69pt above the bottom), so the
  // phone drawer is pinned to the screen edges instead.
  assert.match(component, /\.\.\.\(phone \? \{\} : \{ top: viewportBounds\.top, height: viewportBounds\.height \}\),/);
});

test('wiring: only a phone (ScreenSize.Mobile) uses the full-height drawer, safe area padding and full backdrop', () => {
  assert.match(component, /const phone = screenSize === ScreenSize\.Mobile;/);
  assert.match(component, /className=\{classNames\(css\.Backdrop, phone && css\.PhoneBackdrop\)\}/);
  assert.match(component, /className=\{classNames\(css\.Drawer, desktop && css\.DesktopSidebar, phone && css\.PhoneDrawer\)\}/);
  assert.match(styles, /export const PhoneDrawer = style\(\{\s*top: 0,\s*bottom: 0,\s*height: 'auto',\s*paddingTop: 'env\(safe-area-inset-top, 0px\)',\s*\}\);/);
  assert.match(styles, /export const PhoneBackdrop = style\(\{\s*inset: 0,\s*\}\);/);
  // Tablet keeps the drawer and backdrop below the title bar; the phone styles come after and override them.
  assert.match(styles, /export const Drawer = style\(\{\s*position: 'fixed',\s*zIndex: 101,\s*top: 56,/);
  assert.match(styles, /export const Backdrop = style\(\{\s*position: 'fixed',\s*zIndex: 100,\s*inset: '56px 0 0',/);
  assert.ok(styles.indexOf('export const PhoneDrawer') > styles.indexOf('export const Drawer = style'));
  assert.ok(styles.indexOf('export const PhoneBackdrop') > styles.indexOf('export const Backdrop = style'));
});
