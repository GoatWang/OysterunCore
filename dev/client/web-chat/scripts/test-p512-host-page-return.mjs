import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

// P512 (Owner Q-1 A): the App returns to its own start screen when the Host page could not load in its place
// (MainViewController adds ?host_unavailable=1). The real start page script runs here: the return is one failed
// attempt of the saved-session restore, with the same 3 s retries and, after 3 failures, "Log out and open login".
const chat = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(chat, 'capacitor-bootstrap/index.html'), 'utf8');
const navigation = readFileSync(join(chat, 'capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'), 'utf8');
const RETURNS_KEY = 'oysterun_host_page_unavailable_returns';
const HOST = 'https://h-task.tunnel.oysterun.com';

function start({ query = '?host_unavailable=1', native = true, hostStatus = 404, onCheck, returns = null, now = 1_000_000 } = {}) {
  const d = new JSDOM(html, { url: `https://bootstrap.invalid/index.html${query}`, runScripts: 'outside-only' });
  const w = d.window;
  const timers = [];
  const fetches = [];
  const cleared = [];
  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = { defaultHostOrigin: '', hostTargetStorageKey: 'oysterun.stage1.host_target.v1' };
  w.Capacitor = {
    isNativePlatform: () => native,
    Plugins: {
      OysterunAppHosts: { bindPair: async () => ({bound: true}) },
      OysterunDashboardAuth: {
        load: async () => ({ status: 'success_with_token', token: 'saved-token' }),
        save: async () => ({}),
        clear: async (options) => cleared.push(options),
      },
    },
  };
  w.Date.now = () => now;
  w.setTimeout = (fn, ms) => timers.push({ fn, ms }) && timers.length;
  w.clearTimeout = (id) => {
    if (timers[id - 1]) timers[id - 1].fn = null;
  };
  // The Relay "Host unavailable" page is frp's 404 page; the sign-in check gets the same answer.
  w.fetch = async (url, options) => {
    // Restore attempts only; the page's diagnostic posts are not attempts.
    if (!String(url).includes('/routec/matrix/client-auth-loss-diagnostic')) fetches.push(String(url));
    if (onCheck && String(url).endsWith('/auth/app-handoff')) return onCheck(options.signal);
    return { ok: hostStatus < 400, status: hostStatus, json: async () => ({}) };
  };
  w.localStorage.setItem('oysterun.stage1.host_target.v1', JSON.stringify([{ direct_host_url: HOST, display_name: 'Task', host_id: 'fixture-host' }]));
  if (returns) w.sessionStorage.setItem(RETURNS_KEY, JSON.stringify(returns));
  w.eval(navigation);
  w.eval([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1]);
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  };
  const runRetry = async () => {
    const timer = timers.filter((t) => t.fn && t.ms === 3000).at(-1);
    assert.ok(timer, 'a 3 s retry is scheduled');
    const { fn } = timer;
    timer.fn = null;
    fn();
    await settle();
  };
  const el = (id) => w.document.getElementById(id);
  const view = () => ({
    message: el('restore-check-message').textContent,
    escape: !el('restore-logout-button').hidden,
    connect: !el('connect-form').hidden,
  });
  return { d, w, timers, fetches, cleared, settle, runRetry, view, el };
}

test('Host stopped: the return shows the retry screen, retries every 3 s, then offers "Log out and open login"', async () => {
  const s = start();
  await s.settle();
  assert.equal(s.w.location.search, '', 'the marker is removed from the address');
  assert.deepEqual(s.view(), { message: 'Connection interrupted. Retrying saved session...', escape: false, connect: false });
  assert.deepEqual(s.fetches, [], 'the return itself counts as the first failed attempt');
  await s.runRetry();
  assert.deepEqual(s.fetches, [`${HOST}/auth/app-handoff`]);
  assert.deepEqual(s.view(), { message: 'Connection interrupted. Retrying saved session...', escape: false, connect: false });
  await s.runRetry();
  assert.deepEqual(s.view(), {
    message: 'Connection interrupted. You can keep waiting or log out to open login.',
    escape: true,
    connect: false,
  });
  await s.runRetry();
  assert.equal(s.fetches.length, 3, 'it keeps retrying while the escape is shown');
  assert.equal(s.el('restore-logout-button').textContent.trim(), 'Log out and open login');
  s.el('restore-logout-button').click();
  await s.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(s.cleared)), [{ origin: HOST }]);
  assert.equal(s.view().connect, true, 'the App login (choose a Host, password, setup QR) opens');
  s.d.window.close();
});

