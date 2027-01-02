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
  bindPairOverride = null,
  nowFn = null,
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
  if (typeof nowFn === 'function') {
    w.Date.now = () => nowFn();
  }
  if (!w.TextEncoder) w.TextEncoder = globalThis.TextEncoder;
  if (!w.TextDecoder) w.TextDecoder = globalThis.TextDecoder;
  Object.defineProperty(w, 'crypto', { configurable: true, value: globalThis.crypto });
  const fetches = [];
  const allowedOrigins = [];
  const bindPairCalls = [];
  const deviceKeyCalls = { ensureHostKey: 0, signPayload: 0, deleteHostKey: 0, setHostCredentialId: 0 };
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
  let backListener = null;
  let minimizeCalls = 0;

  w.Capacitor = {
    isNativePlatform: () => native,
    getPlatform: () => platform,
    Plugins: {
      App: {
        addListener: async (name, cb) => {
          if (name === 'appStateChange') appStateListener = cb;
          if (name === 'appUrlOpen') appUrlOpenListener = cb;
          if (name === 'backButton') backListener = cb;
          return { remove() {} };
        },
        minimizeApp: async () => {
          minimizeCalls += 1;
        },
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
        bindPair: async (args) => {
          bindPairCalls.push(args);
          if (typeof bindPairOverride === 'function') return bindPairOverride(args);
          return { bound: true };
        },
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
        setHostCredentialId: async () => {
          deviceKeyCalls.setHostCredentialId += 1;
          return { saved: true };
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
    bindPairCalls,
    storedTokens,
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
    triggerBack: () => backListener && backListener(),
    getMinimizeCalls: () => minimizeCalls,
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

test('S0-01 T6: Expired/terminal browser approval (404, 410, 409, and local expires_at_ms) auto-closes overlay, preserves device key, and allows immediate rescan & approval of a fresh QR', async (t) => {
  const hostOrigin = 'https://desk.example:56571';
  const hostId = 'host-s0-01-approval';
  const hostFingerprint = 'fp-s0-01-approval';

  const summaryByTx = {
    'tx-404': {
      transaction_id: 'tx-404',
      host_id: hostId,
      host_display_name: 'Studio Mac',
      host_fingerprint: hostFingerprint,
      origin: hostOrigin,
      browser_label: 'Chrome on macOS',
      verification_code: '1234',
      nonce: 'nonce-404',
      expires_at_ms: Date.now() + 60_000,
    },
    'tx-410': {
      transaction_id: 'tx-410',
      host_id: hostId,
      host_display_name: 'Studio Mac',
      host_fingerprint: hostFingerprint,
      origin: hostOrigin,
      browser_label: 'Chrome on macOS',
      verification_code: '2345',
      nonce: 'nonce-410',
      expires_at_ms: Date.now() + 60_000,
    },
    'tx-409': {
      transaction_id: 'tx-409',
      host_id: hostId,
      host_display_name: 'Studio Mac',
      host_fingerprint: hostFingerprint,
      origin: hostOrigin,
      browser_label: 'Chrome on macOS',
      verification_code: '3456',
      nonce: 'nonce-409',
      expires_at_ms: Date.now() + 60_000,
    },
    'tx-local-expired': {
      transaction_id: 'tx-local-expired',
      host_id: hostId,
      host_display_name: 'Studio Mac',
      host_fingerprint: hostFingerprint,
      origin: hostOrigin,
      browser_label: 'Chrome on macOS',
      verification_code: '4567',
      nonce: 'nonce-local-expired',
      expires_at_ms: Date.now() - 1000,
    },
    'tx-fresh-ok': {
      transaction_id: 'tx-fresh-ok',
      host_id: hostId,
      host_display_name: 'Studio Mac',
      host_fingerprint: hostFingerprint,
      origin: hostOrigin,
      browser_label: 'Chrome on macOS',
      verification_code: '5678',
      nonce: 'nonce-fresh-ok',
      expires_at_ms: Date.now() + 60_000,
    },
  };

  const decideResponses = {
    'tx-404': { status: 404, body: { code: 'approval_not_found', error: 'Browser approval request not found.' } },
    'tx-410': { status: 410, body: { code: 'approval_expired', error: 'Browser approval request expired.' } },
    'tx-409': { status: 409, body: { code: 'approval_already_decided', error: 'Browser approval already decided.' } },
    'tx-fresh-ok': { status: 200, body: { ok: true, status: 'approved', transaction_id: 'tx-fresh-ok' } },
  };

  const makeApprovalQr = (txId) =>
    JSON.stringify({
      type: 'oysterun_browser_approval',
      version: 2,
      host_url: hostOrigin,
      host_id: hostId,
      transaction_id: txId,
    });

  const app = mountBootstrap({
    platform: 'android',
    native: true,
    session: null,
    savedTargets: [{ direct_host_url: hostOrigin, display_name: 'Studio Mac', host_id: hostId }],
    nativeDeviceKeys: {
      [hostId]: {
        credential_id: 'dev_s0_key_1',
        host_id: hostId,
        host_fingerprint: hostFingerprint,
      },
    },
    responder: (url, init) => {
      if (url.origin === hostOrigin && url.pathname === '/health') {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok' }) };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/browser-approval/summary') {
        const txId = url.searchParams.get('transaction_id');
        return { ok: true, status: 200, headers: new Headers(), json: async () => summaryByTx[txId] };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/browser-approval/decide') {
        const body = JSON.parse(init.body);
        const resp = decideResponses[body.transaction_id];
        return {
          ok: resp.status >= 200 && resp.status < 300,
          status: resp.status,
          headers: new Headers(),
          json: async () => resp.body,
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush(40);

  // 1. 404 approval_not_found -> overlay MUST close, device key preserved, clear retry status
  app.setQrScanResult(makeApprovalQr('tx-404'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  assert.equal(app.el('browser-approval-code').textContent, '1234');
  app.el('browser-approval-approve-btn').click();
  await flush(50);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true, '404 MUST close approval overlay');
  assert.match(app.el('status').textContent, /Scan the new QR code to try again/i);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_1', '404 MUST preserve device key');

  // 2. 410 approval_expired -> overlay MUST close, device key preserved
  app.setQrScanResult(makeApprovalQr('tx-410'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  app.el('browser-approval-approve-btn').click();
  await flush(50);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true, '410 MUST close approval overlay');
  assert.match(app.el('status').textContent, /expired.*Scan the new QR code/i);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_1');

  // 3. 409 approval_already_decided -> overlay MUST close, device key preserved
  app.setQrScanResult(makeApprovalQr('tx-409'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  app.el('browser-approval-decline-btn').click();
  await flush(50);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true, '409 MUST close approval overlay');
  assert.match(app.el('status').textContent, /already decided/i);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_1');

  // 4. Local pre-flight expires_at_ms already passed -> closes immediately with ZERO signPayload or decide POST
  const signsBeforeLocalExp = app.deviceKeyCalls.signPayload;
  const decidesBeforeLocalExp = app.fetches.filter((f) => f.url.includes('/auth/browser-approval/decide')).length;
  app.setQrScanResult(makeApprovalQr('tx-local-expired'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  app.el('browser-approval-approve-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true, 'Local expiry MUST close overlay');
  assert.equal(app.deviceKeyCalls.signPayload, signsBeforeLocalExp, 'Local expiry MUST NOT trigger biometric signing');
  assert.equal(
    app.fetches.filter((f) => f.url.includes('/auth/browser-approval/decide')).length,
    decidesBeforeLocalExp,
    'Local expiry MUST NOT POST decide'
  );
  assert.match(app.el('status').textContent, /Browser approval request expired/i);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_1');

  // 5. Immediate rescan of fresh QR -> succeeds cleanly without reload or DOM hack!
  app.setQrScanResult(makeApprovalQr('tx-fresh-ok'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  assert.equal(app.el('browser-approval-code').textContent, '5678');
  app.el('browser-approval-approve-btn').click();
  await flush(50);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true);
  assert.equal(app.el('status').textContent, 'Browser sign-in approved.');
  assert.equal(app.deviceKeyCalls.signPayload, signsBeforeLocalExp + 1);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_1');
});

test('S0-01 T7: Cancel button, Escape key, and Android Back always exit browser approval overlay without signing or clearing key, while normal Decline & retryable errors still work', async (t) => {
  const hostOrigin = 'https://desk.example:56572';
  const hostId = 'host-s0-01-exit';
  const hostFingerprint = 'fp-s0-01-exit';
  let decideMode = 'ok';
  const decideBodies = [];

  const makeApprovalQr = (txId) =>
    JSON.stringify({
      type: 'oysterun_browser_approval',
      version: 2,
      host_url: hostOrigin,
      host_id: hostId,
      transaction_id: txId,
    });

  const app = mountBootstrap({
    platform: 'android',
    native: true,
    session: null,
    savedTargets: [{ direct_host_url: hostOrigin, display_name: 'Studio Mac', host_id: hostId }],
    nativeDeviceKeys: {
      [hostId]: {
        credential_id: 'dev_s0_key_2',
        host_id: hostId,
        host_fingerprint: hostFingerprint,
      },
    },
    responder: (url, init) => {
      if (url.origin === hostOrigin && url.pathname === '/health') {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok' }) };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/browser-approval/summary') {
        const txId = url.searchParams.get('transaction_id');
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            transaction_id: txId,
            host_id: hostId,
            host_display_name: 'Studio Mac',
            host_fingerprint: hostFingerprint,
            origin: hostOrigin,
            browser_label: 'Safari on macOS',
            verification_code: '9012',
            nonce: `nonce-${txId}`,
            expires_at_ms: Date.now() + 60_000,
          }),
        };
      }
      if (url.origin === hostOrigin && url.pathname === '/auth/browser-approval/decide') {
        const body = JSON.parse(init.body);
        decideBodies.push(body);
        if (decideMode === 'server_error') {
          return { ok: false, status: 500, headers: new Headers(), json: async () => ({ error: 'Temporary server error.' }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true, status: 'declined' }) };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush(40);

  // 1. Explicit Cancel button (#browser-approval-cancel-btn) closes without signing or clearing key
  app.setQrScanResult(makeApprovalQr('tx-cancel'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  const cancelBtn = app.el('browser-approval-cancel-btn');
  assert.ok(cancelBtn && !cancelBtn.disabled, 'Cancel button MUST be present and enabled');
  cancelBtn.click();
  await flush(20);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true);
  assert.equal(app.deviceKeyCalls.signPayload, 0);
  assert.equal(decideBodies.length, 0);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_2');

  // 2. Escape key closes without signing or clearing key
  app.setQrScanResult(makeApprovalQr('tx-esc'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  app.w.document.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await flush(20);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true);
  assert.equal(app.deviceKeyCalls.signPayload, 0);
  assert.equal(decideBodies.length, 0);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_2');

  // 3. Android Back closes overlay (and does NOT minimize app!) without signing or clearing key
  app.setQrScanResult(makeApprovalQr('tx-back'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false);
  app.triggerBack();
  await flush(20);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true);
  assert.equal(app.getMinimizeCalls(), 0, 'Android Back MUST dismiss overlay instead of minimizing app');
  assert.equal(app.deviceKeyCalls.signPayload, 0);
  assert.equal(decideBodies.length, 0);
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_2');

  // 4. Non-terminal 500 error keeps overlay open with warning, then Cancel cleanly exits
  decideMode = 'server_error';
  app.setQrScanResult(makeApprovalQr('tx-500'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  app.el('browser-approval-approve-btn').click();
  await flush(50);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, false, 'Non-terminal 500 keeps overlay open for retry or Cancel');
  assert.equal(app.el('browser-approval-warning').hidden, false);
  assert.match(app.el('browser-approval-warning').textContent, /Temporary server error/i);
  assert.equal(app.el('browser-approval-approve-btn').disabled, false);
  assert.equal(app.el('browser-approval-decline-btn').disabled, false);
  app.el('browser-approval-cancel-btn').click();
  await flush(20);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true);

  // 5. Normal Decline on valid pending QR still works end-to-end
  decideMode = 'ok';
  app.setQrScanResult(makeApprovalQr('tx-decline-ok'));
  app.el('saved-hosts-scan-qr-btn').click();
  await flush(40);
  app.el('browser-approval-decline-btn').click();
  await flush(50);
  assert.equal(app.el('browser-approval-confirm-overlay').hidden, true);
  assert.equal(app.el('status').textContent, 'Browser sign-in request declined.');
  assert.equal(decideBodies.at(-1)?.decision, 'decline');
  assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_s0_key_2');
});

test('P909 T1 (Single Biometric Prompt — Checked Account Bind): adopts enrolled.token directly, binds pins before handoff, skips challenge/verify, and preserves Cloud expiry defaults', async (t) => {
  const permanentUrl = 'https://h-p909single000001.tunnel.oysterun.com';
  const customUrl = 'https://studio-p909.tunnel.oysterun.com';
  const hostId = 'host-p909-single-bind';
  const hostFingerprint = 'fp-p909-single-bind';
  const session = {
    session_token: 'sess-p909-1',
    user_id: 'user-p909-1',
    provider: 'apple',
    email_display: 'p909@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  let bound = false;
  const order = [];
  const app = mountBootstrap({
    platform: 'ios',
    native: true,
    session,
    bindPairOverride: async (args) => {
      order.push(`bindPair:${args.origin}`);
      return { bound: true };
    },
    responder: (url, init) => {
      if (url.pathname === '/v1/account/bind/preview') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            host_id: hostId,
            host_display_name: 'Studio P909',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            already_owned_by_you: false,
            bound_hosts_count: 0,
            max_hosts_per_account: 5,
            quota_exceeded: false,
          }),
        };
      }
      if (url.pathname === '/v1/account/bind') {
        bound = true;
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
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
                    display_name: 'Studio P909',
                    permanent_url: permanentUrl,
                    custom_url: customUrl,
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
      if (url.origin === customUrl && url.pathname === '/auth/login-options') {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ zero_trust_login: true, host_id: hostId, cloud_stage: 'prod', registration_epoch: 'ep-p909-1', push_metadata_verified: true }),
        };
      }
      if (url.origin === customUrl && url.pathname === '/auth/devices/enroll') {
        order.push('enroll');
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            status: 'enrolled',
            credential_id: 'dev_p909_single_1',
            token: 'dash-p909-enrolled-bearer',
            expires_at_ms: Date.now() + 3_600_000,
            host_id: hostId,
            host_identity: { host_id: hostId, host_fingerprint: hostFingerprint },
            cloud_stage: 'prod',
            registration_epoch: 'ep-p909-1',
          }),
        };
      }
      if (url.origin === customUrl && url.pathname === '/auth/app-handoff') {
        order.push(`handoff:${init.headers?.Authorization}`);
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ code: 'code-p909-single', target_path: '/app/sessions' }),
        };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush(40);

  app.setQrScanResult(
    JSON.stringify({
      type: 'oysterun_account_bind',
      version: 2,
      bind_code: 'bind-p909-single',
      host_id: hostId,
      host_fingerprint: hostFingerprint,
      allow_device_key: true,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      local_enrollment: {
        enrollment_id: 'enr-p909-single',
        enrollment_secret: 'sec-p909-single',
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

  // Exactly 1 ensureHostKey, 1 signPayload, 1 enroll, 0 challenge, 0 verify-key, 0 access-token!
  assert.equal(app.deviceKeyCalls.ensureHostKey, 1);
  assert.equal(app.deviceKeyCalls.signPayload, 1);
  assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/devices/enroll')).length, 1);
  assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/challenge')).length, 0);
  assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/verify-key')).length, 0);
  assert.equal(app.fetches.filter((f) => f.url.includes('/access-token')).length, 0);
  assert.equal(app.deviceKeyCalls.setHostCredentialId, 1, 'Native credential mirror must be saved once');

  // Pin binding order: enroll -> bindPair(permanent + custom) -> handoff(enrolled bearer)
  const enrollIdx = order.indexOf('enroll');
  const firstBindIdx = order.findIndex((s) => s.startsWith('bindPair:'));
  const handoffIdx = order.indexOf('handoff:Bearer dash-p909-enrolled-bearer');
  assert.ok(enrollIdx >= 0 && firstBindIdx > enrollIdx && handoffIdx > firstBindIdx, `Unexpected order: ${JSON.stringify(order)}`);
  assert.equal(app.storedTokens.get(permanentUrl), 'dash-p909-enrolled-bearer');
  assert.equal(app.allowedOrigins.length, 1);
  assert.equal(app.allowedOrigins[0].origin, customUrl);

  // ACCOUNT_ACTIVE_HOST_KEY preserves token_expires_at: null & expires_in_seconds: 900 (never Host expires_at_ms)
  const activeHost = JSON.parse(app.w.localStorage.getItem('oysterun.account.active_host.v1'));
  assert.equal(activeHost.token_expires_at, null);
  assert.equal(activeHost.expires_in_seconds, 900);
  assert.ok(app.navigationErrors.some((m) => /navigation/i.test(m)));
});

test('P909 T2 (Direct device_pair Single Prompt + Legacy Omission + Failed Local Index + Pin Failure Guard)', async (t) => {
  // (a) Direct checked LAN QR with enrolled.token -> 1 sign, 0 challenge/verify, 0 bindPair on LAN!
  {
    const lanOrigin = 'http://192.168.1.50:4402';
    const hostId = 'host-p909-lan';
    const fp = 'fp-p909-lan';
    let handoffAuth = '';
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      responder: (url, init) => {
        if (url.origin === lanOrigin && url.pathname === '/health') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok', surface: 'dashboard' }) };
        }
        if (url.origin === lanOrigin && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_p909_lan',
              token: 'dash-p909-lan-tok',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.origin === lanOrigin && url.pathname === '/dev/preferences') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ host_display_name: 'LAN Mac' }) };
        }
        if (url.origin === lanOrigin && url.pathname === '/auth/app-handoff') {
          handoffAuth = init.headers?.Authorization || '';
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ code: 'code-lan-1', target_path: '/app' }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_device_pair',
        version: 2,
        host_url: lanOrigin,
        host_id: hostId,
        host_fingerprint: fp,
        enrollment_id: 'enr-lan-1',
        enrollment_secret: 'sec-lan-1',
        allow_device_key: true,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      })
    );
    app.el('welcome-scan-qr-btn').click();
    await flush(80);

    assert.equal(app.deviceKeyCalls.ensureHostKey, 1);
    assert.equal(app.deviceKeyCalls.signPayload, 1);
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/challenge')).length, 0);
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/verify-key')).length, 0);
    assert.equal(app.bindPairCalls.length, 0, 'LAN direct device_pair must never run managed-only bindPair');
    assert.equal(handoffAuth, 'Bearer dash-p909-lan-tok');
    assert.equal(app.storedTokens.get(lanOrigin), 'dash-p909-lan-tok');
  }

  // (b) Direct checked QR against legacy Host omitting token -> cleanly falls back once to challenge/verify (2 signs)
  {
    const lanOrigin = 'http://192.168.1.51:4402';
    const hostId = 'host-p909-lan-legacy';
    const fp = 'fp-p909-lan-legacy';
    const app = mountBootstrap({
      platform: 'android',
      native: true,
      responder: (url) => {
        if (url.origin === lanOrigin && url.pathname === '/health') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'ok', surface: 'dashboard' }) };
        }
        if (url.origin === lanOrigin && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_p909_legacy',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.origin === lanOrigin && url.pathname === '/auth/challenge') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ challenge_id: 'chl-leg-1', host_id: hostId, host_fingerprint: fp, nonce: 'n-leg', expires_at_ms: Date.now() + 30_000, canonical_payload: 'canon-leg' }),
          };
        }
        if (url.origin === lanOrigin && url.pathname === '/auth/verify-key') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: 'dash-leg-tok' }) };
        }
        if (url.origin === lanOrigin && url.pathname === '/dev/preferences') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ host_display_name: 'Legacy LAN' }) };
        }
        if (url.origin === lanOrigin && url.pathname === '/auth/app-handoff') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ code: 'code-leg-1', target_path: '/app' }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_device_pair',
        version: 2,
        host_url: lanOrigin,
        host_id: hostId,
        host_fingerprint: fp,
        enrollment_id: 'enr-leg-1',
        enrollment_secret: 'sec-leg-1',
        allow_device_key: true,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      })
    );
    app.el('welcome-scan-qr-btn').click();
    await flush(80);

    assert.equal(app.deviceKeyCalls.signPayload, 2);
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/challenge')).length, 1);
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/verify-key')).length, 1);
    assert.equal(app.storedTokens.get(lanOrigin), 'dash-leg-tok');
  }

  // (c) Checked Account Bind with pin binding returning { bound: false } -> rejects BEFORE handoff, storage, or navigation
  {
    const permanentUrl = 'https://h-p909pinfail00001.tunnel.oysterun.com';
    const hostId = 'host-p909-pinfail';
    const fp = 'fp-p909-pinfail';
    const session = {
      session_token: 'sess-p909-pinfail',
      user_id: 'user-p909-pinfail',
      provider: 'apple',
      email_display: 'pin@example.invalid',
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
    let bound = false;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      bindPairOverride: async () => ({ bound: false }),
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'PinFail Mac',
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'PinFail Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_p909_pinfail',
              token: 'dash-must-not-be-used',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-p909-pinfail',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-pinfail',
          enrollment_secret: 'sec-pinfail',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(80);

    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/app-handoff')).length, 0, 'Pin failure must block handoff');
    assert.equal(app.storedTokens.size, 0, 'Pin failure must not store Dashboard session');
    assert.equal(app.navigationErrors.length, 0, 'Pin failure must not navigate');
    assert.match(app.el('status').textContent || '', /Could not verify the permanent Host address/i);
  }
});

