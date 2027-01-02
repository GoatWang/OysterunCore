#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

interface JsdomWindowLike {
  document: Document;
  location: Location;
  history: History;
  localStorage: Storage;
  sessionStorage: Storage;
  HTMLElement: typeof HTMLElement;
  CustomEvent: typeof CustomEvent;
  PopStateEvent: typeof PopStateEvent;
  fetch: typeof fetch;
  close(): void;
}

interface JsdomModule {
  JSDOM: new (
    html: string,
    options?: { url?: string; pretendToBeVisual?: boolean }
  ) => { window: JsdomWindowLike };
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as JsdomModule;

/**
 * Real-device Capacitor nativePromise bridge regression tests for P903-I4 isolated push
 * (iOS OysterunAppAttest + Android OysterunAndroidPush) and audited native bridges.
 *
 * Simulates the real Capacitor WebView runtime on a connected Host origin:
 * - window.Capacitor.Plugins does NOT contain OysterunAppAttest, OysterunAndroidPush,
 *   OysterunDeviceKey, or OysterunDashboardAuth (only isPluginAvailable + nativePromise).
 * - Enforces strict native OysterunBridgeGatePolicy inside nativePromise:
 *   * Rejects denied legacy methods (loadIdentity, saveIdentity, clearIdentity, pairHostPush,
 *     attest, requestIntegrityToken) on Host origins.
 *   * Requires options.hostId === boundHostId on getPushStatus, registerPushToken,
 *     issueHostScopedPushProof, syncTrustedHostPushMetadata, hasHostKey, signPayload.
 *   * Requires options.origin === window.location.origin on OysterunDashboardAuth.
 */

const HOST_ORIGIN = 'https://h-bridge-test.tunnel.oysterun.com';
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: `${HOST_ORIGIN}/app/settings`,
  pretendToBeVisual: true,
});

const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
globals.location = dom.window.location;
globals.history = dom.window.history;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.CustomEvent = dom.window.CustomEvent;
globals.PopStateEvent = dom.window.PopStateEvent;
Object.assign(dom.window, {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
});

let activePlatform: 'ios' | 'android' = 'ios';
let activeBoundHostId = 'host-ios-bridge-001';
let activeCloudStage: 'prod' | 'beta' | 'dev' = 'prod';
let activeInstallationId = 'inst-ios-bridge-001';
let activeBundleId = 'com.example.oysteruncore.beta';
let activePushStatus: Record<string, unknown> = {
  status: 'missing',
  installation_id: activeInstallationId,
};
let nextRegistrationToken = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';

type RecordedNativeCall = {
  plugin: string;
  method: string;
  options: Record<string, unknown>;
};

const recordedNativeCalls: RecordedNativeCall[] = [];
const deniedLegacyCalls: RecordedNativeCall[] = [];
const pendingLogoutsStore: Array<{ id: string; origin: string; token: string }> = [];

const DENIED_HOST_METHODS = new Set([
  'loadIdentity',
  'saveIdentity',
  'clearIdentity',
  'pairHostPush',
  'attest',
  'requestIntegrityToken',
]);

const HOST_SCOPED_PUSH_METHODS = new Set([
  'getPushStatus',
  'registerPushToken',
  'issueHostScopedPushProof',
  'syncTrustedHostPushMetadata',
]);

const pushListeners = new Map<string, Array<(payload: unknown) => void>>();

const pushNotificationsPluginMock = {
  checkPermissions: async () => ({ receive: 'granted' as const }),
  requestPermissions: async () => ({ receive: 'granted' as const }),
  addListener: async (eventName: string, cb: (payload: unknown) => void) => {
    const list = pushListeners.get(eventName) ?? [];
    list.push(cb);
    pushListeners.set(eventName, list);
    return {
      remove: async () => {
        const current = pushListeners.get(eventName) ?? [];
        pushListeners.set(
          eventName,
          current.filter((fn) => fn !== cb)
        );
      },
    };
  },
  register: async () => {
    const listeners = pushListeners.get('registration') ?? [];
    setTimeout(() => {
      for (const listener of listeners) {
        listener({ value: nextRegistrationToken });
      }
    }, 5);
  },
};

const mockIsPluginAvailable = (name: string): boolean => {
  if (name === 'OysterunAppBuild' || name === 'OysterunDeviceKey' || name === 'OysterunDashboardAuth') {
    return true;
  }
  if (activePlatform === 'ios') {
    return name === 'OysterunAppAttest';
  }
  return name === 'OysterunAndroidPush';
};

