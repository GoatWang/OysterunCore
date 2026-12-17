import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// P814 unit tests for HostAccountSection:
// 1. Capacitor Native App: bind-start passes client_kind='app' & return_url='oysterun://account-bind',
//    opens in-app Browser.open (not window.location.assign); appUrlOpen for oysterun://account-bind?status=bound
//    closes Browser, calls bind-complete, updates card to Signed in with Apple, shows beige P449 notice, unlocks button.
// 2. Deep link error: closes Browser, unlocks button (never stuck), shows pink P449 error notice.
// 3. Safety net: browserFinished / appStateChange / visibilitychange while binding===true immediately unlocks
//    'Starting sign-in...' and proactively syncs bind-complete with Host.
// 4. Desktop web browser: keeps window.location.assign flow unchanged (no client_kind/return_url, no Browser.open).

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'https://demo-host.tunnel.oysterun.com/app/settings',
  pretendToBeVisual: true,
});
Object.assign(dom.window, { setTimeout, clearTimeout });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.WebSocket = undefined;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;
globals.IS_REACT_ACT_ENVIRONMENT = true;

const requests: Array<{ path: string; method: string; body: Record<string, unknown> | null }> = [];
let bindCompleteAccount: Record<string, unknown> = {
  bound: true,
  bound_provider: 'apple',
  bound_email_display: 'owner@privaterelay.appleid.com',
  claimed_at: '2026-12-14T14:00:00Z',
  bound_user_id: 'u-1',
  cloud_registered: true,
};

const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(urlStr, 'https://demo-host.tunnel.oysterun.com');
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  let body: Record<string, unknown> | null = null;
  if (typeof init?.body === 'string' && init.body) {
    body = JSON.parse(init.body);
  } else if (init?.body instanceof Uint8Array || ArrayBuffer.isView(init?.body)) {
    const text = new TextDecoder().decode(init.body as ArrayBufferView);
    if (text) body = JSON.parse(text);
  } else if (input instanceof Request && method !== 'GET' && method !== 'HEAD') {
    body = await input.clone().json().catch(() => null);
  }
  requests.push({ path: `${parsed.pathname}${parsed.search}`, method, body });

  let payload: Record<string, unknown> = {};
  if (parsed.pathname === '/dev/preferences/account/bind-start') {
    payload = { login_url: 'https://api.oysterun.com/account/login?intent=bind&bind_code=p814' };
  } else if (parsed.pathname === '/dev/preferences/account/bind-complete') {
    payload = { status: bindCompleteAccount.bound ? 'bound' : 'unbound', account: bindCompleteAccount };
  } else if (parsed.pathname === '/dev/preferences/account') {
    payload = { account: { bound: false, cloud_registered: true } };
  }
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof fetch;
dom.window.fetch = globalThis.fetch;

const React = (await import('react')).default;
const { act } = await import('react-dom/test-utils');
const { createRoot } = await import('react-dom/client');
const { subscribeOysterunShellNotice } = await import('../src/oysterun/OysterunShellNotice');
const {
  APP_ACCOUNT_BIND_RETURN_URL,
  HostAccountSection,
  parseOysterunAccountBindDeepLink,
} = await import('../src/oysterun/surfaces/settings/HostAccountSection');
import type { HostAccountBindRuntime } from '../src/oysterun/surfaces/settings/HostAccountSection';

const notices: Array<{ message: unknown; error: boolean }> = [];
const unsubNotices = subscribeOysterunShellNotice((n) => {
  notices.push({ message: n.message, error: n.error });
});