test('P909 T3 (Target Attribution & Bounded Retry): unconfirmed enroll replays identical POST without 2nd prompt, confirmed enroll retries ONLY handoff, spent proof stops with ambiguous copy, and Host failures never trigger Cloud offline', async (t) => {
  const permanentUrl = 'https://h-p909retry0000001.tunnel.oysterun.com';
  const hostId = 'host-p909-retry';
  const fp = 'fp-p909-retry';
  const session = {
    session_token: 'sess-p909-retry',
    user_id: 'user-p909-retry',
    provider: 'google',
    email_display: 'retry@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  // (a) First /auth/devices/enroll gets 502 HTML -> replays identical body (signPayload === 1!),
  //     then first /auth/app-handoff gets 503 HTML -> retries ONLY handoff (enroll === 2, handoff === 2, sign === 1!)
  {
    let fakeNow = 1_700_500_000_000;
    let bound = false;
    let enrollCount = 0;
    let handoffCount = 0;
    const enrollBodies = [];
    const handoffAuths = [];
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url, init) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'Retry Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'Retry Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          enrollCount += 1;
          enrollBodies.push(init.body);
          if (enrollCount === 1) {
            return { ok: false, status: 502, headers: new Headers(), text: async () => '<html>Bad Gateway</html>' };
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify({
                credential_id: 'dev_p909_retry_ok',
                token: 'dash-p909-retry-bearer',
                host_id: hostId,
                host_identity: { host_id: hostId, host_fingerprint: fp },
              }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/app-handoff') {
          handoffCount += 1;
          handoffAuths.push(init.headers?.Authorization);
          if (handoffCount === 1) {
            return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>Service Unavailable</html>' };
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify({ code: 'code-p909-retry-ok', target_path: '/app/sessions' }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-p909-retry',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-p909-retry',
          enrollment_secret: 'sec-p909-retry',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);

    assert.equal(enrollCount, 1);
    assert.equal(app.deviceKeyCalls.signPayload, 1);
    assert.equal(app.el('account-bind-confirm-overlay').hidden, false, '502 on enroll must stay in waiting overlay');

    // Poll 2: replays IDENTICAL enroll body (zero 2nd biometric prompt!), enroll succeeds, handoff hits 503
    fakeNow += 1500;
    app.fireTimersWithDelay(1500);
    await flush(60);
    assert.equal(enrollCount, 2);
    assert.equal(enrollBodies[0], enrollBodies[1], 'Replay must send identical serialized enroll body');
    assert.equal(app.deviceKeyCalls.signPayload, 1, 'Replay must NEVER trigger a second Face ID / biometric prompt');
    assert.equal(handoffCount, 1);

    // Poll 3: retries ONLY /auth/app-handoff with same bearer (zero re-enroll, zero challenge/verify!)
    fakeNow += 1500;
    app.fireTimersWithDelay(1500);
    await flush(60);
    assert.equal(enrollCount, 2, 'Confirmed enroll must NEVER re-enroll on handoff retry');
    assert.equal(handoffCount, 2);
    assert.deepEqual(handoffAuths, ['Bearer dash-p909-retry-bearer', 'Bearer dash-p909-retry-bearer']);
    assert.equal(app.deviceKeyCalls.signPayload, 1);
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/challenge')).length, 0);
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/verify-key')).length, 0);
    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.equal(app.storedTokens.get(permanentUrl), 'dash-p909-retry-bearer');
  }

  // (b) Lost enroll reply followed by enrollment_proof_invalid -> stops with ambiguous-proof guidance (Neon Note #3),
  //     whereas clean first-attempt expired proof preserves Host's original error copy!
  for (const hadPriorTransport of [true, false]) {
    let fakeNow = 1_700_600_000_000;
    let bound = false;
    let enrollCalls = 0;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'Ambiguous Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'Ambiguous Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          enrollCalls += 1;
          if (hadPriorTransport && enrollCalls === 1) {
            throw new TypeError('Load failed');
          }
          return {
            ok: false,
            status: 400,
            headers: new Headers(),
            json: async () => ({ code: 'enrollment_proof_invalid', error: 'Host exact proof invalid message.' }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: `bind-amb-${hadPriorTransport}`,
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: `enr-amb-${hadPriorTransport}`,
          enrollment_secret: 'sec-amb',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);
    if (hadPriorTransport) {
      fakeNow += 1500;
      app.fireTimersWithDelay(1500);
      await flush(60);
      assert.equal(
        app.el('status').textContent,
        'Could not confirm pairing with this Host. Scan a new Pairing QR or sign in with your Host password.'
      );
      assert.equal(app.deviceKeyCalls.signPayload, 1);
    } else {
      assert.equal(app.el('status').textContent, 'Host exact proof invalid message.');
    }
    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.equal(app.deviceKeyCalls.deleteHostKey, 0);
  }

  // (c) Cloud 503 HTML on /v1/account/hosts during loadMyHosts triggers Cloud offline fallback,
  //     while non-network HTTP 500 JSON error does NOT misattribute to Cloud unreachable!
  {
    let mode = '503';
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      responder: (url) => {
        if (url.pathname === '/v1/account/hosts') {
          if (mode === '503') {
            return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>503</html>' };
          }
          return { ok: false, status: 500, headers: new Headers(), text: async () => JSON.stringify({ detail: 'Internal error' }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(60);
    assert.match(app.el('status').textContent || '', /Oysterun Cloud cannot be reached right now/i);

    mode = '500';
    app.el('manual-back-button').click();
    await flush(60);
    assert.equal(app.el('status').textContent, 'Internal error');
    assert.doesNotMatch(app.el('status').textContent || '', /Oysterun Cloud cannot be reached/i);
  }
});

test('P909 T4 (Route Drift Guard, Cloud-List Deadline vs Pending Host Failure, and Failed Local Index Legacy Fallback)', async (t) => {
  const permanentUrl = 'https://h-p909t40000000001.tunnel.oysterun.com';
  const driftedUrl = 'https://h-p909drifted00002.tunnel.oysterun.com';
  const hostId = 'host-p909-t4';
  const fp = 'fp-p909-t4';
  const session = {
    session_token: 'sess-p909-t4',
    user_id: 'user-p909-t4',
    provider: 'apple',
    email_display: 't4@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  // (a) Route drift after confirmed enroll token -> fails closed without forwarding token to drifted origin!
  {
    let fakeNow = 1_700_700_000_000;
    let bound = false;
    let pollNum = 0;
    let handoffCalls = 0;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'Drift Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          if (bound) pollNum += 1;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound
                ? [{ host_id: hostId, display_name: 'Drift Mac', permanent_url: pollNum >= 2 ? driftedUrl : permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }]
                : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_p909_drift',
              token: 'dash-p909-drift-secret',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.pathname === '/auth/app-handoff') {
          handoffCalls += 1;
          if (handoffCalls === 1) throw new TypeError('Load failed');
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ code: 'must-never-run' }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-p909-drift',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-p909-drift',
          enrollment_secret: 'sec-p909-drift',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);

    fakeNow += 1500;
    app.fireTimersWithDelay(1500);
    await flush(60);

    assert.equal(app.fetches.filter((f) => f.url.startsWith(driftedUrl)).length, 0, 'Must NEVER send bearer or handoff to drifted origin');
    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.match(app.el('status').textContent || '', /changed during connection/i);
  }

  // (b) Persistent Cloud list 503 failure at 45s deadline -> Cloud offline fallback
  {
    let fakeNow = 1_700_800_000_000;
    let bound = false;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'CloudDown Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          if (bound) {
            return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>Cloud 503</html>' };
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-p909-clouddown',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-p909-clouddown',
          enrollment_secret: 'sec-p909-clouddown',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);

    fakeNow += 46_000;
    app.fireTimersWithDelay(45000);
    await flush(40);

    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.match(app.el('status').textContent || '', /Oysterun Cloud cannot be reached right now/i);
    assert.match(app.el('manual-back-label').textContent || '', /Retry My Hosts/i);
  }

  // (c) Checked Account Bind against legacy Host omitting token even when localStorage index write throws ->
  //     still completes challenge/verify ONCE using returned credential_id!
  {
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
              host_display_name: 'LegacyNoIdx Mac',
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'LegacyNoIdx Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_p909_noidx',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/challenge') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ challenge_id: 'chl-noidx', host_id: hostId, host_fingerprint: fp, nonce: 'n-noidx', expires_at_ms: Date.now() + 30_000, canonical_payload: 'canon-noidx' }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/verify-key') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ token: 'dash-noidx-ok' }) };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/app-handoff') {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ code: 'code-noidx', target_path: '/app/sessions' }) };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    // Simulate failed best-effort localStorage write for NATIVE_DEVICE_KEYS_STORAGE_KEY
    const origSetItem = app.w.localStorage.setItem.bind(app.w.localStorage);
    app.w.localStorage.setItem = (k, v) => {
      if (k === NATIVE_DEVICE_KEYS_STORAGE_KEY) {
        throw new Error('QuotaExceededError');
      }
      return origSetItem(k, v);
    };

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-p909-noidx',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-p909-noidx',
          enrollment_secret: 'sec-p909-noidx',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(80);

    assert.equal(app.deviceKeyCalls.signPayload, 2);
    assert.equal(app.storedTokens.get(permanentUrl), 'dash-noidx-ok');
    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
  }
});

test('P909 T5 (A1: Expired Pending Enroll, One-Time Redeem, And Verify Proof Never Re-Sign Or Re-Send)', async (t) => {
  const permanentUrl = 'https://h-p909t50000000001.tunnel.oysterun.com';
  const hostId = 'host-p909-t5';
  const fp = 'fp-p909-t5';
  const session = {
    session_token: 'sess-p909-t5',
    user_id: 'user-p909-t5',
    provider: 'apple',
    email_display: 't5@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  // (a) Enroll proof with 1.1s left -> 502 on poll 1 -> poll 2 at +1.5s past expiry MUST fail closed without re-signing
  {
    let fakeNow = 1_700_900_000_000;
    let bound = false;
    let enrollCalls = 0;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'ExpireEnroll Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'ExpireEnroll Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          enrollCalls += 1;
          return { ok: false, status: 502, headers: new Headers(), text: async () => '<html>502</html>' };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a1-enroll',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a1-exp',
          enrollment_secret: 'sec-a1-exp',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 1100).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);
    assert.equal(enrollCalls, 1);
    assert.equal(app.deviceKeyCalls.ensureHostKey, 1);
    assert.equal(app.deviceKeyCalls.signPayload, 1);

    fakeNow += 1500;
    app.fireTimersWithDelay(1500);
    await flush(60);
    assert.equal(enrollCalls, 1, 'A1: Expired pending enroll must NOT re-send /auth/devices/enroll');
    assert.equal(app.deviceKeyCalls.ensureHostKey, 1, 'A1: Expired pending enroll must NOT call ensureHostKey again');
    assert.equal(app.deviceKeyCalls.signPayload, 1, 'A1: Expired pending enroll must NOT trigger a second biometric signPayload');
    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.equal(
      app.el('status').textContent,
      'Could not confirm pairing with this Host. Scan a new Pairing QR or sign in with your Host password.'
    );
  }

  // (b) One-time redeem with 1.1s left -> 503 on poll 1 -> poll 2 at +1.5s past expiry MUST fail closed without re-sending
  {
    let fakeNow = 1_700_910_000_000;
    let bound = false;
    let redeemCalls = 0;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'ExpireRedeem Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'ExpireRedeem Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/qr/redeem-one-time') {
          redeemCalls += 1;
          return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>503</html>' };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a1-redeem',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: false,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a1-redeem',
          enrollment_secret: 'sec-a1-redeem',
          host_fingerprint: fp,
          allow_device_key: false,
          expires_at: new Date(fakeNow + 1100).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);
    assert.equal(redeemCalls, 1);

    fakeNow += 1500;
    app.fireTimersWithDelay(1500);
    await flush(60);
    assert.equal(redeemCalls, 1, 'A1: Expired pending redeem must NOT re-send /auth/qr/redeem-one-time');
    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.equal(
      app.el('status').textContent,
      'Could not confirm pairing with this Host. Scan a new Pairing QR or sign in with your Host password.'
    );
  }

  // (c) Legacy Host omitted-token enroll -> challenge (30s) -> verify 503 -> +31s past challenge expiry inside 45s wait ->
  //     MUST stop with Sign-in timed out without requesting a 2nd challenge or triggering a 3rd biometric prompt!
  {
    let fakeNow = 1_700_920_000_000;
    let bound = false;
    let challengeCalls = 0;
    let verifyCalls = 0;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'ExpireVerify Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'ExpireVerify Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_a1_verify',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/challenge') {
          challengeCalls += 1;
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              challenge_id: `chl-a1-${challengeCalls}`,
              host_id: hostId,
              host_fingerprint: fp,
              nonce: `n-${challengeCalls}`,
              expires_at_ms: fakeNow + 30_000,
              canonical_payload: `canon-${challengeCalls}`,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/verify-key') {
          verifyCalls += 1;
          return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>503</html>' };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a1-verify',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a1-verify',
          enrollment_secret: 'sec-a1-verify',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);
    assert.equal(challengeCalls, 1);
    assert.equal(verifyCalls, 1);
    assert.equal(app.deviceKeyCalls.signPayload, 2);

    fakeNow += 31_000;
    app.fireTimersWithDelay(1500);
    await flush(60);
    assert.equal(challengeCalls, 1, 'A1: Expired pending verify must NOT fetch a second challenge');
    assert.equal(verifyCalls, 1, 'A1: Expired pending verify must NOT send a second verify-key');
    assert.equal(app.deviceKeyCalls.signPayload, 2, 'A1: Expired pending verify must NOT trigger a 3rd biometric prompt');
    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.match(app.el('status').textContent || '', /Sign-in timed out/i);
    assert.equal(app.getNativeDeviceKeys()[hostId]?.credential_id, 'dev_a1_verify', 'Device key must remain preserved');
  }
});

