import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const chatDir = join(here, '..');
const bootstrapHtml = readFileSync(join(chatDir, 'capacitor-bootstrap/index.html'), 'utf8');
const navigationJs = readFileSync(join(chatDir, 'capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js'), 'utf8');
const ACCOUNT_SESSION_KEY = 'oysterun.account.session.v1';
const ACCOUNT_PENDING_INTENT_KEY = 'oysterun.account.pending_auth_intent.v1';

async function flush(n = 25) {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
}

function mountBootstrap({
  platform = 'android',
  native = true,
  session = null,
  pendingAuthIntent = null,
  savedTargets = null,
  query = '',
  responder = null,
} = {}) {
  const dom = new JSDOM(bootstrapHtml, {
    url: `https://bootstrap.invalid/index.html${query}`,
    runScripts: 'outside-only',
  });
  const w = dom.window;
  const openedUrls = [];
  const fetches = [];
  let backListener = null;
  let appStateListener = null;
  let appUrlOpenListener = null;
  let browserCloseCalls = 0;
  let minimizeCalls = 0;

  // JSDOM has no layout engine: treat any element not hidden/inert as having a non-empty rect.
  w.HTMLElement.prototype.getClientRects = function getClientRects() {
    if (this.hidden || this.closest('[hidden], [inert], [aria-hidden="true"]')) return [];
    return [{ width: 40, height: 40, top: 0, left: 0, right: 40, bottom: 40 }];
  };

  w.OYSTERUN_CAPACITOR_BOOTSTRAP_CONFIG = {
    defaultHostOrigin: '',
    hostTargetStorageKey: 'oysterun.stage1.host_target.v1',
    installHelpUrl: 'https://oysterun.com/getting-started/',
    cloudBackendUrl: 'https://api.oysterun.com',
  };
  w.Capacitor = {
    isNativePlatform: () => native,
    getPlatform: () => platform,
    Plugins: {
      Browser: {
        open: async ({ url }) => openedUrls.push(url),
        close: async () => {
          browserCloseCalls += 1;
        },
      },
      App: {
        addListener: async (name, cb) => {
          if (name === 'backButton') backListener = cb;
          if (name === 'appStateChange') appStateListener = cb;
          if (name === 'appUrlOpen') appUrlOpenListener = cb;
          return { remove() {} };
        },
        minimizeApp: async () => {
          minimizeCalls += 1;
        },
      },
    },
  };
  w.open = (url) => {
    openedUrls.push(url);
    return {};
  };
  w.setTimeout = () => 1;
  w.clearTimeout = () => {};
  w.fetch = async (url, init = {}) => {
    fetches.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body || null });
    if (responder) return responder(new URL(String(url)), init);
    return { ok: true, status: 200, json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
  };

  if (session) {
    w.localStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(session));
  }
  if (pendingAuthIntent) {
    w.localStorage.setItem(ACCOUNT_PENDING_INTENT_KEY, JSON.stringify(pendingAuthIntent));
  }
  if (savedTargets) {
    w.localStorage.setItem('oysterun.stage1.host_target.v1', JSON.stringify(savedTargets));
  }

  w.eval(navigationJs);
  const inlineScript = [...bootstrapHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  w.eval(inlineScript);

  return {
    dom,
    w,
    el: (id) => w.document.getElementById(id),
    openedUrls,
    fetches,
    triggerBack: () => backListener && backListener(),
    triggerForeground: () => appStateListener && appStateListener({ isActive: true }),
    triggerAppUrlOpen: (url) => appUrlOpenListener && appUrlOpenListener({ url }),
    getBrowserCloseCalls: () => browserCloseCalls,
    getMinimizeCalls: () => minimizeCalls,
  };
}

