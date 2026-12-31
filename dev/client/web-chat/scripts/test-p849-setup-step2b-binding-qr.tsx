#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P849 §2.1 / P850 R-02 (Case 1 c-16) deterministic Step 2B QR selection UI tests:
// Mounts the real OysterunSetupSurface in JSDOM and verifies authoritative live
// eligibility/binding resolution at actual QR generation time (fresh entry,
// already-open stale page, and every regeneration/retry path).

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:8802/app/setup?step=phone',
  pretendToBeVisual: true,
});
Object.assign(dom.window, { setTimeout, clearTimeout });
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

type FetchRecord = {
  method: string;
  url: string;
  pathname: string;
  search: string;
  body: Record<string, unknown> | null;
};

type FetchResponder = (req: FetchRecord) => Promise<Response> | Response;

let currentResponder: FetchResponder = () =>
  new Response(JSON.stringify({}), { status: 500, headers: { 'Content-Type': 'application/json' } });
let fetchLog: FetchRecord[] = [];

const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const urlStr =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlStr, 'http://localhost:8802');
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  let body: Record<string, unknown> | null = null;
  if (typeof init?.body === 'string' && init.body.trim()) {
    body = JSON.parse(init.body);
  }
  const rec: FetchRecord = {
    method,
    url: urlStr,
    pathname: parsed.pathname,
    search: parsed.search,
    body,
  };
  fetchLog.push(rec);
  return await currentResponder(rec);
};

const origFetch = globalThis.fetch;
globals.fetch = mockFetch;
dom.window.fetch = mockFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Route, Routes } = await import('react-router-dom');
const { OysterunSetupSurface } = await import(
  '../src/oysterun/surfaces/setup/OysterunSetupSurface'
);

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const flush = async (n = 12) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const BIND_QR_SVG = 'data:image/svg+xml;base64,QklORF9RUl9TVkc=';
const BIND_QR_SVG_2 = 'data:image/svg+xml;base64,QklORF9RUl9TVkdfMg==';
const LOGIN_QR_SVG = 'data:image/svg+xml;base64,TE9HSU5fUVJfU1ZH';

function defaultSetupStatus(overrides: Record<string, unknown> = {}) {
  return {
    initialized: true,
    setup_required: false,
    local_only: false,
    remote_state: 'remote_ready',
    remote_ready: true,
    local_origin: 'http://localhost:8802',
    remote_url: 'https://h-c16host0001.tunnel.oysterun.com',
    download_url: 'https://oysterun.com/download',
    download_qr_svg_data_uri: 'data:image/svg+xml;base64,RE9XTkxPQUQ=',
    init_token_valid: false,
    ...overrides,
  };
}

function defaultBindStartPayload(bindCode = 'bind-c16-0001', qrSvg = BIND_QR_SVG) {
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  return {
    bind_code: bindCode,
    host_id: 'h-c16host0001',
    host_display_name: 'Host C',
    expires_at: expiresAt,
    expires_in_seconds: 600,
    login_url: null,
    qr_payload: {
      type: 'oysterun_account_bind',
      version: 1,
      bind_code: bindCode,
      host_id: 'h-c16host0001',
      host_display_name: 'Host C',
      expires_at: expiresAt,
    },
    qr_svg_data_uri: qrSvg,
  };
}

function defaultLoginQrPayload() {
  return {
    status: 'bootstrap_token_created',
    host_id: 'h-boundhost0001',
    expires_at: new Date(Date.now() + 900_000).toISOString(),
    qr_svg_data_uri: LOGIN_QR_SVG,
  };
}

async function mountSetup(initialEntry: string, responder: FetchResponder) {
  fetchLog = [];
  currentResponder = responder;
  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/app/setup',
            element: React.createElement(OysterunSetupSurface),
          }),
          React.createElement(Route, {
            path: '/app/sessions',
            element: React.createElement('div', { id: 'sessions-landed' }, 'Sessions'),
          }),
          React.createElement(Route, {
            path: '/app/settings',
            element: React.createElement('div', { id: 'settings-landed' }, 'Settings'),
          })
        )
      )
    );
  });
  await flush(15);
  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function clickById(id: string) {
  const el = document.getElementById(id) as HTMLButtonElement | null;
  assert.ok(el, `expected button #${id} in DOM`);
  await act(async () => {
    el.click();
  });
  await flush(15);
}

