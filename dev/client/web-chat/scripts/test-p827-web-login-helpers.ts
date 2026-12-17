import assert from 'node:assert/strict';
import {
  consumeAccountLoginParamsFromUrl,
  formatAccountLoginErrorMessage,
  isAllowedHostAccountLoginOrigin,
} from '../src/oysterun/OysterunAccountLoginHelpers';

// 1. Origin allowlist checks
assert.equal(isAllowedHostAccountLoginOrigin('https://demo-host.tunnel.oysterun.com'), true);
assert.equal(isAllowedHostAccountLoginOrigin('https://oysterun.com'), true);
assert.equal(isAllowedHostAccountLoginOrigin('http://localhost:8802'), true);
assert.equal(isAllowedHostAccountLoginOrigin('http://127.0.0.1:9911'), true);
assert.equal(isAllowedHostAccountLoginOrigin('http://[::1]:9911'), true);

assert.equal(isAllowedHostAccountLoginOrigin('http://192.168.1.42:8802'), false);
assert.equal(isAllowedHostAccountLoginOrigin('http://10.0.0.5:8802'), false);
assert.equal(isAllowedHostAccountLoginOrigin('https://my-custom-domain.example.com'), false);
assert.equal(isAllowedHostAccountLoginOrigin('http://demo-host.tunnel.oysterun.com'), false);
assert.equal(isAllowedHostAccountLoginOrigin('not-a-url'), false);

// 2. Immediate URL parameter cleanup via replaceState while preserving other params & hash
const replaced: string[] = [];
const capturedAuto = consumeAccountLoginParamsFromUrl(
  {
    pathname: '/app/sessions',
    search: '?auto_account_login=1&filter=active',
    hash: '#top',
  },
  (_data, _unused, url) => replaced.push(String(url))
);
assert.deepEqual(capturedAuto, {
  autoAccountLogin: true,
  hostLoginCode: null,
  accountLoginError: null,
});
assert.deepEqual(replaced, ['/app/sessions?filter=active#top']);

replaced.length = 0;
const capturedCode = consumeAccountLoginParamsFromUrl(
  {
    pathname: '/app/sessions',
    search: '?host_login_code=one-time-code-xyz',
    hash: '',
  },
  (_data, _unused, url) => replaced.push(String(url))
);
assert.deepEqual(capturedCode, {
  autoAccountLogin: false,
  hostLoginCode: 'one-time-code-xyz',
  accountLoginError: null,
});
assert.deepEqual(replaced, ['/app/sessions']);

replaced.length = 0;
const capturedErr = consumeAccountLoginParamsFromUrl(
  {
    pathname: '/app',
    search: '?account_login_error=not_host_owner',
    hash: '',
  },
  (_data, _unused, url) => replaced.push(String(url))
);
assert.deepEqual(capturedErr, {
  autoAccountLogin: false,
  hostLoginCode: null,
  accountLoginError: 'not_host_owner',
});
assert.deepEqual(replaced, ['/app']);

// No-op when none of the P827 params are present
replaced.length = 0;
const capturedNone = consumeAccountLoginParamsFromUrl(
  { pathname: '/app/sessions', search: '?view=all', hash: '' },
  (_data, _unused, url) => replaced.push(String(url))
);
assert.deepEqual(capturedNone, {
  autoAccountLogin: false,
  hostLoginCode: null,
  accountLoginError: null,
});
assert.equal(replaced.length, 0);

// 3. Zero-PII inline error messages
assert.equal(
  formatAccountLoginErrorMessage('not_host_owner', 'apple'),
  'This account is not the owner of this Host. Sign in with the bound Apple account or use the Host password.'
);
assert.equal(
  formatAccountLoginErrorMessage('not_host_owner', 'google'),
  'This account is not the owner of this Host. Sign in with the bound Google account or use the Host password.'
);
assert.equal(formatAccountLoginErrorMessage('oauth_cancelled'), 'Sign-in was cancelled.');
assert.match(formatAccountLoginErrorMessage('account_suspended'), /suspended/i);
assert.match(formatAccountLoginErrorMessage('host_suspended'), /suspended/i);

console.log('P827 web login helper tests passed');