test('P805 Q2/Q3: unauthenticated launch shows clean welcome screen with equal-weight Apple & Google OAuth and manual return nav', async (t) => {
  const app = mountBootstrap({ session: null });
  t.after(() => app.dom.window.close());
  await flush();

  // State 1: Welcome visible, manual form hidden, nav bar hidden
  assert.equal(app.el('account-entry-card').hidden, false);
  assert.equal(app.el('connect-form').hidden, true);
  assert.equal(app.el('manual-nav-bar').hidden, true);
  assert.equal(app.el('my-hosts-section').hidden, true);

  // Equal-weight Apple & Google buttons route directly to /account/oauth/{provider}/start
  app.el('signin-apple-btn').click();
  await flush();
  assert.match(app.openedUrls[0], /^https:\/\/api\.oysterun\.com\/account\/oauth\/apple\/start\?intent=login&return_to=/);

  app.el('signin-google-btn').click();
  await flush();
  assert.match(app.openedUrls[1], /^https:\/\/api\.oysterun\.com\/account\/oauth\/google\/start\?intent=login&return_to=/);

  // Enter State 3 via "Enter Host URL manually ›"
  app.el('welcome-use-password-btn').click();
  await flush();
  assert.equal(app.el('account-entry-card').hidden, true);
  assert.equal(app.el('connect-form').hidden, false);
  assert.equal(app.el('manual-nav-bar').hidden, false);
  assert.equal(app.el('manual-back-label').textContent, 'Find a Host');
  assert.equal(app.el('manual-signed-in-badge').hidden, true);
  assert.equal(app.el('manual-back-button').getAttribute('data-oysterun-back-action'), 'primary');

  // Return via header ← Find a Host
  app.el('manual-back-button').click();
  await flush();
  assert.equal(app.el('account-entry-card').hidden, false);
  assert.equal(app.el('connect-form').hidden, true);
  assert.equal(app.el('manual-nav-bar').hidden, true);
});

test('P805 Q1: nested Android back navigation (My Hosts -> Manual -> QR Scanner -> Manual -> My Hosts -> minimizeApp)', async (t) => {
  const session = {
    session_token: 'tok-p805',
    user_id: 'usr-1',
    provider: 'google',
    email_display: 'owner@example.com',
  };
  const app = mountBootstrap({
    platform: 'android',
    session,
    responder: () => ({
      ok: true,
      status: 200,
      json: async () => ({
        hosts: [
          {
            host_id: 'h-studio',
            display_name: 'Studio Mac',
            permanent_url: 'https://h-studio.tunnel.oysterun.com',
            online: true,
          },
        ],
        bound_hosts_count: 1,
        max_hosts_per_account: 5,
      }),
    }),
  });
  t.after(() => app.dom.window.close());
  await flush();

  // State 2: My Hosts
  assert.equal(app.el('my-hosts-section').hidden, false);
  assert.equal(app.el('manual-nav-bar').hidden, true);

  // Enter State 3 from My Hosts
  app.el('my-hosts-use-password-btn').click();
  await flush();
  assert.equal(app.el('connect-form').hidden, false);
  assert.equal(app.el('manual-back-label').textContent, 'My Hosts');
  assert.equal(app.el('manual-signed-in-badge').hidden, false);

  // Open QR scanner from Manual
  app.el('scan-qr-button').click();
  await flush();
  assert.equal(app.el('qr-scanner-view').classList.contains('open'), true);

  // Android Back #1: closes QR scanner -> returns to Manual (does NOT minimize)
  app.triggerBack();
  await flush();
  assert.equal(app.el('qr-scanner-view').classList.contains('open'), false);
  assert.equal(app.el('connect-form').hidden, false);
  assert.equal(app.getMinimizeCalls(), 0);

  // Android Back #2: leaves Manual -> returns to My Hosts (does NOT minimize)
  app.triggerBack();
  await flush();
  assert.equal(app.el('connect-form').hidden, true);
  assert.equal(app.el('my-hosts-section').hidden, false);
  assert.equal(app.getMinimizeCalls(), 0);

  // Android Back #3 on root My Hosts: minimizes app
  app.triggerBack();
  await flush();
  assert.equal(app.getMinimizeCalls(), 1);
});

