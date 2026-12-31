import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// P667 (Owner 2026-11-23 "Cannot login on app. I have to stop the app and open it again"): the App opened from a
// notification tap; its one sign-in check failed on the network, and the start page stayed on "Opening Oysterun...
// Loading sessions..." with "Connection interrupted. Retry after the Host is reachable." and nothing else, until the
// App was relaunched. The real start page script runs here: a failed check after a notification tap must use the
// saved-session retries (every 3 s, "Log out and open login" after 3 failures) and then open the notification.
const chat = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(chat, 'capacitor-bootstrap/index.html'), 'utf8');
const navigation = readFileSync(join(chat, 'capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'), 'utf8');
const HOST = 'https://h-task.tunnel.oysterun.com';
const ROUTE = '/app/sessions/s-1';

function start({
  failingChecks = 1,
  route = ROUTE,
  hostId = 'fixture-host',
  cloudStage = 'prod',
  registrationEpoch = 'ep_p667_fixture',
  loginOptionsOverride = null,
} = {}) {
  const d = new JSDOM(html, { url: 'https://bootstrap.invalid/index.html', runScripts: 'outside-only' });
  const w = d.window;
  const timers = [];
  const fetches = [];
  const stages = [];
  let checks = 0;
  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = { defaultHostOrigin: '', hostTargetStorageKey: 'oysterun.stage1.host_target.v1' };
  w.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    Plugins: {
      // P620: the iPhone start page names the Host to the App before opening it.
      OysterunAppHosts: { bindPair: async () => ({bound: true}), allow: async () => ({}) },
      OysterunDashboardAuth: {
        load: async () => ({ status: 'success_with_token', token: 'saved-token' }),
        save: async () => ({}),
        clear: async () => ({}),
      },
      // The cold-start notification action is replayed to the first listener.
      PushNotifications: {
        addListener: (name, listener) => {
          if (name === 'pushNotificationActionPerformed') {
            Promise.resolve().then(() =>
              listener({
                notification: {
                  data: {
                    url: route,
                    oysterun_host_id: hostId,
                    cloud_stage: cloudStage,
                    registration_epoch: registrationEpoch,
                  },
                },
              })
            );
          }
          return Promise.resolve({ remove: () => undefined });
        },
      },
    },
  };
  w.setTimeout = (fn, ms) => timers.push({ fn, ms }) && timers.length;
  w.clearTimeout = (id) => {
    if (timers[id - 1]) timers[id - 1].fn = null;
  };
  w.fetch = async (url, options = {}) => {
    const path = new URL(String(url)).pathname;
    if (path === '/routec/matrix/client-auth-loss-diagnostic') {
      stages.push(JSON.parse(options.body).stage);
      return { ok: true, status: 204, json: async () => ({}) };
    }
    fetches.push(path);
    if (path === '/auth/login-options') {
      assert.equal(new URL(String(url)).searchParams.get('refresh_push_metadata'), '1');
      const payload = loginOptionsOverride
        ? loginOptionsOverride
        : {
            host_id: hostId,
            cloud_stage: cloudStage,
            registration_epoch: registrationEpoch,
            push_metadata_verified: true,
          };
      return {
        ok: true,
        status: 200,
        json: async () => payload,
      };
    }
    if (path === '/auth/app-handoff') {
      assert.equal(options.headers['X-Oysterun-Paired-Host'], 'fixture-host');
      checks += 1;
      // The Owner's failure: no HTTP answer at all (validation_status null), not a sign-in rejection.
      if (checks <= failingChecks) throw new TypeError('Load failed');
      assert.equal(options.method, 'POST');
      return { ok: true, status: 200, json: async () => ({ code: 'handoff-code', target_path: ROUTE }) };
    }
    throw new Error(`unexpected fetch ${path}`);
  };
  w.localStorage.setItem('oysterun.stage1.host_target.v1', JSON.stringify([{ direct_host_url: HOST, display_name: 'Task', host_id: 'fixture-host' }]));
  w.localStorage.setItem(
    'oysterun-trusted-host-push-metadata-v1',
    JSON.stringify({
      'fixture-host': {
        cloud_stage: 'prod',
        registration_epoch: 'ep_p667_fixture',
      },
    })
  );
  w.eval(navigation);
  w.eval([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1]);
  const settle = async () => {
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
  };
  const retryTimer = () => timers.find((t) => t.fn && t.ms === 3000);
  const runRetry = async () => {
    const timer = retryTimer();
    assert.ok(timer, 'a 3 s retry is scheduled');
    const { fn } = timer;
    timer.fn = null;
    fn();
    await settle();
  };
  const el = (id) => w.document.getElementById(id);
  const view = () => ({
    message: el('restore-check-message').textContent,
    status: el('status').textContent,
    escape: !el('restore-logout-button').hidden,
    connect: !el('connect-form').hidden || !el('saved-hosts-section').hidden,
  });
  return { d, w, fetches, stages, settle, runRetry, retryTimer, view };
}