test('P909 T6 (A2: Mid-Flight Cancellation & Delayed Stale-Credential Guards Prevent Late Side Effects)', async (t) => {
  const permanentUrl = 'https://h-p909t60000000001.tunnel.oysterun.com';
  const hostId = 'host-p909-t6';
  const fp = 'fp-p909-t6';
  const session = {
    session_token: 'sess-p909-t6',
    user_id: 'user-p909-t6',
    provider: 'apple',
    email_display: 't6@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  // (a) Cancel during sha256HexOfBase64 (crypto.subtle.digest) -> ZERO signPayload & ZERO enroll
  {
    let bound = false;
    let resolveDigest;
    const digestPaused = new Promise((r) => {
      resolveDigest = r;
    });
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
              host_display_name: 'CancelDigest Mac',
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'CancelDigest Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    const origDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    Object.defineProperty(app.w, 'crypto', {
      configurable: true,
      value: {
        subtle: {
          digest: async (...args) => {
            await digestPaused;
            return origDigest(...args);
          },
        },
      },
    });

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a2-digest',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a2-digest',
          enrollment_secret: 'sec-a2-digest',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(40);

    // User cancels ("Go to My Hosts") while sha256HexOfBase64 is suspended
    app.el('account-bind-cancel-btn').click();
    await flush(20);
    resolveDigest();
    await flush(60);

    assert.equal(app.deviceKeyCalls.signPayload, 0, 'A2: Cancel during sha256HexOfBase64 must NEVER call signPayload');
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/devices/enroll')).length, 0);
  }

  // (b) Cancel during first bindPair(origin) -> ZERO second bindPair(--sites)
  {
    let bound = false;
    let resolveFirstBind;
    const firstBindPaused = new Promise((r) => {
      resolveFirstBind = r;
    });
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      bindPairOverride: async () => {
        await firstBindPaused;
        return { bound: true };
      },
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'CancelBindPair Mac',
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'CancelBindPair Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a2-bindpair',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: false,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a2-bp',
          enrollment_secret: 'sec-a2-bp',
          host_fingerprint: fp,
          allow_device_key: false,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(40);
    assert.equal(app.bindPairCalls.length, 1);

    app.el('account-bind-cancel-btn').click();
    await flush(20);
    resolveFirstBind();
    await flush(60);
    assert.equal(app.bindPairCalls.length, 1, 'A2: Cancel during first bindPair must NEVER invoke second --sites bindPair');
  }

  // (c) Delayed challenge 403 credential_revoked resolving AFTER cancel & newer credential saved ->
  //     MUST NOT delete newer credential_id, and delayed 200 challenge after cancel MUST NOT call signPayload!
  for (const mode of ['delayed_revoked', 'delayed_ok']) {
    let bound = false;
    let resolveChallenge;
    const challengePaused = new Promise((r) => {
      resolveChallenge = r;
    });
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nativeDeviceKeys: { [hostId]: { credential_id: 'dev_old_a2', host_id: hostId } },
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'CancelChallenge Mac',
              expires_at: new Date(Date.now() + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'CancelChallenge Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/challenge') {
          return {
            ok: mode === 'delayed_ok',
            status: mode === 'delayed_ok' ? 200 : 403,
            headers: new Headers(),
            text: async () => {
              await challengePaused;
              if (mode === 'delayed_ok') {
                return JSON.stringify({
                  challenge_id: 'chl-delayed-ok',
                  host_id: hostId,
                  host_fingerprint: fp,
                  nonce: 'n-del',
                  expires_at_ms: Date.now() + 30_000,
                  canonical_payload: 'canon-del',
                });
              }
              return JSON.stringify({ code: 'credential_revoked', error: 'Revoked' });
            },
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: `bind-a2-${mode}`,
        host_id: hostId,
        host_fingerprint: fp,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(40);

    // Cancel while /auth/challenge body read is paused, and simulate a newer pairing replacing localStorage
    app.el('account-bind-cancel-btn').click();
    app.w.localStorage.setItem(
      NATIVE_DEVICE_KEYS_STORAGE_KEY,
      JSON.stringify({ [hostId]: { credential_id: 'dev_newer_a2', host_id: hostId } })
    );
    resolveChallenge();
    await flush(60);

    assert.equal(
      app.getNativeDeviceKeys()[hostId]?.credential_id,
      'dev_newer_a2',
      `A2 (${mode}): Delayed stale challenge response must NEVER wipe newer credential_id`
    );
    assert.equal(
      app.deviceKeyCalls.signPayload,
      0,
      `A2 (${mode}): Delayed challenge response after cancel must NEVER invoke signPayload`
    );
  }
});

test('P909 T7 (A3: Terminal HTTP 410/429 Preserved Without Retry Even When Body Read Throws TypeError)', async (t) => {
  const permanentUrl = 'https://h-p909t70000000001.tunnel.oysterun.com';
  const hostId = 'host-p909-t7';
  const fp = 'fp-p909-t7';
  const session = {
    session_token: 'sess-p909-t7',
    user_id: 'user-p909-t7',
    provider: 'apple',
    email_display: 't7@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  for (const status of [410, 429]) {
    for (const readerMode of ['text_throws', 'json_only_throws']) {
      let fakeNow = 1_700_950_000_000;
      let bound = false;
      let enrollCalls = 0;
      const app = mountBootstrap({
        platform: 'ios',
        native: true,
        session,
        nowFn: () => fakeNow,
        responder: (url) => {
          if (url.pathname === '/v1/account/bind/preview') {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                host_id: hostId,
                host_display_name: `Term${status} Mac`,
                expires_at: new Date(fakeNow + 600_000).toISOString(),
                already_owned_by_you: false,
                bound_hosts_count: 0,
                max_hosts_per_account: 5,
                quota_exceeded: false,
              }),
            };
          }
          if (url.pathname === '/v1/account/bind') {
            bound = true;
            return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
          }
          if (url.pathname === '/v1/account/hosts') {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                hosts: bound ? [{ host_id: hostId, display_name: `Term${status} Mac`, permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
                max_hosts_per_account: 5,
              }),
            };
          }
          if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
            enrollCalls += 1;
            if (readerMode === 'text_throws') {
              return {
                ok: false,
                status,
                headers: new Headers(),
                text: async () => {
                  throw new TypeError('Load failed');
                },
              };
            }
            return {
              ok: false,
              status,
              headers: new Headers(),
              json: async () => {
                throw new TypeError('Load failed');
              },
            };
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
        },
      });
      t.after(() => app.dom.window.close());
      await flush(40);

      app.setQrScanResult(
        JSON.stringify({
          type: 'oysterun_account_bind',
          version: 2,
          bind_code: `bind-a3-${status}-${readerMode}`,
          host_id: hostId,
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
          local_enrollment: {
            enrollment_id: `enr-a3-${status}-${readerMode}`,
            enrollment_secret: 'sec-a3',
            host_fingerprint: fp,
            allow_device_key: true,
            expires_at: new Date(fakeNow + 600_000).toISOString(),
          },
        })
      );
      app.el('empty-scan-qr-btn').click();
      await flush(40);
      app.el('account-bind-confirm-btn').click();
      await flush(60);

      // Advance timers to verify no retry was scheduled
      fakeNow += 3000;
      app.fireTimersWithDelay(1500);
      await flush(40);

      assert.equal(enrollCalls, 1, `A3 (${status}/${readerMode}): Must NEVER retry terminal HTTP ${status}`);
      assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
      assert.match(app.el('status').textContent || '', new RegExp(`HTTP ${status}`));
    }
  }
});

