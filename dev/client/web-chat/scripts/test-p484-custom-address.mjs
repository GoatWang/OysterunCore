import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

// P484: the custom Managed address field (Host Preferences), the rename switch on the device that renamed, the
// browser's Managed hostname rule and the App start screen moving its saved sign-in to the new address.
const chat = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadField({ app = false } = {}) {
  const source = readFileSync(join(chat, 'src/oysterun/surfaces/settings/ManagedCustomAddress.tsx'), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module, exports: module.exports, URL, URLSearchParams, Date, encodeURIComponent, Promise,
    require(id) {
      if (id === 'react') return { createElement() {}, useState() {}, useEffect() {}, useRef() {}, useCallback() {} };
      if (id === '../../OysterunHostClient') return { requestOysterunSessionSurface: async () => ({}) };
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === '../../device/OysterunDevice') return { isOysterunNativeApp: () => app, getOysterunAppStartPageUrl: () => 'capacitor://localhost/index.html' };
      if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: () => undefined };
      throw Error('unexpected ' + id);
    },
  });
  return module.exports;
}

test('format rules mirror Cloud (section 1) and each code has the plain-English message', () => {
  const f = loadField();
  const cases = {
    ab: 'custom_name_too_short',
    ['a'.repeat(33)]: 'custom_name_too_long',
    'my_mac': 'custom_name_invalid_characters',
    'My-mac': 'custom_name_invalid_characters',
    '1mac': 'custom_name_must_start_with_letter',
    'mac-': 'custom_name_trailing_hyphen',
    'my--mac': 'custom_name_double_hyphen',
    'h-mac': 'custom_name_reserved_prefix',
    'my-mac': null,
    abc: null,
  };
  for (const [name, code] of Object.entries(cases)) assert.equal(f.customNameFormatCode(name), code, name);
  assert.equal(f.customNameMessage('custom_name_taken'), 'Name already taken.');
  assert.equal(f.customNameMessage('custom_name_double_hyphen'), 'Do not use two hyphens in a row.');
  assert.match(f.customNameMessage('custom_name_change_limited', '2026-11-14T09:00:00Z'), /^You can change it again after .+\.$/);
  assert.equal(f.customNameMessage('cloud_unreachable'), f.CUSTOM_ADDRESS_UNAVAILABLE);
  assert.equal(
    f.CUSTOM_ADDRESS_WARNING,
    'Apps paired with your Host identity can follow a rename. Older Apps paired only with the old name may need to scan the QR again. Shared links keep the old address.'
  );
  assert.equal(f.managedDomainOf('https://h-abcd2345efgh5672.tunnel.oysterun.com'), 'tunnel.oysterun.com');
  assert.equal(f.managedDomainOf('https://h-abcd2345efgh5672.m10-test.oysterun.com'), 'm10-test.oysterun.com');
});

function fakeWindow(origin, { probeFailures = 0 } = {}) {
  const replaced = [];
  let probes = 0;
  const timers = [];
  const win = {
    location: { origin, replace: (url) => replaced.push(url) },
    setTimeout: (fn) => { timers.push(fn); Promise.resolve().then(() => timers.shift()?.()); return 1; },
    Image: class {
      set src(value) {
        probes += 1;
        this.value = value;
        Promise.resolve().then(() => (probes <= probeFailures ? this.onerror() : this.onload()));
      }
    },
  };
  return { win, replaced, probes: () => probes };
}

test('browser rename: waits until the new address serves the Host, then opens it signed in with the one-time code', async () => {
  const f = loadField();
  const { win, replaced, probes } = fakeWindow('https://old-name.tunnel.oysterun.com', { probeFailures: 2 });
  const outcome = await f.switchToNewOysterunAddress(
    { origin: 'https://new-name.tunnel.oysterun.com', handoff: { code: 'c0de-1', target_path: '/app/settings' } },
    win
  );
  assert.equal(outcome, 'moved');
  assert.equal(probes(), 3, 'two Relay not-found answers, then the Host');
  assert.deepEqual(replaced, ['https://new-name.tunnel.oysterun.com/app/settings#oysterun_app_handoff=c0de-1']);
});

