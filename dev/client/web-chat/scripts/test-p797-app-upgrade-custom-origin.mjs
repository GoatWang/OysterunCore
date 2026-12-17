// P797 (Owner 2026-12-12 A): App upgrade recovery to custom origin & password login to h-.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const chat = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { JSDOM } = createRequire(join(chat, 'package.json'))('jsdom');
const bootstrapHtml = readFileSync(join(chat, 'capacitor-bootstrap/index.html'), 'utf8');
const navigation = readFileSync(join(chat, 'capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'), 'utf8');
const TARGETS = 'oysterun.stage1.host_target.v1';

const PERMANENT = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
const CUSTOM = 'https://demo-host.tunnel.oysterun.com';
const CUSTOM_HOST = 'demo-host.tunnel.oysterun.com';
const CUSTOM_SITES = 'demo-host--sites.tunnel.oysterun.com';
const HOST_A = '11111111-1111-4111-8111-111111111111';
const HOST_B = '22222222-2222-4222-8222-222222222222';

function makeNativeStore({ owners = {}, pairings = null } = {}) {
  const state = {
    owners: { ...owners },
    pairings: pairings === null ? undefined : JSON.stringify(pairings),
    bindCalls: [],
    savedSnapshots: [],
  };
  const hosts = {
    loadPairings: async () => (state.pairings === undefined ? {} : { records: state.pairings }),
    savePairings: async ({ records }) => {
      state.pairings = records;
      state.savedSnapshots.push(JSON.parse(records));
    },
    allow: async () => {},
    bindPair: async ({ origin, hostId, replace }) => {
      state.bindCalls.push([origin, hostId, Boolean(replace)]);
      const host = new URL(origin).hostname;
      if (replace && !host.startsWith('h-')) throw new Error('Invalid Managed Host pairing.');
      if (state.owners[host] === undefined || (replace && state.owners[host] !== hostId)) {
        state.owners[host] = hostId;
      }
      return { bound: state.owners[host] === hostId };
    },
  };
  return { state, hosts };
}

async function startBootstrap({ saved = [], nativePairings = null, owners = {}, tokens = {}, responder } = {}) {
  const native = makeNativeStore({ owners, pairings: nativePairings });
  const dom = new JSDOM(bootstrapHtml, { url: 'https://bootstrap.invalid/index.html', runScripts: 'outside-only' });
  const w = dom.window;
  const tokenStore = { ...tokens };
  const requests = [];

  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = { defaultHostOrigin: '', hostTargetStorageKey: TARGETS };
  w.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    Plugins: {
      OysterunAppHosts: native.hosts,
      OysterunDashboardAuth: {
        load: async ({ origin }) => (tokenStore[origin] ? { status: 'success_with_token', token: tokenStore[origin] } : { status: 'item_not_found' }),
        save: async ({ origin, token }) => { tokenStore[origin] = token; return { saved: true }; },
        clear: async ({ origin }) => { delete tokenStore[origin]; return { cleared: true }; },
      },
    },
  };
  w.setTimeout = () => 1;
  w.clearTimeout = () => {};
  w.fetch = async (url, init) => {
    const parsed = new URL(url);
    if (!parsed.pathname.includes('client-auth-loss-diagnostic')) {
      requests.push([parsed.origin, parsed.pathname, init?.headers?.['X-Oysterun-Paired-Host'] || null]);
    }
    return responder(parsed, init);
  };
  if (saved.length) w.localStorage.setItem(TARGETS, JSON.stringify(saved));
  w.eval(navigation);
  const mainScript = [...bootstrapHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1]
    .replace('void initializeSavedHosts();', 'window.testQr = connectWithQrPayload; window.testPassword = connectWithPassword; void initializeSavedHosts();');
  w.eval(mainScript);
  for (let i = 0; i < 60; i += 1) await Promise.resolve();
  return {
    dom,
    w,
    native,
    requests,
    currentPairings: () => (native.state.pairings ? JSON.parse(native.state.pairings) : JSON.parse(w.localStorage.getItem(TARGETS) || '[]')),
  };
}