test('P805 Q1 offline fallback: Cloud unreachable shows ← Retry My Hosts and retries on back', async (t) => {
  const session = {
    session_token: 'tok-offline',
    user_id: 'usr-offline',
    provider: 'apple',
    email_display: 'apple@example.com',
  };
  let cloudOnline = false;
  const app = mountBootstrap({
    session,
    responder: () => {
      if (!cloudOnline) throw new TypeError('Failed to fetch');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hosts: [
            { host_id: 'h-1', display_name: 'Mac Mini', permanent_url: 'https://h-1.tunnel.oysterun.com', online: true },
          ],
          bound_hosts_count: 1,
          max_hosts_per_account: 5,
        }),
      };
    },
  });
  t.after(() => app.dom.window.close());
  await flush();

  // Falls back to State 3 with ← Retry My Hosts + P449 error notice
  assert.equal(app.el('connect-form').hidden, false);
  assert.equal(app.el('manual-back-label').textContent, 'Retry My Hosts');
  assert.equal(app.el('manual-signed-in-badge').hidden, false);
  assert.equal(app.el('p449-notice-slot').hidden, false);
  assert.equal(app.el('p449-notice-box').classList.contains('is-error'), true);

  // Cloud comes back -> click ← Retry My Hosts -> returns to My Hosts list
  cloudOnline = true;
  app.el('manual-back-button').click();
  await flush();
  assert.equal(app.el('my-hosts-section').hidden, false);
  assert.equal(app.el('connect-form').hidden, true);
  assert.equal(app.el('my-hosts-list').querySelectorAll('.my-host-card').length, 1);
});

