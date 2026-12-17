import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { chromium } from 'playwright';

// P584 (Owner 2026-11-15, PART 2 walk): the Host Preferences Custom address row on a phone (390) and a desktop (1280).
const componentSource = readFileSync(
  new URL('../src/oysterun/surfaces/settings/ManagedCustomAddress.tsx', import.meta.url),
  'utf8'
);
const sharedFrameSource = readFileSync(
  new URL('../src/oysterun/surfaces/shared/SharedHostFrame.tsx', import.meta.url),
  'utf8'
);
const legacyStylesSource = readFileSync(new URL('../../web/src/styles.css', import.meta.url), 'utf8');
const primaryActionsCss = sharedFrameSource.match(/const HOST_PREFERENCES_PRIMARY_ACTIONS = `([\s\S]*?)`;/)?.[1];

// The markup below mirrors the component; keep them together. 88px = the Host Preferences card insets on a phone
// (the Owner's 402px screenshot shows a 315px field).
for (const className of [
  'p584-custom-address',
  'p584-custom-address-field',
  'p584-custom-address-suffix',
  'p584-custom-address-full',
  'p584-custom-address-copy',
  'p584-custom-address-url',
  'p584-custom-address-full-label',
  'p584-custom-address-domain',
  'p584-custom-address-name',
]) {
  assert.match(componentSource, new RegExp(`className="[^"]*\\b${className}\\b`), `${className} is in the component`);
}

const row = (NAME) => `
  <section id="host-preferences-view">
    <div class="value-stack" style="width: calc(100vw - 88px)">
      <div class="p584-custom-address">
        <div class="p584-custom-address-field">
          <input id="name" type="text" placeholder="my-host" disabled />
          <span class="p584-custom-address-suffix" id="suffix">.tunnel.oysterun.com</span>
        </div>
        <div class="p584-custom-address-full" id="full"><span class="p584-custom-address-full-label" id="label">Full address:</span> <span class="p584-custom-address-url" id="url"><span class="p584-custom-address-name" id="name-part"><span>${NAME}</span></span><b class="p584-custom-address-domain" id="domain">.tunnel.oysterun.com</b></span></div>
        <button class="btn-primary btn-compact settings-copy-url-btn p584-custom-address-copy" id="copy" type="button" disabled>Copy</button>
      </div>
    </div>
  </section>`;

async function measure(browser, width, name = 'my-host') {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  await page.setContent(`
    <style>
      :root { --line: #ddd6cc; --ink: #231c15; --ink-soft: #74685c; --muted: #8b8f97; }
      body { margin: 24px; font: 15px/1.5 system-ui, sans-serif; }
      input { font: inherit; padding: 0 12px; height: 44px; }
      ${legacyStylesSource}
      ${primaryActionsCss}
    </style>${row(name)}`);
  const metrics = await page.evaluate(() => {
    const box = (id) => {
      const node = document.getElementById(id);
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height,
        visible: getComputedStyle(node).display !== 'none' && rect.width > 0, lineHeight: parseFloat(getComputedStyle(node).lineHeight) };
    };
    return { name: box('name'), suffix: box('suffix'), full: box('full'), namePart: box('name-part'), domain: box('domain'), label: box('label'), url: box('url'), copy: box('copy'),
      fullText: document.getElementById('full').innerText.replace(/\s+/g, ' ').trim() };
  });
  await page.close();
  return metrics;
}

test('desktop 1280: one line, suffix to the right of the name without wrapping, Copy on the same line', async (t) => {
  assert.ok(primaryActionsCss, 'the Host Preferences button rule is present');
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const m = await measure(browser, 1280);
  assert.equal(m.suffix.visible, true);
  assert.equal(m.label.visible, false, 'the full-address line is for narrow screens');
  assert.equal(m.url.visible, false);
  assert.ok(m.suffix.height <= m.suffix.lineHeight * 1.5, `suffix is one line (${m.suffix.height}px)`);
  assert.ok(m.suffix.left >= m.name.right - 1, 'suffix sits right of the input');
  assert.ok(Math.abs((m.suffix.top + m.suffix.bottom) / 2 - (m.name.top + m.name.bottom) / 2) < 3, 'suffix is centred with the input');
  assert.ok(m.copy.left >= m.suffix.right - 1 && m.copy.top < m.name.bottom, 'Copy is on the same line, after the suffix');
  assert.ok(m.name.width > 600, `the input keeps most of the row (${m.name.width}px)`);
});

test('phone 390: the name fills the row; below it the "Full address: ..." text with Copy on its right, wrapping beside Copy', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const name of ['my-host', 'jeremy-mac', 'jeremy-macbook-pro-studio-2']) {
    const m = await measure(browser, 390, name);
    assert.equal(m.suffix.visible, false, 'no squeezed suffix next to the input');
    assert.equal(m.full.visible, true);
    assert.equal(m.fullText, `Full address: ${name}.tunnel.oysterun.com`, 'one text block with the label and the whole address');
    assert.ok(m.name.width >= 390 - 88 - 4, `the input fills the row (${m.name.width}px)`);
    assert.ok(m.full.top >= m.name.bottom - 1, 'the text block is below the input');
    assert.ok(m.copy.left >= m.full.right - 1, `${name}: Copy is right of the text block`);
    assert.ok(m.copy.top < m.full.bottom && m.copy.bottom > m.full.top, `${name}: Copy stays beside the text, never below it`);
    assert.ok(Math.abs((m.copy.top + m.copy.bottom) / 2 - (m.full.top + m.full.bottom) / 2) < 3, `${name}: Copy is vertically centred on the text`);
    // Like the design: the line breaks before the domain, never inside a name that fits the column.
    assert.ok(m.domain.height <= m.domain.lineHeight * 1.5, `${name}: the domain is not broken`);
    if (name.length <= 18) assert.ok(m.namePart.height <= m.namePart.lineHeight * 1.5, `${name}: the name is not broken at its hyphen`);
    assert.ok(Math.max(m.namePart.right, m.domain.right) <= m.copy.left + 1, `${name}: nothing runs under Copy`);
  }
});
