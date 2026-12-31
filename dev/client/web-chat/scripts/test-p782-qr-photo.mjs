import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { chromium } from '@playwright/test';
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js';

const require = createRequire(import.meta.url);
const bootstrap = new URL('../capacitor-bootstrap/', import.meta.url);
const origin = 'https://scanner.invalid';
const payload = JSON.stringify({ u: origin, b: 'fixture-token' });

test('an unreadable photo can be retried and both scanner inputs reach the same QR login', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const logins = [];
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin);
      if (url.pathname === '/auth/login') {
        logins.push(route.request().postDataJSON());
        return route.fulfill({ status: 401, json: {} });
      }
      if (url.pathname === '/jsQR.js') return route.fulfill({ path: require.resolve('jsqr') });
      if (url.pathname.endsWith('-config.js')) return route.fulfill({ body: '' });
      if (url.pathname === '/routec/matrix/client-auth-loss-diagnostic') return route.fulfill({ json: {} });
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      return route.fulfill({ body: await readFile(new URL(file, bootstrap)), contentType: file.endsWith('.js') ? 'application/javascript' : 'text/html' });
    });
    await page.addInitScript(() => {
      // Exercise the software fallback even when a native detector exists.
      window.BarcodeDetector = class { async detect() { throw new Error('unsupported'); } };
    });
    await page.goto(origin);
    // P805 / P902: fresh unauthenticated start opens Find a Host; QR scanner is available from manual entry too.
    await page.getByRole('button', { name: 'Enter Host URL manually ›' }).click();
    await page.getByRole('button', { name: 'Scan QR Code' }).click();
    const qr = new QRCode(-1, 1);
    qr.addData(payload);
    qr.make();
    for (const modules of [[], qr.modules]) {
      const png = await page.evaluate(rows => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = (rows.length + 8) * 8;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'black';
        rows.forEach((row, y) => row.forEach((dark, x) => {
          if (dark) ctx.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8);
        }));
        return canvas.toDataURL().split(',')[1];
      }, modules);
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Choose from photos' }).click();
      await (await chooser).setFiles({ name: 'selected.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
      if (!modules.length) {
        await page.getByText('No readable QR code in this photo. Try another.').waitFor();
        assert.deepEqual(logins, []);
      }
    }
    await page.getByText('Host reached, but this setup QR was rejected or expired.').waitFor();
    assert.deepEqual(logins, [{ bootstrap_token: 'fixture-token' }]);
    await page.evaluate(value => {
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement('canvas');
        const stream = canvas.captureStream();
        canvas.getContext('2d').fillRect(0, 0, 1, 1);
        return stream;
      };
      window.BarcodeDetector = class { async detect(source) { return source instanceof HTMLVideoElement ? [{ rawValue: value }] : []; } };
    }, payload);
    const cameraLogin = page.waitForRequest(req => req.url() === origin + '/auth/login');
    await page.getByRole('button', { name: 'Scan QR Code' }).click();
    assert.deepEqual((await cameraLogin).postDataJSON(), logins[0]);
  } finally {
    await browser.close();
  }
});