test('P909 T8 (A4: Separate Host vs Cloud Transport Tracking & Legacy Enrolled Progress At 45s Deadline)', async (t) => {
  const permanentUrl = 'https://h-p909t80000000001.tunnel.oysterun.com';
  const hostId = 'host-p909-t8';
  const fp = 'fp-p909-t8';
  const session = {
    session_token: 'sess-p909-t8',
    user_id: 'user-p909-t8',
    provider: 'apple',
    email_display: 't8@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  // (a) Poll 1: Host enroll 503 -> Poll 2: Cloud list 502 -> Poll 3: Cloud list 200 (Host offline) ->
  //     45s deadline MUST still preserve unresolved Host failure (not pairing-incomplete, not Cloud offline)!
  {
    let fakeNow = 1_700_980_000_000;
    let bound = false;
    let cloudPoll = 0;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'MixedFail Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          if (!bound) {
            return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
          }
          cloudPoll += 1;
          if (cloudPoll === 1) {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                hosts: [{ host_id: hostId, display_name: 'MixedFail Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }],
                max_hosts_per_account: 5,
              }),
            };
          }
          if (cloudPoll === 2) {
            return { ok: false, status: 502, headers: new Headers(), text: async () => '<html>Cloud 502</html>' };
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: [{ host_id: hostId, display_name: 'MixedFail Mac', permanent_url: permanentUrl, online: false, remote_eligible: true, capabilities: { zero_trust_host_login: true } }],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>Host 503</html>' };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a4-mixed',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a4-mixed',
          enrollment_secret: 'sec-a4-mixed',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);

    // Poll 2 (Cloud 502)
    fakeNow += 1500;
    app.fireTimersWithDelay(1500);
    await flush(60);

    // Poll 3 (Cloud 200, Host offline)
    fakeNow += 1500;
    app.fireTimersWithDelay(1500);
    await flush(60);

    // 45s deadline fires
    fakeNow += 45_000;
    app.fireTimersWithDelay(45000);
    await flush(40);

    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.match(app.el('status').textContent || '', /MixedFail Mac is bound to your account, but Cannot reach an Oysterun Host/i);
    assert.doesNotMatch(app.el('status').textContent || '', /Oysterun Cloud cannot be reached/i);
    assert.doesNotMatch(app.el('status').textContent || '', /has not completed local Host pairing yet/i);
  }

  // (b) Legacy Host enroll confirmed (token omitted) -> /auth/challenge hangs until 45s deadline ->
  //     status MUST reflect that phone IS paired (not "has not completed local Host pairing yet")!
  {
    let fakeNow = 1_700_990_000_000;
    let bound = false;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url, init) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'LegacyHang Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'LegacyHang Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_a4_legacy_hang',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/challenge') {
          return new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const e = new Error('Aborted');
              e.name = 'AbortError';
              reject(e);
            });
          });
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a4-legacyhang',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a4-legacyhang',
          enrollment_secret: 'sec-a4-legacyhang',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);

    fakeNow += 46_000;
    app.fireTimersWithDelay(45000);
    await flush(40);

    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.equal(
      app.el('status').textContent,
      'Your account is bound and this phone is paired, but sign-in did not finish. Open this Host from My Hosts to continue signing in.'
    );
    assert.doesNotMatch(app.el('status').textContent || '', /has not completed local Host pairing yet/i);
  }
});