const isStep2bAccountSyncRequest = (req: FetchRecord) =>
  req.pathname === '/dev/preferences/account' &&
  req.search === '?sync=1&require_eligibility=1';

// ── T1: Primary c-16 bug — Fresh /app/setup?step=phone with stale remote_ready=true
//        right after enforced P850 cutover (before next 60s heartbeat) MUST issue
//        a 10-minute single-use Account Binding QR, NOT legacy /auth/bootstrap-token.
{
  const app = await mountSetup('/app/setup?step=phone', (req) => {
    if (req.pathname === '/setup/status') {
      return jsonResponse(defaultSetupStatus({ remote_ready: true, remote_state: 'remote_ready', local_only: false }));
    }
    if (isStep2bAccountSyncRequest(req)) {
      return jsonResponse({
        account: { bound: false },
        remote_eligible: false,
        remote_ineligible_reason: 'account_required_for_managed_tunnel',
        remote_state: 'local_only',
        remote_ready: false,
        remote_url: null,
      });
    }
    if (req.pathname === '/setup/phone-pair/start') {
      return jsonResponse(defaultBindStartPayload('bind-t1-cutover', BIND_QR_SVG));
    }
    if (req.pathname === '/auth/pairing-qr' || req.pathname === '/auth/bootstrap-token') {
      return jsonResponse(defaultLoginQrPayload(), 201);
    }
    if (req.pathname === '/setup/phone-pair/cancel' && req.method === 'POST') {
      return jsonResponse({
        status: 'cancelled',
        cancelled_enrollment: true,
        cancelled_cloud_bind: true,
        stopped_poller: true,
      });
    }
    if (req.pathname === '/auth/pairing-qr/cancel' && req.method === 'POST') {
      return jsonResponse({ status: 'cancelled', cancelled_enrollment: true });
    }
    if (req.pathname === '/setup/phone-pair/status') {
      return jsonResponse({ status: 'pending', bound: false, remote_ready: false });
    }
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
  });

  try {
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');

    const syncCalls = fetchLog.filter(isStep2bAccountSyncRequest);
    const loginCalls = fetchLog.filter((r) => r.pathname === '/auth/pairing-qr' || r.pathname === '/auth/bootstrap-token');
    const bindCalls = fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start');

    assert.equal(syncCalls.length, 1, 'T1: Step 2B entry must perform live authoritative account/eligibility sync');
    assert.equal(loginCalls.length, 0, 'T1: Cut-off unbound Host MUST NOT call POST /auth/pairing-qr or /auth/bootstrap-token');
    assert.equal(bindCalls.length, 1, 'T1: Cut-off unbound Host MUST immediately call POST /setup/phone-pair/start');

    const img = document.getElementById('setup-pair-qr-image') as HTMLImageElement | null;
    assert.ok(img, 'T1: Binding QR image must render');
    assert.equal(img.getAttribute('src'), BIND_QR_SVG, 'T1: Must render Account Binding QR SVG, not legacy Login QR');
    assert.match(
      document.body.textContent || '',
      /Allow future sign-ins with phone unlock|This sign-in only/i,
      'T1: Must render P901 unified QR sign-in mode copy'
    );
  } finally {
    await app.unmount();
  }
}

