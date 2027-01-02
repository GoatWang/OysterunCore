#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  setTimeout: typeof setTimeout;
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

let activePermissionState: 'granted' | 'denied' | 'prompt' = 'granted';
let activePermissionRequests = 0;
let activeRegisterImpl: null | (() => Promise<void>) = null;
let activeRegisterResponseOverride: null | ((options: Record<string, unknown>) => unknown) = null;
let activeAppBuildAvailable = true;
let activeAppBuildEnv: string | null = 'production';
let activeTestPushResponse: Record<string, unknown> = {
  status: 'sent',
  results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
};

function sha256Prefix8(token: string, transport: 'apns' | 'fcm'): string {
  const normalized = transport === 'fcm' ? token.trim() : token.trim().toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 8);
}

const pushNotificationsPluginMock = {
  checkPermissions: async () => ({ receive: activePermissionState }),
  requestPermissions: async () => {
    activePermissionRequests += 1;
    activePermissionState = 'granted';
    return { receive: 'granted' as const };
  },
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
    if (activeRegisterImpl) {
      await activeRegisterImpl();
      return;
    }
    const listeners = pushListeners.get('registration') ?? [];
    setTimeout(() => {
      for (const listener of listeners) {
        listener({ value: nextRegistrationToken });
      }
    }, 5);
  },
};

