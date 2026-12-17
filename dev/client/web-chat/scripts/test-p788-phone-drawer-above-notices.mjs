import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { chromium, webkit } from 'playwright';

// P788 (Owner 2026-12-10 A): while the phone drawer is open the page-top notices (for example the two provider
// update cards) sit behind the drawer and its backdrop, so the ☰ menu's Logout and Change Password take real clicks.
// The notices are not removed, dismissed or re-timed and come back on top when the drawer closes. Desktop and the
// fixed sidebar are unchanged, and while a confirmation overlay is open the P449 order (notices above it) is kept.
const src = path.resolve(import.meta.dirname, '../src/oysterun');
const client = path.resolve(import.meta.dirname, '../..');
const component = readFileSync(path.join(src, 'OysterunSessionSwitcher.tsx'), 'utf8');
const switcherStyles = readFileSync(path.join(src, 'OysterunSessionSwitcher.css.ts'), 'utf8');
const noticeCss = readFileSync(path.join(client, 'session-data/session-notice.css'), 'utf8');
const overlayCss = readFileSync(path.join(client, 'session-data/oysterun-overlay.css'), 'utf8');
const zOf = (name) => Number(switcherStyles.match(new RegExp(`export const ${name} = style\\(\\{[^}]*?zIndex: (\\d+)`))?.[1]);
const backdropZ = zOf('Backdrop');
const drawerZ = zOf('Drawer');

test('wiring: only the phone drawer state (noticeInDrawer) moves the notice rail; the notice region stays mounted', () => {
  assert.equal(backdropZ, 100);
  assert.equal(drawerZ, 101);
  assert.match(component, /const noticeInDrawer = open && !desktop;/);
  const rail = component.match(/<div\s+className="oysterun-notice-rail"[\s\S]*?<\/div>/)?.[0];
  assert.ok(rail, 'the notice rail is rendered by the switcher');
  assert.match(rail, /data-oysterun-notice-behind-drawer=\{noticeInDrawer \? 'true' : undefined\}/);
  // The shell notices are never conditional on the drawer: they stay mounted, so kept notices and dedupe are untouched.
  assert.match(rail, /\n\s*<OysterunShellNoticeRegion className="" errorClassName="" \/>/);
  assert.match(noticeCss, /\.oysterun-notice-rail \{[^}]*z-index: 330;/);
  const lowered = noticeCss.match(/body:not\(:has\(\.oysterun-overlay-backdrop\)\) \.oysterun-notice-rail\[data-oysterun-notice-behind-drawer="true"\] \{\s*z-index: (\d+);\s*\}/);
  assert.ok(lowered, 'the lowered rule is scoped to the drawer state and to no open overlay');
  assert.ok(Number(lowered[1]) < backdropZ, 'the notices sit below the drawer backdrop');
});

// The page models the switcher's layers with the real notice and overlay CSS and the real drawer z-indexes: a
// full-height phone drawer (with its ☰ menu at the top), its backdrop, and two persistent update notices at the top.
const page = (drawer) => `<!doctype html><html><head><style>
  ${noticeCss}
  ${overlayCss}
  body { margin: 0; font: 15px system-ui, sans-serif; }
  #backdrop { position: fixed; z-index: ${backdropZ}; inset: 0; border: 0; background: rgb(25 24 23 / 32%); }
  #drawer { position: fixed; z-index: ${drawerZ}; top: 0; bottom: 0; left: 0; width: 88vw; background: #fffaf2; }
  #menu { position: absolute; z-index: 20; top: 60px; left: 12px; display: grid; gap: 4px; padding: 8px; background: #fff; }
  #menu button { min-height: 44px; font: inherit; }
</style></head><body>
  ${drawer ? `<button id="backdrop" aria-label="Close sidebar"></button>
  <aside id="drawer"><div id="menu"><button id="change-password">Change Password</button><button id="logout">Logout</button></div></aside>` : ''}
  <div class="oysterun-notice-rail" data-oysterun-notice-context="active" ${drawer ? 'data-oysterun-notice-behind-drawer="true"' : ''}>
    <div class="oysterun-notice" id="claude-update" style="min-height: 140px">Claude Code update available <button id="claude-update-x">×</button></div>
    <div class="oysterun-notice" id="grok-update" style="min-height: 140px">Grok update available</div>
  </div>
  <script>
    window.clicks = [];
    for (const button of document.querySelectorAll('button')) button.addEventListener('click', () => clicks.push(button.id));
    window.topAt = (id) => {
      const rect = document.getElementById(id).getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return hit?.closest('[id]')?.id ?? null;
    };
  </script>
</body></html>`;

