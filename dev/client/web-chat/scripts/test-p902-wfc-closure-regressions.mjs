import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

import { P851ZeroTrustAuthService } from '../../../../host-service/p851-zero-trust-auth.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const chatDir = join(here, '..');
const bootstrapHtml = readFileSync(join(chatDir, 'capacitor-bootstrap/index.html'), 'utf8');
const navigationJs = readFileSync(
  join(chatDir, 'capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'),
  'utf8'
);

const ACCOUNT_SESSION_KEY = 'oysterun.account.session.v1';
const ACCOUNT_PENDING_BIND_QR_KEY = 'oysterun.account.pending_bind_qr.v1';
const NATIVE_DEVICE_KEYS_STORAGE_KEY = 'oysterun.p851.native_device_creds.v1';

async function flush(n = 30) {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
  await new Promise((resolve) => globalThis.setTimeout(resolve, 15));
  for (let i = 0; i < n; i += 1) await Promise.resolve();
}

function generateEcP256KeyPair() {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = pair.publicKey.export({ type: 'spki', format: 'der' });
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const spkiBase64 = Buffer.from(spkiDer).toString('base64');
  return { pair, publicKeyPem, spkiBase64 };
}

function mountBootstrap({
  platform = 'android',
  native = true,
  session = null,
  savedTargets = null,
  nativeDeviceKeys = null,
  pendingBindQr = null,
  responder = null,
  qrScanResult = null,
} = {}) {
  const virtualConsole = new VirtualConsole();
  const navigationErrors = [];
  virtualConsole.on('jsdomError', (err) => {
    navigationErrors.push(String(err?.message || err));
  });
  const dom = new JSDOM(bootstrapHtml, {
    url: 'https://bootstrap.invalid/index.html',
    runScripts: 'outside-only',
    virtualConsole,
  });
  const w = dom.window;
  if (!w.TextEncoder) w.TextEncoder = globalThis.TextEncoder;
  if (!w.TextDecoder) w.TextDecoder = globalThis.TextDecoder;
  Object.defineProperty(w, 'crypto', { configurable: true, value: globalThis.crypto });
  const fetches = [];
  const allowedOrigins = [];
  const deviceKeyCalls = { ensureHostKey: 0, signPayload: 0, deleteHostKey: 0 };
  const pushPairCalls = [];
  let savedRecords = savedTargets ? JSON.stringify(savedTargets) : null;
  const storedTokens = new Map();
  const ecKey = generateEcP256KeyPair();

  w.HTMLElement.prototype.getClientRects = function getClientRects() {
    if (this.hidden || this.closest('[hidden], [inert], [aria-hidden="true"]')) return [];
    return [{ width: 40, height: 40, top: 0, left: 0, right: 40, bottom: 40 }];
  };

  let currentQrScan = qrScanResult;
  let scanEmitted = false;
  let rafId = 0;
  const cancelledRaf = new Set();
  w.navigator.mediaDevices = {
    getUserMedia: async () => {
      scanEmitted = false;
      return { getTracks: () => [{ stop() {} }] };
    },
  };
  w.HTMLVideoElement.prototype.play = async () => {};
  w.requestAnimationFrame = (cb) => {
    const id = ++rafId;
    if (scanEmitted) return id;
    Promise.resolve().then(() => {
      if (!cancelledRaf.has(id)) void cb();
    });
    return id;
  };
  w.cancelAnimationFrame = (id) => {
    cancelledRaf.add(id);
  };
  w.BarcodeDetector = class {
    async detect() {
      if (scanEmitted || !currentQrScan) return [];
      scanEmitted = true;
      return [{ rawValue: currentQrScan }];
    }
  };

  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = {
    defaultHostOrigin: '',
    hostTargetStorageKey: 'oysterun.stage1.host_target.v1',
    installHelpUrl: 'https://oysterun.com/getting-started/',
    cloudBackendUrl: 'https://api.oysterun.com',
  };

  let appStateListener = null;
  let appUrlOpenListener = null;

  w.Capacitor = {
    isNativePlatform: () => native,
    getPlatform: () => platform,
    Plugins: {
      App: {
        addListener: async (name, cb) => {
          if (name === 'appStateChange') appStateListener = cb;
          if (name === 'appUrlOpen') appUrlOpenListener = cb;
          return { remove() {} };
        },
        minimizeApp: async () => {},
      },
      Browser: {
        open: async () => {},
        close: async () => {},
      },
      OysterunAppHosts: {
        loadPairings: async () => ({ records: savedRecords }),
        savePairings: async ({ records }) => {
          savedRecords = records;
          return { ok: true };
        },
        bindPair: async () => ({ bound: true }),
        allow: async ({ origin, hostId }) => {
          allowedOrigins.push({ origin, hostId });
          return { allowed: true };
        },
      },
      OysterunDashboardAuth: {
        load: async ({ origin }) => {
          const tok = storedTokens.get(origin) || '';
          return tok ? { status: 'success_with_token', token: tok } : { status: 'item_not_found', token: '' };
        },
        save: async ({ origin, token }) => {
          storedTokens.set(origin, token);
          return { status: 'saved' };
        },
        clear: async ({ origin }) => {
          storedTokens.delete(origin);
          return { status: 'cleared' };
        },
      },
      OysterunDeviceKey: {
        ensureHostKey: async ({ hostId }) => {
          deviceKeyCalls.ensureHostKey += 1;
          return {
            hardwareBacked: true,
            hostId,
            publicKeyPem: ecKey.publicKeyPem,
            spkiBase64: ecKey.spkiBase64,
          };
        },
        hasHostKey: async ({ hostId }) => {
          const raw = w.localStorage.getItem(NATIVE_DEVICE_KEYS_STORAGE_KEY);
          const map = raw ? JSON.parse(raw) : {};
          const entry = map[hostId];
          return entry
            ? {
                exists: true,
                hardwareBacked: true,
                credentialId: entry.credential_id,
                publicKeyPem: ecKey.publicKeyPem,
              }
            : { exists: false, hardwareBacked: true, credentialId: null };
        },
        signPayload: async ({ payloadBase64 }) => {
          deviceKeyCalls.signPayload += 1;
          const payloadBuf = Buffer.from(payloadBase64, 'base64');
          const sig = crypto.sign('sha256', payloadBuf, ecKey.pair.privateKey);
          return {
            hardwareBacked: true,
            signatureBase64Url: sig.toString('base64url'),
          };
        },
        deleteHostKey: async () => {
          deviceKeyCalls.deleteHostKey += 1;
          return { deleted: true };
        },
      },
      OysterunPushRegistration: {
        pairHostPush: async (args) => {
          pushPairCalls.push(args);
          return { paired: true };
        },
      },
      CapacitorBarcodeScanner: {
        scanBarcode: async () => {
          if (!currentQrScan) throw new Error('cancelled');
          return { ScanResult: currentQrScan };
        },
      },
    },
  };

  // Real abort-aware timer shim so probe timeouts can be cleaned cleanly without hanging Node.
  let nextTimerId = 1;
  const timers = new Map();
  w.setTimeout = (fn, delay = 0) => {
    const id = nextTimerId++;
    timers.set(id, { id, fn, delay, cleared: false });
    return id;
  };
  w.clearTimeout = (id) => {
    const entry = timers.get(id);
    if (entry) entry.cleared = true;
    timers.delete(id);
  };

  w.fetch = async (url, init = {}) => {
    const req = {
      url: String(url),
      method: (init.method || 'GET').toUpperCase(),
      headers: init.headers || {},
      body: init.body || null,
      signal: init.signal || null,
    };
    fetches.push(req);
    if (responder) return responder(new URL(String(url)), init, req);
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
  };

  if (session) {
    w.localStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(session));
  }
  if (savedTargets) {
    w.localStorage.setItem('oysterun.stage1.host_target.v1', JSON.stringify(savedTargets));
  }
  if (nativeDeviceKeys) {
    w.localStorage.setItem(NATIVE_DEVICE_KEYS_STORAGE_KEY, JSON.stringify(nativeDeviceKeys));
  }
  if (pendingBindQr) {
    w.localStorage.setItem(ACCOUNT_PENDING_BIND_QR_KEY, JSON.stringify(pendingBindQr));
  }

  w.eval(navigationJs);
  const inlineScript = [...bootstrapHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  w.eval(inlineScript);

  return {
    dom,
    w,
    el: (id) => w.document.getElementById(id),
    fetches,
    allowedOrigins,
    navigationErrors,
    deviceKeyCalls,
    pushPairCalls,
    timers,
    setQrScanResult: (val) => {
      currentQrScan = val;
    },
    getNativeDeviceKeys: () => {
      const raw = w.localStorage.getItem(NATIVE_DEVICE_KEYS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    },
    getPendingBindQr: () => {
      const raw = w.localStorage.getItem(ACCOUNT_PENDING_BIND_QR_KEY);
      return raw ? JSON.parse(raw) : null;
    },
    triggerForeground: () => appStateListener && appStateListener({ isActive: true }),
    triggerAppUrlOpen: (url) => appUrlOpenListener && appUrlOpenListener({ url }),
    fireTimersWithDelay: (delay) => {
      for (const entry of [...timers.values()]) {
        if (!entry.cleared && entry.delay === delay) {
          entry.cleared = true;
          timers.delete(entry.id);
          entry.fn();
        }
      }
    },
  };
}

test('WFC-01 T1: parseAccountBindQrPayload preserves allow_device_key fail-closed across outer & local_enrollment', () => {
  const parserStart = bootstrapHtml.indexOf('function parseAccountBindQrPayload(');
  const parserEnd = bootstrapHtml.indexOf('const OYSTERUN_DOWNLOAD_QR_NOTICE', parserStart);
  assert.ok(parserStart > 0 && parserEnd > parserStart);
  const parseAccountBindQrPayload = new Function(
    `${bootstrapHtml.slice(parserStart, parserEnd)}\nreturn parseAccountBindQrPayload;`
  )();

  const makeQr = (outerExtra = {}, innerExtra = {}) =>
    JSON.stringify({
      type: 'oysterun_account_bind',
      version: 2,
      bind_code: 'bind-wfc01',
      host_id: 'host-wfc01',
      host_display_name: 'Studio Mac',
      host_fingerprint: 'fp-wfc01',
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      ...outerExtra,
      local_enrollment: {
        enrollment_id: 'enr-wfc01',
        enrollment_secret: 'sec-wfc01',
        host_fingerprint: 'fp-wfc01',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        ...innerExtra,
      },
    });

  // 1. Both outer & inner false -> BOTH false
  const bothFalse = parseAccountBindQrPayload(
    makeQr({ allow_device_key: false }, { allow_device_key: false })
  );
  assert.equal(bothFalse.allow_device_key, false);
  assert.equal(bothFalse.local_enrollment.allow_device_key, false);

  // 2. Outer true, inner false -> explicit false MUST win on BOTH layers
  const innerFalseWins = parseAccountBindQrPayload(
    makeQr({ allow_device_key: true }, { allow_device_key: false })
  );
  assert.equal(innerFalseWins.allow_device_key, false);
  assert.equal(innerFalseWins.local_enrollment.allow_device_key, false);

  // 3. Outer false, inner omitted -> explicit false MUST propagate to BOTH layers
  const outerFalseWins = parseAccountBindQrPayload(makeQr({ allow_device_key: false }, {}));
  assert.equal(outerFalseWins.allow_device_key, false);
  assert.equal(outerFalseWins.local_enrollment.allow_device_key, false);

  // 4. Non-boolean values fail closed to false
  for (const badVal of ['false', 'true', null, 0, 1]) {
    const res = parseAccountBindQrPayload(makeQr({ allow_device_key: badVal }, {}));
    assert.equal(res.allow_device_key, false, `non-boolean outer ${String(badVal)} must fail closed`);
    assert.equal(res.local_enrollment.allow_device_key, false);
  }

  // 5. Both true -> BOTH true
  const bothTrue = parseAccountBindQrPayload(
    makeQr({ allow_device_key: true }, { allow_device_key: true })
  );
  assert.equal(bothTrue.allow_device_key, true);
  assert.equal(bothTrue.local_enrollment.allow_device_key, true);

  // 6. Legacy pre-P901 v2 QR without allow_device_key -> backward compatible true
  const legacy = parseAccountBindQrPayload(makeQr({}, {}));
  assert.equal(legacy.allow_device_key, true);
  assert.equal(legacy.local_enrollment.allow_device_key, true);
});

test('WFC-01 T2 (WF-05): First-time Account Bind with allow_device_key=false survives OAuth resume, skips /auth/devices/enroll, redeems /auth/qr/redeem-one-time, saves zero keys/push, and leaves password-or-QR on revisit', async (t) => {
  const hostOrigin = 'https://desk.example:55474';
  const hostId = 'host-wfc01-one-time';
  const hostFingerprint = 'fp-wfc01-one-time';
  let bindCompleted = false;

  const oneTimeBindQr = JSON.stringify({
    type: 'oysterun_account_bind',
    version: 2,
    bind_code: 'bind-wf05-001',
    host_id: hostId,
    host_display_name: 'Studio Mac',
    host_fingerprint: hostFingerprint,
    allow_device_key: false,
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    local_enrollment: {
      enrollment_id: 'enr-wf05-001',
      enrollment_secret: 'sec-wf05-001',
      host_fingerprint: hostFingerprint,
      allow_device_key: false,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  });

  const responder = (url, init) => {
    if (url.pathname === '/v1/account/exchange') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          session_token: 'sess-wf05-tok',
          user_id: 'user-wf05',
          provider: 'google',
          email_display: 'tester@example.invalid',
          expires_at: new Date(Date.now() + 86400_000).toISOString(),
        }),
      };
    }
    if (url.pathname === '/v1/account/bind/preview') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          host_id: hostId,
          host_display_name: 'Studio Mac',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          already_owned_by_you: false,
          bound_hosts_count: 0,
          max_hosts_per_account: 5,
          quota_exceeded: false,
        }),
      };
    }
    if (url.pathname === '/v1/account/bind') {
      bindCompleted = true;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          status: 'bound',
          host_id: hostId,
          user_id: 'user-wf05',
          provider: 'google',
        }),
      };
    }
    if (url.pathname === '/v1/account/hosts') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          hosts: bindCompleted
            ? [
                {
                  host_id: hostId,
                  display_name: 'Studio Mac',
                  permanent_url: hostOrigin,
                  online: true,
                  remote_eligible: true,
                  capabilities: { zero_trust_host_login: true },
                },
              ]
            : [],
          max_hosts_per_account: 5,
        }),
      };
    }
    if (url.origin === hostOrigin && url.pathname === '/auth/devices/enroll') {
      throw new Error('WFC-01 REGRESSION: App MUST NEVER call /auth/devices/enroll when allow_device_key=false');
    }
    if (url.origin === hostOrigin && url.pathname === '/auth/qr/redeem-one-time') {
      const body = JSON.parse(init.body);
      assert.equal(body.enrollment_id, 'enr-wf05-001');
      assert.equal(body.enrollment_secret, 'sec-wf05-001');
      assert.equal(body.host_id, hostId);
      assert.equal(body.host_fingerprint, hostFingerprint);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          token: 'dash-one-time-tok',
          auth_method: 'one_time_qr',
          push_eligible: false,
          host_id: hostId,
          host_identity: { host_id: hostId, host_fingerprint: hostFingerprint },
        }),
      };
    }
    if (url.origin === hostOrigin && url.pathname === '/auth/app-handoff') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ code: 'handoff-wf05-ok', target_path: '/app/sessions' }),
      };
    }
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok' }) };
  };

  // Start signed OUT so the QR MUST survive pending_bind_qr persistence + OAuth sign-in resume!
  const app = mountBootstrap({
    platform: 'android',
    native: true,
    session: null,
    responder,
    qrScanResult: oneTimeBindQr,
  });
  t.after(() => app.dom.window.close());
  await flush(40);

  // Step 1: Scan QR while signed out -> persisted into pending_bind_qr with allow_device_key: false
  app.el('welcome-scan-qr-btn').click();
  await flush(40);
  const pending = app.getPendingBindQr();
  assert.ok(pending, 'Pending bind QR must be stored before OAuth sign-in');
  assert.equal(pending.allow_device_key, false, 'Pending bind QR outer allow_device_key must stay false');
  assert.equal(
    pending.local_enrollment?.allow_device_key,
    false,
    'Pending bind QR local_enrollment.allow_device_key must stay false'
  );

  // Step 2: Sign in with Google -> OAuth callback resumes preview -> click Bind & Connect
  app.el('pair-signin-google-btn').click();
  await flush(20);
  const pendingIntent = JSON.parse(app.w.localStorage.getItem('oysterun.account.pending_auth_intent.v1'));
  await app.triggerAppUrlOpen(
    `oysterun://auth/callback?code=oauth-wf05&oysterun_auth_flow=${encodeURIComponent(pendingIntent.auth_flow_id)}`
  );
  await flush(60);

  assert.equal(app.el('account-bind-confirm-overlay').hidden, false, 'Confirm overlay must open after OAuth resume');
  app.el('account-bind-confirm-btn').click();
  await flush(80);

  // Step 3: Verify exact network chain & zero device-key/push enrollment!
  assert.equal(
    app.fetches.filter((f) => f.url.includes('/auth/devices/enroll')).length,
    0,
    'MUST NOT call /auth/devices/enroll for allow_device_key=false bind QR'
  );
  assert.equal(
    app.fetches.filter((f) => f.url.includes('/auth/qr/redeem-one-time')).length,
    1,
    'MUST call /auth/qr/redeem-one-time exactly once'
  );
  assert.equal(app.deviceKeyCalls.ensureHostKey, 0, 'MUST NOT create hardware device key');
  assert.equal(app.deviceKeyCalls.signPayload, 0, 'MUST NOT call signPayload');
  assert.equal(app.pushPairCalls.length, 0, 'MUST NOT add push pairing/eligibility');
  assert.deepEqual(app.getNativeDeviceKeys(), {}, 'Local native device key store MUST remain empty');
  assert.ok(
    app.allowedOrigins.some((a) => a.origin === hostOrigin && a.hostId === hostId),
    `Expected allowed origin ${hostOrigin}, got ${JSON.stringify(app.allowedOrigins)}`
  );
  assert.equal(app.el('status').textContent, 'Opening Oysterun...');
  assert.ok(
    app.navigationErrors.some((msg) => /Not implemented: navigation/i.test(msg)),
    'Expected window.location.assign navigation to Host /app/sessions'
  );

  // Step 4: Revisit bootstrap after logout (retaining App storage, zero device key) -> no phone unlock offered!
  const revisit = mountBootstrap({
    platform: 'android',
    native: true,
    session: null,
    savedTargets: [{ direct_host_url: hostOrigin, display_name: 'Studio Mac', host_id: hostId }],
    nativeDeviceKeys: app.getNativeDeviceKeys(),
    responder: (url) => {
      if (url.origin === hostOrigin && url.pathname === '/health') {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok' }) };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => revisit.dom.window.close());
  await flush(50);

  const openBtn = revisit.el('saved-hosts-list').querySelector('[data-host-action="open"]');
  assert.ok(openBtn && !openBtn.disabled, 'Online Saved Host should allow clicking Open to reach password/QR sign-in');
  openBtn.click();
  await flush(40);
  assert.equal(revisit.el('sign-in-host-section').hidden, false, 'Revisit must open Sign in to Host screen');
  assert.equal(
    revisit.el('sign-in-device-key-block').hidden,
    true,
    'Revisit after one-time bind MUST NOT offer Use device key block'
  );
  assert.equal(revisit.deviceKeyCalls.signPayload, 0, 'Revisit MUST NOT trigger hardware key unlock');
});

test('WFC-01 T3 (WF-04 + Cancel/Re-open + Host 403/Replay): Checked bind enrolls device key, cancel clears pending bind, and Host p851-zero-trust-auth retains 403 & one-time replay guard', async (t) => {
  const hostOrigin = 'https://desk.example:55475';
  const hostId = 'host-wfc01-checked';
  const hostFingerprint = 'fp-wfc01-checked';

  const session = {
    session_token: 'sess-wf04-tok',
    user_id: 'user-wf04',
    provider: 'apple',
    email_display: 'owner@example.invalid',
    expires_at: new Date(Date.now() + 86400_000).toISOString(),
  };

  let bound = false;
  const app = mountBootstrap({
    platform: 'ios',
    native: true,
    session,
    responder: (url) => {
      if (url.pathname === '/v1/account/bind/preview') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            host_id: hostId,
            host_display_name: 'Studio Mac',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            already_owned_by_you: false,
            bound_hosts_count: 0,
            max_hosts_per_account: 5,
            quota_exceeded: false,
          }),
        };
      }
      if (url.pathname === '/v1/account/bind/cancel') {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'cancelled' }) };
      }
      if (url.pathname === '/v1/account/bind') {
        bound = true;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ status: 'bound', host_id: hostId, user_id: 'user-wf04' }),
        };
      }
      if (url.pathname === '/v1/account/hosts') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            hosts: bound
              ? [
                  {
                    host_id: hostId,
                    display_name: 'Studio Mac',
                    permanent_url: hostOrigin,
                    online: true,
                    remote_eligible: true,
                    capabilities: { zero_trust_host_login: true },
                  },
                ]
              : [],
            max_hosts_per_account: 5,
          }),
        };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/login-options') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ zero_trust_login: true, host_id: hostId, host_fingerprint: hostFingerprint }),
        };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/devices/enroll') {
        return {
          ok: true,
          status: 201,
          headers: new Headers(),
          json: async () => ({
            credential_id: 'cred-wf04-001',
            host_id: hostId,
            host_identity: { host_id: hostId, host_fingerprint: hostFingerprint },
          }),
        };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/challenge') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            challenge_id: 'chl-wf04-001',
            host_id: hostId,
            host_fingerprint: hostFingerprint,
            nonce: 'nonce-wf04',
            expires_at_ms: Date.now() + 30_000,
            canonical_payload: 'canon-wf04',
          }),
        };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/verify-key') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ token: 'dash-wf04-key-tok' }),
        };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/app-handoff') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ code: 'handoff-wf04-ok', target_path: '/app/sessions' }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush(40);

  // First scan unchecked QR and cancel -> must NOT bind or enroll
  app.setQrScanResult(
    JSON.stringify({
      type: 'oysterun_account_bind',
      version: 2,
      bind_code: 'bind-cancel-first',
      host_id: hostId,
      host_fingerprint: hostFingerprint,
      allow_device_key: false,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      local_enrollment: {
        enrollment_id: 'enr-cancel-first',
        enrollment_secret: 'sec-cancel-first',
        host_fingerprint: hostFingerprint,
        allow_device_key: false,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      },
    })
  );
  app.el('empty-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('account-bind-confirm-overlay').hidden, false);
  app.el('account-bind-cancel-btn').click();
  await flush(30);
  assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
  assert.equal(app.getPendingBindQr(), null);

  // Now scan fresh checked QR (allow_device_key: true) -> enrolls device key & unlocks!
  app.setQrScanResult(
    JSON.stringify({
      type: 'oysterun_account_bind',
      version: 2,
      bind_code: 'bind-wf04-checked',
      host_id: hostId,
      host_fingerprint: hostFingerprint,
      allow_device_key: true,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      local_enrollment: {
        enrollment_id: 'enr-wf04-checked',
        enrollment_secret: 'sec-wf04-checked',
        host_fingerprint: hostFingerprint,
        allow_device_key: true,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      },
    })
  );
  app.el('empty-scan-qr-btn').click();
  await flush(40);
  app.el('account-bind-confirm-btn').click();
  await flush(80);

  assert.equal(
    app.fetches.filter((f) => f.url.includes('/auth/devices/enroll')).length,
    1,
    `Expected /auth/devices/enroll call; status=${app.el('status').textContent}; fetches=${JSON.stringify(app.fetches.map((f) => f.url))}`
  );
  assert.equal(app.fetches.filter((f) => f.url.includes('/auth/qr/redeem-one-time')).length, 0);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'cred-wf04-001');
  assert.ok(app.allowedOrigins.some((a) => a.origin === hostOrigin && a.hostId === hostId));
  assert.equal(app.el('status').textContent, 'Opening Oysterun...');

  // Host-side 403 & replay guard check against real P851ZeroTrustAuthService
  const tempHostDir = mkdtempSync(join(tmpdir(), 'oysterun-wfc01-auth-'));
  t.after(() => rmSync(tempHostDir, { recursive: true, force: true }));
  const zt = new P851ZeroTrustAuthService({
    configDir: tempHostDir,
    getHostId: () => hostId,
  });
  const proof = zt.createDeviceEnrollmentProof({
    source: 'account_bind_qr',
    allowDeviceKey: false,
  });
  const ec = generateEcP256KeyPair();
  const enrollAttempt = zt.enrollNativeHardwareDevice({
    enrollmentId: proof.enrollment_id,
    enrollmentSecret: proof.enrollment_secret,
    hostId: proof.host_id,
    hostFingerprint: proof.host_fingerprint,
    publicKeySpkiB64: ec.spkiBase64,
    proofOfPossessionSignatureB64: 'unused-sig',
    label: 'Oysterun Android App',
    platform: 'android',
    hardwareBacked: true,
  });
  assert.equal(enrollAttempt.ok, false);
  assert.equal(enrollAttempt.status, 403);
  assert.equal(enrollAttempt.code, 'one_time_qr_enrollment_not_allowed');

  const firstRedeem = zt.redeemOneTimeQrLogin({
    enrollmentId: proof.enrollment_id,
    enrollmentSecret: proof.enrollment_secret,
    hostId: proof.host_id,
    hostFingerprint: proof.host_fingerprint,
  });
  assert.equal(firstRedeem.ok, true);
  assert.equal(firstRedeem.source, 'one_time_qr');
  assert.equal(firstRedeem.allow_device_key, false);
  assert.equal(zt.devices.size, 0, 'One-time QR redemption MUST NOT authorize any device key');

  const replayRedeem = zt.redeemOneTimeQrLogin({
    enrollmentId: proof.enrollment_id,
    enrollmentSecret: proof.enrollment_secret,
    hostId: proof.host_id,
    hostFingerprint: proof.host_fingerprint,
  });
  assert.equal(replayRedeem.ok, false);
  assert.equal(replayRedeem.status, 401);
  assert.equal(replayRedeem.code, 'enrollment_proof_invalid');
});