test('browser on the permanent address: removing or renaming keeps the page where it is when the address is unchanged', async () => {
  const f = loadField();
  const { win, replaced } = fakeWindow('https://h-abcd2345efgh5672.tunnel.oysterun.com');
  assert.equal(
    await f.switchToNewOysterunAddress({ origin: 'https://h-abcd2345efgh5672.tunnel.oysterun.com', handoff: null }, win),
    'stayed'
  );
  assert.deepEqual(replaced, []);
});

test('App rename: returns to the App start screen with no address in its URL (P620)', async () => {
  const f = loadField({ app: true });
  const { win, replaced } = fakeWindow('https://old-name.tunnel.oysterun.com');
  assert.equal(
    await f.switchToNewOysterunAddress({ origin: 'https://new-name.tunnel.oysterun.com', handoff: { code: 'x', target_path: '/app' } }, win),
    'app'
  );
  assert.deepEqual(replaced, ['capacitor://localhost/index.html']);
});

test('browser Managed hostnames come from the Host-written Managed domain; Relay service names are not Hosts', async () => {
  const browser = readFileSync(join(chat, '../connectivity/managed-host-browser.mjs'), 'utf8');
  const start = browser.indexOf('const DEFAULT_MANAGED_DOMAIN');
  const fnStart = browser.indexOf('function isManagedHostHostname', start);
  const block = browser.slice(start, browser.indexOf('\n}\n', fnStart) + 3);
  const withDomain = (domain) => {
    const document = domain === undefined ? undefined : {
      getElementById: (id) => (id === 'host-managed-domain-json' ? { textContent: JSON.stringify(domain) } : null),
    };
    return vm.runInNewContext(`${block}; isManagedHostHostname`, { globalThis: { document } });
  };
  const prod = withDomain(undefined);
  assert.equal(prod('h-abcd2345efgh5672.tunnel.oysterun.com'), true, 'no Host value: production domain');
  assert.equal(prod('my-mac.tunnel.oysterun.com'), true);
  assert.equal(prod('bootstrap.tunnel.oysterun.com'), false);
  assert.equal(prod('turn.tunnel.oysterun.com'), false);
  assert.equal(prod('a.b.tunnel.oysterun.com'), false, 'one label only');
  assert.equal(prod('my-mac.m10-test.oysterun.com'), false);
  const rehearsal = withDomain('m10-test.oysterun.com');
  assert.equal(rehearsal('h-abcd2345efgh5672.m10-test.oysterun.com'), true, 'rehearsal stack: real Managed path');
  assert.equal(rehearsal('r3-walk-a.m10-test.oysterun.com'), true);
  assert.equal(rehearsal('turn.m10-test.oysterun.com'), false);
  assert.equal(rehearsal('my-mac.tunnel.oysterun.com'), false);
  assert.equal(withDomain('<bad>')('my-mac.tunnel.oysterun.com'), true, 'an invalid value keeps the production domain');
  assert.doesNotMatch(browser, /MANAGED_ENDPOINT_HOSTNAME|tunnel\\\.oysterun\\\.com/, 'no hostname regex pins the domain or the token');
  assert.match(browser, /configuration\.route_names\?\.route_token/);
  const server = readFileSync(join(chat, '../../../host-service/server.mjs'), 'utf8');
  assert.match(server, /<script id="host-managed-domain-json" type="application\/json">\$\{JSON\.stringify\(MANAGED_TUNNEL_DOMAIN\)/);
});

// App start screen (capacitor-bootstrap/index.html): the real script in a DOM.
const bootstrapHtml = readFileSync(join(chat, 'capacitor-bootstrap/index.html'), 'utf8');
const navigation = readFileSync(join(chat, 'capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'), 'utf8');
const TARGETS = 'oysterun.stage1.host_target.v1';
async function startApp(query, { tokens = {}, saved = [], responder, nativeHosts, nativeHttp, pushRoute } = {}) {
  const d = new JSDOM(bootstrapHtml, { url: `https://bootstrap.invalid/index.html${query}`, runScripts: 'outside-only' });
  const w = d.window;
  const store = { ...tokens };
  const fetches = [];
  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = { defaultHostOrigin: '', hostTargetStorageKey: TARGETS };
  w.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    Plugins: {
      PushNotifications: pushRoute ? {
        addListener(name, listener) {
          if (name === 'pushNotificationActionPerformed') {
            Promise.resolve().then(() => listener({ notification: { data: { url: pushRoute } } }));
          }
          return Promise.resolve({remove() {}});
        },
      } : undefined,
      CapacitorHttp: nativeHttp,
      OysterunAppHosts: nativeHosts ?? { bindPair: async () => ({bound: true}), allow: async () => {} },
      OysterunDashboardAuth: {
        load: async ({ origin }) => (store[origin] ? { status: 'success_with_token', token: store[origin] } : { status: 'item_not_found' }),
        save: async ({ origin, token }) => { store[origin] = token; return { saved: true }; },
        clear: async ({ origin }) => { delete store[origin]; return { cleared: true }; },
      },
    },
  };
  w.setTimeout = () => 1;
  w.clearTimeout = () => {};
  w.fetch = async (url, init) => {
    if (!String(url).includes('client-auth-loss-diagnostic')) fetches.push(String(url));
    if (responder) return responder(new URL(url), init);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  w.localStorage.setItem(TARGETS, JSON.stringify(saved));
  w.eval(navigation);
  w.eval([...bootstrapHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1].replace('void initializeSavedHosts();', 'window.testQr = connectWithQrPayload; window.testPassword = connectWithPassword; void initializeSavedHosts();'));
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  return { d, w, store, fetches, targets: () => JSON.parse(w.localStorage.getItem(TARGETS)) };
}

test('App start screen: host_url_changed in its URL changes neither the saved Hosts nor the sign-ins (P620)', async () => {
  const old = 'https://old-name.tunnel.oysterun.com';
  for (const next of ['https://new-name.tunnel.oysterun.com', 'https://evil.example.com']) {
    const s = await startApp(`?host_url_changed=1&old_origin=${encodeURIComponent(old)}&new_origin=${encodeURIComponent(next)}`, {
      tokens: { [old]: 'dash-token' },
      saved: [{ direct_host_url: old, display_name: 'My Mac', last_successful_login_at: '2026-11-13T00:00:00Z' }],
    });
    assert.equal(s.store[next], undefined, next);
    assert.deepEqual(s.targets().map((t) => t.direct_host_url), [old]);
    assert.deepEqual(s.fetches, [], 'an alias-only legacy record cannot identify the original Host');
    s.d.window.close();
  }
});

test('credential requests from QR, password, and restore carry exactly the paired Host ID', async () => {
  const permanent = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
  const id = 'fixture-host-a';
  for (const entry of ['qr', 'password', 'restore']) {
    const counts = [];
    const s = await startApp('', {
      tokens: entry === 'restore' ? { [permanent]: 'fixture' } : {},
      saved: entry === 'restore' ? [{ direct_host_url: permanent, host_id: id }] : [],
      responder(url, init) {
        let value = {};
        if (url.hostname === 'api.oysterun.com') {
          assert.equal(init.credentials, 'omit');
          value = { origin: permanent, host_id: id };
        } else if (['/auth/login','/dev/preferences','/auth/app-handoff'].includes(url.pathname)) {
          counts.push([url.pathname, init.headers['X-Oysterun-Paired-Host'], init.redirect]);
          value = { token: 'fixture', display_name: 'A', code: 'fixture-code', target_path: '/app' };
        }
        return { ok: true, status: 200, json: async () => value };
      },
    });
    try {
      if (entry === 'qr') await s.w.testQr(JSON.stringify({u: permanent, h: id, b: 'public-fixture'}));
      if (entry === 'password') {
        s.w.document.getElementById('host-url').value = permanent;
        s.w.document.getElementById('host-password').value = 'public-fixture';
        await s.w.testPassword();
      }
      const paths = entry === 'restore' ? ['/auth/app-handoff'] : ['/auth/login','/dev/preferences','/auth/app-handoff'];
      assert.deepEqual(counts, paths.map(path => [path, id, 'error']), entry);
    } finally {
      s.d.window.close();
    }
  }
});

test('site addresses cannot receive Dashboard login requests', async () => {
  for (const label of ['h-aaaaaaaaaaaaaaaa--sites', 'demo-host--sites']) {
    const origin = `https://${label}.tunnel.oysterun.com`;
    const app = await startApp('');
    try {
      app.w.document.getElementById('host-url').value = origin;
      app.w.document.getElementById('host-password').value = 'fixture';
      await app.w.testPassword();
      await app.w.testQr(JSON.stringify({ u: origin, b: 'fixture', h: 'fixture-host' }));
      assert.deepEqual(app.fetches, []);
    } finally {
      app.d.window.close();
    }
  }
});

test('password login to a previously bound name uses the new owner’s permanent route', async () => {
  const alias = 'https://demo-host.tunnel.oysterun.com';
  const permanent = 'https://h-bbbbbbbbbbbbbbbb.tunnel.oysterun.com';
  const requests = [];
  const claimed = [];
  const app = await startApp('', {
    nativeHosts: {
      loadPairings: async () => undefined,
      savePairings: async () => {},
      allow: async () => {},
      bindPair: async ({origin, hostId}) => {
        claimed.push([origin, hostId]);
        return {bound: origin !== alias};
      },
    },
    responder(url, init) {
      let value = {host_id: 'host-B', origin: permanent, custom_origin: alias};
      if (['/auth/login', '/dev/preferences', '/auth/app-handoff'].includes(url.pathname)) {
        requests.push([url.origin, init.headers['X-Oysterun-Paired-Host']]);
        value = {token: 'fixture', code: 'fixture-code', target_path: '/app'};
      }
      return {ok: true, status: 200, json: async () => value};
    },
  });
  try {
    app.w.document.getElementById('host-url').value = alias;
    app.w.document.getElementById('host-password').value = 'fixture';
    await app.w.testPassword();
    assert.ok(claimed.some(([origin]) => origin === alias));
    assert.deepEqual(requests, Array.from({length: 3}, () => [permanent, 'host-B']));
    assert.equal(app.store[permanent], 'fixture');
    assert.equal(app.store[alias], undefined);
  } finally {
    app.d.window.close();
  }
});

test('a QR and a saved login follow the current Dashboard name while keeping the permanent credential key', async () => {
  const permanent = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
  const current = 'https://renamed.tunnel.oysterun.com';
  const previous = 'https://old-name.tunnel.oysterun.com';
  const id = 'fixture-host-a';
  for (const entry of ['qr', 'restore']) {
    for (const route of ["available", "alias-moved", "directory-unavailable"]) {
      const attempts = [];
      const app = await startApp('', {
        tokens: entry === 'restore' ? { [permanent]: 'fixture' } : {},
        saved: entry === 'restore' ? [{ direct_host_url: permanent, host_id: id, custom_host_url: previous }] : [],
        responder(url, init) {
          if (url.hostname === 'api.oysterun.com') {
            assert.equal(url.searchParams.get('pairing'), 'true');
            assert.equal(init.credentials, 'omit');
            if (route === 'directory-unavailable') return {ok: false, status: 503};
            return {ok: true, json: async () => ({host_id: id, origin: permanent, custom_origin: current})};
          }
          if (['/auth/login', '/dev/preferences', '/auth/app-handoff'].includes(url.pathname)) {
            assert.equal(init.headers['X-Oysterun-Paired-Host'], id);
            attempts.push(url.origin);
            if (route === 'alias-moved' && url.origin === current) return {ok: false, status: 421, json: async () => ({})};
          }
          return {ok: true, status: 200, json: async () => ({token: 'fixture', code: 'fixture-code', target_path: '/app'})};
        },
      });
      try {
        if (entry === 'qr') await app.w.testQr(JSON.stringify({u: permanent, n: previous, h: id, b: 'fixture'}));
        const destination = route === 'available' ? current : permanent;
        assert.deepEqual(attempts, [
          ...(route === 'alias-moved' ? [current] : []),
          ...Array(entry === 'qr' ? 3 : 1).fill(destination),
        ]);
        assert.equal(app.store[permanent], 'fixture');
        assert.equal(app.store[current], undefined);
      } finally { app.d.window.close(); }
    }
  }
});

test('beta.53 preflight permits login and restore only on the Cloud-confirmed permanent route', async () => {
  const permanent = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
  const alias = 'https://example.tunnel.oysterun.com';
  const id = 'host-A';
  const allowHeaders = 'Content-Type, Authorization, X-Oysterun-RouteC, X-Oysterun-Service-Control-Token';
  for (const entry of ['password', 'custom-password', 'qr', 'restore', 'notification', 'wrong-pairing']) {
    const received = [];
    const probes = [];
    const saved = entry === 'restore' || entry === 'notification';
    const pushRoute = entry === 'notification' ? '/app/sessions/compat/chat' : undefined;
    const app = await startApp('', {
      pushRoute,
      tokens: saved ? { [permanent]: 'fixture' } : {},
      saved: saved ? [{ direct_host_url: permanent, host_id: id }] : [],
      nativeHttp: {
        request: async options => {
          probes.push([options.method, options.url, options.headers['X-Oysterun-Paired-Host'], options.disableRedirects]);
          return {url: options.url, status: 204, headers: {'Access-Control-Allow-Headers': allowHeaders}};
        },
      },
      responder(url, options) {
        if (url.hostname === 'api.oysterun.com') return {
          ok: true, json: async () => ({host_id: id, origin: permanent, custom_origin: alias}),
        };
        const allowed = allowHeaders.toLowerCase().split(', ');
        if (Object.keys(options.headers).some(key => key !== 'Accept' && !allowed.includes(key.toLowerCase()))) {
          throw new TypeError('Header denied by beta.53 preflight');
        }
        if (pushRoute && url.pathname === '/auth/app-handoff') {
          assert.equal(JSON.parse(options.body).target_path, pushRoute);
        }
        if (url.pathname !== '/routec/matrix/client-auth-loss-diagnostic') {
          received.push([url.origin, url.pathname, options.redirect]);
        }
        return {ok: true, status: 200, json: async () => ({token: 'fixture', code: 'fixture', target_path: '/app'})};
      },
    });
    try {
      if (entry.endsWith('password')) {
        app.w.document.getElementById('host-url').value = entry === 'custom-password' ? alias : permanent;
        app.w.document.getElementById('host-password').value = 'fixture';
        await app.w.testPassword();
      } else if (!saved) {
        await app.w.testQr(JSON.stringify({u: permanent, h: entry === 'wrong-pairing' ? 'host-B' : id, b: 'fixture'}));
      }
      const paths = entry === 'wrong-pairing' ? [] : saved ? ['/auth/app-handoff'] :
        ['/auth/login', '/dev/preferences', '/auth/app-handoff'];
      assert.deepEqual(received, paths.map(path => [permanent, path, 'error']), entry);
      assert.deepEqual(probes, entry === 'wrong-pairing' ? [] : [['OPTIONS', permanent + '/auth/login', id, true]]);
    } finally { app.d.window.close(); }
  }
});

test('an unavailable, redirected or ambiguous OPTIONS response keeps the pin', async () => {
  const origin = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com';
  const id = 'host-A';
  const headers = { 'access-control-allow-headers': 'content-type, authorization' };
  for (const probe of [
    { status: 421, url: origin + '/auth/login', headers },
    { status: 204, url: 'https://elsewhere.invalid/auth/login', headers },
    { status: 204, url: origin + '/auth/login', headers: {} },
    { status: 204, url: origin + '/auth/login', headers: { 'access-control-allow-headers': '*' } },
    { status: 204, url: origin + '/auth/login', headers: {
      'access-control-allow-headers': 'Content-Type, Authorization, x-oysterun-paired-host',
    } },
    null,
  ]) {
    const received = [];
    const app = await startApp('', {
      nativeHttp: { request: async () => {
        if (!probe) throw new TypeError('unreachable');
        return probe;
      } },
      responder(url, init) {
        if (url.hostname === 'api.oysterun.com') return {ok: true, json: async () => ({host_id: id, origin})};
        if (url.pathname === '/auth/login') received.push([url.origin, init.headers['X-Oysterun-Paired-Host'], init.redirect]);
        return {ok: false, status: 421, json: async () => ({})};
      },
    });
    try {
      await app.w.testQr(JSON.stringify({u: origin, h: id, b: 'fixture'}));
      assert.deepEqual(received, [[origin, id, 'error']]);
    } finally { app.d.window.close(); }
  }
});

// P707 correction 2: a QR's Host ID is bound only after it is confirmed; a refused QR leaves no binding, and a
// binding left by an earlier refused QR (1.7.11 (24)) is replaced once the owner of the permanent address is confirmed.
function nativeOwnerStore(seed = {}) {
  const owners = { ...seed };
  const calls = [];
  return {
    owners, calls,
    hosts: {
      loadPairings: async () => undefined,
      savePairings: async () => {},
      allow: async () => {},
      // Mirrors the iOS/Android stores: the first owner wins; replace only on an h- address.
      bindPair: async ({ origin, hostId, replace }) => {
        calls.push([origin, hostId, Boolean(replace)]);
        const host = new URL(origin).hostname;
        if (replace && !host.startsWith('h-')) throw new Error('Invalid Managed Host pairing.');
        if (owners[host] === undefined || (replace && owners[host] !== hostId)) owners[host] = hostId;
        return { bound: owners[host] === hostId };
      },
    },
  };
}

const hostB = 'https://h-bbbbbbbbbbbbbbbb.tunnel.oysterun.com';
const bHost = new URL(hostB).hostname;
const bSites = 'h-bbbbbbbbbbbbbbbb--sites.tunnel.oysterun.com';

function hostBResponder(log, { directory = 'up' } = {}) {
  return (url, init) => {
    if (url.hostname === 'api.oysterun.com') {
      if (directory === 'down') return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ host_id: 'host-B', origin: hostB }) };
    }
    if (url.pathname === '/routec/matrix/client-auth-loss-diagnostic') return { ok: true, status: 200, json: async () => ({}) };
    const pin = init.headers['X-Oysterun-Paired-Host'];
    log.push([url.pathname, pin]);
    // The Relay answers 421 when the pin is not the owner of the address.
    if (pin !== 'host-B') return { ok: false, status: 421, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ token: 'fixture', display_name: 'B', code: 'fixture-code', target_path: '/app' }) };
  };
}

