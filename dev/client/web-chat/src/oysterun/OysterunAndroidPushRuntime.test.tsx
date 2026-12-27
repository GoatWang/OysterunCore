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
if (!dom.window.fetch) {
  dom.window.fetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
}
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

    unbind();
    resetOysterunAndroidPushCapabilitiesForTesting();
    console.log('OysterunAndroidPushRuntime.test: PASS (Findings 3 & 4 verified)');
  } finally {
    dom.window.close();
  }
});