// ── T2: Already-open stale /app/setup page from BEFORE cutover (cached status.remote_ready=true)
//        MUST re-check authoritative binding/eligibility when entering Step 2B.
{
  let cutoverActive = false;
  const app = await mountSetup('/app/setup', (req) => {
    if (req.pathname === '/setup/status') {
      return jsonResponse(defaultSetupStatus({ remote_ready: true, remote_state: 'remote_ready', local_only: false }));
    }
    if (isStep2bAccountSyncRequest(req)) {
      return jsonResponse(
        cutoverActive
          ? {
              account: { bound: false },
              remote_eligible: false,
              remote_ineligible_reason: 'verified_account_binding_required',
              remote_state: 'local_only',
              remote_ready: false,
              remote_url: null,
            }
          : {
              account: { bound: false },
              remote_eligible: true,
              remote_ineligible_reason: null,
              remote_state: 'remote_ready',
              remote_ready: true,
              remote_url: 'https://h-c16host0001.tunnel.oysterun.com',
            }
      );
    }
    if (req.pathname === '/setup/phone-pair/start') {
      return jsonResponse(defaultBindStartPayload('bind-t2-already-open', BIND_QR_SVG));
    }
    if (req.pathname === '/auth/pairing-qr' || req.pathname === '/auth/bootstrap-token') {
      return jsonResponse(defaultLoginQrPayload(), 201);
    }
    if (req.pathname === '/setup/phone-pair/cancel' && req.method === 'POST') {
      return jsonResponse({
        status: 'cancelled',
        cancelled_enrollment: true,
        cancelled_cloud_bind: true,
        stopped_poller: true,
      });
    }
    if (req.pathname === '/auth/pairing-qr/cancel' && req.method === 'POST') {
      return jsonResponse({ status: 'cancelled', cancelled_enrollment: true });
    }
    if (req.pathname === '/setup/phone-pair/status') {
      return jsonResponse({ status: 'pending', bound: false, remote_ready: false });
    }
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
  });

  try {
    // Page is already open on Step 2 with cached status.remote_ready=true; cutover happens now.
    cutoverActive = true;
    await clickById('setup-choose-phone-btn');
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');

    assert.equal(
      fetchLog.filter((r) => r.pathname === '/auth/pairing-qr' || r.pathname === '/auth/bootstrap-token').length,
      0,
      'T2: Already-open stale page MUST NOT issue Pairing/Login QR after cutover'
    );
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length,
      1,
      'T2: Already-open stale page MUST issue Account Binding QR immediately'
    );
    const img = document.getElementById('setup-pair-qr-image') as HTMLImageElement | null;
    assert.equal(img?.getAttribute('src'), BIND_QR_SVG);
  } finally {
    await app.unmount();
  }
}

