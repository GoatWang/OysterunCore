import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { chromium } from 'playwright';

const styles = fs.readFileSync(
  path.resolve(import.meta.dirname, '../../web/src/styles.css'),
  'utf8'
);
const widths = [1280, 390];
const executablePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function fixture(page) {
  await page.setContent(`
    <style>
      :root { --topbar-height: 72px; --safe-area-top: 0px; --line: #ddd; }
      ${styles}
    </style>
    <div id="app" style="display:block">
      <div class="app-shell">
        <header class="topbar">Sessions</header>
        <section class="session-notification-region">
          <div class="session-notification-row">Enable Oysterun notifications?</div>
        </section>
        <main class="workspace"><div>No sessions yet</div></main>
        <nav class="bottom-nav">Navigation</nav>
      </div>
    </div>
  `);
}

async function positions(page) {
  return page.evaluate(() => {
    const box = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height };
    };
    return {
      topbar: box('.topbar'),
      notice: box('.session-notification-region'),
      workspace: box('.workspace'),
    };
  });
}

test('initial first-login layout reserves the connection row above notice and workspace', async (t) => {
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await fixture(page);
    const before = await positions(page);
    assert.equal(
      before.notice.top,
      before.topbar.bottom + 30,
      `${width}px reserves the 30px connection row before it mounts`
    );
    assert.equal(
      before.notice.bottom,
      before.workspace.top,
      `${width}px notification prompt stays immediately above workspace`
    );
    await page.close();
  }
});

test('late connection-row mount leaves notification and content positions unchanged', async (t) => {
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await fixture(page);
    const before = await positions(page);
    await page.locator('.topbar').evaluate((topbar) => {
      const status = document.createElement('div');
      status.className = 'dashboard-connection-status';
      status.textContent = 'Connected';
      topbar.after(status);
    });
    const after = await positions(page);
    assert.deepEqual(
      { noticeTop: after.notice.top, workspaceTop: after.workspace.top },
      { noticeTop: before.notice.top, workspaceTop: before.workspace.top },
      `${width}px prompt and workspace do not jump when connection status mounts`
    );
    await page.close();
  }
});