async function passwordLogin(app, origin) {
  app.w.document.getElementById('host-url').value = origin;
  app.w.document.getElementById('host-password').value = 'public-fixture';
  await app.w.testPassword();
}

test('a refused wrong-Host QR writes no binding, and a password login to that Host then works', async () => {
  for (const directory of ['up', 'down']) {
    const native = nativeOwnerStore();
    const log = [];
    const app = await startApp('', { nativeHosts: native.hosts, responder: hostBResponder(log, { directory }) });
    try {
      await app.w.testQr(JSON.stringify({ u: hostB, h: 'host-A', b: 'public-fixture' }));
      assert.deepEqual(native.calls, [], `${directory}: no native binding for a refused QR`);
      assert.deepEqual(native.owners, {});
      assert.equal(app.store[hostB], undefined);
      assert.deepEqual(app.targets(), []);
      // Directory up: refused before any Host request. Directory down: the Relay refuses the wrong pin.
      assert.deepEqual(log, directory === 'up' ? [] : [['/auth/login', 'host-A']], directory);
      if (directory === 'down') continue;
      log.length = 0;
      await passwordLogin(app, hostB);
      assert.deepEqual(log.map(([, pin]) => pin), ['host-B', 'host-B', 'host-B']);
      assert.deepEqual(native.owners, { [bHost]: 'host-B', [bSites]: 'host-B' });
      assert.equal(app.store[hostB], 'fixture');
    } finally { app.d.window.close(); }
  }
});