function createMockRuntime(nativeApp: boolean) {
  const openedInApp: string[] = [];
  const navigatedBrowser: string[] = [];
  let closeCalls = 0;
  let urlOpenCb: ((event: { url: string }) => void) | null = null;
  let appStateCb: ((state: { isActive: boolean }) => void) | null = null;
  let browserFinishedCb: (() => void) | null = null;

  const runtime: HostAccountBindRuntime = {
    isNativeApp: () => nativeApp,
    openInAppBrowser: async (url) => {
      openedInApp.push(url);
    },
    closeInAppBrowser: async () => {
      closeCalls += 1;
    },
    navigateBrowser: (url) => {
      navigatedBrowser.push(url);
    },
    addAppUrlOpenListener: (cb) => {
      if (!nativeApp) return null;
      urlOpenCb = cb;
      return Promise.resolve({ remove: () => { urlOpenCb = null; } });
    },
    addAppStateChangeListener: (cb) => {
      if (!nativeApp) return null;
      appStateCb = cb;
      return Promise.resolve({ remove: () => { appStateCb = null; } });
    },
    addBrowserFinishedListener: (cb) => {
      if (!nativeApp) return null;
      browserFinishedCb = cb;
      return Promise.resolve({ remove: () => { browserFinishedCb = null; } });
    },
  };

  return {
    runtime,
    openedInApp,
    navigatedBrowser,
    get closeCalls() { return closeCalls; },
    emitAppUrlOpen: (url: string) => urlOpenCb?.({ url }),
    emitAppStateActive: (isActive: boolean) => appStateCb?.({ isActive }),
    emitBrowserFinished: () => browserFinishedCb?.(),
  };
}

let cases = 0;
const failures: string[] = [];
async function check(name: string, fn: () => Promise<void> | void) {
  cases += 1;
  requests.length = 0;
  notices.length = 0;
  try {
    await fn();
    console.log(`ok ${cases} - ${name}`);
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    console.error(`not ok ${cases} - ${name}\n`, err);
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 15));

await check('P814: parseOysterunAccountBindDeepLink matches only oysterun://account-bind', () => {
  const bound = parseOysterunAccountBindDeepLink('oysterun://account-bind?status=bound&provider=apple');
  assert.equal(bound?.status, 'bound');
  const err = parseOysterunAccountBindDeepLink('oysterun://account-bind?status=error&error=bind_failed&message=Oops');
  assert.equal(err?.status, 'error');
  assert.equal(err?.errorCode, 'bind_failed');
  assert.equal(err?.message, 'Oops');
  assert.equal(parseOysterunAccountBindDeepLink('oysterun://auth/callback?code=123'), null);
  assert.equal(parseOysterunAccountBindDeepLink('https://example.com/account-bind'), null);
});

await check('P814 #1: Capacitor App opens in-app Browser, handles oysterun://account-bind?status=bound, closes Browser, updates card', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const mock = createMockRuntime(true);
  bindCompleteAccount = {
    bound: true,
    bound_provider: 'apple',
    bound_email_display: 'owner@privaterelay.appleid.com',
    claimed_at: '2026-12-14T14:00:00Z',
    bound_user_id: 'u-1',
    cloud_registered: true,
  };
  const changed: unknown[] = [];

  await act(async () => {
    root.render(
      React.createElement(HostAccountSection, {
        account: { bound: false, cloud_registered: true },
        onAccountChanged: (next) => changed.push(next),
        bindRuntime: mock.runtime,
      })
    );
    await flush();
  });

  const btn = () => container.querySelector<HTMLButtonElement>('#host-account-bind-btn');
  assert.equal(btn()?.textContent, 'Bind this Host');

  await act(async () => {
    btn()!.click();
    await flush();
  });

  const startReq = requests.find((r) => r.path === '/dev/preferences/account/bind-start');
  assert.ok(startReq, 'POST /dev/preferences/account/bind-start called');
  assert.equal(startReq.body?.client_kind, 'app');
  assert.equal(startReq.body?.return_url, APP_ACCOUNT_BIND_RETURN_URL);
  assert.equal(mock.openedInApp.length, 1, 'opened in-app Browser.open');
  assert.equal(mock.navigatedBrowser.length, 0, 'did NOT call window.location.assign');
  assert.equal(btn()?.textContent, 'Starting sign-in...');
  assert.equal(btn()?.disabled, true);

  // Cloud redirects to oysterun://account-bind?status=bound
  await act(async () => {
    mock.emitAppUrlOpen('oysterun://account-bind?status=bound&provider=apple');
    await flush();
  });

  assert.equal(mock.closeCalls, 1, 'Browser.close() called immediately on deep link');
  assert.ok(requests.some((r) => r.path === '/dev/preferences/account/bind-complete'));
  assert.equal(container.querySelector('#host-account-status-pill'), null, 'P820 hides duplicate status pill when bound');
  assert.equal(container.querySelector('#host-account-provider')?.textContent, 'Signed in with Apple');
  assert.equal((changed.at(-1) as { bound?: boolean; bound_provider?: string } | undefined)?.bound, true);
  assert.equal((changed.at(-1) as { bound_provider?: string } | undefined)?.bound_provider, 'apple');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].error, false);
  assert.match(String(notices[0].message), /Host bound: Signed in with Apple/);

  await act(async () => { root.unmount(); });
});

