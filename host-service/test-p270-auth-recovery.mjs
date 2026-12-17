// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.env.P270_SOURCE_ROOT || resolve(import.meta.dirname, '..');
const bootstrap = readFileSync(
  resolve(root, 'dev/client/web-chat/capacitor-bootstrap/index.html'),
  'utf8'
);
const auth = readFileSync(
  resolve(root, 'dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx'),
  'utf8'
);

test('P270 native restore remains bounded to the bootstrap and one-time handoff', () => {
  assert.match(bootstrap, /restoreSavedDashboardSession/);
  assert.match(bootstrap, /temporarily_unavailable/);
  assert.match(bootstrap, /bridge_unavailable/);
  assert.match(bootstrap, /unexpected_error/);
  assert.match(bootstrap, /item_not_found/);
  assert.match(bootstrap, /logOutFromSavedRestoreCheck/);
  assert.match(bootstrap, /oysterun_app_handoff/);
  assert.doesNotMatch(bootstrap, /oysterun_token=/);
});

test('P270 retained source guards without equivalent runtime proof', () => {
  assert.match(auth, /fetch\('\/auth\/login'/);
  assert.match(auth, /credentials: 'same-origin'/);
  // P827 allows only the external Cloud account-login redirect; password login and in-app auth recovery never reload/redirect.
  assert.deepEqual(
    auth.match(/window\.location\.(?:assign|replace)\([^)]*\)/g) || [],
    ['window.location.assign(payload.login_url)']
  );
});