test('P909 T9 (A2a: Stale Delayed /auth/login-options During Pairing Never Overwrites Newer Verified Push Epoch)', async (t) => {
  const permanentUrl = 'https://h-p909t90000000001.tunnel.oysterun.com';
  const hostId = 'host-p909-t9';
  const fp = 'fp-p909-t9';
  const TRUSTED_META_KEY = 'oysterun.p903.trusted_host_push_meta.v1';

  for (const platform of ['ios', 'android']) {
    for (const staleCause of ['account_switch', 'deadline_past_before_timer']) {
      let fakeNow = 1_701_000_000_000;
      let bound = false;
      let resolveStaleLoginOptions;
      const staleLoginOptionsPaused = new Promise((r) => {
        resolveStaleLoginOptions = r;
      });
      const session = {
        session_token: `sess-p909-t9-${platform}-${staleCause}`,
        user_id: 'user-p909-t9-a',
        provider: 'apple',
        email_display: 't9@example.invalid',
        expires_at: new Date(fakeNow + 86_400_000).toISOString(),
      };
      const nativeSyncCalls = [];

      const app = mountBootstrap({
        platform,
        native: true,
        session,
        nowFn: () => fakeNow,
        responder: (url) => {
          if (url.pathname === '/v1/account/bind/preview') {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                host_id: hostId,
                host_display_name: 'EpochRace Mac',
                expires_at: new Date(fakeNow + 600_000).toISOString(),
                already_owned_by_you: false,
                bound_hosts_count: 0,
                max_hosts_per_account: 5,
                quota_exceeded: false,
              }),
            };
          }
          if (url.pathname === '/v1/account/bind') {
            bound = true;
            return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
          }
          if (url.pathname === '/v1/account/hosts') {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                hosts: bound ? [{ host_id: hostId, display_name: 'EpochRace Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
                max_hosts_per_account: 5,
              }),
            };
          }
          if (url.origin === permanentUrl && url.pathname === '/auth/login-options') {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              text: async () => {
                await staleLoginOptionsPaused;
                return JSON.stringify({
                  host_id: hostId,
                  cloud_stage: 'beta',
                  registration_epoch: 'ep_stale_e1_000000000000',
                  push_metadata_verified: true,
                });
              },
            };
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
        },
      });
      t.after(() => app.dom.window.close());
      await flush(40);

      // Install native push metadata sync spy for the active platform
      const pluginName = platform === 'android' ? 'OysterunAndroidPush' : 'OysterunAppAttest';
      app.w.Capacitor.Plugins[pluginName] = {
        ...(app.w.Capacitor.Plugins[pluginName] || {}),
        syncTrustedHostPushMetadata: async (args) => {
          nativeSyncCalls.push(args);
          return { ok: true };
        },
      };

      // Start checked Account Bind without cloud_stage hint so resolveTrustedStageForHostOrigin hits /auth/login-options
      app.setQrScanResult(
        JSON.stringify({
          type: 'oysterun_account_bind',
          version: 2,
          bind_code: `bind-a2a-${platform}-${staleCause}`,
          host_id: hostId,
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
          local_enrollment: {
            enrollment_id: `enr-a2a-${platform}-${staleCause}`,
            enrollment_secret: 'sec-a2a',
            host_fingerprint: fp,
            allow_device_key: true,
            expires_at: new Date(fakeNow + 600_000).toISOString(),
          },
        })
      );
      app.el('empty-scan-qr-btn').click();
      await flush(40);
      app.el('account-bind-confirm-btn').click();
      await flush(50);

      // Simulate newer verified epoch E2 committed while E1 /auth/login-options is still paused
      app.w.localStorage.setItem(
        TRUSTED_META_KEY,
        JSON.stringify({
          [hostId]: {
            cloud_stage: 'beta',
            registration_epoch: 'ep_newer_e2_111111111111',
            updated_at: new Date(fakeNow).toISOString(),
          },
        })
      );
      let metaWritesAfterE2 = 0;
      const origSetItem = app.w.localStorage.setItem.bind(app.w.localStorage);
      app.w.localStorage.setItem = (k, v) => {
        if (k === TRUSTED_META_KEY) metaWritesAfterE2 += 1;
        return origSetItem(k, v);
      };
      const syncsBefore = nativeSyncCalls.length;

      if (staleCause === 'account_switch') {
        app.w.localStorage.setItem(
          ACCOUNT_SESSION_KEY,
          JSON.stringify({
            session_token: 'sess-other-account',
            user_id: 'user-p909-t9-b',
            provider: 'google',
            email_display: 'other@example.invalid',
            expires_at: new Date(fakeNow + 86_400_000).toISOString(),
          })
        );
      } else {
        // Advance clock to 45,001 ms BEFORE firing the deadline timer callback
        fakeNow += 45_001;
      }

      // Release stale E1 payload
      resolveStaleLoginOptions();
      await flush(60);

      const storedMeta = JSON.parse(app.w.localStorage.getItem(TRUSTED_META_KEY) || '{}');
      assert.equal(
        storedMeta[hostId]?.registration_epoch,
        'ep_newer_e2_111111111111',
        `A2a (${platform}/${staleCause}): Stale E1 login-options MUST NOT overwrite newer verified epoch E2`
      );
      assert.equal(
        metaWritesAfterE2,
        0,
        `A2a (${platform}/${staleCause}): Stale E1 login-options MUST cause 0 localStorage metadata writes`
      );
      assert.equal(
        nativeSyncCalls.length - syncsBefore,
        0,
        `A2a (${platform}/${staleCause}): Stale E1 login-options MUST cause 0 native push metadata sync calls`
      );
      assert.equal(
        app.fetches.filter((f) => f.url.endsWith('/auth/devices/enroll')).length,
        0,
        `A2a (${platform}/${staleCause}): Stale attempt MUST NOT proceed to /auth/devices/enroll`
      );
    }
  }
});