// ── T3: Regeneration paths — Back->Next after cutover, Generate New QR Code while waiting,
//        switching to Login QR if Host becomes bound+ready before regenerate, and Try Again after Cloud recovery.
{
  let mode: 'eligible_bound' | 'cutover_unbound' | 'cloud_down' = 'eligible_bound';
  let bindCounter = 0;

  const app = await mountSetup('/app/setup?step=phone', (req) => {
    if (req.pathname === '/setup/status') {
      return jsonResponse(defaultSetupStatus({ remote_ready: true }));
    }
    if (isStep2bAccountSyncRequest(req)) {
      if (mode === 'cloud_down') {
        return jsonResponse({
          account: { bound: true },
          remote_eligible: null,
          remote_ineligible_reason: null,
          remote_state: 'remote_ready',
          remote_ready: true,
          remote_url: 'https://h-boundhost0001.tunnel.oysterun.com',
          sync_error: { code: 'cloud_unreachable', message: 'Cloud temporarily unavailable.' },
        });
      }
      if (mode === 'cutover_unbound') {
        return jsonResponse({
          account: { bound: false },
          remote_eligible: false,
          remote_ineligible_reason: 'account_required_for_managed_tunnel',
          remote_state: 'local_only',
          remote_ready: false,
          remote_url: null,
        });
      }
      return jsonResponse({
        account: { bound: true, bound_provider: 'apple' },
        remote_eligible: true,
        remote_ineligible_reason: null,
        remote_state: 'remote_ready',
        remote_ready: true,
        remote_url: 'https://h-boundhost0001.tunnel.oysterun.com',
      });
    }
    if (req.pathname === '/auth/pairing-qr' || req.pathname === '/auth/bootstrap-token') {
      return jsonResponse(defaultLoginQrPayload(), 201);
    }
    if (req.pathname === '/setup/phone-pair/start') {
      bindCounter += 1;
      return jsonResponse(
        defaultBindStartPayload(
          `bind-t3-${bindCounter}`,
          bindCounter === 1 ? BIND_QR_SVG : BIND_QR_SVG_2
        )
      );
    }
    if (req.pathname === '/setup/phone-pair/cancel' && req.method === 'POST') {
      return jsonResponse({
        status: 'cancelled',
        cancelled_enrollment: true,
        cancelled_cloud_bind: true,
        stopped_poller: true,
      });
    }
    if (req.pathname === '/auth/pairing-qr/cancel' && req.method === 'POST') {
      return jsonResponse({ status: 'cancelled', cancelled_enrollment: true });
    }
    if (req.pathname === '/setup/phone-pair/status') {
      return jsonResponse({ status: 'pending', bound: false, remote_ready: false });
    }
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
  });

  try {
    // 3a. Enter while eligible_bound -> Login QR (no ownership change).
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(
      (document.getElementById('setup-pair-qr-image') as HTMLImageElement | null)?.getAttribute('src'),
      LOGIN_QR_SVG,
      'T3a: Eligible already-bound Host must render Login QR'
    );
    assert.equal(fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length, 0);

    // 3b. Unbound/cutover occurs; user clicks Back -> Next -> MUST switch immediately to Binding QR.
    mode = 'cutover_unbound';
    await clickById('setup-pair-back-btn');
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(
      (document.getElementById('setup-pair-qr-image') as HTMLImageElement | null)?.getAttribute('src'),
      BIND_QR_SVG,
      'T3b: Re-entering Step 2B after cutover must switch from Login QR to Account Binding QR'
    );
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 1);
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/bootstrap-token').length, 0);

    // 3c. Clicking "Generate New QR Code" while still cutover_unbound re-checks sync and issues fresh Binding QR.
    const syncBeforeRegen = fetchLog.filter(isStep2bAccountSyncRequest).length;
    await clickById('setup-pair-refresh-btn');
    assert.equal(
      fetchLog.filter(isStep2bAccountSyncRequest).length,
      syncBeforeRegen + 1,
      'T3c: Generate New QR Code must re-check authoritative eligibility'
    );
    assert.equal(
      (document.getElementById('setup-pair-qr-image') as HTMLImageElement | null)?.getAttribute('src'),
      BIND_QR_SVG_2,
      'T3c: Generate New QR Code must display fresh Binding QR'
    );

    // 3d. Host becomes bound & ready externally; clicking "Generate New QR Code" switches cleanly to Login QR (no ownership change).
    mode = 'eligible_bound';
    const bindBeforeSwitch = fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length;
    await clickById('setup-pair-refresh-btn');
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length,
      bindBeforeSwitch,
      'T3d: Regenerating after Host became eligible_bound must NOT create a new bind_code'
    );
    assert.equal(
      (document.getElementById('setup-pair-qr-image') as HTMLImageElement | null)?.getAttribute('src'),
      LOGIN_QR_SVG,
      'T3d: Regenerating after Host became eligible_bound must render Login QR'
    );

    // 3e. Cloud unreachable fails closed (neither Login QR nor Binding QR); Try Again after recovery restores Login QR (no bind_code).
    mode = 'cloud_down';
    await clickById('setup-pair-back-btn');
    const loginBeforeDown = fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length;
    const bindBeforeDown = fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length;
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(
      document.querySelector('[data-oysterun-setup-pair-state]')?.getAttribute('data-oysterun-setup-pair-state'),
      'error',
      'T3e: Cloud unreachable must fail closed to error state'
    );
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, loginBeforeDown);
    assert.equal(fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length, bindBeforeDown);

    mode = 'eligible_bound';
    await clickById('setup-pair-retry-btn');
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length,
      loginBeforeDown + 1,
      'T3e: Try Again after Cloud recovery on eligible bound Host must issue Pairing QR'
    );
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length,
      bindBeforeDown,
      'T3e: Try Again on eligible bound Host must NOT issue a Binding QR'
    );
  } finally {
    await app.unmount();
  }
}