const mockIsPluginAvailable = (name: string): boolean => {
  if (name === 'OysterunAppBuild') {
    return activeAppBuildAvailable;
  }
  if (name === 'OysterunDeviceKey' || name === 'OysterunDashboardAuth') {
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
        apsEnvironment: activeAppBuildEnv,
        apnsEnvironment: activeAppBuildEnv,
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
        if (activeRegisterResponseOverride) {
          return activeRegisterResponseOverride(options || {});
        }
        const permissionState = String(options?.permissionState || 'authorized');
        if (permissionState === 'denied') {
          activePushStatus = {
            status: 'missing',
            installation_id: activeInstallationId,
          };
          return {
            status: 'removed',
            token_hash_prefix: null,
          };
        }
        const token = String(options?.token || '');
        const transport: 'apns' | 'fcm' = pluginName === 'OysterunAndroidPush' ? 'fcm' : 'apns';
        const topic = String(options?.topic || activeBundleId);
        const environment = String(
          options?.environment || (transport === 'fcm' ? 'fcm' : 'production')
        );
        const prefix8 = sha256Prefix8(token, transport);
        activePushStatus = {
          status: 'registered',
          installation_id: activeInstallationId,
          token_hash_prefix: prefix8,
          topic,
          environment,
        };
        return {
          status: 'registered',
          installation_id: activeInstallationId,
          token_hash_prefix: prefix8,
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
  if (url.includes('/devices/push/test')) {
    return new Response(JSON.stringify(activeTestPushResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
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
      inspectOysterunNativePushBridgeDiagnostics,
      issueOysterunHostScopedPushProof,
      readOysterunPushRegistrationStatus,
      refreshOysterunAndroidPushCapabilities,
      registerOysterunPushToken,
      resetOysterunAndroidPushCapabilitiesForTesting,
      resolveOysterunCurrentInstallationId,
      resolveOysterunIOSPushRegistrationIdentity,
      setActiveOysterunHostIdentity,
      setOysterunHostSignedIn,
    } = await import('../src/oysterun/OysterunHostClient');

    const {
      getLastOysterunNativePushReconciliationResult,
      isOysterunNativePushRegistered,
      reconcileOysterunNativePushRegistration,
      reconcileOysterunNativePushWithResult,
      sendOysterunNativePushTestNotification,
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

    // Case 4: Wave 1 (P17 + Neon Note #1) — Partial & prototype-inherited plugins merge per-method with nativePromise on BOTH iOS & Android
    {
      activePlatform = 'ios';
      activeBoundHostId = 'host-ios-partial-004';
      activeCloudStage = 'prod';
      activeInstallationId = 'inst-ios-partial-004';
      activeBundleId = 'com.example.oysteruncore.beta';
      activeAppBuildAvailable = true;
      activeAppBuildEnv = 'production';
      activePermissionState = 'granted';
      activePushStatus = { status: 'missing', installation_id: activeInstallationId };
      nextRegistrationToken = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
      globals.CapacitorCustomPlatform = { name: 'ios' };
      dom.window.localStorage.clear();
      dom.window.sessionStorage.clear();
      setOysterunHostSignedIn(true);
      setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-ios-004');
      resetCalls();

      // Prototype-inherited iOS plugin providing ONLY getPushStatus (bound to `this`).
      let protoSelfOk = false;
      const proto = {
        async getPushStatus(this: { marker?: string }) {
          protoSelfOk = this.marker === 'ios-proto-instance';
          return { ...activePushStatus };
        },
      };
      const partialIos = Object.create(proto) as Record<string, unknown>;
      partialIos.marker = 'ios-proto-instance';
      capacitorMock.Plugins.OysterunAppAttest = partialIos;

      const iosDiag = inspectOysterunNativePushBridgeDiagnostics();
      assert.equal(iosDiag.methods.getPushStatus, 'plugin');
      assert.equal(iosDiag.methods.registerPushToken, 'nativePromise');
      assert.equal(iosDiag.isolatedPushReady, true);

      const iosRes = await reconcileOysterunNativePushWithResult();
      assert.equal(protoSelfOk, true, 'Prototype method must keep its `this` binding');
      assert.equal(iosRes.outcome, 'registered');
      assert.equal(iosRes.postConfirmed, true);
      assert.equal(deniedLegacyCalls.length, 0);
      assert.ok(
        recordedNativeCalls.some(
          (c) => c.plugin === 'OysterunAppAttest' && c.method === 'registerPushToken'
        ),
        'Missing registerPushToken must route via nativePromise even when getPushStatus exists on Plugins'
      );
      delete capacitorMock.Plugins.OysterunAppAttest;

      // Partial Android plugin with ONLY getCapabilities + getPushStatus (Neon Note #1).
      activePlatform = 'android';
      activeBoundHostId = 'host-android-partial-004';
      activeCloudStage = 'prod';
      activeInstallationId = 'inst-android-partial-004';
      activePushStatus = { status: 'missing', installation_id: activeInstallationId };
      nextRegistrationToken = 'FCM-Partial-Token-Case-Sensitive-004';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'android' };
      globals.CapacitorCustomPlatform = { name: 'android' };
      dom.window.localStorage.clear();
      dom.window.sessionStorage.clear();
      resetOysterunAndroidPushCapabilitiesForTesting();
      setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-android-004');
      resetCalls();

      let androidStatusFromPlugin = 0;
      capacitorMock.Plugins.OysterunAndroidPush = {
        getCapabilities: async () => ({
          supported: true,
          operational: true,
          platform: 'android',
          transport: 'fcm',
          firebaseConfigured: true,
          playIntegritySupported: true,
          applicationId: activeBundleId,
        }),
        getPushStatus: async () => {
          androidStatusFromPlugin += 1;
          return { ...activePushStatus };
        },
      };
      await refreshOysterunAndroidPushCapabilities();
      const androidDiag = inspectOysterunNativePushBridgeDiagnostics();
      assert.equal(androidDiag.methods.getCapabilities, 'plugin');
      assert.equal(androidDiag.methods.getPushStatus, 'plugin');
      assert.equal(androidDiag.methods.registerPushToken, 'nativePromise');
      assert.equal(androidDiag.isolatedPushReady, true);

      const androidRes = await reconcileOysterunNativePushWithResult();
      assert.equal(androidRes.outcome, 'registered');
      assert.ok(androidStatusFromPlugin >= 2, 'Initial status + post-register confirm both use bound plugin method');
      assert.ok(
        recordedNativeCalls.some(
          (c) => c.plugin === 'OysterunAndroidPush' && c.method === 'registerPushToken'
        ),
        'Android missing registerPushToken must route via nativePromise'
      );
      assert.equal(deniedLegacyCalls.length, 0);
      delete capacitorMock.Plugins.OysterunAndroidPush;

      // Incomplete isolated plugin with NO nativePromise fails closed (NEVER falls back to loadIdentity).
      activePlatform = 'ios';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
      globals.CapacitorCustomPlatform = { name: 'ios' };
      const savedNativePromise = capGlobal.nativePromise;
      capGlobal.nativePromise = undefined;
      capacitorMock.Plugins.OysterunAppAttest = {
        getPushStatus: async () => ({ status: 'missing' }),
      };
      await assert.rejects(
        () => readOysterunPushRegistrationStatus(),
        /Native isolated push bridge \(OysterunAppAttest\) is incomplete/
      );
      assert.equal(deniedLegacyCalls.length, 0);
      capGlobal.nativePromise = savedNativePromise;
      delete capacitorMock.Plugins.OysterunAppAttest;
      console.log('4/6 PASS: Wave 1 partial & prototype bridge merge (iOS + Android) + incomplete fail-closed');
    }

    // Case 5: Wave 1 (Neon Note #2) — OysterunAppBuild via Plugins AND nativePromise + Beta fail-closed when missing
    {
      activePlatform = 'ios';
      activeBundleId = 'com.example.oysteruncore.beta';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
      globals.CapacitorCustomPlatform = { name: 'ios' };
      delete capacitorMock.Plugins.OysterunAppAttest;
      delete capacitorMock.Plugins.OysterunAppBuild;

      // Via Plugins.OysterunAppBuild.getBuildInfo directly
      activeAppBuildAvailable = false;
      capacitorMock.Plugins.OysterunAppBuild = {
        getBuildInfo: async () => ({ apsEnvironment: 'production', teamId: 'AB12CD34EF' }),
      };
      const viaPlugin = await resolveOysterunIOSPushRegistrationIdentity();
      assert.deepEqual(viaPlugin, { topic: 'com.example.oysteruncore.beta', environment: 'production' });
      delete capacitorMock.Plugins.OysterunAppBuild;

      // Missing OysterunAppBuild completely on P903 isolated .beta shell -> fail closed (no blind guess!)
      activeAppBuildAvailable = false;
      await assert.rejects(
        () => resolveOysterunIOSPushRegistrationIdentity(),
        /OysterunAppBuild\.getBuildInfo.*unavailable for this Beta iOS build/
      );
      activeAppBuildAvailable = true;
      activeAppBuildEnv = 'production';
      console.log('5/6 PASS: Wave 1 OysterunAppBuild Plugins + nativePromise + Beta fail-closed');
    }

    // Case 6: Wave 1 (P5–P11, P22–P24) — Exhaustive reconciliation outcomes, invalid cooldown, storage failure & test push
    {
      activePlatform = 'ios';
      activeBoundHostId = 'host-ios-matrix-006';
      activeCloudStage = 'prod';
      activeInstallationId = 'inst-ios-matrix-x006';
      activeBundleId = 'com.example.oysteruncore.beta';
      activeAppBuildAvailable = true;
      activeAppBuildEnv = 'production';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
      globals.CapacitorCustomPlatform = { name: 'ios' };
      setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-ios-006');

      // 6a. host_not_paired WITHOUT installation_id (Keychain missing) -> blocked, 0 permission/register calls.
      activePermissionRequests = 0;
      activePushStatus = { status: 'missing', reason: 'host_not_paired' };
      const rNoId = await reconcileOysterunNativePushWithResult();
      assert.equal(rNoId.outcome, 'blocked');
      assert.equal(rNoId.reason, 'host_not_paired');
      assert.equal(rNoId.permissionState, 'not_checked');
      assert.equal(rNoId.installationIdPresent, false);
      assert.equal(rNoId.stoppedAt, 'eligibility_check');
      assert.equal(activePermissionRequests, 0);

      // 6b. host_not_paired WITH installation_id (403 mapped by Swift) -> blocked, installationIdPresent=true + short code.
      activePushStatus = { status: 'missing', reason: 'host_not_paired', installation_id: activeInstallationId };
      const rWithId = await reconcileOysterunNativePushWithResult();
      assert.equal(rWithId.outcome, 'blocked');
      assert.equal(rWithId.reason, 'host_not_paired');
      assert.equal(rWithId.installationIdPresent, true);
      assert.equal(rWithId.installationIdShortCode, 'X006'.slice(-4));

      // 6c. permission prompt passive -> blocked(permission_prompt), 0 requestPermissions, 0 register.
      activePermissionState = 'prompt';
      activePushStatus = { status: 'missing', installation_id: activeInstallationId };
      const rPrompt = await reconcileOysterunNativePushWithResult({ requestPermission: false });
      assert.equal(rPrompt.outcome, 'blocked');
      assert.equal(rPrompt.reason, 'permission_prompt');
      assert.equal(rPrompt.permissionState, 'prompt');
      assert.equal(activePermissionRequests, 0);

      // 6d. permission denied -> reports denied (removed), STILL blocked(permission_denied) and unregistered!
      activePermissionState = 'denied';
      const rDenied = await reconcileOysterunNativePushWithResult();
      assert.equal(rDenied.outcome, 'blocked');
      assert.equal(rDenied.reason, 'permission_denied');
      assert.equal(rDenied.permissionState, 'denied');
      assert.equal(isOysterunNativePushRegistered(), false);

      // 6e. Invalid token cooldown: 299999ms blocked, 300000ms retries cleanly.
      activePermissionState = 'granted';
      const invalidPrefix = sha256Prefix8('invalid-apns-token-006', 'apns');
      activePushStatus = {
        status: 'invalid',
        reason: 'BadDeviceToken',
        installation_id: activeInstallationId,
        token_hash_prefix: invalidPrefix,
        topic: activeBundleId,
        environment: 'production',
      };
      const origNow = Date.now;
      let fakeNow = 1_700_000_000_000;
      Date.now = () => fakeNow;
      try {
        dom.window.localStorage.setItem(
          'oysterun-ios-apns-invalid-retry-v1',
          JSON.stringify({
            key: `apns:${invalidPrefix}:${activeBundleId}:production`,
            attemptedAt: fakeNow - 299_999,
          })
        );
        const rThrottled = await reconcileOysterunNativePushWithResult();
        assert.equal(rThrottled.outcome, 'blocked');
        assert.equal(rThrottled.reason, 'invalid_token_throttled');
        assert.equal(rThrottled.cooldownRemainingMs, 1);

        fakeNow += 1; // elapsed === 300000ms -> allowed to retry!
        nextRegistrationToken = 'fresh-apns-after-cooldown-006';
        const rRecovered = await reconcileOysterunNativePushWithResult();
        assert.equal(rRecovered.outcome, 'registered');
        assert.equal(rRecovered.postConfirmed, true);
      } finally {
        Date.now = origNow;
      }

      // 6f. Empty 2xx `{}` from registerPushToken is REJECTED (never marks registered!).
      activePushStatus = { status: 'missing', installation_id: activeInstallationId };
      activeRegisterResponseOverride = () => ({});
      dom.window.localStorage.clear();
      dom.window.sessionStorage.clear();
      const origSetTimeout = dom.window.setTimeout;
      // Speed up reconciliation retry delays (3000ms) while keeping 10s waiter timeout > 5ms registration callback.
      dom.window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) =>
        origSetTimeout(fn, ms === 3000 ? 5 : ms === 10000 ? 40 : ms)) as unknown as typeof setTimeout;
      try {
        const rEmpty = await reconcileOysterunNativePushWithResult();
        assert.equal(rEmpty.outcome, 'failed');
        assert.equal(isOysterunNativePushRegistered(), false);
        assert.match(rEmpty.lastError, /did not confirm APNs token registration/);

        // 6g. PushNotifications.register() rejection clears waiter cleanly with zero orphaned rejection.
        activeRegisterResponseOverride = null;
        activeRegisterImpl = async () => {
          throw new Error('APNs register call rejected');
        };
        const rRegReject = await reconcileOysterunNativePushWithResult();
        assert.equal(rRegReject.outcome, 'failed');
        assert.equal(rRegReject.registerEvent, 'register_rejected');
        assert.match(rRegReject.lastError, /APNs register call rejected/);
      } finally {
        activeRegisterResponseOverride = null;
        activeRegisterImpl = null;
        dom.window.setTimeout = origSetTimeout;
      }

      // 6h. localStorage throwing does NOT falsely mark verified run as unregistered.
      activePushStatus = { status: 'missing', installation_id: activeInstallationId };
      const origSetItem = dom.window.localStorage.setItem.bind(dom.window.localStorage);
      dom.window.localStorage.setItem = () => {
        throw new Error('QuotaExceededError');
      };
      try {
        nextRegistrationToken = 'storage-throw-verified-token-006';
        const rStorageThrow = await reconcileOysterunNativePushWithResult();
        assert.equal(rStorageThrow.outcome, 'registered');
        assert.equal(isOysterunNativePushRegistered(), true);
        assert.equal(getLastOysterunNativePushReconciliationResult()?.outcome, 'registered');
      } finally {
        dom.window.localStorage.setItem = origSetItem;
      }

      // 6i. sendOysterunNativePushTestNotification distinguishes granted vs denied vs null count.
      activePermissionState = 'granted';
      activeTestPushResponse = {
        status: 'sent',
        results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 0 }],
      };
      await assert.rejects(
        () => sendOysterunNativePushTestNotification(),
        /No eligible push token was selected for this iPhone\..*push registration hasn't completed/
      );
      activeTestPushResponse = {
        status: 'sent',
        results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: null }],
      };
      await assert.rejects(
        () => sendOysterunNativePushTestNotification(),
        /Could not confirm whether a push token was selected for this iPhone\./
      );
      activePermissionState = 'denied';
      activeTestPushResponse = {
        status: 'sent',
        results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 0 }],
      };
      await assert.rejects(
        () => sendOysterunNativePushTestNotification(),
        /Allow notifications for Oysterun in iOS Settings, then tap Re-check\./
      );
      console.log('6/6 PASS: Wave 1 reconciliation outcomes, cooldown, storage throw, and test-push honesty');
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