test('P805 Q4/Q5: My Hosts cards omit Unbind button + Empty State + Refresh Hosts + foreground sync', async (t) => {
  const session = {
    session_token: 'tok-myhosts',
    user_id: 'usr-2',
    provider: 'apple',
    email_display: 'owner@icloud.com',
  };
  let serverHosts = [
    { host_id: 'h-online', display_name: 'Studio Mac', permanent_url: 'https://h-online.tunnel.oysterun.com', online: true },
    { host_id: 'h-offline', display_name: 'Old MacBook', permanent_url: 'https://h-offline.tunnel.oysterun.com', online: false },
  ];

  const app = mountBootstrap({
    session,
    responder: (url) => {
      if (url.pathname === '/v1/account/hosts') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ hosts: serverHosts, bound_hosts_count: serverHosts.length, max_hosts_per_account: 5 }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush();

  // Initial: 2 hosts, single Open action per card, NO Unbind button or overlay on My Hosts
  const cards = app.el('my-hosts-list').querySelectorAll('.my-host-card');
  assert.equal(cards.length, 2);
  assert.equal(app.el('my-hosts-list').querySelectorAll('[data-host-action="open"]').length, 2);
  assert.equal(app.el('my-hosts-list').querySelectorAll('[data-host-action="unbind"]').length, 0);
  assert.equal(app.el('my-hosts-list').querySelectorAll('.my-host-unbind-btn').length, 0);
  assert.equal(app.el('my-hosts-list').querySelectorAll('.my-host-foot').length, 0);
  assert.equal(app.el('host-unbind-overlay'), null);
  assert.equal(app.el('my-hosts-empty').hidden, true);
  assert.equal(app.el('my-hosts-refresh-btn').hidden, false, 'top-right refresh button stays visible when >= 1 Host is bound');
  assert.equal(app.el('my-hosts-use-password-btn').hidden, false, 'bottom manual button stays visible when >= 1 Host is bound');
  assert.match(app.el('my-hosts-account-meta').textContent, /2 of 5 bound/);

  // Simulate unbinding Hosts from Host Preferences -> foreground sync transitions to State 4 Empty State
  serverHosts = [];
  app.triggerForeground();
  await flush();

  assert.equal(app.el('my-hosts-list').querySelectorAll('.my-host-card').length, 0);
  assert.equal(app.el('my-hosts-empty').hidden, false);
  assert.match(app.el('my-hosts-account-meta').textContent, /0 of 5 bound/);
  assert.equal(app.el('empty-provider-name').textContent, 'Apple');
  assert.equal(app.el('my-hosts-refresh-btn').hidden, true, 'P827 Q3: empty state hides top-right refresh icon button');
  assert.equal(app.el('my-hosts-use-password-btn').hidden, true, 'empty state avoids duplicate manual button');

  // Empty state: Enter Host URL manually -> ← My Hosts returns to Empty state
  app.el('empty-use-password-btn').click();
  await flush();
  assert.equal(app.el('connect-form').hidden, false);
  assert.equal(app.el('manual-back-label').textContent, 'My Hosts');
  app.el('manual-back-button').click();
  await flush();
  assert.equal(app.el('my-hosts-section').hidden, false);
  assert.equal(app.el('my-hosts-empty').hidden, false);

  // Simulate binding a Host on desktop -> Refresh Hosts picks it up cleanly (still no Unbind button)
  serverHosts = [
    { host_id: 'h-new', display_name: 'New Linux Box', permanent_url: 'https://h-new.tunnel.oysterun.com', online: true },
  ];
  app.el('empty-refresh-hosts-btn').click();
  await flush();
  assert.equal(app.el('my-hosts-empty').hidden, true);
  assert.equal(app.el('my-hosts-refresh-btn').hidden, false, 'top-right refresh button reappears when Host is bound');
  assert.equal(app.el('my-hosts-use-password-btn').hidden, false, 'bottom manual button reappears when Host is bound');
  assert.equal(app.el('my-hosts-list').querySelectorAll('.my-host-card').length, 1);
  assert.equal(app.el('my-hosts-list').querySelectorAll('[data-host-action="unbind"]').length, 0);

  // Simulate unbinding from Host Preferences again -> returning to foreground syncs My Hosts back to Empty state
  serverHosts = [];
  app.triggerForeground();
  await flush();
  assert.equal(app.el('my-hosts-empty').hidden, false);
  assert.equal(app.el('my-hosts-refresh-btn').hidden, true, 'P827 Q3: returning to 0-Host empty state hides top-right refresh icon button again');
  assert.equal(app.el('my-hosts-list').querySelectorAll('.my-host-card').length, 0);
});

test('P805 + P751 + P902: ?logged_out=1&reason=inactivity_expired surfaces 30-day inactivity notice on Saved Hosts selector', async (t) => {
  const app = mountBootstrap({
    session: null,
    query: '?logged_out=1&reason=inactivity_expired',
    savedTargets: [{ direct_host_url: 'https://saved-host.tunnel.oysterun.com', display_name: 'Saved Mac' }],
  });
  t.after(() => app.dom.window.close());
  await flush();

  assert.equal(app.el('saved-hosts-section').hidden, false);
  assert.equal(app.el('p449-notice-slot').hidden, false);
  assert.equal(app.el('p449-notice-box').classList.contains('is-error'), true);
  assert.equal(
    app.el('status').textContent,
    'Your login expired after 30 days of inactivity. Please log in again.'
  );

  // Enter Host URL manually from Saved Hosts -> ← Saved Hosts returns cleanly to Saved Hosts
  app.el('saved-hosts-enter-url-btn').click();
  await flush();
  assert.equal(app.el('connect-form').hidden, false);
  assert.equal(app.el('manual-back-label').textContent, 'Saved Hosts');
  app.el('manual-back-button').click();
  await flush();
  assert.equal(app.el('saved-hosts-section').hidden, false);
  assert.equal(app.el('connect-form').hidden, true);
});

test('P839 handleAccountCallbackUrl: valid native signin and delete callbacks succeed with matching pending intent and consume intent', async (t) => {
  // 1. Valid OAuth sign-in flow: click Apple sign-in -> records pending auth_signin -> oysterun://auth/callback?code=... succeeds
  const app = mountBootstrap({
    platform: 'ios',
    native: true,
    session: null,
    responder: (url, init) => {
      if (url.pathname === '/v1/account/exchange') {
        const body = JSON.parse(init.body);
        assert.equal(body.code, 'valid-code-p839');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            session_token: 'tok-new-p839',
            user_id: 'usr-p839',
            provider: 'apple',
            email_display: 'owner@example.com',
            expires_at: new Date(Date.now() + 86400_000).toISOString(),
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ hosts: [], max_hosts_per_account: 5 }) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush();

  app.el('signin-apple-btn').click();
  await flush();
  const recorded = JSON.parse(app.w.localStorage.getItem(ACCOUNT_PENDING_INTENT_KEY));
  assert.equal(recorded.intent, 'auth_signin');
  assert.ok(typeof recorded.auth_flow_id === 'string' && recorded.auth_flow_id.length >= 16);

  // Missing correlation param on a correlated sign-in flow is rejected before any side effect
  app.triggerAppUrlOpen('oysterun://auth/callback?code=missing-flow-code');
  await flush();
  assert.equal(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), null);
  assert.equal(app.getBrowserCloseCalls(), 0);

  // Correlated Cloud-shaped callback succeeds and consumes intent
  app.triggerAppUrlOpen(
    `oysterun://auth/callback?oysterun_auth_flow=${encodeURIComponent(recorded.auth_flow_id)}&code=valid-code-p839`
  );
  await flush();
  assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, 'tok-new-p839');
  assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_INTENT_KEY), null);
  assert.equal(app.getBrowserCloseCalls(), 1);

  // Replaying the same callback after intent consumption is silently ignored (no second exchange)
  const exchangeCountBeforeReplay = app.fetches.filter((f) => f.url.includes('/v1/account/exchange')).length;
  app.triggerAppUrlOpen(
    `oysterun://auth/callback?oysterun_auth_flow=${encodeURIComponent(recorded.auth_flow_id)}&code=replayed-code`
  );
  await flush();
  assert.equal(
    app.fetches.filter((f) => f.url.includes('/v1/account/exchange')).length,
    exchangeCountBeforeReplay
  );

  // 2. Valid account deletion flow: confirm delete -> records pending auth_delete -> oysterun://auth/deleted?status=deleted succeeds
  app.el('my-hosts-delete-account-btn').click();
  await flush();
  app.el('account-delete-confirm-btn').click();
  await flush();
  assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_PENDING_INTENT_KEY)).intent, 'auth_delete');

  app.triggerAppUrlOpen('oysterun://auth/deleted?status=deleted');
  await flush();
  assert.equal(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY), null);
  assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_INTENT_KEY), null);
  assert.match(app.el('status').textContent, /Account permanently deleted/);
  assert.equal(app.getBrowserCloseCalls(), 2);
});