test('a correct QR binds its Host only after the Relay accepted the login', async () => {
  const native = nativeOwnerStore();
  const order = [];
  const log = [];
  const respond = hostBResponder(log);
  const hosts = { ...native.hosts, bindPair: async (args) => { order.push('bind'); return native.hosts.bindPair(args); } };
  const app = await startApp('', {
    nativeHosts: hosts,
    responder(url, init) {
      if (url.pathname === '/auth/login') order.push('login');
      return respond(url, init);
    },
  });
  try {
    await app.w.testQr(JSON.stringify({ u: hostB, h: 'host-B', b: 'public-fixture' }));
    assert.deepEqual(order, ['login', 'bind', 'bind']);
    assert.deepEqual(native.calls, [[hostB, 'host-B', true], ['https://' + bSites, 'host-B', true]]);
    assert.equal(app.store[hostB], 'fixture');
  } finally { app.d.window.close(); }
});

test('a binding left by a refused QR in 1.7.11 (24) is replaced by a confirmed password or QR login', async () => {
  for (const entry of ['password', 'qr']) {
    const native = nativeOwnerStore({ [bHost]: 'host-A', [bSites]: 'host-A' });
    const log = [];
    const app = await startApp('', { nativeHosts: native.hosts, responder: hostBResponder(log) });
    try {
      if (entry === 'password') await passwordLogin(app, hostB);
      else await app.w.testQr(JSON.stringify({ u: hostB, h: 'host-B', b: 'public-fixture' }));
      assert.deepEqual(native.owners, { [bHost]: 'host-B', [bSites]: 'host-B' }, entry);
      assert.equal(app.store[hostB], 'fixture', entry);
      assert.ok(native.calls.every(([, , replace]) => replace), entry);
    } finally { app.d.window.close(); }
  }
});

