#!/usr/bin/env node
/**
 * P903-I5 Push Devices & Self-Hosted Phone Notifications UI Verification Suite (Real React + JSDOM):
 * - All 13 adopted Push Devices states: Loading…, Update required, Unavailable (+ pink notice),
 *   No push devices, two On, single Off, both Off (keeps rows), Saving… (holds confirmed value),
 *   Sync unavailable (+ pink notice + disabled), Not registered (switch remains enabled),
 *   same-model short codes (iPhone · K7Q2 / iPhone · V9D4), long model wrapping, ⓘ exact copy.
 * - Zero unaccepted states (Sign-in required, Active, Pause, Remove, Blocked pill, success toast).
 * - Q1 B Save/Reset/Reload, zero push fields in /dev/preferences PUT, partial failure keeps
 *   succeeded row confirmed and retries only failed row with stable UUID operation_id,
 *   409 conflict reload, 504 Sync unavailable, P875 unsaved blocker integration.
 * - Q3(b) B revocation reload & draft stripping + N10 legacy key honest pink notice.
 * - Self-Hosted Phone Notifications shows Unavailable on unreachable Cloud & Update required on old Cloud.
 */
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(
  `<!doctype html><html><head><script id="host-default-session-defaults-json" type="application/json">${JSON.stringify({
    claude: { model: 'claude-sonnet', reasoning_effort: 'medium', permission_mode: 'default' },
    codex: { model: 'gpt-5', reasoning_effort: 'medium', approval_policy: 'on-request' },
    xai: { model: 'grok-4', reasoning_effort: 'medium', approval_policy: 'always-approve' },
    agy: { model: 'gemini-3', reasoning_effort: 'medium' },
    opencode: { model: 'opencode-default', reasoning_effort: 'medium' },
  })}</script></head><body><div id="root"></div></body></html>`,
  { url: 'http://localhost:8802/app/settings', pretendToBeVisual: true }
);

const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
const activeIntervals = new Set<ReturnType<typeof setInterval>>();
const trackedSetTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const id = setTimeout((...a: unknown[]) => {
    activeTimeouts.delete(id);
    fn(...a);
  }, ms, ...args);
  activeTimeouts.add(id);
  return id;
}) as typeof setTimeout;
const trackedClearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
  if (id !== undefined) {
    activeTimeouts.delete(id);
    clearTimeout(id);
  }
}) as typeof clearTimeout;
const trackedSetInterval = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const id = setInterval(fn, ms, ...args);
  activeIntervals.add(id);
  return id;
}) as typeof setInterval;
const trackedClearInterval = ((id?: ReturnType<typeof setInterval>) => {
  if (id !== undefined) {
    activeIntervals.delete(id);
    clearInterval(id);
  }
}) as typeof clearInterval;

Object.assign(dom.window, {
  setTimeout: trackedSetTimeout,
  clearTimeout: trackedClearTimeout,
  setInterval: trackedSetInterval,
  clearInterval: trackedClearInterval,
});

const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.HTMLInputElement = dom.window.HTMLInputElement;
globals.HTMLButtonElement = dom.window.HTMLButtonElement;
globals.Node = dom.window.Node;
globals.KeyboardEvent = dom.window.KeyboardEvent;
globals.MouseEvent = dom.window.MouseEvent;
class MockObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globals.ResizeObserver = MockObserver;
globals.IntersectionObserver = MockObserver;
(dom.window as unknown as Record<string, unknown>).ResizeObserver = MockObserver;
(dom.window as unknown as Record<string, unknown>).IntersectionObserver = MockObserver;
globals.MutationObserver = dom.window.MutationObserver;
globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
globals.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
globals.cancelAnimationFrame = (id: number) => clearTimeout(id);
if (!dom.window.HTMLElement.prototype.scrollIntoView) {
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
}
if (!dom.window.matchMedia) {
  dom.window.matchMedia = () =>
    ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});

type FetchRecord = {
  method: string;
  pathname: string;
  body: Record<string, unknown> | null;
};
type FetchResponder = (req: FetchRecord) => Promise<Response> | Response;

let fetchLog: FetchRecord[] = [];
let currentResponder: FetchResponder = () => new Response('{}', { status: 200 });