// ── T4: Enforcement DISABLED (require_account_for_managed_tunnel=false) preserves
//        Login QR when unbound+remote_ready+remote_eligible=true, and Binding QR when local_only.
{
  // 4a: unbound + enforcement OFF + remote_ready=true -> Login QR
  const appReady = await mountSetup('/app/setup?step=phone', (req) => {
    if (req.pathname === '/setup/status') return jsonResponse(defaultSetupStatus({ remote_ready: true }));
    if (isStep2bAccountSyncRequest(req)) {
      return jsonResponse({
        account: { bound: false },
        remote_eligible: true,
        remote_ineligible_reason: null,
        remote_state: 'remote_ready',
        remote_ready: true,
        remote_url: 'https://h-open0001.tunnel.oysterun.com',
      });
    }
    if (req.pathname === '/auth/pairing-qr') return jsonResponse(defaultLoginQrPayload(), 201);
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
  });
  try {
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/pairing-qr').length, 1, 'T4a: Disabled enforcement + remote_ready must preserve Pairing QR');
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/bootstrap-token').length, 0);
    assert.equal(fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length, 0);
  } finally {
    await appReady.unmount();
  }

  // 4b: unbound + enforcement OFF + local_only (remote_ready=false) -> Binding QR
  const appLocal = await mountSetup('/app/setup?step=phone', (req) => {
    if (req.pathname === '/setup/status') {
      return jsonResponse(defaultSetupStatus({ local_only: true, remote_state: 'local_only', remote_ready: false, remote_url: null }));
    }
    if (isStep2bAccountSyncRequest(req)) {
      return jsonResponse({
        account: { bound: false },
        remote_eligible: true,
        remote_ineligible_reason: null,
        remote_state: 'local_only',
        remote_ready: false,
        remote_url: null,
      });
    }
    if (req.pathname === '/setup/phone-pair/start') return jsonResponse(defaultBindStartPayload('bind-t4b', BIND_QR_SVG));
    if (req.pathname === '/setup/phone-pair/status') return jsonResponse({ status: 'pending', bound: false, remote_ready: false });
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
  });
  try {
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length, 1, 'T4b: Disabled enforcement + local_only must still issue Binding QR');
    assert.equal(fetchLog.filter((r) => r.pathname === '/auth/bootstrap-token').length, 0);
  } finally {
    await appLocal.unmount();
  }
}

// ── T5: Local-only / on-demand privacy — Step 2 & Step 2A (Back/Skip) make ZERO sync/bind calls;
//        entering Step 2B on never-registered Local only Host (host_not_registered) proceeds to Binding QR.
{
  const app = await mountSetup('/app/setup', (req) => {
    if (req.pathname === '/setup/status') {
      return jsonResponse(
        defaultSetupStatus({ local_only: true, remote_state: 'local_only', remote_ready: false, remote_url: null })
      );
    }
    if (isStep2bAccountSyncRequest(req)) {
      return jsonResponse({
        account: { bound: false },
        remote_eligible: false,
        remote_ineligible_reason: 'host_not_registered',
        remote_state: 'local_only',
        remote_ready: false,
        remote_url: null,
      });
    }
    if (req.pathname === '/setup/phone-pair/start') {
      return jsonResponse(defaultBindStartPayload('bind-t5-unregistered', BIND_QR_SVG));
    }
    if (req.pathname === '/setup/phone-pair/cancel' && req.method === 'POST') {
      return jsonResponse({
        status: 'cancelled',
        cancelled_enrollment: true,
        cancelled_cloud_bind: true,
        stopped_poller: true,
      });
    }
    if (req.pathname === '/auth/pairing-qr/cancel' && req.method === 'POST') {
      return jsonResponse({ status: 'cancelled', cancelled_enrollment: true });
    }
    if (req.pathname === '/setup/phone-pair/status') {
      return jsonResponse({ status: 'pending', bound: false, remote_ready: false });
    }
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
  });

  try {
    await clickById('setup-choose-phone-btn');
    await clickById('setup-phone-back-btn');
    await clickById('setup-choose-phone-btn');
    assert.equal(
      fetchLog.filter((r) => r.pathname !== '/setup/status').length,
      0,
      'T5: Step 2 and Step 2A Back/entry must make ZERO account sync or QR calls'
    );
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length, 1);
    assert.equal(
      (document.getElementById('setup-pair-qr-image') as HTMLImageElement | null)?.getAttribute('src'),
      BIND_QR_SVG
    );
  } finally {
    await app.unmount();
  }
}