const capacitorMock: {
  isNativePlatform: () => boolean;
  getPlatform: () => string;
  isPluginAvailable: (name: string) => boolean;
  nativePromise: (
    pluginName: string,
    methodName: string,
    options: Record<string, unknown>
  ) => Promise<unknown>;
  Plugins: Record<string, unknown>;
} = {
  isNativePlatform: () => true,
  getPlatform: () => activePlatform,
  isPluginAvailable: mockIsPluginAvailable,
  nativePromise: async (pluginName, methodName, options) => {
    const call: RecordedNativeCall = {
      plugin: pluginName,
      method: methodName,
      options: { ...(options || {}) },
    };
    recordedNativeCalls.push(call);

    if (pluginName === 'App' && methodName === 'getInfo') {
      return { id: activeBundleId, name: 'Oysterun', build: '33', version: '1.7.16' };
    }

    if (pluginName === 'PushNotifications') {
      if (methodName === 'checkPermissions') return pushNotificationsPluginMock.checkPermissions();
      if (methodName === 'requestPermissions') return pushNotificationsPluginMock.requestPermissions();
      if (methodName === 'register') return pushNotificationsPluginMock.register();
      return {};
    }

    if (pluginName === 'OysterunAppBuild' && (methodName === 'getInfo' || methodName === 'getBuildInfo')) {
      return {
        bundleId: activeBundleId,
        teamId: 'TEAM123456',
        apsEnvironment: 'production',
        apnsEnvironment: 'production',
      };
    }

    if (pluginName === 'OysterunDashboardAuth') {
      const origin = String(options?.origin || '');
      if (origin !== HOST_ORIGIN) {
        throw new Error(`OysterunBridgeGatePolicy denied OysterunDashboardAuth.${methodName} for origin=${origin}`);
      }
      if (methodName === 'enqueuePendingLogout') {
        pendingLogoutsStore.push({
          id: `logout-${pendingLogoutsStore.length + 1}`,
          origin,
          token: String(options?.token || ''),
        });
        return { ok: true };
      }
      if (methodName === 'listPendingLogouts') {
        return { entries: [...pendingLogoutsStore] };
      }
      if (methodName === 'removePendingLogout') {
        const id = String(options?.id || '');
        const idx = pendingLogoutsStore.findIndex((e) => e.id === id);
        if (idx >= 0) pendingLogoutsStore.splice(idx, 1);
        return { ok: true };
      }
      return { ok: true, token: null };
    }

    if (pluginName === 'OysterunAppAttest' || pluginName === 'OysterunAndroidPush') {
      // Strict OysterunBridgeGatePolicy enforcement on Host origin!
      if (DENIED_HOST_METHODS.has(methodName)) {
        deniedLegacyCalls.push(call);
        throw new Error(`OysterunBridgeGatePolicy denied ${pluginName}.${methodName} on Host origin`);
      }
      if (HOST_SCOPED_PUSH_METHODS.has(methodName)) {
        const optionHostId = String(options?.hostId || '').trim();
        if (!optionHostId || optionHostId !== activeBoundHostId) {
          throw new Error(
            `OysterunBridgeGatePolicy rejected ${pluginName}.${methodName}: hostId=${optionHostId} != ${activeBoundHostId}`
          );
        }
      }
      if (methodName === 'getCapabilities' && pluginName === 'OysterunAndroidPush') {
        return {
          supported: true,
          operational: true,
          platform: 'android',
          transport: 'fcm',
          firebaseConfigured: true,
          playIntegritySupported: true,
          applicationId: activeBundleId,
        };
      }
      if (methodName === 'setActiveHostContext') {
        return { updated: true };
      }
      if (methodName === 'syncTrustedHostPushMetadata') {
        return { ok: true };
      }
      if (methodName === 'ensureInstallation') {
        return {
          installation_id: activeInstallationId,
          cloud_stage: String(options?.cloudStage || activeCloudStage),
          registered: true,
        };
      }
      if (methodName === 'getPushStatus') {
        return { ...activePushStatus };
      }
      if (methodName === 'registerPushToken') {
        const token = String(options?.token || '');
        const topic = String(options?.topic || activeBundleId);
        const environment = String(
          options?.environment || (pluginName === 'OysterunAndroidPush' ? 'fcm' : 'production')
        );
        activePushStatus = {
          status: 'registered',
          installation_id: activeInstallationId,
          token_hash_prefix: token.slice(0, 12),
          topic,
          environment,
        };
        return {
          status: 'registered',
          installation_id: activeInstallationId,
          token_hash_prefix: token.slice(0, 12),
          topic,
          environment,
        };
      }
      if (methodName === 'issueHostScopedPushProof') {
        return {
          host_id: activeBoundHostId,
          cloud_stage: String(options?.cloudStage || activeCloudStage),
          installation_id: activeInstallationId,
          proof_token: 'proof-token-001',
          short_code: 'ABCD1234',
          expires_at: '2030-01-01T00:00:00Z',
        };
      }
    }

    throw new Error(`Unexpected nativePromise call: ${pluginName}.${methodName}`);
  },
  // CRITICAL: Custom native plugins (OysterunAppAttest, OysterunAndroidPush, OysterunDeviceKey,
  // OysterunDashboardAuth) are intentionally ABSENT from window.Capacitor.Plugins!
  // Only the npm-registered @capacitor/push-notifications plugin is present.
  Plugins: {
    PushNotifications: pushNotificationsPluginMock,
  },
};