for (const [label, browserType] of [['Chromium', chromium], ['WebKit', webkit]]) {
  test(`${label} 390 px: the open drawer menu is above the notices and takes real clicks; closing restores them`, async (t) => {
    const browser = await browserType.launch({ headless: true });
    t.after(() => browser.close());
    const tab = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await tab.setContent(page(true));
    const rail = tab.locator('.oysterun-notice-rail');
    assert.equal(await rail.evaluate((node) => getComputedStyle(node).zIndex), '99');
    // The cards overlap the menu area: without P788 they would take these points.
    const cardBox = await tab.locator('#claude-update').boundingBox();
    const logoutBox = await tab.locator('#logout').boundingBox();
    assert.ok(cardBox.y < logoutBox.y + logoutBox.height && cardBox.y + cardBox.height > logoutBox.y, 'the card overlaps Logout');
    assert.equal(await tab.evaluate(() => topAt('logout')), 'logout');
    assert.equal(await tab.evaluate(() => topAt('change-password')), 'change-password');
    await tab.locator('#change-password').click({ timeout: 3000 });
    await tab.locator('#logout').click({ timeout: 3000 });
    assert.deepEqual(await tab.evaluate(() => clicks), ['change-password', 'logout']);

    // Close the drawer: the same notice nodes are back on top, untouched.
    const before = await tab.evaluate(() => [...document.querySelectorAll('.oysterun-notice')].map((node) => node.id));
    await tab.evaluate(() => {
      document.getElementById('drawer').remove();
      document.getElementById('backdrop').remove();
      document.querySelector('.oysterun-notice-rail').removeAttribute('data-oysterun-notice-behind-drawer');
    });
    assert.equal(await rail.evaluate((node) => getComputedStyle(node).zIndex), '330');
    assert.deepEqual(await tab.evaluate(() => [...document.querySelectorAll('.oysterun-notice')].map((node) => node.id)), before);
    assert.equal(await tab.evaluate(() => topAt('claude-update')), 'claude-update');
    await tab.locator('#claude-update-x').click({ timeout: 3000 });
    assert.equal((await tab.evaluate(() => clicks)).at(-1), 'claude-update-x', 'the × still takes a real click');
  });

  test(`${label} 390 px: with a confirmation overlay open over the drawer, notices stay above the overlay (P449)`, async (t) => {
    const browser = await browserType.launch({ headless: true });
    t.after(() => browser.close());
    const tab = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await tab.setContent(page(true));
    await tab.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<div class="oysterun-overlay-backdrop" id="overlay"><section class="oysterun-overlay" id="overlay-card">Stop this Session?</section></div>');
      document.querySelector('.oysterun-notice-rail').insertAdjacentHTML('afterbegin', '<div class="oysterun-notice oysterun-notice-error" id="overlay-error">Could not stop the Session.</div>');
    });
    const rail = tab.locator('.oysterun-notice-rail');
    assert.equal(await rail.evaluate((node) => getComputedStyle(node).zIndex), '330');
    assert.equal(await tab.evaluate(() => topAt('overlay-error')), 'overlay-error', 'the error notice is readable above the overlay');
    // Overlay closed while the drawer is still open: the notices go back behind the drawer.
    await tab.evaluate(() => document.getElementById('overlay').remove());
    assert.equal(await rail.evaluate((node) => getComputedStyle(node).zIndex), '99');
    assert.equal(await tab.evaluate(() => topAt('logout')), 'logout');
  });

  test(`${label} 1280 px: the fixed sidebar has no drawer state, notices keep z-index 330 and stay on top`, async (t) => {
    const browser = await browserType.launch({ headless: true });
    t.after(() => browser.close());
    const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await tab.setContent(page(false));
    assert.equal(await tab.locator('.oysterun-notice-rail').evaluate((node) => getComputedStyle(node).zIndex), '330');
    assert.equal(await tab.evaluate(() => topAt('claude-update')), 'claude-update');
  });
}