test('WFC-02 T4 (WF-10): Saved Hosts probes /health, disables & hides Open when offline without clearing device key, and recovers to device-key unlock on refresh/visibility/online', async (t) => {
  const hostOrigin = 'https://desk.example:56566';
  const hostId = 'host-wfc02-saved';
  const hostFingerprint = 'fp-wfc02-saved';
  let hostOnline = false;
  let healthResponseOverride = null;

  const responder = (url) => {
    if (url.origin === hostOrigin && url.pathname === '/health') {
      if (healthResponseOverride) return healthResponseOverride();
      if (!hostOnline) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok' }) };
    }
    if (url.origin === hostOrigin && url.pathname === '/auth/challenge') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          challenge_id: 'chl-wfc02-1',
          host_id: hostId,
          host_fingerprint: hostFingerprint,
          nonce: 'nonce-wfc02',
          expires_at_ms: Date.now() + 30_000,
          canonical_payload: 'canon-wfc02',
        }),
      };
    }
    if (url.origin === hostOrigin && url.pathname === '/auth/verify-key') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ token: 'dash-wfc02-recovered-tok' }),
      };
    }
    if (url.origin === hostOrigin && url.pathname === '/auth/app-handoff') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ code: 'handoff-wfc02-ok', target_path: '/app/sessions' }),
      };
    }
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
  };

  const app = mountBootstrap({
    platform: 'android',
    native: true,
    session: null,
    savedTargets: [{ direct_host_url: hostOrigin, display_name: 'Studio Mac', host_id: hostId }],
    nativeDeviceKeys: {
      [hostId]: {
        credential_id: 'dev_wfc02_key_001',
        host_id: hostId,
        host_fingerprint: hostFingerprint,
      },
    },
    responder,
  });
  t.after(() => app.dom.window.close());
  await flush(50);

  // Phase A: Host offline -> Saved Hosts row MUST show Offline, disable Open, hide Open ->, and NOT navigate or clear key!
  assert.equal(app.el('saved-hosts-section').hidden, false);
  const offlineCard = app.el('saved-hosts-list').querySelector('.my-host-card');
  const offlineBtn = offlineCard.querySelector('[data-host-action="open"]');
  const offlineGo = offlineCard.querySelector('.my-host-go');
  const offlineDot = offlineCard.querySelector('.host-status-dot');
  const offlineNote = offlineCard.querySelector('.my-host-offline-note');

  assert.equal(offlineCard.dataset.hostState, 'offline');
  assert.equal(offlineCard.dataset.hostStatus, 'offline');
  assert.equal(offlineCard.classList.contains('is-disabled'), true);
  assert.equal(offlineBtn.disabled, true, 'Offline Saved Host Open button MUST be disabled');
  assert.equal(offlineGo.hidden, true, 'Offline Saved Host Open -> label MUST be hidden');
  assert.equal(offlineDot.textContent, 'Offline');
  assert.equal(offlineDot.classList.contains('is-offline'), true);
  assert.match(offlineNote?.textContent || '', /currently offline/i);

  offlineBtn.click();
  await flush(30);
  assert.equal(app.el('sign-in-host-section').hidden, true, 'Clicking offline Saved Host MUST NOT open Sign in screen');
  assert.equal(app.fetches.filter((f) => f.url.includes('/auth/challenge')).length, 0);
  assert.equal(app.deviceKeyCalls.signPayload, 0);
  assert.equal(
    app.getNativeDeviceKeys()[hostId]?.credential_id,
    'dev_wfc02_key_001',
    'Offline / network failure MUST NEVER clear saved device key'
  );

  // Phase B: Websites surface on /health MUST also stay offline
  healthResponseOverride = () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ status: 'ok', surface: 'websites' }),
  });
  app.el('saved-hosts-refresh-btn').click();
  await flush(40);
  assert.equal(app.el('saved-hosts-list').querySelector('.my-host-card').dataset.hostState, 'offline');
  assert.equal(app.el('saved-hosts-list').querySelector('[data-host-action="open"]').disabled, true);
  healthResponseOverride = null;

  // Phase C: Host comes back online -> visibilitychange / online event / Refresh button recovers Open ->
  hostOnline = true;
  Object.defineProperty(app.w.document, 'visibilityState', { configurable: true, value: 'visible' });
  app.w.document.dispatchEvent(new app.w.Event('visibilitychange'));
  await flush(50);

  const onlineCard = app.el('saved-hosts-list').querySelector('.my-host-card');
  const onlineBtn = onlineCard.querySelector('[data-host-action="open"]');
  const onlineGo = onlineCard.querySelector('.my-host-go');
  const onlineDot = onlineCard.querySelector('.host-status-dot');
  assert.equal(onlineCard.dataset.hostState, 'online');
  assert.equal(onlineCard.dataset.hostStatus, 'device_key_saved');
  assert.equal(onlineCard.classList.contains('is-disabled'), false);
  assert.equal(onlineBtn.disabled, false);
  assert.equal(onlineGo.hidden, false);
  assert.equal(onlineGo.textContent, 'Open →');
  assert.equal(onlineDot.textContent, 'Device key saved');
  assert.equal(onlineCard.querySelector('.my-host-offline-note'), null);

  // Clicking recovered online Saved Host unlocks directly with preserved device key!
  onlineBtn.click();
  await flush(60);
  assert.equal(app.fetches.filter((f) => f.url.includes('/auth/challenge')).length, 1);
  assert.equal(app.fetches.filter((f) => f.url.includes('/auth/verify-key')).length, 1);
  assert.equal(app.deviceKeyCalls.signPayload, 1);
  assert.ok(app.allowedOrigins.some((a) => a.origin === hostOrigin && a.hostId === hostId));
  assert.equal(app.el('status').textContent, 'Opening Oysterun...');
});