// ── T6: Fail-closed error handling for suspended/deprovisioned/unknown/unauthenticated responses.
for (const tc of [
  {
    name: 'host_abuse_suspended',
    status: 200,
    payload: {
      account: { bound: true },
      remote_eligible: false,
      remote_ineligible_reason: 'host_abuse_suspended',
      remote_state: 'local_only',
      remote_ready: false,
      remote_url: null,
    },
  },
  {
    name: 'account_suspended',
    status: 200,
    payload: {
      account: { bound: false },
      remote_eligible: false,
      remote_ineligible_reason: 'account_suspended',
      remote_state: 'local_only',
      remote_ready: false,
      remote_url: null,
    },
  },
  {
    name: 'host_deprovisioned',
    status: 200,
    payload: {
      account: { bound: false },
      remote_eligible: false,
      remote_ineligible_reason: 'host_deprovisioned',
      remote_state: 'local_only',
      remote_ready: false,
      remote_url: null,
    },
  },
  {
    name: 'unknown_denial_reason',
    status: 200,
    payload: {
      account: { bound: false },
      remote_eligible: false,
      remote_ineligible_reason: 'future_policy_restriction',
      remote_state: 'local_only',
      remote_ready: false,
      remote_url: null,
    },
  },
  {
    name: 'cloud_invalid_response_sync_error',
    status: 200,
    payload: {
      account: { bound: true },
      remote_eligible: null,
      remote_ineligible_reason: null,
      remote_state: 'remote_ready',
      remote_ready: true,
      sync_error: {
        code: 'cloud_invalid_response',
        message: 'Oysterun Cloud returned an invalid host-binding response.',
      },
    },
  },
  {
    name: 'non_boolean_remote_eligible_string_false',
    status: 200,
    payload: {
      account: { bound: true },
      remote_eligible: 'false',
      remote_state: 'remote_ready',
      remote_ready: true,
    },
  },
  {
    name: 'missing_remote_eligible_boolean',
    status: 200,
    payload: {
      account: { bound: true },
      remote_state: 'remote_ready',
      remote_ready: true,
    },
  },
  {
    name: 'bound_ineligible_without_reason',
    status: 200,
    payload: {
      account: { bound: true },
      remote_eligible: false,
      remote_ineligible_reason: null,
      remote_state: 'local_only',
      remote_ready: false,
      remote_url: null,
    },
  },
  {
    name: 'unauthenticated_401',
    status: 401,
    payload: { error: 'Authentication required' },
  },
]) {
  const app = await mountSetup('/app/setup?step=phone', (req) => {
    if (req.pathname === '/setup/status') return jsonResponse(defaultSetupStatus({ remote_ready: true }));
    if (isStep2bAccountSyncRequest(req)) {
      return jsonResponse(tc.payload, tc.status);
    }
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 500);
  });
  try {
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(
      document.querySelector('[data-oysterun-setup-pair-state]')?.getAttribute('data-oysterun-setup-pair-state'),
      'error',
      `T6 (${tc.name}): must fail closed to error state`
    );
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/auth/pairing-qr' || r.pathname === '/auth/bootstrap-token').length,
      0,
      `T6 (${tc.name}): must NOT issue Pairing/Login QR`
    );
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/setup/phone-pair/start').length,
      0,
      `T6 (${tc.name}): must NOT issue Binding QR`
    );
  } finally {
    await app.unmount();
  }
}