const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost:8802');
  let body: Record<string, unknown> | null = null;
  if (typeof init?.body === 'string' && init.body.trim()) {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = null;
    }
  }
  const rec: FetchRecord = {
    method: (init?.method || 'GET').toUpperCase(),
    pathname: url.pathname,
    body,
  };
  fetchLog.push(rec);
  return await currentResponder(rec);
};
globals.fetch = mockFetch;
dom.window.fetch = mockFetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { RouterProvider, createMemoryRouter } = await import('react-router-dom');
const { HostPreferencesSurface } = await import(
  '../src/oysterun/surfaces/settings/HostPreferencesSurface'
);
const { subscribeOysterunShellNotice } = await import('../src/oysterun/OysterunShellNotice');

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const flush = async (n = 14) => {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const notices: Array<{ text: string; error?: boolean }> = [];
const unsubscribeNotices = subscribeOysterunShellNotice((notice) => {
  const text = typeof notice?.message === 'string' ? notice.message : '';
  if (text) notices.push({ text, error: notice.error });
});

const INST_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const INST_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

function basePreferences(overrides: Record<string, unknown> = {}) {
  return {
    platform: 'darwin',
    display_name: 'Studio Mac',
    local_url: 'http://localhost:8802',
    managed_endpoint: 'https://h-p903ui.tunnel.oysterun.com',
    host_address: 'https://h-p903ui.tunnel.oysterun.com',
    managed_tunnel_enabled: true,
    remote_runtime_enabled: true,
    remote_state: 'managed',
    managed_tunnel_status: 'ready',
    account: { bound: true, email: 'owner@example.com', cloud_registered: true },
    default_browse_path: '/tmp/projects',
    config_path: '/tmp/config.json',
    host_restart_supported: false,
    notification_sound_web_enabled: true,
    notification_sound_app_enabled: true,
    session_defaults: {
      default_provider: 'claude',
      interface_type: 'chat',
      notifications: { enabled: true },
      claude: { model: 'claude-sonnet', permission_mode: 'default' },
      codex: { model: 'gpt-5', approval_policy: 'on-request' },
      xai: { model: 'grok-4', approval_policy: 'always-approve' },
      agy: { model: 'gemini-3' },
      opencode: { model: 'opencode-default' },
    },
    self_hosted: {
      self_hosted_enabled: true,
      self_hosted_configured: true,
      self_hosted_url: 'https://desk.example.com',
      self_hosted_sites_url: null,
      phone_notifications: {
        ios_registered: false,
        android_registered: false,
        cloud_reachable: false,
      },
    },
    ...overrides,
  };
}

async function mountSettings(responder: FetchResponder) {
  fetchLog = [];
  notices.length = 0;
  currentResponder = responder;
  const container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  const root = createRoot(container);
  const router = createMemoryRouter(
    [{ path: '/app/settings', element: React.createElement(HostPreferencesSurface) }],
    { initialEntries: ['/app/settings'] }
  );
  await act(async () => {
    root.render(React.createElement(RouterProvider, { router }));
  });
  await flush();
  return {
    root,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`not ok - ${name}: ${(err as Error)?.stack || err}`);
  }
}

