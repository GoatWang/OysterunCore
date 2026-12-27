import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

// P871-B fix-r2 Findings 3 & 4 runtime + React hook verification:
// - Unconfigured Android FCM (firebaseConfigured=false / playIntegritySupported=false)
//   MUST keep isOysterunAndroidNativePushCapable() === false and NOT suppress Web delivery.
// - Confirmed operational FCM capability MUST propagate reactively to mounted consumers.
// - SPA pushState/replaceState/popstate route changes MUST sync currentUrl to native bridge,
//   and sign-out / Host transition MUST clear obsolete hostId cleanly.

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'https://host-a.example/app/sessions/sess-a/chat',
});

const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.history = dom.window.history;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.PopStateEvent = dom.window.PopStateEvent;
let activeFetchDelegate: typeof fetch = (async () =>
  new Response('{}', { status: 200 })) as unknown as typeof fetch;
const delegatingFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  activeFetchDelegate(input, init)) as unknown as typeof fetch;
dom.window.fetch = delegatingFetch;
globals.fetch = delegatingFetch;
class NoopWebSocket {
  readyState = 3;
  close() {}
  send() {}
  addEventListener() {}
  removeEventListener() {}
}
(dom.window as unknown as Record<string, unknown>).WebSocket = NoopWebSocket;
globals.WebSocket = NoopWebSocket;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: 'Mozilla/5.0 (Linux; Android 15) OysterunAndroid' },
});

type ContextCall = { hostId?: string; clearHost?: boolean; currentUrl?: string };
const contextCalls: ContextCall[] = [];

let nextCapabilities = {
  supported: true,
  operational: false,
  platform: 'android' as const,
  transport: 'fcm' as const,
  firebaseConfigured: false,
  playIntegritySupported: false,
  applicationId: 'com.example.oysteruncore.dev',
};

const capacitorMock = {
  isNativePlatform: () => true,
  getPlatform: () => 'android',
  isPluginAvailable: (name: string) => name === 'OysterunAndroidPush',
  Plugins: {
    OysterunAndroidPush: {
      getCapabilities: async () => ({ ...nextCapabilities }),
      setActiveHostContext: async (opts: ContextCall) => {
        contextCalls.push({ ...opts });
        return { updated: true };
      },
      loadIdentity: async () => ({ identity: null }),
      saveIdentity: async () => ({ saved: true }),
      requestIntegrityToken: async () => ({
        integrity_token: 'tok',
        request_hash: '0'.repeat(64),
        package_name: 'com.example.oysteruncore.dev',
      }),
    },
  },
};
(dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'android' };
globals.CapacitorCustomPlatform = { name: 'android' };
(dom.window as unknown as Record<string, unknown>).Capacitor = capacitorMock;
globals.Capacitor = capacitorMock;

const {
  bindOysterunAndroidForegroundRouteSync,
  isOysterunAndroidNativePushCapable,
  readOysterunPushRegistrationStatus,
  refreshOysterunAndroidPushCapabilities,
  resetOysterunAndroidPushCapabilitiesForTesting,
  setOysterunHostSignedIn,
  syncOysterunAndroidActiveHostContext,
} = await import('./OysterunHostClient');
const { useOysterunNativePushRuntime } = await import('./useOysterunNativePushRuntime');