// ── T7: Stale async generation guard — late response from earlier Back->Next click cannot
//        overwrite the newer Step 2B QR or trigger stale /auth/bootstrap-token.
{
  let resolveFirstSync: ((res: Response) => void) | null = null;
  let syncCallCount = 0;

  const app = await mountSetup('/app/setup?step=phone', (req) => {
    if (req.pathname === '/setup/status') return jsonResponse(defaultSetupStatus({ remote_ready: true }));
    if (isStep2bAccountSyncRequest(req)) {
      syncCallCount += 1;
      if (syncCallCount === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirstSync = resolve;
        });
      }
      return jsonResponse({
        account: { bound: false },
        remote_eligible: false,
        remote_ineligible_reason: 'account_required_for_managed_tunnel',
        remote_state: 'local_only',
        remote_ready: false,
        remote_url: null,
      });
    }
    if (req.pathname === '/setup/phone-pair/start') {
      return jsonResponse(defaultBindStartPayload('bind-t7-fresh', BIND_QR_SVG));
    }
    if (req.pathname === '/auth/pairing-qr' || req.pathname === '/auth/bootstrap-token') {
      return jsonResponse(defaultLoginQrPayload(), 201);
    }
    if (req.pathname === '/setup/phone-pair/cancel' && req.method === 'POST') {
      return jsonResponse({
        status: 'cancelled',
        cancelled_enrollment: true,
        cancelled_cloud_bind: true,
        stopped_poller: true,
      });
    }
    if (req.pathname === '/auth/pairing-qr/cancel' && req.method === 'POST') {
      return jsonResponse({ status: 'cancelled', cancelled_enrollment: true });
    }
    if (req.pathname === '/setup/phone-pair/status') {
      return jsonResponse({ status: 'pending', bound: false, remote_ready: false });
    }
    return jsonResponse({ error: `unexpected ${req.method} ${req.url}` }, 404);
  });

  try {
    // First enter starts a slow sync that would eventually resolve as eligible_bound.
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.ok(resolveFirstSync, 'T7: first sync request must be pending');
    // User goes Back and re-enters Step 2B after cutover.
    await clickById('setup-pair-back-btn');
    await clickById('setup-phone-next-btn');
    await clickById('setup-pair-generate-btn');
    assert.equal(
      (document.getElementById('setup-pair-qr-image') as HTMLImageElement | null)?.getAttribute('src'),
      BIND_QR_SVG,
      'T7: newer Step 2B entry must render Account Binding QR'
    );
    // Now the stale first sync resolves as eligible_bound -> MUST be ignored!
    await act(async () => {
      resolveFirstSync!(
        jsonResponse({
          account: { bound: true, bound_provider: 'apple' },
          remote_eligible: true,
          remote_ineligible_reason: null,
          remote_state: 'remote_ready',
          remote_ready: true,
          remote_url: 'https://h-boundhost0001.tunnel.oysterun.com',
        })
      );
      await Promise.resolve();
    });
    await flush(15);
    assert.equal(
      fetchLog.filter((r) => r.pathname === '/auth/pairing-qr' || r.pathname === '/auth/bootstrap-token').length,
      0,
      'T7: stale sync response must NOT trigger /auth/pairing-qr or /auth/bootstrap-token'
    );
    assert.equal(
      (document.getElementById('setup-pair-qr-image') as HTMLImageElement | null)?.getAttribute('src'),
      BIND_QR_SVG,
      'T7: stale sync response must NOT overwrite current Binding QR'
    );
  } finally {
    await app.unmount();
  }
}

globalThis.fetch = origFetch;
dom.window.close();
console.log('test-p849-setup-step2b-binding-qr: all 7 test groups passed');
process.exit(0);
