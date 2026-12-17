import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { chromium, webkit } from 'playwright';

// P795 (Owner 2026-12-10 A): in Host Preferences a disabled or read-only field without a value shows its hint
// (Custom address during the 24-hour wait: the current name; Cloud unavailable: "my-host") in the same grey as an
// enabled field's hint, not in --ink like a typed value. Read-only fields with a real value keep --ink (P75).
const stylesSource = readFileSync(new URL('../../web/src/styles.css', import.meta.url), 'utf8');
const inkHex = stylesSource.match(/--ink:\s*(#[0-9a-f]{6})/i)?.[1];

const page = `
  <div class="settings-list-page">
    <input id="enabled" type="text" placeholder="r1206walk2" />
    <div class="p584-custom-address">
      <div class="p584-custom-address-field" id="field-disabled">
        <input id="disabled" type="text" placeholder="r1206walk2" disabled />
        <span class="p584-custom-address-suffix">.tunnel.oysterun.com</span>
      </div>
    </div>
    <div class="p584-custom-address">
      <div class="p584-custom-address-field" id="field-enabled">
        <input id="enabled-in-field" type="text" placeholder="my-host" />
        <span class="p584-custom-address-suffix">.tunnel.oysterun.com</span>
      </div>
    </div>
    <input id="cloud-unavailable" type="text" placeholder="my-host" disabled />
    <input id="readonly-empty" type="text" placeholder="hint" readonly />
    <input id="local-address" type="text" value="http://192.168.1.20:9478" readonly />
    <input id="managed-endpoint" type="text" value="https://h-example.tunnel.oysterun.com" disabled />
  </div>`;

function rgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

async function read(browserType) {
  const browser = await browserType.launch({ headless: true });
  try {
    const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await tab.setContent(`<style>${stylesSource}</style>${page}`);
    const result = await tab.evaluate(() => {
      const hint = (id) => {
        const style = getComputedStyle(document.getElementById(id), '::placeholder');
        return { color: style.color, fill: style.webkitTextFillColor };
      };
      const text = (id) => {
        const style = getComputedStyle(document.getElementById(id));
        return { color: style.color, fill: style.webkitTextFillColor };
      };
      const background = (id) => getComputedStyle(document.getElementById(id)).backgroundColor;
      return {
        enabled: hint('enabled'),
        disabled: hint('disabled'),
        cloudUnavailable: hint('cloud-unavailable'),
        readonlyEmpty: hint('readonly-empty'),
        localAddress: text('local-address'),
        managedEndpoint: text('managed-endpoint'),
        disabledInput: background('disabled'),
        disabledField: background('field-disabled'),
        enabledField: background('field-enabled'),
        enabledInput: background('enabled-in-field'),
        pixels: {},
      };
    });
    // WebKit's getComputedStyle(el, '::placeholder') returns the element style, so also measure the drawn text:
    // the darkest pixel of each field's glyphs, decoded by the browser itself.
    const darkest = async (id) => {
      const png = (await tab.locator(`#${id}`).screenshot()).toString('base64');
      return tab.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
        let best = 255;
        for (let index = 0; index < pixels.length; index += 4) {
          best = Math.min(best, Math.round(0.299 * pixels[index] + 0.587 * pixels[index + 1] + 0.114 * pixels[index + 2]));
        }
        return best;
      }, png);
    };
    for (const id of ['enabled', 'disabled', 'cloud-unavailable', 'readonly-empty', 'local-address']) {
      result.pixels[id] = await darkest(id);
    }
    return result;
  } finally {
    await browser.close();
  }
}

for (const [label, browserType] of [['Chromium', chromium], ['WebKit', webkit]]) {
  test(`${label}: a disabled or read-only empty field shows its hint in the enabled hint grey; values keep --ink`, async () => {
    assert.ok(inkHex, '--ink is defined');
    const ink = rgb(inkHex);
    const m = await read(browserType);
    if (browserType === chromium) {
      assert.notEqual(m.enabled.color, ink, 'the enabled hint is the browser grey, not --ink');
      for (const key of ['disabled', 'cloudUnavailable', 'readonlyEmpty']) {
        assert.equal(m[key].color, m.enabled.color, `${key} hint colour equals the enabled hint`);
        assert.equal(m[key].fill, m.enabled.color, `${key} hint fill equals the enabled hint (not inherited --ink)`);
      }
    }
    // Drawn text, both engines: the hints are as light as the enabled hint; a real value is drawn in --ink.
    const inkLuma = Math.round(0.299 * Number.parseInt(inkHex.slice(1, 3), 16) + 0.587 * Number.parseInt(inkHex.slice(3, 5), 16) + 0.114 * Number.parseInt(inkHex.slice(5, 7), 16));
    assert.ok(m.pixels.enabled > inkLuma + 60, `the enabled hint is light (${m.pixels.enabled})`);
    for (const id of ['disabled', 'cloud-unavailable', 'readonly-empty']) {
      assert.ok(Math.abs(m.pixels[id] - m.pixels.enabled) <= 12, `${id} hint drawn like the enabled hint (${m.pixels[id]} vs ${m.pixels.enabled})`);
    }
    assert.ok(m.pixels['local-address'] <= inkLuma + 12, `a read-only value is drawn in --ink (${m.pixels['local-address']})`);
    for (const key of ['localAddress', 'managedEndpoint']) {
      assert.equal(m[key].color, ink, `${key} value colour stays --ink`);
      assert.equal(m[key].fill, ink, `${key} value fill stays --ink`);
    }
    assert.equal(m.disabledInput, 'rgb(251, 248, 242)', 'a disabled field keeps the P75 disabled background');
    assert.equal(m.disabledField, m.disabledInput, 'the whole Custom address box (with the suffix) matches the disabled field');
    assert.equal(m.enabledField, 'rgb(255, 255, 255)', 'an enabled Custom address box stays white');
    assert.equal(m.enabledInput, 'rgb(255, 255, 255)');
  });
}