await check('P814 #1/#2: deep link error closes Browser, unlocks button, shows pink P449 error notice', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const mock = createMockRuntime(true);

  await act(async () => {
    root.render(
      React.createElement(HostAccountSection, {
        account: { bound: false, cloud_registered: true },
        bindRuntime: mock.runtime,
      })
    );
    await flush();
  });

  await act(async () => {
    container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.click();
    await flush();
  });
  assert.equal(container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.disabled, true);

  await act(async () => {
    mock.emitAppUrlOpen(
      'oysterun://account-bind?status=error&error_code=max_hosts_per_account_reached&bound_hosts_count=5&max_hosts_per_account=5'
    );
    await flush();
  });

  assert.equal(mock.closeCalls, 1);
  const btn = container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!;
  assert.equal(btn.disabled, false, 'button unlocked after error deep link');
  assert.equal(btn.textContent, 'Bind this Host');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].error, true);
  assert.match(String(notices[0].message), /5 of 5 Hosts/);

  await act(async () => { root.unmount(); });
});

await check('P814 #2: browserFinished and appStateChange auto-unlock Starting sign-in... and sync Host', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const mock = createMockRuntime(true);
  bindCompleteAccount = { bound: false, cloud_registered: true };

  await act(async () => {
    root.render(
      React.createElement(HostAccountSection, {
        account: { bound: false, cloud_registered: true },
        bindRuntime: mock.runtime,
      })
    );
    await flush();
  });

  // Scenario A: user manually closes in-app browser -> browserFinished
  await act(async () => {
    container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.click();
    await flush();
  });
  assert.equal(container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.textContent, 'Starting sign-in...');

  await act(async () => {
    mock.emitBrowserFinished();
    await flush();
  });
  assert.equal(container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.disabled, false);
  assert.equal(container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.textContent, 'Bind this Host');
  assert.ok(requests.some((r) => r.path === '/dev/preferences/account/bind-complete'));

  // Scenario B: user backgrounds App and returns -> appStateChange({ isActive: true })
  requests.length = 0;
  await act(async () => {
    container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.click();
    await flush();
  });
  assert.equal(container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.disabled, true);

  await act(async () => {
    mock.emitAppStateActive(true);
    await flush();
  });
  assert.equal(container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.disabled, false);
  assert.ok(requests.some((r) => r.path === '/dev/preferences/account/bind-complete'));

  await act(async () => { root.unmount(); });
});

await check('P814 #3: Desktop web browser keeps window.location.assign flow unchanged + visibilitychange safety net', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const mock = createMockRuntime(false);
  bindCompleteAccount = { bound: false, cloud_registered: true };

  await act(async () => {
    root.render(
      React.createElement(HostAccountSection, {
        account: { bound: false, cloud_registered: true },
        bindRuntime: mock.runtime,
      })
    );
    await flush();
  });

  await act(async () => {
    container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.click();
    await flush();
  });

  const startReq = requests.find((r) => r.path === '/dev/preferences/account/bind-start');
  assert.ok(startReq);
  assert.equal(startReq.body?.client_kind, undefined);
  assert.equal(startReq.body?.return_url, undefined);
  assert.equal(mock.openedInApp.length, 0);
  assert.equal(mock.navigatedBrowser.length, 1);

  // If browser tab becomes visible again without unloading, visibilitychange unlocks the button.
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await act(async () => {
    document.dispatchEvent(new dom.window.Event('visibilitychange'));
    await flush();
  });
  assert.equal(container.querySelector<HTMLButtonElement>('#host-account-bind-btn')!.disabled, false);

  await act(async () => { root.unmount(); });
});

unsubNotices();
globalThis.fetch = origFetch;
dom.window.close();
console.log(`# cases ${cases}`);
console.log(`# fail ${failures.length}`);
if (failures.length > 0) process.exit(1);
console.log('PASS P814 App Bind Host in-app OAuth & no-stuck');
process.exit(0);