test('P909 T10 (A4a: Clearing Host Unreachable On Recovered Challenge Before Biometric Prompt At 45s Deadline)', async (t) => {
  const permanentUrl = 'https://h-p909t10000000001.tunnel.oysterun.com';
  const hostId = 'host-p909-t10';
  const fp = 'fp-p909-t10';
  const session = {
    session_token: 'sess-p909-t10',
    user_id: 'user-p909-t10',
    provider: 'apple',
    email_display: 't10@example.invalid',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };

  // (a) & (b): Legacy Host omits token -> challenge #1 fails (503 or Load failed + intermediate Cloud 502) ->
  //            challenge #2 succeeds -> user waiting on biometric sign when 45s deadline fires ->
  //            MUST show paired-but-sign-in-unfinished copy, NEVER Host-unreachable!
  for (const scenario of ['challenge_503_then_ok', 'challenge_load_failed_plus_cloud_502_then_ok']) {
    let fakeNow = 1_701_100_000_000;
    let bound = false;
    let cloudPoll = 0;
    let challengeCalls = 0;
    let signCallCount = 0;
    let resolveSecondSign;
    const secondSignPaused = new Promise((r) => {
      resolveSecondSign = r;
    });

    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'RecoveredChallenge Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          if (!bound) {
            return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
          }
          cloudPoll += 1;
          if (scenario === 'challenge_load_failed_plus_cloud_502_then_ok' && cloudPoll === 2) {
            return { ok: false, status: 502, headers: new Headers(), text: async () => '<html>Cloud 502</html>' };
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: [{ host_id: hostId, display_name: 'RecoveredChallenge Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_a4a_rec',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/challenge') {
          challengeCalls += 1;
          if (challengeCalls === 1) {
            if (scenario === 'challenge_503_then_ok') {
              return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>503</html>' };
            }
            throw new TypeError('Load failed');
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              challenge_id: 'chl-a4a-recovered',
              host_id: hostId,
              host_fingerprint: fp,
              nonce: 'n-a4a',
              expires_at_ms: fakeNow + 30_000,
              canonical_payload: 'canon-a4a',
            }),
          };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    // Pause the 2nd signPayload (login challenge signing) until after 45s deadline
    const origSign = app.w.Capacitor.Plugins.OysterunDeviceKey.signPayload;
    app.w.Capacitor.Plugins.OysterunDeviceKey.signPayload = async (args) => {
      signCallCount += 1;
      if (signCallCount === 2) {
        await secondSignPaused;
      }
      return origSign(args);
    };

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: `bind-a4a-${scenario}`,
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: `enr-a4a-${scenario}`,
          enrollment_secret: 'sec-a4a',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);
    assert.equal(challengeCalls, 1);

    if (scenario === 'challenge_load_failed_plus_cloud_502_then_ok') {
      // Poll 2: Cloud 502
      fakeNow += 1500;
      app.fireTimersWithDelay(1500);
      await flush(60);
    }

    // Next poll at 43.5s: Cloud 200 + challenge #2 200 -> enters signPayload and pauses
    fakeNow += 42_000;
    app.fireTimersWithDelay(1500);
    await flush(60);
    assert.equal(challengeCalls, 2);
    assert.equal(signCallCount, 2);

    // 45s deadline fires while awaiting biometric confirmation
    fakeNow += 2000;
    app.fireTimersWithDelay(45000);
    await flush(40);

    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.equal(
      app.el('status').textContent,
      'Your account is bound and this phone is paired, but sign-in did not finish. Open this Host from My Hosts to continue signing in.',
      `A4a (${scenario}): Recovered challenge waiting on biometric MUST report paired-but-sign-in-unfinished`
    );
    assert.doesNotMatch(app.el('status').textContent || '', /Cannot reach an Oysterun Host/i);

    // Release delayed biometric signature after deadline -> must NOT send /auth/verify-key
    resolveSecondSign();
    await flush(50);
    assert.equal(app.fetches.filter((f) => f.url.endsWith('/auth/verify-key')).length, 0);
  }

  // (c) Contrast: if later /auth/verify-key fails with 503 after challenge succeeded, 45s deadline DOES report Host unreachable!
  {
    let fakeNow = 1_701_200_000_000;
    let bound = false;
    const app = mountBootstrap({
      platform: 'ios',
      native: true,
      session,
      nowFn: () => fakeNow,
      responder: (url) => {
        if (url.pathname === '/v1/account/bind/preview') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              host_id: hostId,
              host_display_name: 'VerifyFail Mac',
              expires_at: new Date(fakeNow + 600_000).toISOString(),
              already_owned_by_you: false,
              bound_hosts_count: 0,
              max_hosts_per_account: 5,
              quota_exceeded: false,
            }),
          };
        }
        if (url.pathname === '/v1/account/bind') {
          bound = true;
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ status: 'bound', host_id: hostId, user_id: session.user_id }) };
        }
        if (url.pathname === '/v1/account/hosts') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              hosts: bound ? [{ host_id: hostId, display_name: 'VerifyFail Mac', permanent_url: permanentUrl, online: true, remote_eligible: true, capabilities: { zero_trust_host_login: true } }] : [],
              max_hosts_per_account: 5,
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/devices/enroll') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              credential_id: 'dev_a4a_vfail',
              host_id: hostId,
              host_identity: { host_id: hostId, host_fingerprint: fp },
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/challenge') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              challenge_id: 'chl-a4a-vfail',
              host_id: hostId,
              host_fingerprint: fp,
              nonce: 'n-vf',
              expires_at_ms: fakeNow + 30_000,
              canonical_payload: 'canon-vf',
            }),
          };
        }
        if (url.origin === permanentUrl && url.pathname === '/auth/verify-key') {
          return { ok: false, status: 503, headers: new Headers(), text: async () => '<html>503</html>' };
        }
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
      },
    });
    t.after(() => app.dom.window.close());
    await flush(40);

    app.setQrScanResult(
      JSON.stringify({
        type: 'oysterun_account_bind',
        version: 2,
        bind_code: 'bind-a4a-vfail',
        host_id: hostId,
        host_fingerprint: fp,
        allow_device_key: true,
        expires_at: new Date(fakeNow + 600_000).toISOString(),
        local_enrollment: {
          enrollment_id: 'enr-a4a-vfail',
          enrollment_secret: 'sec-a4a-vfail',
          host_fingerprint: fp,
          allow_device_key: true,
          expires_at: new Date(fakeNow + 600_000).toISOString(),
        },
      })
    );
    app.el('empty-scan-qr-btn').click();
    await flush(40);
    app.el('account-bind-confirm-btn').click();
    await flush(60);

    fakeNow += 46_000;
    app.fireTimersWithDelay(45000);
    await flush(40);

    assert.equal(app.el('account-bind-confirm-overlay').hidden, true);
    assert.match(app.el('status').textContent || '', /VerifyFail Mac is bound to your account, but Cannot reach an Oysterun Host/i);
  }
});