async function flushMicrotasks(n = 8) {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

test('P871-B fix-r2 Findings 3 & 4: operational FCM capability gate & SPA foreground route sync', async () => {
  try {
    // 1. Finding 4: Plugin presence alone MUST NOT suppress Web delivery before confirmation,
  //    and unconfigured firebaseConfigured=false MUST keep native gate FALSE!
  resetOysterunAndroidPushCapabilitiesForTesting();
  assert.equal(
    isOysterunAndroidNativePushCapable(),
    false,
    'Plugin presence alone must NOT return capable=true before operational confirmation'
  );

  const observedStates: boolean[] = [];
  function ProbeConsumer() {
    const nativeRuntime = useOysterunNativePushRuntime();
    observedStates.push(nativeRuntime);
    return React.createElement('div', { 'data-native': String(nativeRuntime) });
  }

  const container = document.getElementById('root')!;
  const root = createRoot(container);
  act(() => {
    root.render(React.createElement(ProbeConsumer));
  });
  await flushMicrotasks();

  assert.equal(
    isOysterunAndroidNativePushCapable(),
    false,
    'firebaseConfigured=false + playIntegritySupported=false MUST stay non-operational'
  );
  assert.equal(
    container.querySelector('[data-native]')?.getAttribute('data-native'),
    'false',
    'Mounted consumer MUST keep Web delivery enabled when Firebase is unconfigured'
  );

  // When operational FCM capability IS confirmed, mounted consumer updates reactively false -> true!
  nextCapabilities = {
    supported: true,
    operational: true,
    platform: 'android',
    transport: 'fcm',
    firebaseConfigured: true,
    playIntegritySupported: true,
    applicationId: 'com.example.oysteruncore.dev',
  };
  await act(async () => {
    await refreshOysterunAndroidPushCapabilities();
  });
  await flushMicrotasks();

  assert.equal(isOysterunAndroidNativePushCapable(), true);
  assert.equal(
    container.querySelector('[data-native]')?.getAttribute('data-native'),
    'true',
    'Mounted consumer MUST reactively update once operational FCM capability is confirmed'
  );
  assert.ok(observedStates.includes(false) && observedStates.includes(true));

  act(() => {
    root.unmount();
  });

  // 2. Finding 3: SPA navigation (pushState, replaceState, popstate) syncs URL continuously
  //    and sign-out immediately clears obsolete active Host context!
  contextCalls.length = 0;
  setOysterunHostSignedIn(true);
  await syncOysterunAndroidActiveHostContext('host-alpha', 'https://host-a.example/app/sessions/sess-a/chat');
  const unbind = bindOysterunAndroidForegroundRouteSync();
  await flushMicrotasks();

  // Navigate SPA Session A -> Session B via pushState
  dom.window.history.pushState({}, '', '/app/sessions/sess-b/chat');
  await flushMicrotasks();
  const afterPush = contextCalls[contextCalls.length - 1];
  assert.equal(afterPush?.hostId, 'host-alpha');
  assert.equal(afterPush?.currentUrl, 'https://host-a.example/app/sessions/sess-b/chat');

  // Navigate via replaceState to Mail
  dom.window.history.replaceState({}, '', '/app/mail/m-1');
  await flushMicrotasks();
  const afterReplace = contextCalls[contextCalls.length - 1];
  assert.equal(afterReplace?.hostId, 'host-alpha');
  assert.equal(afterReplace?.currentUrl, 'https://host-a.example/app/mail/m-1');

  // Simulate history traversal (popstate) back to Session A
  dom.window.history.replaceState({}, '', '/app/sessions/sess-a/chat');
  contextCalls.length = 0;
  dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate'));
  await flushMicrotasks();
  assert.equal(contextCalls.length >= 1, true, 'popstate must sync foreground URL');
  assert.equal(contextCalls[contextCalls.length - 1]?.currentUrl, 'https://host-a.example/app/sessions/sess-a/chat');

  // Sign out -> MUST immediately clear obsolete Host context!
  contextCalls.length = 0;
  setOysterunHostSignedIn(false);
  await flushMicrotasks();
  const afterSignOut = contextCalls[contextCalls.length - 1];
  assert.equal(afterSignOut?.hostId, '', 'Sign-out must clear obsolete verifiedHostId');
  assert.equal(afterSignOut?.clearHost, true, 'Sign-out must pass clearHost=true');

  // 3. P871-B fix-r3 Finding 3: Delayed /devices/push/status responses from Host A MUST
  //    check captured auth epoch and NEVER restore stale Host A after sign-out OR after
  //    sign-out + fresh sign-in to Host B (including on subsequent navigation to Mail).
  const prevFetchDelegate = activeFetchDelegate;
  try {
    const makeDeferredPushStatus = (hostId: string) => {
      let resolveFetch!: (resp: Response) => void;
      const promise = new Promise<Response>((res) => {
        resolveFetch = res;
      });
      const responsePayload = () =>
        new Response(
          JSON.stringify({
            config: {
              enabled: true,
              cloud_delivery: true,
              host_id: hostId,
              cloud_api_url: 'http://127.0.0.1:1',
              cloud_api_stage: 'test',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      return {
        promise,
        release: () => resolveFetch(responsePayload()),
      };
    };

    // Case 3a: Delayed Host A /devices/push/status reply resolving AFTER sign-out.
    dom.window.history.replaceState({}, '', '/app/sessions/sess-a/chat');
    setOysterunHostSignedIn(true);
    await syncOysterunAndroidActiveHostContext('host-a', 'https://host-a.example/app/sessions/sess-a/chat');
    await flushMicrotasks();

    const deferredA1 = makeDeferredPushStatus('host-a');
    let downstreamCloudCalls = 0;
    activeFetchDelegate = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/devices/push/status')) {
        return deferredA1.promise;
      }
      downstreamCloudCalls += 1;
      throw new Error(`Unexpected downstream network call after stale auth epoch: ${url}`);
    }) as unknown as typeof fetch;

    contextCalls.length = 0;
    const pendingStatusA1 = readOysterunPushRegistrationStatus();
    await flushMicrotasks();

    // Sign out while Host A's /devices/push/status request is still in flight.
    setOysterunHostSignedIn(false);
    await flushMicrotasks();
    assert.equal(contextCalls.length, 1);
    assert.equal(contextCalls[0]?.clearHost, true);
    assert.equal(contextCalls[0]?.hostId, '');

    // Release delayed Host A reply -> MUST be discarded with zero stale host-a bridge writes!
    deferredA1.release();
    await assert.rejects(
      pendingStatusA1,
      (err: unknown) => (err as { code?: string })?.code === 'oysterun_push_auth_epoch_changed',
      'Delayed Host A reply after sign-out must reject with stale auth-epoch error'
    );
    await flushMicrotasks();
    assert.equal(downstreamCloudCalls, 0, 'Stale response must NOT continue to Cloud identity/status calls');
    assert.equal(
      contextCalls.some((call) => call.hostId === 'host-a'),
      false,
      'Delayed Host A reply after sign-out must NEVER write host-a to native bridge'
    );

    // Subsequent navigation to Mail while signed out must NEVER send stale host-a!
    dom.window.history.pushState({}, '', '/app/mail/m-after-signout');
    await flushMicrotasks();
    assert.equal(
      contextCalls.some((call) => call.hostId === 'host-a'),
      false,
      'Navigating to Mail after sign-out must NEVER send stale host-a'
    );
    assert.equal(
      contextCalls[contextCalls.length - 1]?.currentUrl,
      'https://host-a.example/app/mail/m-after-signout'
    );
    assert.equal(contextCalls[contextCalls.length - 1]?.hostId, undefined);

    // Case 3b: Delayed Host A /devices/push/status reply resolving AFTER sign-out + fresh sign-in to Host B.
    dom.window.history.replaceState({}, '', '/app/sessions/sess-a/chat');
    setOysterunHostSignedIn(true);
    await syncOysterunAndroidActiveHostContext('host-a', 'https://host-a.example/app/sessions/sess-a/chat');
    await flushMicrotasks();

    const deferredA2 = makeDeferredPushStatus('host-a');
    downstreamCloudCalls = 0;
    activeFetchDelegate = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/devices/push/status')) {
        return deferredA2.promise;
      }
      downstreamCloudCalls += 1;
      throw new Error(`Unexpected downstream network call after host switch: ${url}`);
    }) as unknown as typeof fetch;

    contextCalls.length = 0;
    const pendingStatusA2 = readOysterunPushRegistrationStatus();
    await flushMicrotasks();

    // Sign out from Host A, then freshly sign in to Host B while Host A's reply is still pending!
    setOysterunHostSignedIn(false);
    await flushMicrotasks();
    setOysterunHostSignedIn(true);
    await syncOysterunAndroidActiveHostContext('host-b', 'https://host-a.example/app/sessions/sess-b/chat');
    await flushMicrotasks();
    assert.equal(contextCalls[contextCalls.length - 1]?.hostId, 'host-b');

    // Release delayed Host A reply -> MUST be discarded; Host B MUST stay intact!
    deferredA2.release();
    await assert.rejects(
      pendingStatusA2,
      (err: unknown) => (err as { code?: string })?.code === 'oysterun_push_auth_epoch_changed',
      'Delayed Host A reply after fresh sign-in to Host B must reject with stale auth-epoch error'
    );
    await flushMicrotasks();
    assert.equal(downstreamCloudCalls, 0, 'Stale Host A reply must NOT continue into Cloud push flow');
    assert.equal(
      contextCalls.some((call) => call.hostId === 'host-a'),
      false,
      'Delayed Host A reply after fresh sign-in to Host B must NEVER overwrite bridge with host-a'
    );

    // Subsequent navigation to Mail MUST send Host B (NOT stale Host A)!
    dom.window.history.pushState({}, '', '/app/mail/m-on-host-b');
    await flushMicrotasks();
    const afterMailOnB = contextCalls[contextCalls.length - 1];
    assert.equal(afterMailOnB?.hostId, 'host-b', 'Mail navigation after Host B sign-in must retain host-b');
    assert.equal(afterMailOnB?.currentUrl, 'https://host-a.example/app/mail/m-on-host-b');
  } finally {
    activeFetchDelegate = prevFetchDelegate;
  }

    unbind();
    resetOysterunAndroidPushCapabilitiesForTesting();
    console.log('OysterunAndroidPushRuntime.test: PASS (Findings 3 & 4 verified)');
  } finally {
    dom.window.close();
  }
});