test('P839 handleAccountCallbackUrl: forged schemes/hosts/paths, missing intent, mismatched intent, and expired intent are silently ignored', async (t) => {
  const existingSession = {
    session_token: 'tok-keep-me',
    user_id: 'usr-1',
    provider: 'google',
    email_display: 'owner@example.com',
  };
  const app = mountBootstrap({
    platform: 'ios',
    native: true,
    session: existingSession,
    responder: () => ({ ok: true, status: 200, json: async () => ({ hosts: [], max_hosts_per_account: 5 }) }),
  });
  t.after(() => app.dom.window.close());
  await flush();

  const initialNoticeHidden = app.el('p449-notice-slot').hidden;
  const initialStatus = app.el('status').textContent;

  // Forged URLs and unsolicited callbacks with no pending intent
  for (const url of [
    'oysterun://other?status=deleted',
    'oysterun://evil/callback?code=abc',
    'oysterun://auth/deleted?status=deleted',
    'oysterun://auth/callback?code=abc',
    'oysterun://auth/callback?status=error&message=Fake+Phishing+Error',
    'https://evil.example/callback?code=abc',
  ]) {
    app.triggerAppUrlOpen(url);
    await flush();
  }

  // Expired pending intent must also be rejected and cleared
  app.w.localStorage.setItem(
    ACCOUNT_PENDING_INTENT_KEY,
    JSON.stringify({ intent: 'auth_signin', created_at: Date.now() - 20 * 60_000, expires_at: Date.now() - 1000 })
  );
  app.triggerAppUrlOpen('oysterun://auth/callback?code=expired-intent-code');
  await flush();
  assert.equal(app.w.localStorage.getItem(ACCOUNT_PENDING_INTENT_KEY), null);

  // Pending auth_signin must NOT allow status=deleted on /callback or /deleted
  app.w.localStorage.setItem(
    ACCOUNT_PENDING_INTENT_KEY,
    JSON.stringify({ intent: 'auth_signin', created_at: Date.now(), expires_at: Date.now() + 60_000 })
  );
  app.triggerAppUrlOpen('oysterun://auth/callback?status=deleted');
  app.triggerAppUrlOpen('oysterun://auth/deleted?status=deleted');
  await flush();

  // Existing session untouched, zero exchange calls, zero fake error banners, zero browser closes
  assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, 'tok-keep-me');
  assert.equal(app.fetches.filter((f) => f.url.includes('/v1/account/exchange')).length, 0);
  assert.equal(app.el('p449-notice-slot').hidden, initialNoticeHidden);
  assert.equal(app.el('status').textContent, initialStatus);
  assert.equal(app.getBrowserCloseCalls(), 0);
});