test('WFC-02 T5: My Hosts local-only saved row ALSO respects real /health reachability and recovers on window online event', async (t) => {
  const localOrigin = 'https://lan-box.example:56569';
  const localHostId = 'host-local-only-wfc02';
  let localOnline = false;

  const app = mountBootstrap({
    platform: 'ios',
    native: true,
    session: {
      session_token: 'sess-local-row',
      user_id: 'user-local-row',
      provider: 'apple',
      email_display: 'owner@example.invalid',
      expires_at: new Date(Date.now() + 86400_000).toISOString(),
    },
    savedTargets: [{ direct_host_url: localOrigin, display_name: 'LAN Linux', host_id: localHostId }],
    nativeDeviceKeys: {
      [localHostId]: {
        credential_id: 'dev_lan_001',
        host_id: localHostId,
      },
    },
    responder: (url) => {
      if (url.pathname === '/v1/account/hosts') {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
      }
      if (url.origin === localOrigin && url.pathname === '/health') {
        if (!localOnline) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok' }) };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush(50);

  const localCardOffline = app.el('my-hosts-list').querySelector(`.my-host-card[data-host-id="${localHostId}"]`);
  assert.ok(localCardOffline, 'Local-only saved Host should appear inside My Hosts');
  assert.equal(localCardOffline.dataset.hostState, 'offline');
  assert.equal(localCardOffline.querySelector('[data-host-action="open"]').disabled, true);
  assert.equal(localCardOffline.querySelector('.my-host-go').hidden, true);
  assert.equal(app.getNativeDeviceKeys()[localHostId]?.credential_id, 'dev_lan_001');

  localOnline = true;
  app.w.dispatchEvent(new app.w.Event('online'));
  await flush(60);

  const localCardOnline = app.el('my-hosts-list').querySelector(`.my-host-card[data-host-id="${localHostId}"]`);
  assert.equal(localCardOnline.dataset.hostState, 'online');
  assert.equal(localCardOnline.dataset.hostStatus, 'device_key_saved');
  assert.equal(localCardOnline.querySelector('[data-host-action="open"]').disabled, false);
  assert.equal(localCardOnline.querySelector('.my-host-go').hidden, false);
});