test('a saved login keeps its first owner: no replace, and a QR naming another Host is refused', async () => {
  const native = nativeOwnerStore({ [bHost]: 'host-B', [bSites]: 'host-B' });
  const log = [];
  const app = await startApp('', {
    nativeHosts: native.hosts,
    tokens: { [hostB]: 'fixture' },
    saved: [{ direct_host_url: hostB, host_id: 'host-B' }],
    responder: hostBResponder(log),
  });
  try {
    await app.w.testQr(JSON.stringify({ u: hostB, h: 'host-A', b: 'public-fixture' }));
    assert.deepEqual(native.owners, { [bHost]: 'host-B', [bSites]: 'host-B' });
    assert.ok(native.calls.every(([, , replace]) => !replace), 'restore binds without replace');
    assert.ok(!log.some(([, pin]) => pin === 'host-A'), 'the wrong QR sends no request');
  } finally { app.d.window.close(); }
});

test('native stores replace only a different owner of an h- address and keep first-owner-wins otherwise', () => {
  const android = readFileSync(join(chat, 'android/app/src/main/java/com/oysterun/app/OysterunAppHostsPlugin.java'), 'utf8');
  assert.match(android, /\(replace && !host\.startsWith\("h-"\)\)\) \{\s*call\.reject\("Invalid Managed Host pairing\."\)/);
  assert.match(android, /boolean replacing = replace && stored != null && !stored\.equals\(id\);\s*String previous = replacing \? null : stored;/);
  assert.match(android, /if \(previous == null && \(replacing \|\| !host\.startsWith\("h-"\)\)\) \{/);
  const ios = readFileSync(join(chat, 'ios/App/App/MainViewController.swift'), 'utf8');
  assert.match(ios, /if replace && !host\.hasPrefix\("h-"\) \{\s*call\.reject\("Invalid Managed Host pairing\."\)/);
  assert.match(ios, /let replacing = replace && stored != nil && stored != id\s*let previous = replacing \? nil : stored/);
  assert.match(ios, /if previous == nil && \(replacing \|\| !host\.hasPrefix\("h-"\)\) \{/);
});