test('P839 handleAccountCallbackUrl: web runtime strips unsolicited query params when pending intent is absent', async (t) => {
  const existingSession = {
    session_token: 'tok-web-keep',
    user_id: 'usr-web',
    provider: 'google',
    email_display: 'owner@example.com',
  };
  const app = mountBootstrap({
    platform: 'web',
    native: false,
    session: existingSession,
    query: '?status=deleted&code=injected',
    responder: () => ({ ok: true, status: 200, json: async () => ({ hosts: [], max_hosts_per_account: 5 }) }),
  });
  t.after(() => app.dom.window.close());
  await flush();

  assert.equal(JSON.parse(app.w.localStorage.getItem(ACCOUNT_SESSION_KEY)).session_token, 'tok-web-keep');
  assert.equal(app.fetches.filter((f) => f.url.includes('/v1/account/exchange')).length, 0);
  assert.equal(app.w.location.search, '');
});

test('P841 Owner 2A parity: online Host enables Open; offline, missing-URL, and online+suspended Hosts disable Open with non-green suspended dot', async (t) => {
  const session = {
    session_token: 'tok-p841',
    user_id: 'usr-p841',
    provider: 'apple',
    email_display: 'owner@example.com',
  };
  const hostsPayload = [
    {
      host_id: 'h-online',
      display_name: 'Studio Mac',
      permanent_url: 'https://h-online.tunnel.oysterun.com',
      online: true,
      suspension: null,
    },
    {
      host_id: 'h-offline',
      display_name: 'Sleeping Laptop',
      permanent_url: 'https://h-offline.tunnel.oysterun.com',
      online: false,
      suspension: null,
    },
    {
      host_id: 'h-nourl',
      display_name: 'Unprovisioned Host',
      permanent_url: '',
      custom_url: null,
      online: true,
      suspension: null,
    },
    {
      host_id: 'h-susp-online',
      display_name: 'Suspended Box',
      permanent_url: 'https://h-susp.tunnel.oysterun.com',
      online: true,
      suspension: 'host_abuse_suspended',
    },
  ];
  const app = mountBootstrap({
    platform: 'ios',
    native: true,
    session,
    responder: (url) => {
      if (url.pathname === '/v1/account/hosts') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ hosts: hostsPayload, bound_hosts_count: hostsPayload.length, max_hosts_per_account: 5 }),
        };
      }
      if (url.pathname.endsWith('/access-token')) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ detail: 'token endpoint reached' }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  t.after(() => app.dom.window.close());
  await flush();

  const cardFor = (id) => app.el('my-hosts-list').querySelector(`.my-host-card[data-host-id="${id}"]`);

  // 1. Online with URL: clickable Open -> triggers access-token fetch
  const onlineCard = cardFor('h-online');
  const onlineBtn = onlineCard.querySelector('[data-host-action="open"]');
  assert.equal(onlineCard.dataset.hostState, 'online');
  assert.equal(onlineBtn.disabled, false);
  assert.equal(onlineCard.querySelector('.my-host-go').hidden, false);
  assert.equal(onlineCard.querySelector('.my-host-go').textContent, 'Open →');
  assert.equal(onlineCard.querySelector('.host-status-dot').className, 'host-status-dot is-signin-required');
  assert.equal(onlineCard.querySelector('.host-status-dot').textContent, 'Sign-in required');

  // 2. Offline Host: disabled Open, Open -> hidden, clear offline note, click fires zero access-token requests
  const offlineCard = cardFor('h-offline');
  const offlineBtn = offlineCard.querySelector('[data-host-action="open"]');
  assert.equal(offlineCard.dataset.hostState, 'offline');
  assert.equal(offlineBtn.disabled, true);
  assert.equal(offlineCard.querySelector('.my-host-go').hidden, true);
  assert.equal(offlineCard.querySelector('.host-status-dot').classList.contains('is-offline'), true);
  assert.match(offlineCard.querySelector('.my-host-offline-note').textContent, /currently offline/i);

  // 3. Missing URL even when online=true: disabled Open, Open -> hidden, clear unavailable note
  const noUrlCard = cardFor('h-nourl');
  const noUrlBtn = noUrlCard.querySelector('[data-host-action="open"]');
  assert.equal(noUrlCard.dataset.hostState, 'unavailable');
  assert.equal(noUrlBtn.disabled, true);
  assert.equal(noUrlCard.querySelector('.my-host-go').hidden, true);
  assert.match(noUrlCard.querySelector('.my-host-offline-note').textContent, /address is not available/i);

  // 4. online && suspended: disabled Open AND non-green dot (P902 strict 3-status badge: Offline + suspended note)
  const suspCard = cardFor('h-susp-online');
  const suspBtn = suspCard.querySelector('[data-host-action="open"]');
  const suspDot = suspCard.querySelector('.host-status-dot');
  assert.equal(suspCard.dataset.hostState, 'suspended');
  assert.equal(suspBtn.disabled, true);
  assert.equal(suspDot.textContent, 'Offline');
  assert.equal(suspDot.classList.contains('is-offline'), true);
  assert.match(suspCard.querySelector('.my-host-offline-note').textContent, /suspended/i);

  // Clicking disabled cards must not fire any /access-token request
  offlineBtn.click();
  noUrlBtn.click();
  suspBtn.click();
  await flush();
  assert.equal(app.fetches.filter((f) => f.url.includes('/access-token')).length, 0);

  // Clicking online card DOES initiate /access-token request
  onlineBtn.click();
  await flush();
  assert.equal(app.fetches.filter((f) => f.url.includes('/v1/account/hosts/h-online/access-token')).length, 1);
});

test('P841 malformed non-array hosts payload shows failure notice instead of masquerading as 0 bound hosts', async (t) => {
  const session = {
    session_token: 'tok-p841-bad',
    user_id: 'usr-p841-bad',
    provider: 'google',
    email_display: 'owner@example.com',
  };
  const app = mountBootstrap({
    platform: 'android',
    native: true,
    session,
    responder: () => ({
      ok: true,
      status: 200,
      json: async () => ({ hosts: null, max_hosts_per_account: 5 }),
    }),
  });
  t.after(() => app.dom.window.close());
  await flush();

  assert.equal(app.el('my-hosts-empty').hidden, true, 'must NOT masquerade as 0-Host empty state');
  assert.equal(app.el('p449-notice-slot').hidden, false);
  assert.equal(app.el('p449-notice-box').classList.contains('is-error'), true);
  assert.match(app.el('status').textContent, /unexpected response/i);
  assert.equal(app.el('my-hosts-refresh-btn').hidden, false);
});