(dom.window as unknown as Record<string, unknown>).Capacitor = capacitorMock;
globals.Capacitor = capacitorMock;
(dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
globals.CapacitorCustomPlatform = { name: 'ios' };
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) OysterunIOS',
  },
});

const mockFetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  if (url.includes('/devices/push/status')) {
    return new Response(
      JSON.stringify({
        config: {
          enabled: true,
          cloud_delivery: true,
          cloud_api_url: 'https://api.oysterun.com',
          cloud_api_stage: activeCloudStage,
          host_id: activeBoundHostId,
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;

dom.window.fetch = mockFetch;
globals.fetch = mockFetch;

function resetCalls() {
  recordedNativeCalls.length = 0;
  deniedLegacyCalls.length = 0;
}

async function main(): Promise<void> {
  try {
    // Import @capacitor/core FIRST, then configure the real-device Capacitor bridge directly on it
    // BEFORE importing @capacitor/push-notifications / @capacitor/app / OysterunHostClient /
    // OysterunNotificationRuntime.
    // CRITICAL: Custom native plugins (OysterunAppAttest, OysterunAndroidPush, OysterunDeviceKey,
    // OysterunDashboardAuth) remain ABSENT from Capacitor.Plugins (ONLY PluginHeaders/isPluginAvailable + nativePromise)!
    const { Capacitor } = await import('@capacitor/core');
    const capGlobal = Capacitor as unknown as Record<string, unknown> & {
      Plugins: Record<string, unknown>;
    };
    capGlobal.isNativePlatform = () => true;
    capGlobal.getPlatform = () => activePlatform;
    capGlobal.isPluginAvailable = mockIsPluginAvailable;
    capGlobal.nativePromise = capacitorMock.nativePromise;
    capGlobal.nativeCallback = (
      pluginName: string,
      methodName: string,
      options: Record<string, unknown>,
      callback: (payload: unknown) => void
    ) => {
      if (pluginName === 'PushNotifications' && methodName === 'addListener') {
        const eventName = String(options?.eventName || '');
        void pushNotificationsPluginMock.addListener(eventName, callback);
        return `cb-${eventName}-${Date.now()}`;
      }
      return '';
    };
    capGlobal.PluginHeaders = [
      {
        name: 'App',
        methods: [{ name: 'getInfo', rtype: 'promise' }],
      },
      {
        name: 'PushNotifications',
        methods: [
          { name: 'checkPermissions', rtype: 'promise' },
          { name: 'requestPermissions', rtype: 'promise' },
          { name: 'register', rtype: 'promise' },
          { name: 'addListener', rtype: 'callback' },
          { name: 'removeListener', rtype: 'callback' },
        ],
      },
    ];
    capGlobal.Plugins = {};
    (dom.window as unknown as Record<string, unknown>).Capacitor = capGlobal;
    globals.Capacitor = capGlobal;
    capacitorMock.Plugins = capGlobal.Plugins;

    const {
      issueOysterunHostScopedPushProof,
      readOysterunPushRegistrationStatus,
      refreshOysterunAndroidPushCapabilities,
      registerOysterunPushToken,
      resetOysterunAndroidPushCapabilitiesForTesting,
      resolveOysterunCurrentInstallationId,
      setActiveOysterunHostIdentity,
      setOysterunHostSignedIn,
    } = await import('../src/oysterun/OysterunHostClient');

    const {
      isOysterunNativePushRegistered,
      reconcileOysterunNativePushRegistration,
    } = await import('../src/oysterun/OysterunNotificationRuntime');

    const {
      clearOysterunCapacitorDashboardToken,
      enqueueOysterunCapacitorPendingLogout,
      flushOysterunCapacitorPendingLogoutsForOrigin,
      isOysterunCapacitorDashboardAuthRuntime,
      saveOysterunCapacitorDashboardToken,
    } = await import('../src/oysterun/OysterunCapacitorDashboardAuth');

    // Case 1: P903-I4 iOS real-device nativePromise-only bridge: full isolated push & reconciliation with ZERO denied legacy calls
    {
  activePlatform = 'ios';
  activeBoundHostId = 'host-ios-bridge-001';
  activeCloudStage = 'prod';
  activeInstallationId = 'inst-ios-bridge-001';
  activeBundleId = 'com.example.oysteruncore.beta';
  activePushStatus = { status: 'missing', installation_id: activeInstallationId };
  nextRegistrationToken = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
  delete capacitorMock.Plugins.OysterunAppAttest;
  delete capacitorMock.Plugins.OysterunAndroidPush;
  (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
  globals.CapacitorCustomPlatform = { name: 'ios' };
  dom.window.localStorage.clear();
  setOysterunHostSignedIn(true);
  resetCalls();

  // 1. syncTrustedHostPushMetadata reaches nativePromise even without Capacitor.Plugins.OysterunAppAttest.
  setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-ios-001');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    recordedNativeCalls.some(
      (c) =>
        c.plugin === 'OysterunAppAttest' &&
        c.method === 'syncTrustedHostPushMetadata' &&
        c.options.hostId === activeBoundHostId &&
        c.options.cloudStage === 'prod' &&
        c.options.registrationEpoch === 'epoch-ios-001'
    ),
    'syncTrustedHostPushMetadata must route via nativePromise on iOS'
  );

  // 2. readOysterunPushRegistrationStatus routes via nativePromise.getPushStatus (ZERO loadIdentity!).
  const statusBefore = await readOysterunPushRegistrationStatus();
  assert.equal(statusBefore.status, 'missing');
  assert.equal(deniedLegacyCalls.length, 0, 'Must NEVER invoke denied legacy methods on Host origin');

  // 3. issueOysterunHostScopedPushProof & resolveOysterunCurrentInstallationId work via nativePromise.
  const proof = await issueOysterunHostScopedPushProof('push_register');
  assert.ok(proof);
  assert.equal(proof.host_id, activeBoundHostId);
  assert.equal(proof.installation_id, activeInstallationId);

  const instId = await resolveOysterunCurrentInstallationId();
  assert.equal(instId, activeInstallationId);

  // 4. Full reconcileOysterunNativePushRegistration (granted -> PushNotifications.register -> nativePromise registerPushToken -> registered=true).
  await reconcileOysterunNativePushRegistration();
  assert.equal(
    isOysterunNativePushRegistered(),
    true,
    'iOS native push must reach registered=true via nativePromise bridge'
  );
  const regCall = recordedNativeCalls.find(
    (c) => c.plugin === 'OysterunAppAttest' && c.method === 'registerPushToken'
  );
  assert.ok(regCall, 'registerPushToken must be called via nativePromise on iOS');
  assert.equal(regCall.options.hostId, activeBoundHostId);
  assert.equal(regCall.options.cloudStage, 'prod');
  assert.equal(regCall.options.transport, 'apns');
  assert.equal(regCall.options.token, nextRegistrationToken);
  assert.equal(regCall.options.permissionState, 'authorized');
  assert.equal(deniedLegacyCalls.length, 0, 'ZERO denied legacy calls allowed during iOS reconciliation');

  // 5. Partial Plugins.OysterunAppAttest (incomplete object missing isolated & legacy methods)
  //    still falls through to nativePromise for isolated push methods!
  capacitorMock.Plugins.OysterunAppAttest = {
    syncTrustedHostPushMetadata: async () => ({ ok: true }),
  };
  const partialStatus = await readOysterunPushRegistrationStatus();
  assert.equal(partialStatus.status, 'registered');
  const directReg = await registerOysterunPushToken({
    transport: 'apns',
    apns_token: nextRegistrationToken,
    permission_state: 'authorized',
  });
  assert.equal((directReg as { status?: string })?.status, 'registered');
  assert.equal(deniedLegacyCalls.length, 0);
  delete capacitorMock.Plugins.OysterunAppAttest;
    console.log('1/3 PASS: P903-I4 iOS real-device nativePromise-only bridge');
    }

    // Case 2: P903-I4 Android real-device nativePromise-only bridge: full isolated push & reconciliation with ZERO denied legacy calls
    {
  activePlatform = 'android';
  activeBoundHostId = 'host-android-bridge-002';
  activeCloudStage = 'beta';
  activeInstallationId = 'inst-android-bridge-002';
  activeBundleId = 'com.example.oysteruncore.beta';
  activePushStatus = { status: 'missing', installation_id: activeInstallationId };
  nextRegistrationToken = 'fcm-token-android-real-bridge-002';
  delete capacitorMock.Plugins.OysterunAppAttest;
  delete capacitorMock.Plugins.OysterunAndroidPush;
  (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'android' };
  globals.CapacitorCustomPlatform = { name: 'android' };
  dom.window.localStorage.clear();
  resetOysterunAndroidPushCapabilitiesForTesting();
  setOysterunHostSignedIn(true);
  resetCalls();

  // 1. Operational Android capabilities confirmed via nativePromise.
  const caps = await refreshOysterunAndroidPushCapabilities();
  assert.equal(caps?.supported, true);
  assert.equal(caps?.operational, true);

  // 2. syncTrustedHostPushMetadata routes via nativePromise on Android.
  setActiveOysterunHostIdentity(activeBoundHostId, 'beta', 'epoch-android-002');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    recordedNativeCalls.some(
      (c) =>
        c.plugin === 'OysterunAndroidPush' &&
        c.method === 'syncTrustedHostPushMetadata' &&
        c.options.hostId === activeBoundHostId &&
        c.options.cloudStage === 'beta' &&
        c.options.registrationEpoch === 'epoch-android-002'
    ),
    'syncTrustedHostPushMetadata must route via nativePromise on Android'
  );

  // 3. readOysterunPushRegistrationStatus, issueHostScopedPushProof, resolveCurrentInstallationId.
  const statusBefore = await readOysterunPushRegistrationStatus();
  assert.equal(statusBefore.status, 'missing');

  const proof = await issueOysterunHostScopedPushProof('push_register');
  assert.ok(proof);
  assert.equal(proof.host_id, activeBoundHostId);
  assert.equal(proof.installation_id, activeInstallationId);

  const instId = await resolveOysterunCurrentInstallationId();
  assert.equal(instId, activeInstallationId);

  // 4. Full reconcileOysterunNativePushRegistration on Android -> nativePromise registerPushToken -> registered=true.
  await reconcileOysterunNativePushRegistration();
  assert.equal(
    isOysterunNativePushRegistered(),
    true,
    'Android native FCM push must reach registered=true via nativePromise bridge'
  );
  const regCall = recordedNativeCalls.find(
    (c) => c.plugin === 'OysterunAndroidPush' && c.method === 'registerPushToken'
  );
  assert.ok(regCall, 'registerPushToken must be called via nativePromise on Android');
  assert.equal(regCall.options.hostId, activeBoundHostId);
  assert.equal(regCall.options.cloudStage, 'beta');
  assert.equal(regCall.options.transport, 'fcm');
  assert.equal(regCall.options.token, nextRegistrationToken);
  assert.equal(regCall.options.environment, 'fcm');
  assert.equal(regCall.options.permissionState, 'authorized');
  assert.equal(deniedLegacyCalls.length, 0, 'ZERO denied legacy calls allowed during Android reconciliation');
    console.log('2/3 PASS: P903-I4 Android real-device nativePromise-only bridge');
    }

    // Case 3: Audited bridge: OysterunDashboardAuth works via nativePromise when absent from Capacitor.Plugins
    {
  delete capacitorMock.Plugins.OysterunDashboardAuth;
  pendingLogoutsStore.length = 0;
  resetCalls();

  assert.equal(isOysterunCapacitorDashboardAuthRuntime(), true);
  saveOysterunCapacitorDashboardToken('tok-dashboard-1');
  clearOysterunCapacitorDashboardToken();
  const queued = await enqueueOysterunCapacitorPendingLogout('tok-logout-1');
  assert.equal(queued, true);

  const flushedTokens: string[] = [];
  await flushOysterunCapacitorPendingLogoutsForOrigin(async (tok) => {
    flushedTokens.push(tok);
    return true;
  });
  assert.deepEqual(flushedTokens, ['tok-logout-1']);
  assert.equal(pendingLogoutsStore.length, 0);
  assert.ok(
    recordedNativeCalls.some(
      (c) => c.plugin === 'OysterunDashboardAuth' && c.method === 'save' && c.options.origin === HOST_ORIGIN
    )
  );
  assert.ok(
      recordedNativeCalls.some(
        (c) => c.plugin === 'OysterunDashboardAuth' && c.method === 'enqueuePendingLogout'
      )
    );
    console.log('3/3 PASS: Audited OysterunDashboardAuth nativePromise-only bridge');
    }
  } finally {
    dom.window.close();
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
