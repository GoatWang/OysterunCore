import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { chromium } from 'playwright';
import { deriveSessionSwitcherViewportBounds } from '../../connectivity/session-switcher-state.mjs';

// P526: every page title bar in the Chat layout (first-level pages with the sidebar toggle, second-level pages
// with ←) and the sidebar top bar have the Chat title bar's 54px height and padding, at 1280 and 390 wide; the
// phone drawer starts below the bar. The page bars are mounted with the built app CSS and their real parent
// classes; the beta.32 Host-page styles are scoped the way SharedHostFrame injects them.
const chat = path.resolve(import.meta.dirname, '..');
const assets = path.join(chat, 'dist/assets');
const builtCss = fs
  .readdirSync(assets)
  .filter((name) => name.endsWith('.css'))
  .map((name) => fs.readFileSync(path.join(assets, name), 'utf8'));
assert.ok(builtCss.length > 0, `no built CSS in ${assets}; build the web chat first`);
const hostPageStyles = fs
  .readFileSync(path.resolve(chat, '../web/src/styles.css'), 'utf8')
  .replace(/:root\s*\{/g, '& {')
  .replace(/html\s*,\s*body\s*\{/g, '& {');
const source = (relative) => fs.readFileSync(path.join(chat, relative), 'utf8');
const executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CHAT_BAR = 54;

const bar = (headerClass, title) =>
  `<header class="${headerClass}"><button type="button" style="width:44px;height:44px">|&lt;</button>` +
  `<div class="topbar-title"><strong>${title}</strong><span>Subtitle</span></div></header>`;
// Parent classes as rendered by each page (read from the running pages).
const PAGES = {
  'Host Preferences / Session Setup / Token Usage / Folder Sessions / Voice Input Usage':
    `<div class="oysterun-shared-host-shell"><div id="app" style="display:block"><div class="app-shell">${bar('topbar', 'Host Preferences')}<main class="workspace"></main></div></div></div>`,
  'Scheduler': `<div class="oysterun-shared-host-shell"><div id="app" style="display:block"><div class="app-shell">${bar('topbar scheduler-mode', 'Scheduler')}</div></div></div>`,
  'Mail': `<div class="p273-mail">${bar('topbar', 'Mail')}</div>`,
  'Mail message': `<div class="p273-mail">${bar('topbar mail-detail-mode', 'Email')}</div>`,
  'Web / Browser': `<div class="p273-mail p273-standalone">${bar('topbar', 'Web')}</div>`,
  'Terminal / Change Password': `<div class="oysterun-utility-surface oysterun-terminal-surface">${bar('utility-topbar', 'Terminal')}</div>`,
  'Explorer / Folder Picker': `<div class="oysterun-session-surface oysterun-explorer-surface oysterun-standalone-browse">${bar('oysterun-explorer-topbar oysterun-standalone-browse-topbar', 'Explorer')}</div>`,
  'Session Explorer': `<div class="oysterun-session-surface oysterun-explorer-surface">${bar('oysterun-explorer-topbar', 'Explorer')}</div>`,
  'Session Profile': `<div class="oysterun-session-surface oysterun-profile-surface">${bar('oysterun-profile-topbar', 'Profile')}</div>`,
  'Session Loop': `<div class="oysterun-session-surface oysterun-loop-surface">${bar('oysterun-loop-topbar', 'Loop')}</div>`,
};

async function measure(page, markup) {
  await page.setContent(`<!doctype html><html><head>
    <style>${builtCss.join('\n')}</style>
    <style>.oysterun-shared-host-shell { ${hostPageStyles} }</style>
  </head><body class="oysterun-theme">${markup}</body></html>`);
  return page.evaluate(() => {
    const header = document.querySelector('header');
    const style = getComputedStyle(header);
    return {
      height: header.getBoundingClientRect().height,
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' '),
    };
  });
}

test('the Chat title bar the pages follow is 54px (16px left / 8px right, 8px left on phones)', () => {
  const pageStyle = source('src/app/components/page/style.css.ts');
  assert.match(pageStyle, /const pageHeaderHeight = toRem\(54\);/);
  assert.match(pageStyle, /export const PageHeader = recipe\(\{\s*base: \{\s*minHeight: pageHeaderMinHeightWithSafeArea,\s*paddingTop: iOSSafeAreaTop,\s*paddingLeft: config\.space\.S400,\s*paddingRight: config\.space\.S200,/);
});

test('every first- and second-level page title bar is 54px with the Chat bar padding at 1280 and 390', async (t) => {
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  for (const [width, padding] of [
    [1280, '0px 8px 0px 16px'],
    [390, '0px 8px 0px 8px'],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    for (const [name, markup] of Object.entries(PAGES)) {
      const result = await measure(page, markup);
      assert.deepEqual(result, { height: CHAT_BAR, padding }, `${name} at ${width}px`);
    }
    await page.close();
  }
});

// P535: on a phone the drawer now covers the full height (test-p535-phone-drawer-full-height.mjs); a tablet drawer
// still starts below every title bar.
test('the sidebar top bar is 54px and the tablet drawer starts below every title bar', () => {
  const switcher = source('src/oysterun/OysterunSessionSwitcher.css.ts');
  assert.match(switcher, /export const Heading = style\(\{\s*minHeight: 54,[\s\S]*?padding: '5px 10px 5px 18px',/);
  assert.match(switcher, /gridTemplateRows: '54px minmax\(0, 1fr\)'/);
  const { top } = deriveSessionSwitcherViewportBounds({ viewport: { offsetTop: 0, height: 844 }, innerHeight: 844, headerHeight: 56 });
  assert.ok(top >= CHAT_BAR, `drawer top ${top} must not cover a ${CHAT_BAR}px title bar`);
});