function defaultResponder({ hostId = HOST_A, customOrigin = CUSTOM } = {}) {
  return (url) => {
    if (url.hostname === 'api.oysterun.com') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          host_id: hostId,
          origin: PERMANENT,
          ...(customOrigin ? { custom_origin: customOrigin } : {}),
        }),
      };
    }
    if (url.pathname === '/auth/login') {
      return { ok: true, status: 200, json: async () => ({ token: 'dash-token' }) };
    }
    if (url.pathname === '/dev/preferences') {
      return { ok: true, status: 200, json: async () => ({ display_name: 'My Mac' }) };
    }
    if (url.pathname === '/auth/app-handoff') {
      return { ok: true, status: 200, json: async () => ({ code: 'handoff-code', target_path: '/app', display_name: 'My Mac' }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

test('P797: legacy custom-origin record without host_id does not block restore; switches to custom origin and deduplicates legacy entry', async () => {
  const app = await startBootstrap({
    nativePairings: [
      { direct_host_url: PERMANENT, display_name: 'My Mac', host_id: HOST_A },
      { direct_host_url: CUSTOM, display_name: 'Old Llama' }, // pre-1.7.11 legacy record without host_id
    ],
    tokens: { [PERMANENT]: 'saved-token' },
    responder: defaultResponder(),
  });
  try {
    assert.ok(
      app.requests.some(([origin, path, pin]) => origin === CUSTOM && path === '/auth/app-handoff' && pin === HOST_A),
      `expected restore handoff on custom origin, got ${JSON.stringify(app.requests)}`
    );
    assert.equal(app.native.state.owners[CUSTOM_HOST], HOST_A);
    assert.equal(app.native.state.owners[CUSTOM_SITES], HOST_A);
    const pairings = app.currentPairings();
    assert.equal(pairings.length, 1, 'duplicate legacy record without host_id must be removed');
    assert.equal(pairings[0].direct_host_url, PERMANENT);
    assert.equal(pairings[0].host_id, HOST_A);
    assert.equal(pairings[0].custom_host_url, CUSTOM);
  } finally {
    app.dom.window.close();
  }
});

test('P797: QR login with legacy custom-origin record without host_id switches to custom origin and removes duplicate legacy entry', async () => {
  const app = await startBootstrap({
    nativePairings: [{ direct_host_url: CUSTOM, display_name: 'Old Llama' }],
    responder: defaultResponder(),
  });
  try {
    await app.w.testQr(JSON.stringify({ u: PERMANENT, b: 'qr-bootstrap', h: HOST_A }));
    assert.ok(
      app.requests.some(([origin, path, pin]) => origin === CUSTOM && path === '/auth/login' && pin === HOST_A),
      `expected QR login on custom origin, got ${JSON.stringify(app.requests)}`
    );
    const pairings = app.currentPairings();
    assert.equal(pairings.length, 1);
    assert.equal(pairings[0].direct_host_url, PERMANENT);
    assert.equal(pairings[0].custom_host_url, CUSTOM);
  } finally {
    app.dom.window.close();
  }
});

test('P797: explicit different host_id in saved targets OR native owner conflict still blocks switch and stays on permanent h-', async () => {
  // Case 1: saved target explicitly belongs to HOST_B.
  const app1 = await startBootstrap({
    nativePairings: [
      { direct_host_url: PERMANENT, display_name: 'Host A', host_id: HOST_A },
      { direct_host_url: CUSTOM, display_name: 'Host B', host_id: HOST_B },
    ],
    tokens: { [PERMANENT]: 'saved-token' },
    responder: defaultResponder(),
  });
  try {
    assert.ok(
      app1.requests.some(([origin, path]) => origin === PERMANENT && path === '/auth/app-handoff'),
      'must stay on permanent h- when saved record explicitly belongs to another host_id'
    );
    assert.ok(
      !app1.requests.some(([origin]) => origin === CUSTOM),
      'must not send credentials to custom origin owned by another host_id'
    );
    assert.equal(app1.currentPairings().length, 2, 'must not delete record with explicit different host_id');
  } finally {
    app1.dom.window.close();
  }

  // Case 2: native oysterun-origin-owners.json already bound CUSTOM to HOST_B (first-owner-wins).
  const app2 = await startBootstrap({
    nativePairings: [
      { direct_host_url: PERMANENT, display_name: 'Host A', host_id: HOST_A },
      { direct_host_url: CUSTOM, display_name: 'Old Llama' },
    ],
    owners: { [CUSTOM_HOST]: HOST_B, [CUSTOM_SITES]: HOST_B },
    tokens: { [PERMANENT]: 'saved-token' },
    responder: defaultResponder(),
  });
  try {
    assert.ok(app2.requests.some(([origin, path]) => origin === PERMANENT && path === '/auth/app-handoff'));
    assert.ok(!app2.requests.some(([origin]) => origin === CUSTOM));
    assert.equal(app2.native.state.owners[CUSTOM_HOST], HOST_B, 'native first-owner-wins must remain intact');
  } finally {
    app2.dom.window.close();
  }
});

test('P797: connectWithPassword to permanent h- switches directly to custom origin on login', async () => {
  const app = await startBootstrap({ responder: defaultResponder() });
  try {
    app.w.document.getElementById('host-url').value = PERMANENT;
    app.w.document.getElementById('host-password').value = 'fixture-password';
    await app.w.testPassword();
    assert.ok(
      app.requests.some(([origin, path, pin]) => origin === CUSTOM && path === '/auth/login' && pin === HOST_A),
      `expected password login to h- to land directly on custom origin, got ${JSON.stringify(app.requests)}`
    );
    assert.ok(
      app.requests.some(([origin, path]) => origin === CUSTOM && path === '/auth/app-handoff'),
      'expected handoff on custom origin'
    );
    const pairings = app.currentPairings();
    assert.equal(pairings[0].direct_host_url, PERMANENT);
    assert.equal(pairings[0].custom_host_url, CUSTOM);
  } finally {
    app.dom.window.close();
  }
});

test('P797: connectWithPassword to custom origin still passes preferredOrigin and works as before', async () => {
  const app = await startBootstrap({ responder: defaultResponder() });
  try {
    app.w.document.getElementById('host-url').value = CUSTOM;
    app.w.document.getElementById('host-password').value = 'fixture-password';
    await app.w.testPassword();
    assert.ok(
      app.requests.some(([origin, path, pin]) => origin === CUSTOM && path === '/auth/login' && pin === HOST_A),
      `expected password login to custom origin to succeed on custom origin, got ${JSON.stringify(app.requests)}`
    );
  } finally {
    app.dom.window.close();
  }
});