test('page keeps failing while the sign-in check passes: returns keep counting, the third shows the escape at once', async () => {
  for (const [previous, escape] of [
    [0, false],
    [1, false],
    [2, true],
  ]) {
    const s = start({ hostStatus: 200, returns: previous ? { count: previous, at: 1_000_000 - 30_000 } : null });
    await s.settle();
    assert.equal(s.view().escape, escape, `return ${previous + 1}`);
    assert.deepEqual(JSON.parse(s.w.sessionStorage.getItem(RETURNS_KEY)), { count: previous + 1, at: 1_000_000 });
    s.d.window.close();
  }
});

test('an old return (over 2 minutes ago) does not count', async () => {
  const s = start({ returns: { count: 5, at: 1_000_000 - 121_000 } });
  await s.settle();
  assert.deepEqual(s.view(), { message: 'Connection interrupted. Retrying saved session...', escape: false, connect: false });
  s.d.window.close();
});

test('a normal App start is unchanged: it restores at once', async () => {
  const s = start({ query: '', hostStatus: 404 });
  await s.settle();
  assert.deepEqual(s.fetches, [`${HOST}/auth/app-handoff`]);
  assert.equal(s.w.sessionStorage.getItem(RETURNS_KEY), null);
  s.d.window.close();
});

test('outside the App the marker is ignored', async () => {
  const s = start({ native: false });
  await s.settle();
  assert.equal(s.w.sessionStorage.getItem(RETURNS_KEY), null);
  s.d.window.close();
});

test('native watcher: forwards to Capacitor and returns only for main-frame /app failures or the Relay marker', () => {
  const swift = readFileSync(join(chat, 'ios/App/App/MainViewController.swift'), 'utf8');
  assert.match(swift, /installHostPageWatcher\(\)/);
  assert.match(swift, /forwardingTarget\(for aSelector: Selector!\) -> Any\? \{\s*capacitorDelegate\.responds/);
  assert.match(swift, /navigationResponse\.isForMainFrame, Self\.isHostAppPage[\s\S]*status >= 400/);
  assert.match(swift, /capacitorDelegate\.webView\?\(webView, didFailProvisionalNavigation:/);
  assert.match(swift, /nsError\.code != NSURLErrorCancelled/);
  assert.match(swift, /capacitorDelegate\.webView\?\(webView, didFinish: navigation\)/);
  assert.match(swift, /meta\[name=\\"oysterun-route-state\\"\][\s\S]*"host-unavailable"/);
  assert.match(swift, /URLQueryItem\(name: "host_unavailable", value: "1"\)/);
  const relayPagePath = join(chat, '../../../operation/connectivity/static/host-unavailable.html');
  const frpsConfigPath = join(chat, '../../../operation/connectivity/config/frps.toml');
  if (existsSync(relayPagePath) && existsSync(frpsConfigPath)) {
    const relay = readFileSync(relayPagePath, 'utf8');
    assert.match(relay, /<meta name="oysterun-route-state" content="host-unavailable">/);
    assert.match(
      readFileSync(frpsConfigPath, 'utf8'),
      /custom404Page = .*host-unavailable\.html/
    );
  }
});


test('a slow saved sign-in check stays in flight until its 15 s deadline and then retries', async () => {
  let checks = 0;
  let activeSignal;
  const s = start({ query: '', onCheck: signal => {
    checks++;
    activeSignal = signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  } });
  try {
    await s.settle();
    // The start screen first gives a cold-start notification tap its replay window.
    const replay = s.timers.find(t => t.fn && t.ms === 250);
    if (replay) replay.fn();
    await s.settle();
    assert.equal(checks, 1);
    assert.equal(activeSignal.aborted, false);
    const deadline = s.timers.find(t => t.fn && t.ms === 15000);
    assert.ok(deadline);
    assert.equal(s.timers.some(t => t.fn && t.ms === 3000), false);
    deadline.fn();
    await s.settle();
    assert.equal(activeSignal.aborted, true);
    await s.runRetry();
    assert.equal(checks, 2);
  } finally { s.d.window.close(); }
});


test('the iOS handoff keeps the startup card visible until the Host gets a paint', () => {
  const swift = readFileSync(join(chat, 'ios/App/App/MainViewController.swift'), 'utf8');
  assert.match(swift, /restoringFromStartPage = source == OysterunAppOrigins.startScreen &&[\s\S]*?fragment.contains\("oysterun_auth_restore=1"\)/);
  assert.match(swift, /if navigationResponse.isForMainFrame, restoringFromStartPage,[\s\S]*?snapshot.isUserInteractionEnabled = false/);
  assert.match(swift, /didCommit navigation:[\s\S]*?requestAnimationFrame\([\s\S]*?snapshot.removeFromSuperview\(\)/);
});
