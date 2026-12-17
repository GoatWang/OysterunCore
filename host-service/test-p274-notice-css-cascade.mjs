// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {chromium} from '@playwright/test';

// P274: the separately bundled Sessions surface may load shared CSS last.
// This focused layout fixture checks both real stylesheet orders; it is not HP evidence.
const shared = readFileSync(new URL('../dev/client/session-data/session-notice.css', import.meta.url), 'utf8');
const host = readFileSync(new URL('../dev/client/web/src/styles.css', import.meta.url), 'utf8');
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined});
try {
  for (const width of [390, 1280]) {
    for (const styles of [[shared, host], [host, shared]]) {
      const page = await browser.newPage({viewport: {width, height: 844}});
      await page.setContent(`<style>${styles.join('\n')}</style><div id="app-toast" class="app-toast oysterun-notice" role="status"><span class="oysterun-notice-message">Session marked as unread.</span><div class="oysterun-notice-controls"><button aria-label="Dismiss notice"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div></div>`);
      const result = await page.locator('#app-toast').evaluate(el => {
        const style = getComputedStyle(el);
        return {position: style.position, font: style.fontSize, line: style.lineHeight, rect: el.getBoundingClientRect().toJSON(), target: el.querySelector('button').getBoundingClientRect().toJSON()};
      });
      assert.equal(result.position, 'fixed');
      assert.equal(result.font, '14px');
      assert.equal(result.line, '21px');
      assert.equal(result.rect.left, 12);
      assert.equal(result.rect.right, width - 12);
      assert.ok(result.rect.height >= 44 && result.rect.height <= 60);
      assert.ok(result.rect.bottom < 844);
      assert.equal(result.target.width, 40);
      assert.equal(result.target.height, 40);
      await page.close();
    }
  }
  console.log('P274 CSS cascade PASS: both real stylesheet orders at390/1280 retain fixed placement,current typography and40px target');
} finally {
  await browser.close();
}