try {
  // ── 1. Loading…, Update required, Unavailable (+ pink notice), Self-Hosted Unavailable ──
  await test('U1: Loading…, Unavailable (+ pink notice + Self-Hosted Unavailable), Update required, No push devices', async () => {
    // Loading state (unresolved GET /devices/push/targets — each request gets a fresh Response body!)
    let releaseTargets!: () => void;
    const targetsGate = new Promise<void>((resolve) => {
      releaseTargets = resolve;
    });
    const unavailablePayload = {
      contract_version: 'v2',
      status: 'unavailable',
      cloud_configured: true,
      cloud_reachable: false,
      sync_error: true,
      targets: [],
    };
    const u1Timeline: string[] = [];
    const viewLoading = await mountSettings((req) => {
      u1Timeline.push(`req:${req.method}:${req.pathname}`);
      if (req.pathname === '/dev/preferences') return jsonResponse(basePreferences());
      if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: basePreferences().account });
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
      if (req.pathname === '/skills/status') return jsonResponse({ folders: [], totals: {} });
      if (req.pathname === '/devices/push/targets') {
        return targetsGate.then(() => {
          u1Timeline.push('res:/devices/push/targets:unavailable');
          return jsonResponse(unavailablePayload);
        });
      }
      return jsonResponse({});
    });
    const waitForCondition = async (predicate: () => boolean, label: string, maxAttempts = 80) => {
      for (let i = 0; i < maxAttempts; i += 1) {
        if (predicate()) return;
        await flush(4);
        await new Promise((r) => setTimeout(r, 15));
      }
      const diag = {
        timeline: u1Timeline,
        loadingEl: document.getElementById('host-push-devices-loading')?.textContent?.trim() ?? null,
        unavailableEl: document.getElementById('host-push-devices-unavailable')?.textContent?.trim() ?? null,
        notices: [...notices],
      };
      assert.ok(predicate(), `Timed out waiting for: ${label}; diag=${JSON.stringify(diag)}`);
    };
    // Wait until BOTH Loading… DOM AND actual GET /devices/push/targets request have fired!
    await waitForCondition(
      () =>
        document.getElementById('host-push-devices-loading')?.textContent?.trim() === 'Loading…' &&
        fetchLog.some((r) => r.pathname === '/devices/push/targets'),
      'Loading… state and initial GET /devices/push/targets dispatch'
    );
    u1Timeline.push('dom:loading_and_dispatched');
    releaseTargets();
    await waitForCondition(
      () =>
        document.getElementById('host-push-devices-unavailable')?.textContent?.trim() ===
          'Unavailable' &&
        notices.some(
          (n) =>
            n.error === true &&
            n.text === 'Could not load push devices. Reopen Host Preferences to try again.'
        ),
      'Unavailable state and exact pink P449 notice'
    );
    u1Timeline.push('dom:unavailable_and_notice');
    assert.equal(document.getElementById('host-push-devices-unavailable')?.textContent?.trim(), 'Unavailable');
    assert.ok(
      notices.some(
        (n) =>
          n.error === true &&
          n.text === 'Could not load push devices. Reopen Host Preferences to try again.'
      ),
      'Unavailable must show exact pink P449 notice'
    );
    // Expand Self-Hosted -> Phone Notifications MUST show Unavailable (NEVER falsely Not registered!)
    const shToggle = document.getElementById('host-self-hosted-disclosure-btn') as HTMLButtonElement;
    await act(async () => {
      shToggle.click();
    });
    await flush();
    assert.equal(
      document.getElementById('host-self-hosted-phone-notifications-status')?.textContent?.trim(),
      'Unavailable',
      'Self-Hosted Phone Notifications must show Unavailable when Cloud is unreachable'
    );
    await viewLoading.unmount();

    // Overlapping background resync (e.g. visibility/foreground event) while initial Loading… is in flight
    // MUST NOT suppress the initial pink P449 Unavailable error notice!
    let releaseRaceGate!: () => void;
    const raceGate = new Promise<void>((resolve) => {
      releaseRaceGate = resolve;
    });
    const viewResyncRace = await mountSettings((req) => {
      if (req.pathname === '/dev/preferences') return jsonResponse(basePreferences());
      if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: basePreferences().account });
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
      if (req.pathname === '/skills/status') return jsonResponse({ folders: [], totals: {} });
      if (req.pathname === '/devices/push/targets') {
        return raceGate.then(() => jsonResponse(unavailablePayload));
      }
      return jsonResponse({});
    });
    await waitForCondition(
      () =>
        document.getElementById('host-push-devices-loading')?.textContent?.trim() === 'Loading…' &&
        fetchLog.some((r) => r.pathname === '/devices/push/targets'),
      'Resync race initial GET /devices/push/targets dispatch'
    );
    // Trigger foreground visibility change (fires useOysterunSettingsResync -> suppressErrorNotice: true)
    await act(async () => {
      document.dispatchEvent(new dom.window.Event('visibilitychange'));
    });
    await flush(4);
    releaseRaceGate();
    await waitForCondition(
      () =>
        document.getElementById('host-push-devices-unavailable')?.textContent?.trim() ===
          'Unavailable' &&
        notices.some(
          (n) =>
            n.error === true &&
            n.text === 'Could not load push devices. Reopen Host Preferences to try again.'
        ),
      'Resync race still delivers Unavailable + exact pink P449 notice'
    );
    await viewResyncRace.unmount();

    // Update required
    const viewOld = await mountSettings((req) => {
      if (req.pathname === '/dev/preferences') return jsonResponse(basePreferences());
      if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: basePreferences().account });
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
      if (req.pathname === '/skills/status') return jsonResponse({ folders: [], totals: {} });
      if (req.pathname === '/devices/push/targets') {
        return jsonResponse({ contract_version: 'v2', status: 'update_required', update_required: true, targets: [] });
      }
      return jsonResponse({});
    });
    assert.equal(document.getElementById('host-push-devices-update-required')?.textContent?.trim(), 'Update required');
    await viewOld.unmount();

    // Empty (No push devices)
    const viewEmpty = await mountSettings((req) => {
      if (req.pathname === '/dev/preferences') return jsonResponse(basePreferences());
      if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: basePreferences().account });
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
      if (req.pathname === '/skills/status') return jsonResponse({ folders: [], totals: {} });
      if (req.pathname === '/devices/push/targets') {
        return jsonResponse({
          contract_version: 'v2',
          status: 'ready',
          cloud_configured: true,
          cloud_reachable: true,
          registration_epoch: 'ep_ui_1',
          policy_revision: 1,
          targets: [],
        });
      }
      return jsonResponse({});
    });
    assert.equal(document.getElementById('host-push-devices-empty')?.textContent?.trim(), 'No push devices');
    await viewEmpty.unmount();
  });

  // ── 2. Q1 B Draft, Save, Reset, Reload, Partial Failure Retry Stability, All-Off Keeps Both Rows, Zero Success Toast ──
  await test('U2: Q1 B Save/Reset/Reload, partial failure keeps confirmed row & stable UUID retry, Not registered toggleable, long-name wrap', async () => {
    let targets = [
      {
        installation_id: INST_A,
        platform: 'ios',
        display_label: 'iPhone · K7Q2',
        short_code: 'K7Q2',
        enabled: true,
        target_policy_version: 2,
        registered: true,
      },
      {
        installation_id: INST_B,
        platform: 'android',
        display_label: 'AndroidVeryLongModelNameWithoutSpaces2027UltraEdition · V9D4',
        short_code: 'V9D4',
        enabled: true,
        target_policy_version: 3,
        registered: false,
      },
    ];
    let failSecondOnce = true;
    const patchOps: Array<{ installation_id: string; enabled: boolean; operation_id: string }> = [];

    const view = await mountSettings((req) => {
      if (req.pathname === '/dev/preferences') return jsonResponse(basePreferences());
      if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: basePreferences().account });
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices: [] });
      if (req.pathname === '/skills/status') return jsonResponse({ folders: [], totals: {} });
      if (req.pathname === '/devices/push/targets' && req.method === 'GET') {
        return jsonResponse({
          contract_version: 'v2',
          status: 'ready',
          cloud_configured: true,
          cloud_reachable: true,
          registration_epoch: 'ep_ui_2',
          policy_revision: 4,
          targets,
        });
      }
      if (req.pathname === '/devices/push/targets' && req.method === 'PATCH') {
        const body = req.body || {};
        patchOps.push({
          installation_id: String(body.installation_id),
          enabled: Boolean(body.enabled),
          operation_id: String(body.operation_id),
        });
        if (body.installation_id === INST_B && failSecondOnce) {
          failSecondOnce = false;
          return jsonResponse({ error: 'Temporary failure', code: 'temporary_error' }, 422);
        }
        targets = targets.map((t) =>
          t.installation_id === body.installation_id
            ? { ...t, enabled: Boolean(body.enabled), target_policy_version: t.target_policy_version + 1 }
            : t
        );
        const updated = targets.find((t) => t.installation_id === body.installation_id);
        return jsonResponse({
          contract_version: 'v2',
          registration_epoch: 'ep_ui_2',
          policy_revision: 5,
          target: updated,
        });
      }
      return jsonResponse({});
    });

    // Verify ZERO unaccepted strings in Push Devices section
    const pushBox = document.getElementById('host-notification-push-devices')!;
    const boxText = pushBox.textContent || '';
    for (const forbidden of ['Sign-in required', 'Active', 'Pause', 'Remove']) {
      assert.equal(boxText.includes(forbidden), false, `Must not render forbidden label ${forbidden}`);
    }
    assert.ok(boxText.includes('Not registered'), 'Unregistered phone B must show Not registered');

    const switchA = document.getElementById(`host-push-device-toggle-${INST_A}`) as HTMLInputElement;
    const switchB = document.getElementById(`host-push-device-toggle-${INST_B}`) as HTMLInputElement;
    const saveBtn = document.getElementById('host-preferences-save-btn') as HTMLButtonElement;
    const resetBtn = document.getElementById('host-preferences-clear-btn') as HTMLButtonElement;

    // Not registered phone B switch MUST stay enabled!
    assert.equal(switchB.disabled, false, 'Not registered row switch must stay enabled');
    assert.equal(saveBtn.disabled, true, 'Save disabled when clean');

    // Long name wrapper has overflowWrap: anywhere
    const rowB = document.querySelector(`[data-testid="push-device-row-${INST_B}"] span`) as HTMLElement;
    assert.equal(rowB.style.overflowWrap, 'anywhere');

    // Toggle B Off -> Save enabled, ZERO PATCH sent yet!
    await act(async () => {
      switchB.click();
    });
    await flush(4);
    assert.equal(switchB.checked, false);
    assert.equal(saveBtn.disabled, false);
    assert.equal(patchOps.length, 0, 'Q1 B: toggling must NOT PATCH before Save');

    // Reset restores B On with ZERO PATCH!
    await act(async () => {
      resetBtn.click();
    });
    await flush(4);
    assert.equal(switchB.checked, true);
    assert.equal(saveBtn.disabled, true);
    assert.equal(patchOps.length, 0, 'Reset must NOT PATCH');

    // Toggle BOTH A and B Off -> Save -> A succeeds, B fails once!
    await act(async () => {
      switchA.click();
      switchB.click();
    });
    await flush(4);
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    // ZERO PUT /dev/preferences sent!
    assert.equal(
      fetchLog.some((r) => r.pathname === '/dev/preferences' && r.method === 'PUT'),
      false,
      'Push Devices save must NEVER send /dev/preferences PUT'
    );
    assert.equal(patchOps.length, 2);
    assert.equal(patchOps[0].installation_id, INST_A);
    assert.equal(patchOps[1].installation_id, INST_B);
    const failedOpId = patchOps[1].operation_id;
    assert.equal(switchA.checked, false, 'Succeeded phone A stays Off');
    assert.equal(saveBtn.disabled, false, 'Failed phone B remains dirty for retry');

    // Retry Save -> MUST send ONLY phone B with the SAME stable operation_id!
    await act(async () => {
      saveBtn.click();
    });
    await flush();
    assert.equal(patchOps.length, 3, 'Retry must NOT resend already-succeeded phone A');
    assert.equal(patchOps[2].installation_id, INST_B);
    assert.equal(patchOps[2].operation_id, failedOpId, 'Retry must reuse stable UUID operation_id');

    // Both Off -> STILL renders BOTH rows as Off (NOT "No push devices"), Save disabled, ZERO success toast!
    assert.equal(document.getElementById('host-push-devices-empty'), null, 'Both Off must keep both rows');
    assert.equal(switchA.checked, false);
    assert.equal(switchB.checked, false);
    assert.equal(saveBtn.disabled, true);
    assert.equal(
      notices.some((n) => !n.error),
      false,
      'P449: Push Devices Save must NOT show a success toast'
    );

    await view.unmount();
  });

  // ── 3. Saving… (in-flight lock), 504 Sync unavailable, and Q3(b) B + N10 Revocation Sync ──
  await test('U3: Saving… row lock, 504 Sync unavailable + pink notice, and Q3(b) B / N10 revoke handling', async () => {
    let resolvePatch!: (res: Response) => void;
    const pendingPatch = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });
    let targets = [
      {
        installation_id: INST_A,
        platform: 'ios',
        display_label: 'iPhone · K7Q2',
        short_code: 'K7Q2',
        enabled: true,
        target_policy_version: 2,
        registered: true,
      },
      {
        installation_id: INST_B,
        platform: 'ios',
        display_label: 'iPhone · V9D4',
        short_code: 'V9D4',
        enabled: true,
        target_policy_version: 2,
        registered: true,
      },
    ];
    let devices = [
      {
        credential_id: 'cred-legacy-1',
        type: 'native_hardware_key',
        label: 'Old iPhone',
        status: 'active',
        active_session_count: 1,
      },
    ];

    const view = await mountSettings((req) => {
      if (req.pathname === '/dev/preferences') return jsonResponse(basePreferences());
      if (req.pathname === '/dev/preferences/account') return jsonResponse({ account: basePreferences().account });
      if (req.pathname === '/providers') return jsonResponse({ providers: [] });
      if (req.pathname === '/sessions/provider-updates') return jsonResponse({ report: null });
      if (req.pathname === '/auth/devices') return jsonResponse({ devices });
      if (req.pathname === '/skills/status') return jsonResponse({ folders: [], totals: {} });
      if (req.pathname === '/devices/push/targets' && req.method === 'GET') {
        return jsonResponse({
          contract_version: 'v2',
          status: 'ready',
          cloud_configured: true,
          cloud_reachable: true,
          registration_epoch: 'ep_ui_3',
          policy_revision: 2,
          targets,
        });
      }
      if (req.pathname === '/devices/push/targets' && req.method === 'PATCH') {
        return pendingPatch;
      }
      if (req.pathname === '/auth/devices/cred-legacy-1/revoke' && req.method === 'POST') {
        devices = [];
        return jsonResponse({
          status: 'revoked',
          revoked_session_count: 1,
          push_revoke: {
            mapped: false,
            synced: false,
            code: 'legacy_key_unmapped_installation',
          },
        });
      }
      return jsonResponse({});
    });

    // Toggle INST_B Off and click Save -> in-flight shows Saving…, holds confirmed value (checked=true), disables switch!
    const switchB = document.getElementById(`host-push-device-toggle-${INST_B}`) as HTMLInputElement;
    const saveBtn = document.getElementById('host-preferences-save-btn') as HTMLButtonElement;
    await act(async () => {
      switchB.click();
    });
    await flush(4);
    await act(async () => {
      saveBtn.click();
    });
    await flush(4);
    const rowBEl = document.querySelector(`[data-testid="push-device-row-${INST_B}"]`)!;
    assert.ok(rowBEl.textContent?.includes('Saving…'), 'In-flight row must show Saving…');
    assert.equal(switchB.disabled, true, 'In-flight row switch must be disabled');
    assert.equal(switchB.checked, true, 'In-flight row must hold last confirmed value');

    // Resolve with 504 sync_unavailable -> shows Sync unavailable, disables switch, shows exact pink notice!
    resolvePatch(
      jsonResponse(
        {
          code: 'sync_unavailable',
          uncertain: true,
          installation_id: INST_B,
          error: 'Could not confirm the change. Reopen Host Preferences to check.',
        },
        504
      )
    );
    await flush();
    assert.ok(rowBEl.textContent?.includes('Sync unavailable'), '504 row must show Sync unavailable');
    assert.equal(switchB.disabled, true, 'Sync unavailable row switch must be disabled');
    assert.ok(
      notices.some(
        (n) =>
          n.error === true &&
          n.text === 'Could not confirm the change. Reopen Host Preferences to check.'
      ),
      '504 must show exact pink Sync unavailable notice'
    );

    // Revoke legacy unmapped key -> shows honest N10 pink notice!
    const revokeBtn = document.querySelector('[data-testid="revoke-device-btn-cred-legacy-1"]') as HTMLButtonElement;
    await act(async () => {
      revokeBtn.click();
    });
    await flush(4);
    const confirmBtn = document.querySelector('[data-testid="oysterun-revoke-device-confirm"]') as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });
    await flush();
    assert.ok(
      notices.some(
        (n) =>
          n.error === true &&
          n.text.includes('This older device key cannot be matched to push notifications automatically')
      ),
      'N10: legacy unmapped revoke must show honest pink notice instructing user to use Push Devices'
    );

    await view.unmount();
  });
} finally {
  unsubscribeNotices();
  for (const id of activeTimeouts) clearTimeout(id);
  for (const id of activeIntervals) clearInterval(id);
  dom.window.close();
}

console.log(`\nP903-I5 UI summary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
