import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const helpersTs = readFileSync(
  join(here, '../src/oysterun/OysterunAccountLoginHelpers.ts'),
  'utf8'
);
const boundaryTsx = readFileSync(
  join(here, '../src/oysterun/OysterunHostAuthBoundary.tsx'),
  'utf8'
);
const boundaryCss = readFileSync(
  join(here, '../src/oysterun/OysterunHostAuthBoundary.css'),
  'utf8'
);

test('P827: OysterunHostAuthBoundary wires minimal login-options, single provider button, URL cleanup, and loop guard', () => {
  // 1. Fetches /auth/login-options and restricts button to allowed origins
  assert.match(boundaryTsx, /fetch\('\/auth\/login-options'/);
  assert.match(helpersTs, /export function isAllowedHostAccountLoginOrigin/);
  assert.match(helpersTs, /hostname\.endsWith\('\.tunnel\.oysterun\.com'\)/);
  assert.match(helpersTs, /hostname === 'localhost' \|\| hostname === '127\.0\.0\.1' \|\| hostname === '::1'/);

  // 2. Immediately strips auto_account_login, host_login_code, and account_login_error via replaceState
  assert.match(helpersTs, /HOST_ACCOUNT_LOGIN_AUTO_PARAM = 'auto_account_login'/);
  assert.match(helpersTs, /HOST_ACCOUNT_LOGIN_CODE_PARAM = 'host_login_code'/);
  assert.match(helpersTs, /HOST_ACCOUNT_LOGIN_ERROR_PARAM = 'account_login_error'/);
  assert.match(boundaryTsx, /window\.history\.replaceState\(data, unused, url\)/);
  assert.match(boundaryTsx, /capturePendingAccountLoginParams\(\)/);

  // 3. One-time loop guard prevents infinite redirect on ?auto_account_login=1 error
  assert.match(helpersTs, /HOST_AUTO_ACCOUNT_LOGIN_GUARD_STORAGE_KEY/);
  assert.match(boundaryTsx, /canTriggerAutoAccountLogin\(pathname\)/);
  assert.match(boundaryTsx, /markAutoAccountLoginAttempted\(pathname\)/);

  // 4. Handshake calls Host endpoints only (never exposes Cloud full-account token in browser)
  assert.match(boundaryTsx, /fetch\('\/auth\/account-login\/start'/);
  assert.match(boundaryTsx, /fetch\('\/auth\/account-login\/complete'/);
  assert.doesNotMatch(boundaryTsx, /oysterun_account_session|oysterun\.account\.session/);

  // 5. Renders single bound provider button (Apple or Google) + OR divider + disabled during gateBlocked
  assert.match(boundaryTsx, /Continue with Apple/);
  assert.match(boundaryTsx, /Continue with Google/);
  assert.match(boundaryTsx, /oysterun-host-login-divider/);
  assert.match(boundaryTsx, /disabled=\{busy \|\| accountBusy \|\| gateBlocked\}/);

  // 6. Zero-PII inline error messages for not_host_owner, oauth_cancelled, account_suspended, host_suspended
  assert.match(helpersTs, /case 'not_host_owner':/);
  assert.match(helpersTs, /case 'oauth_cancelled':/);
  assert.match(helpersTs, /case 'account_suspended':/);
  assert.match(helpersTs, /case 'host_suspended':/);
  assert.match(helpersTs, /This account is not the owner of this Host/);

  // 7. CSS styles full-width 48px provider buttons and OR divider
  assert.match(boundaryCss, /\.oysterun-host-login-provider-btn/);
  assert.match(boundaryCss, /height:\s*48px;/);
  assert.match(boundaryCss, /\.oysterun-host-login-provider-btn\.is-apple/);
  assert.match(boundaryCss, /\.oysterun-host-login-provider-btn\.is-google/);
  assert.match(boundaryCss, /\.oysterun-host-login-divider/);
});