test('notification tap, one failed sign-in check: the App retries and opens the notification', async () => {
  const s = start({ failingChecks: 1 });
  await s.settle();
  assert.deepEqual(s.stages.slice(0, 2), ['push_route_dashboard_token_loaded', 'push_route_dashboard_token_validation_done']);
  assert.deepEqual(s.view(), {
    message: 'Connection interrupted. Retrying saved session...',
    status: '',
    escape: false,
    connect: false,
  });
  await s.runRetry();
  assert.deepEqual(s.fetches, ['/auth/login-options', '/auth/app-handoff', '/auth/login-options', '/auth/app-handoff']);
  assert.ok(s.stages.includes('push_route_before_dashboard_navigation'), 'the notification target opens');
  assert.equal(s.retryTimer(), undefined, 'no further retry after it opened');
  s.d.window.close();
});

test('notification tap, Host keeps failing: after 3 failures "Log out and open login" appears and retries continue', async () => {
  const s = start({ failingChecks: 10 });
  await s.settle();
  await s.runRetry();
  assert.equal(s.view().escape, false);
  await s.runRetry();
  assert.deepEqual(s.view(), {
    message: 'Connection interrupted. You can keep waiting or log out to open login.',
    status: '',
    escape: true,
    connect: false,
  });
  await s.runRetry();
  assert.equal(s.fetches.filter((p) => p === '/auth/app-handoff').length, 4, 'it keeps retrying while the escape is shown');
  s.d.window.close();
});

test('a push naming a different Managed Host stays on the start screen', async () => {
  const s = start({
    route: 'https://unpaired.tunnel.oysterun.com/app/sessions/s-1',
    hostId: 'unpaired-host',
    cloudStage: 'prod',
  });
  try {
    await s.settle();
    assert.deepEqual(s.fetches, []);
    assert.equal(s.view().connect, true);
    assert.equal(s.w.location.origin, 'https://bootstrap.invalid');
  } finally {
    s.d.window.close();
  }
});

test('J01d: push tap fails closed when /auth/login-options omits host_id or push_metadata_verified', async () => {
  for (const incomplete of [
    { cloud_stage: 'prod', registration_epoch: 'ep_p667_fixture', push_metadata_verified: true },
    { host_id: 'fixture-host', cloud_stage: 'prod', registration_epoch: 'ep_p667_fixture' },
  ]) {
    const s = start({ failingChecks: 0, loginOptionsOverride: incomplete });
    try {
      await s.settle();
      assert.deepEqual(s.fetches, ['/auth/login-options'], 'must NOT call /auth/app-handoff when verification fields are omitted');
      assert.equal(s.view().connect, true);
      assert.equal(s.w.location.origin, 'https://bootstrap.invalid');
    } finally {
      s.d.window.close();
    }
  }
});
