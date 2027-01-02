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
let activeGetPushStatusOverride: null | (() => Promise<Record<string, unknown>>) = null;
let activeTestPushCalls = 0;
let activeRegisterResponseOverride: null | ((options: Record<string, unknown>) => unknown) = null;
let activeAppBuildAvailable = true;
let activeAppBuildEnv: string | null = 'production';
let activeAppBuildRawOverride: { active: boolean; value: unknown } = { active: false, value: null };
let activeAppInfoOverride: null | (() => Promise<Record<string, unknown>>) = null;
let activeAndroidCapsOverride: null | (() => Promise<Record<string, unknown>>) = null;
let activePushConfigOverride: null | (() => Record<string, unknown>) = null;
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
      if (activeAppInfoOverride) {
        return activeAppInfoOverride();
      }
      return { id: activeBundleId, name: 'Oysterun', build: '33', version: '1.7.16' };
    }

    if (pluginName === 'PushNotifications') {
      if (methodName === 'checkPermissions') return pushNotificationsPluginMock.checkPermissions();
      if (methodName === 'requestPermissions') return pushNotificationsPluginMock.requestPermissions();
      if (methodName === 'register') return pushNotificationsPluginMock.register();
      return {};
    }

    if (pluginName === 'OysterunAppBuild' && (methodName === 'getInfo' || methodName === 'getBuildInfo')) {
      if (activeAppBuildRawOverride.active) {
        return activeAppBuildRawOverride.value;
      }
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
        if (activeAndroidCapsOverride) {
          return activeAndroidCapsOverride();
        }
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
        if (activeGetPushStatusOverride) {
          return activeGetPushStatusOverride();
        }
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
    const cfg = activePushConfigOverride
      ? activePushConfigOverride()
      : {
          enabled: true,
          cloud_delivery: true,
          cloud_api_url: 'https://api.oysterun.com',
          cloud_api_stage: activeCloudStage,
          host_id: activeBoundHostId,
        };
    return new Response(
      JSON.stringify({
        config: cfg,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (url.includes('/devices/push/test')) {
    activeTestPushCalls += 1;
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
      getActiveOysterunHostId,
      getActiveOysterunVerifiedCloudStage,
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
      getOysterunPushReconciliationSnapshot,
      isOysterunNativePushRegistered,
      reconcileOysterunNativePushRegistration,
      reconcileOysterunNativePushWithResult,
      requestOysterunNativePushRegistrationFromUser,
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

      // 6b. host_not_paired WITH installation_id (403 mapped by Swift) -> blocked, installationIdPresent=true, shortCode=null (B1: never slice installationId!).
      activePushStatus = { status: 'missing', reason: 'host_not_paired', installation_id: activeInstallationId };
      const rWithId = await reconcileOysterunNativePushWithResult();
      assert.equal(rWithId.outcome, 'blocked');
      assert.equal(rWithId.reason, 'host_not_paired');
      assert.equal(rWithId.installationIdPresent, true);
      assert.equal(rWithId.installationIdShortCode, null);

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
        assert.equal(rRegReject.reason, 'register_rejected');
        assert.match(rRegReject.lastError, /Native APNs registration could not start/);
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
      console.log('6/8 PASS: Wave 1 reconciliation outcomes, cooldown, storage throw, and test-push honesty');
    }

    // Case 7: Wave 1 fix-r2 (B1 redaction, B2 no stale JS cache on isolated App, B6 AppBuild returning null)
    {
      activePlatform = 'ios';
      activeBoundHostId = 'host-ios-b126-007';
      activeCloudStage = 'prod';
      activeInstallationId = 'inst-ios-b126-007';
      activeBundleId = 'com.example.oysteruncore.beta';
      activeAppBuildAvailable = true;
      activeAppBuildEnv = 'production';
      activeAppBuildRawOverride = { active: false, value: null };
      activePermissionState = 'granted';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
      globals.CapacitorCustomPlatform = { name: 'ios' };
      setOysterunHostSignedIn(true);
      setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-ios-007');
      resetCalls();

      // B1: Raw exception with Bearer, raw token, full hash, credential & URL MUST NEVER leak into result/snapshot!
      const origSetTimeout7 = dom.window.setTimeout;
      dom.window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) =>
        origSetTimeout7(fn, ms === 3000 ? 2 : ms === 10000 ? 30 : ms)) as unknown as typeof setTimeout;
      try {
        activeGetPushStatusOverride = async () => {
          throw new Error(
            'Bearer secret-bearer-999 token=deadbeef0123456789 credential=inst-cred-secret https://h-leak.tunnel.oysterun.com'
          );
        };
        const rLeak = await reconcileOysterunNativePushWithResult();
        assert.equal(rLeak.outcome, 'failed');
        const snapLeak = getOysterunPushReconciliationSnapshot();
        const combined = JSON.stringify({ rLeak, snapLeak });
        for (const forbidden of [
          'secret-bearer-999',
          'deadbeef0123456789',
          'inst-cred-secret',
          'h-leak.tunnel.oysterun.com',
        ]) {
          assert.equal(combined.includes(forbidden), false, `B1 leak detected: ${forbidden}`);
        }
      } finally {
        activeGetPushStatusOverride = null;
        dom.window.setTimeout = origSetTimeout7;
      }

      // B2: Native getPushStatus returns missing/host_not_paired with NO installation_id;
      // stale localStorage JS installation identity MUST NOT be reused on isolated App!
      dom.window.localStorage.setItem(
        'oysterun-cloud-installation-identity-v1:prod:https://api.oysterun.com',
        JSON.stringify({
          installation_id: 'stale-web-js-inst-999',
          installation_credential: 'stale-web-js-cred-999',
        })
      );
      activePushStatus = { status: 'missing', reason: 'host_not_paired' };
      activeTestPushCalls = 0;
      resetCalls();
      const resolvedB2 = await resolveOysterunCurrentInstallationId({ allowEnsure: false });
      assert.equal(resolvedB2, null, 'B2: isolated native App must NOT fall back to stale JS localStorage identity');
      await assert.rejects(
        () => sendOysterunNativePushTestNotification(),
        /Push eligibility could not be verified for this Host\./
      );
      activePushStatus = { status: 'missing' };
      await assert.rejects(
        () => sendOysterunNativePushTestNotification(),
        /Could not verify this iPhone's push installation for this Host/
      );
      assert.equal(activeTestPushCalls, 0, 'B2: must NOT POST /devices/push/test with stale JS ID');
      assert.equal(
        recordedNativeCalls.filter((c) => c.method === 'ensureInstallation').length,
        0,
        'B2: must NOT invoke ensureInstallation during self-test lookup'
      );
      dom.window.localStorage.removeItem(
        'oysterun-cloud-installation-identity-v1:prod:https://api.oysterun.com'
      );

      // B6: Non-P903 shell where OysterunAppBuild IS present and returns null MUST fail closed (NOT guess sandbox!).
      capacitorMock.Plugins.OysterunAppAttest = {
        attest: async () => ({ app_attest_key_id: 'k', attestation_object: 'a' }),
        loadIdentity: async () => ({ identity: null }),
        saveIdentity: async () => ({ saved: true }),
      };
      activeAppBuildAvailable = true;
      activeAppBuildRawOverride = { active: true, value: null };
      await assert.rejects(
        () => resolveOysterunIOSPushRegistrationIdentity(),
        /Unexpected native APNs environment: null/
      );
      activeAppBuildRawOverride = { active: false, value: null };
      delete capacitorMock.Plugins.OysterunAppAttest;
      console.log('7/8 PASS: Wave 1 fix-r2 B1 redaction, B2 no stale JS ID, B6 AppBuild null fail-closed');
    }

    // Case 8: Wave 1 fix-r2 (B3 complete proof, B4 cross-login Enable cancellation & scoped flag, B5 register/event co-settlement, B8 abnormal counts)
    {
      activePlatform = 'ios';
      activeBoundHostId = 'host-ios-b3458-008';
      activeCloudStage = 'prod';
      activeInstallationId = 'inst-ios-b3458-008';
      activeBundleId = 'com.example.oysteruncore.beta';
      activeAppBuildAvailable = true;
      activeAppBuildEnv = 'production';
      activePermissionState = 'granted';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
      globals.CapacitorCustomPlatform = { name: 'ios' };
      setOysterunHostSignedIn(true);
      setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-ios-008');

      const origSetTimeout8 = dom.window.setTimeout;
      dom.window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) =>
        origSetTimeout8(fn, ms === 3000 ? 3 : ms === 10000 ? 35 : ms)) as unknown as typeof setTimeout;
      const unhandledErrors: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandledErrors.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        // B3: Missing token_hash_prefix on POST OR missing prefix/topic/environment/installation_id on readback MUST fail!
        nextRegistrationToken = 'b3-token-00112233445566778899aabbccddeeff';
        const validPrefix = sha256Prefix8(nextRegistrationToken, 'apns');
        // B3a: POST omits token_hash_prefix
        activePushStatus = { status: 'missing', installation_id: activeInstallationId };
        activeRegisterResponseOverride = () => {
          activePushStatus = {
            status: 'registered',
            installation_id: activeInstallationId,
            token_hash_prefix: validPrefix,
            topic: activeBundleId,
            environment: 'production',
          };
          return { status: 'registered' };
        };
        const rB3Post = await reconcileOysterunNativePushWithResult();
        assert.equal(rB3Post.outcome, 'failed', 'B3: POST missing token_hash_prefix must fail');
        assert.equal(isOysterunNativePushRegistered(), false);

        // B3b: Readback omits topic / environment / installation_id / token_hash_prefix
        for (const incompleteStatus of [
          { status: 'registered', installation_id: activeInstallationId, topic: activeBundleId, environment: 'production' },
          { status: 'registered', installation_id: activeInstallationId, token_hash_prefix: validPrefix, environment: 'production' },
          { status: 'registered', installation_id: activeInstallationId, token_hash_prefix: validPrefix, topic: activeBundleId },
          { status: 'registered', token_hash_prefix: validPrefix, topic: activeBundleId, environment: 'production' },
        ]) {
          activePushStatus = { status: 'missing', installation_id: activeInstallationId };
          activeRegisterResponseOverride = () => {
            activePushStatus = { ...incompleteStatus };
            return { status: 'registered', token_hash_prefix: validPrefix };
          };
          const rInc = await reconcileOysterunNativePushWithResult();
          assert.equal(rInc.outcome, 'failed', `B3: incomplete readback must fail: ${JSON.stringify(incompleteStatus)}`);
          assert.equal(isOysterunNativePushRegistered(), false);
        }
        activeRegisterResponseOverride = null;

        // B4: Enable started on login #1 suspended before getPushStatus; logout -> login #2 (passive stops at prompt);
        // releasing login #1 MUST NOT request permission or register on login #2!
        activePermissionState = 'prompt';
        activePermissionRequests = 0;
        let releaseLogin1Status!: (v: Record<string, unknown>) => void;
        let statusCalls = 0;
        activeGetPushStatusOverride = () => {
          statusCalls += 1;
          if (statusCalls === 1) {
            return new Promise<Record<string, unknown>>((resolve) => {
              releaseLogin1Status = resolve;
            });
          }
          return Promise.resolve({ status: 'missing', installation_id: activeInstallationId });
        };
        const login1Enable = requestOysterunNativePushRegistrationFromUser().catch(() => false);
        await new Promise((r) => origSetTimeout8(r, 10));
        // Logout & fresh login #2
        setOysterunHostSignedIn(false);
        assert.equal(isOysterunNativePushRegistered(), false, 'B4: signed-out state must never report registered');
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-ios-008');
        const login2Passive = await reconcileOysterunNativePushWithResult({ requestPermission: false });
        assert.equal(login2Passive.outcome, 'blocked');
        assert.equal(login2Passive.reason, 'permission_prompt');

        // Release login #1's stale status reply now!
        releaseLogin1Status({ status: 'missing', installation_id: activeInstallationId });
        await login1Enable;
        await new Promise((r) => origSetTimeout8(r, 25));
        assert.equal(activePermissionRequests, 0, 'B4: stale login #1 Enable must NOT request permission on login #2');
        assert.equal(
          getOysterunPushReconciliationSnapshot().reason,
          'permission_prompt',
          'B4: stale login #1 must NOT overwrite login #2 blocked snapshot'
        );
        activeGetPushStatusOverride = null;

        // B5a: Hanging PushNotifications.register() settles cleanly at timeout with 0 unhandled rejections and clears waiter!
        activePermissionState = 'granted';
        activePushStatus = { status: 'missing', installation_id: activeInstallationId };
        activeRegisterImpl = () => new Promise<void>(() => { /* hangs forever */ });
        const rHang = await reconcileOysterunNativePushWithResult();
        assert.equal(rHang.outcome, 'failed');
        assert.equal(rHang.registerEvent, 'timeout');

        // B5b: registrationError arriving BEFORE register() resolves -> settles cleanly with 0 unhandled rejections!
        let resolvePendingReg!: () => void;
        activeRegisterImpl = () => {
          const errListeners = pushListeners.get('registrationError') ?? [];
          origSetTimeout8(() => {
            for (const fn of errListeners) fn({ error: 'secret-native-err' });
          }, 2);
          return new Promise<void>((res) => {
            resolvePendingReg = res;
          });
        };
        const rErrFirst = await reconcileOysterunNativePushWithResult();
        assert.equal(rErrFirst.outcome, 'failed');
        assert.equal(rErrFirst.registerEvent, 'registrationError');
        resolvePendingReg?.();

        // B5c: registration token arrives BEFORE register() rejects -> MUST REJECT (never mark registered)!
        activePushStatus = { status: 'missing', installation_id: activeInstallationId };
        activeRegisterImpl = () => {
          const okListeners = pushListeners.get('registration') ?? [];
          for (const fn of okListeners) fn({ value: nextRegistrationToken });
          return new Promise<void>((_, rej) => {
            origSetTimeout8(() => rej(new Error('register failed after token')), 8);
          });
        };
        const rTokThenReject = await reconcileOysterunNativePushWithResult();
        assert.equal(rTokThenReject.outcome, 'failed', 'B5c: token before register() reject must fail');
        assert.equal(isOysterunNativePushRegistered(), false);

        // Next Re-check after B5 cleanup MUST succeed cleanly!
        activeRegisterImpl = null;
        activePushStatus = { status: 'missing', installation_id: activeInstallationId };
        const rAfterB5 = await reconcileOysterunNativePushWithResult();
        assert.equal(rAfterB5.outcome, 'registered', 'B5: subsequent Re-check must work cleanly after timeout/rejection');

        // B8: Abnormal selected_token_count (0.5, -1, NaN, '1', true) rejected under both granted & denied!
        for (const perm of ['granted', 'denied'] as const) {
          activePermissionState = perm;
          for (const bad of [0.5, -1, Number.NaN, '1', true, null, undefined]) {
            activeTestPushResponse = {
              status: 'sent',
              results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: bad }],
            };
            await assert.rejects(
              () => sendOysterunNativePushTestNotification(),
              /Could not confirm whether a push token was selected for this iPhone\./
            );
          }
        }
        await new Promise((r) => origSetTimeout8(r, 15));
        assert.equal(unhandledErrors.length, 0, 'B5: ZERO unhandled rejections allowed');
      } finally {
        process.off('unhandledRejection', onUnhandled);
        activeRegisterImpl = null;
        activeRegisterResponseOverride = null;
        activeGetPushStatusOverride = null;
        dom.window.setTimeout = origSetTimeout8;
      }
      console.log('8/9 PASS: Wave 1 fix-r2 B3 complete proof, B4 epoch cancel, B5 co-settle, B8 abnormal counts');
    }

    // Case 9: Wave 1 fix-r3 (Astra r2 B3 pinned ID & cache ID binding, B4 epoch rotation & late denied event, B5 zero post-readback hang & sign-out settlement)
    {
      activePlatform = 'ios';
      activeBoundHostId = 'host-ios-r3-009';
      activeCloudStage = 'prod';
      activeInstallationId = 'inst-ios-r3-A';
      activeBundleId = 'com.example.oysteruncore.beta';
      activeAppBuildAvailable = true;
      activeAppBuildEnv = 'production';
      activePermissionState = 'granted';
      (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
      globals.CapacitorCustomPlatform = { name: 'ios' };
      dom.window.localStorage.clear();
      dom.window.sessionStorage.clear();
      setOysterunHostSignedIn(true);
      setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r3-E1');

      const origSetTimeout9 = dom.window.setTimeout;
      dom.window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) =>
        origSetTimeout9(fn, ms === 3000 ? 3 : ms === 10000 ? 35 : ms)) as unknown as typeof setTimeout;
      try {
        // B3a (A40/59/S57): Initial status returns A, POST succeeds, readback returns B -> MUST fail
        // immediately on attempt 1 (non-retryable) and NEVER accept B on attempt 2!
        nextRegistrationToken = 'r3-token-00112233445566778899aabbccddeeff';
        const r3Prefix = sha256Prefix8(nextRegistrationToken, 'apns');
        let r3StatusCount = 0;
        let r3RegisterCalls = 0;
        activeGetPushStatusOverride = () => {
          r3StatusCount += 1;
          if (r3StatusCount === 1) {
            return Promise.resolve({ status: 'missing', installation_id: 'inst-ios-r3-A' });
          }
          return Promise.resolve({
            status: 'registered',
            installation_id: 'inst-ios-r3-B',
            token_hash_prefix: r3Prefix,
            topic: activeBundleId,
            environment: 'production',
          });
        };
        activeRegisterResponseOverride = () => {
          r3RegisterCalls += 1;
          return { status: 'registered', token_hash_prefix: r3Prefix };
        };
        const rDrift = await reconcileOysterunNativePushWithResult();
        assert.equal(rDrift.outcome, 'failed', 'B3 (A40/59/S57): A->B identity drift must fail');
        assert.equal(rDrift.reason, 'installation_id_mismatch');
        assert.equal(rDrift.attempts, 1, 'B3: identity drift must stop immediately without retrying into B');
        assert.equal(r3RegisterCalls, 1, 'B3: must NOT perform a second registration for B');
        assert.equal(isOysterunNativePushRegistered(), false);
        activeGetPushStatusOverride = null;
        activeRegisterResponseOverride = null;

        // Register cleanly as inst-ios-r3-A on epoch-r3-E1
        activeInstallationId = 'inst-ios-r3-A';
        activePushStatus = { status: 'missing', installation_id: 'inst-ios-r3-A' };
        const rCleanA = await reconcileOysterunNativePushWithResult();
        assert.equal(rCleanA.outcome, 'registered');
        assert.equal(rCleanA.cachedHit, false);
        assert.equal(isOysterunNativePushRegistered(), true);

        // B3b (S39/45): Switch installation_id to inst-ios-r3-B with SAME token/topic/env -> MUST NOT cache-hit!
        activeInstallationId = 'inst-ios-r3-B';
        activePushStatus = {
          status: 'registered',
          installation_id: 'inst-ios-r3-B',
          token_hash_prefix: r3Prefix,
          topic: activeBundleId,
          environment: 'production',
        };
        const rSwitchB = await reconcileOysterunNativePushWithResult();
        assert.equal(rSwitchB.outcome, 'registered');
        assert.equal(
          rSwitchB.cachedHit,
          false,
          'B3 (S39/45): changing installation_id must NOT reuse cached registration from A'
        );
        assert.equal(rSwitchB.registerCalled, true);

        // B4a (S38/44): Rotate ONLY registrationEpoch E1 -> E2 (same host, stage, authEpoch) ->
        // isOysterunNativePushRegistered() MUST become false immediately and next check MUST NOT cache-hit!
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r3-E2');
        assert.equal(
          isOysterunNativePushRegistered(),
          false,
          'B4 (S38/44): epoch rotation E1->E2 must immediately invalidate registered state'
        );
        const rEpochE2 = await reconcileOysterunNativePushWithResult();
        assert.equal(rEpochE2.outcome, 'registered');
        assert.equal(
          rEpochE2.cachedHit,
          false,
          'B4 (S38/44): epoch rotation E1->E2 must NOT hit E1 cache'
        );
        assert.equal(rEpochE2.registerCalled, true);

        // B4b (S41/47/58-63): OS permission is denied -> after denial is reported, inject late unsolicited
        // 'registration' event -> MUST NOT POST permission_state='authorized' and MUST NOT mark registered!
        activePermissionState = 'denied';
        resetCalls();
        const rDenied = await reconcileOysterunNativePushWithResult();
        assert.equal(rDenied.outcome, 'blocked');
        assert.equal(rDenied.reason, 'permission_denied');
        assert.equal(isOysterunNativePushRegistered(), false);
        const regListeners = pushListeners.get('registration') ?? [];
        assert.ok(regListeners.length > 0, 'registration listener should be bound');
        for (const fn of regListeners) {
          fn({ value: nextRegistrationToken });
        }
        await new Promise((r) => origSetTimeout9(r, 25));
        const authorizedLatePosts = recordedNativeCalls.filter(
          (c) =>
            c.plugin === 'OysterunAppAttest' &&
            c.method === 'registerPushToken' &&
            c.options.permissionState === 'authorized'
        );
        assert.equal(
          authorizedLatePosts.length,
          0,
          'B4 (S41/47/58-63): late registration event under denied permission must send ZERO authorized POSTs'
        );
        assert.equal(isOysterunNativePushRegistered(), false);
        assert.equal(getOysterunPushReconciliationSnapshot().reason, 'permission_denied');

        // B5 (S49-52): Zero redundant native identity query after POST + readback confirmation!
        // Holding getBuildInfo AFTER registerPushToken has been called must NEVER hang settlement.
        activePermissionState = 'granted';
        activePushStatus = { status: 'missing', installation_id: 'inst-ios-r3-B' };
        resetCalls();
        const rNoExtraBuildInfo = await reconcileOysterunNativePushWithResult();
        assert.equal(rNoExtraBuildInfo.outcome, 'registered');
        const postIdx = recordedNativeCalls.findIndex(
          (c) => c.plugin === 'OysterunAppAttest' && c.method === 'registerPushToken'
        );
        assert.ok(postIdx >= 0, 'registerPushToken must have been called');
        const postAfterBuildInfo = recordedNativeCalls
          .slice(postIdx + 1)
          .filter((c) => c.plugin === 'OysterunAppBuild' && c.method === 'getBuildInfo');
        assert.equal(
          postAfterBuildInfo.length,
          0,
          'B5 (S49-52): zero redundant getBuildInfo calls allowed after POST confirmation'
        );
      } finally {
        activeGetPushStatusOverride = null;
        activeRegisterResponseOverride = null;
        dom.window.setTimeout = origSetTimeout9;
      }
      console.log('9/10 PASS: Wave 1 fix-r3 B3 pinned/cache ID, B4 epoch+late-denied, B5 zero post-readback hang');
    }

    // Case 10: Wave 1 fix-r4 (Astra r3 selfTest3 B3+B4, startEpoch3 iOS+Android, scopeFlip3 iOS+Android, androidFull3 + selfBound3 B5)
    {
      const origSetTimeout10 = dom.window.setTimeout;
      dom.window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) =>
        origSetTimeout10(fn, ms === 3000 ? 3 : ms === 10000 ? 35 : ms)) as unknown as typeof setTimeout;
      try {
        // 10a. B3 + B4 (selfTest3, N16-18): Successful self-test preserves installationId in storage
        //      AND rotating E1 -> E2 while the 3rd getPushStatus is held NEVER marks E2 registered!
        activePlatform = 'ios';
        activeBoundHostId = 'host-ios-r4-010';
        activeCloudStage = 'prod';
        activeInstallationId = 'inst-ios-r4-A';
        activeBundleId = 'com.example.oysteruncore.beta';
        activeAppBuildAvailable = true;
        activeAppBuildEnv = 'production';
        activePermissionState = 'granted';
        (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
        globals.CapacitorCustomPlatform = { name: 'ios' };
        dom.window.localStorage.clear();
        dom.window.sessionStorage.clear();
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r4-E1');
        nextRegistrationToken = 'r4-token-00112233445566778899aabbccddeeff';
        const r4Prefix = sha256Prefix8(nextRegistrationToken, 'apns');
        activePushStatus = { status: 'missing', installation_id: 'inst-ios-r4-A' };
        const regR4 = await reconcileOysterunNativePushWithResult();
        assert.equal(regR4.outcome, 'registered');
        activeTestPushResponse = {
          status: 'sent',
          results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
        };
        await sendOysterunNativePushTestNotification();
        const rawScopeAfterTest = dom.window.localStorage.getItem('oysterun-ios-apns-remote-registered-v1:scope');
        assert.ok(rawScopeAfterTest, 'registered scope marker must remain present');
        const parsedScopeAfterTest = JSON.parse(rawScopeAfterTest) as { installationId?: string | null };
        assert.equal(
          parsedScopeAfterTest.installationId,
          'inst-ios-r4-A',
          'B3 (selfTest3 N16/18): successful self-test must preserve installationId (NEVER null)'
        );

        // N17: Hold 3rd getPushStatus (post-POST verification), rotate E1 -> E2, then release E1 reply -> E2 MUST stay false!
        let statusReadNum = 0;
        let releaseThirdStatus!: (v: Record<string, unknown>) => void;
        activeGetPushStatusOverride = () => {
          statusReadNum += 1;
          if (statusReadNum === 3) {
            return new Promise<Record<string, unknown>>((resolve) => {
              releaseThirdStatus = resolve;
            });
          }
          return Promise.resolve({
            status: 'registered',
            installation_id: 'inst-ios-r4-A',
            token_hash_prefix: r4Prefix,
            topic: activeBundleId,
            environment: 'production',
          });
        };
        const selfTestE1Promise = sendOysterunNativePushTestNotification();
        await new Promise((r) => origSetTimeout10(r, 15));
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r4-E2');
        assert.equal(isOysterunNativePushRegistered(), false, 'Epoch flip E1->E2 immediately clears registered');
        releaseThirdStatus({
          status: 'registered',
          installation_id: 'inst-ios-r4-A',
          token_hash_prefix: r4Prefix,
          topic: activeBundleId,
          environment: 'production',
        });
        await selfTestE1Promise;
        assert.equal(
          isOysterunNativePushRegistered(),
          false,
          'B4 (selfTest3 N17): E1 self-test completion must NEVER mark E2 registered'
        );
        activeGetPushStatusOverride = null;

        // 10b. B5 (selfBound3, N26): Hanging App.getInfo() during post-POST check settles at bounded timeout!
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r4-E1');
        activePushStatus = { status: 'missing', installation_id: 'inst-ios-r4-A' };
        await reconcileOysterunNativePushWithResult();
        let appInfoCalls = 0;
        activeAppInfoOverride = () => {
          appInfoCalls += 1;
          return new Promise<Record<string, unknown>>(() => {
            /* hangs forever */
          });
        };
        const selfBoundRes = await sendOysterunNativePushTestNotification();
        assert.equal(selfBoundRes.status, 'sent', 'B5 (selfBound3 N26): hanging App.getInfo() must settle at bounded timeout');
        assert.ok(appInfoCalls >= 1);
        activeAppInfoOverride = null;

        // 10c. B4 (startEpoch3, N7-10): Synchronous same-turn logout/re-login on iOS AND paused getCapabilities on Android
        //      MUST abort old Enable with ZERO permission prompts and ZERO registerPushToken calls!
        activePermissionState = 'prompt';
        activePermissionRequests = 0;
        resetCalls();
        const iosStaleEnable = requestOysterunNativePushRegistrationFromUser();
        // Flip authEpoch synchronously in the SAME JS turn before the first microtask continuation!
        setOysterunHostSignedIn(false);
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r4-E1');
        const iosStaleResult = await iosStaleEnable;
        assert.equal(iosStaleResult, false, 'B4 (startEpoch3 iOS): same-turn epoch flip must return false');
        assert.equal(activePermissionRequests, 0, 'B4 (startEpoch3 iOS): ZERO permission prompts for stale Enable');
        assert.equal(
          recordedNativeCalls.filter((c) => c.method === 'registerPushToken').length,
          0,
          'B4 (startEpoch3 iOS): ZERO registerPushToken calls for stale Enable'
        );

        // Android startEpoch3: pause getCapabilities(), logout/re-login, then release -> ZERO permission prompts & ZERO registerPushToken!
        activePlatform = 'android';
        activeBoundHostId = 'host-android-r4-010';
        activeCloudStage = 'prod';
        activeInstallationId = 'inst-android-r4-A';
        activePermissionState = 'prompt';
        activePermissionRequests = 0;
        (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'android' };
        globals.CapacitorCustomPlatform = { name: 'android' };
        resetOysterunAndroidPushCapabilitiesForTesting();
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-android-r4-E1');
        resetCalls();
        let releaseStartCaps!: (v: Record<string, unknown>) => void;
        activeAndroidCapsOverride = () =>
          new Promise<Record<string, unknown>>((resolve) => {
            releaseStartCaps = resolve;
          });
        const androidStaleEnable = requestOysterunNativePushRegistrationFromUser();
        await new Promise((r) => origSetTimeout10(r, 10));
        setOysterunHostSignedIn(false);
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-android-r4-E1');
        releaseStartCaps({
          supported: true,
          operational: true,
          platform: 'android',
          transport: 'fcm',
          firebaseConfigured: true,
          playIntegritySupported: true,
          applicationId: activeBundleId,
        });
        const androidStaleResult = await androidStaleEnable;
        assert.equal(androidStaleResult, false, 'B4 (startEpoch3 Android): epoch flip during getCapabilities must return false');
        assert.equal(activePermissionRequests, 0, 'B4 (startEpoch3 Android): ZERO permission prompts for stale Enable');
        assert.equal(
          recordedNativeCalls.filter((c) => c.method === 'registerPushToken').length,
          0,
          'B4 (startEpoch3 Android): ZERO registerPushToken calls for stale Enable'
        );
        activeAndroidCapsOverride = null;

        // 10d. B4 (scopeFlip3, N11-14): 1st /devices/push/status returns Host A, 2nd flips to Host B ->
        //      MUST abort BEFORE syncOysterunAndroidActiveHostContext or ANY native plugin call to Host B (both iOS & Android)!
        for (const plat of ['ios', 'android'] as const) {
          activePlatform = plat;
          activeBoundHostId = `host-${plat}-flip-A`;
          activeCloudStage = 'prod';
          activeInstallationId = `inst-${plat}-flip-A`;
          activePermissionState = 'granted';
          (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: plat };
          globals.CapacitorCustomPlatform = { name: plat };
          dom.window.localStorage.clear();
          dom.window.sessionStorage.clear();
          if (plat === 'android') {
            resetOysterunAndroidPushCapabilitiesForTesting();
          }
          setOysterunHostSignedIn(true);
          setActiveOysterunHostIdentity(activeBoundHostId, 'prod', `epoch-${plat}-flip-1`);
          activePushStatus = { status: 'missing', installation_id: activeInstallationId };
          resetCalls();
          let cfgCalls = 0;
          activePushConfigOverride = () => {
            cfgCalls += 1;
            const hostId = cfgCalls === 1 ? `host-${plat}-flip-A` : `host-${plat}-flip-B`;
            return {
              enabled: true,
              cloud_delivery: true,
              cloud_api_url: 'https://api.oysterun.com',
              cloud_api_stage: 'prod',
              host_id: hostId,
            };
          };
          const flipRes = await reconcileOysterunNativePushWithResult();
          assert.equal(flipRes.outcome, 'unavailable', `B4 (scopeFlip3 ${plat}): must abort as unavailable`);
          assert.equal(flipRes.reason, 'stale_auth_epoch');
          const hostBNativeCalls = recordedNativeCalls.filter(
            (c) =>
              (c.method === 'registerPushToken' || c.method === 'setActiveHostContext') &&
              c.options.hostId === `host-${plat}-flip-B`
          );
          assert.equal(
            hostBNativeCalls.length,
            0,
            `B4 (scopeFlip3 ${plat}): Host B must receive ZERO native plugin calls`
          );
          activePushConfigOverride = null;
        }

        // 10e. B5 (androidFull3, N22-24): Hung Android getCapabilities() clears shared in-flight promise
        //      at timeout so subsequent Re-check succeeds cleanly AND late old resolution does NOT overwrite!
        activePlatform = 'android';
        activeBoundHostId = 'host-android-b5-010';
        activeCloudStage = 'prod';
        activeInstallationId = 'inst-android-b5-A';
        activePermissionState = 'granted';
        (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'android' };
        globals.CapacitorCustomPlatform = { name: 'android' };
        dom.window.localStorage.clear();
        dom.window.sessionStorage.clear();
        resetOysterunAndroidPushCapabilitiesForTesting();
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-android-b5-1');
        activePushStatus = { status: 'missing', installation_id: activeInstallationId };
        let capCallNum = 0;
        let releaseHungCap1!: (v: Record<string, unknown>) => void;
        activeAndroidCapsOverride = () => {
          capCallNum += 1;
          if (capCallNum === 1) {
            return new Promise<Record<string, unknown>>((resolve) => {
              releaseHungCap1 = resolve;
            });
          }
          return Promise.resolve({
            supported: true,
            operational: true,
            platform: 'android',
            transport: 'fcm',
            firebaseConfigured: true,
            playIntegritySupported: true,
            applicationId: activeBundleId,
          });
        };
        const firstCapRes = await refreshOysterunAndroidPushCapabilities();
        assert.equal(firstCapRes, null, 'B5 (androidFull3): hung 1st getCapabilities must time out and return null');
        const secondReconcile = await reconcileOysterunNativePushWithResult();
        assert.equal(
          secondReconcile.outcome,
          'registered',
          'B5 (androidFull3): subsequent Re-check after capabilities timeout must succeed without waiting on hung 1st call'
        );
        // Late stale resolution from hung call #1 MUST NOT clobber newer operational capabilities!
        releaseHungCap1({
          supported: false,
          operational: false,
          platform: 'android',
          transport: 'fcm',
          firebaseConfigured: false,
          playIntegritySupported: false,
          applicationId: '',
        });
        await new Promise((r) => origSetTimeout10(r, 15));
        assert.equal(
          isOysterunNativePushRegistered(),
          true,
          'B5 (androidFull3): late resolution from timed-out capabilities call must NOT overwrite operational state'
        );
        activeAndroidCapsOverride = null;
      } finally {
        activeAppInfoOverride = null;
        activeAndroidCapsOverride = null;
        activePushConfigOverride = null;
        activeGetPushStatusOverride = null;
        dom.window.setTimeout = origSetTimeout10;
      }
      console.log('10/11 PASS: Wave 1 fix-r4 selfTest3 (B3+B4), startEpoch3, scopeFlip3, androidFull3, selfBound3');
    }

    // Case 11: Wave 1 fix-r5 (Astra r4 B4.1 firstVerified4/firstStage4, B4.2 epochEntry4/wrapper4 without logout, B4.3 unknownStage4/dev/beta + stage-flip rejection)
    {
      const origSetTimeout11 = dom.window.setTimeout;
      dom.window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number) =>
        origSetTimeout11(fn, ms === 3000 ? 3 : ms === 10000 ? 35 : ms)) as unknown as typeof setTimeout;
      try {
        // 11a. B4.1 (firstVerified4 / firstStage4, both iOS & Android):
        //      Register on Host A -> during Send test notification, ONLY the 1st /devices/push/status returns Host B ->
        //      MUST reject with 0 Host B native calls, 0 test POSTs, preserve active Host A, and allow immediate Re-check on A to succeed!
        for (const plat of ['ios', 'android'] as const) {
          activePlatform = plat;
          activeBoundHostId = `host-${plat}-r5-A`;
          activeCloudStage = 'prod';
          activeInstallationId = `inst-${plat}-r5-A`;
          activeBundleId = 'com.example.oysteruncore.beta';
          activeAppBuildAvailable = true;
          activeAppBuildEnv = 'production';
          activePermissionState = 'granted';
          (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: plat };
          globals.CapacitorCustomPlatform = { name: plat };
          dom.window.localStorage.clear();
          dom.window.sessionStorage.clear();
          if (plat === 'android') {
            resetOysterunAndroidPushCapabilitiesForTesting();
          }
          setOysterunHostSignedIn(true);
          setActiveOysterunHostIdentity(activeBoundHostId, 'prod', `epoch-${plat}-r5-E1`);
          nextRegistrationToken = `r5-token-${plat}-00112233445566778899aabbccddeeff`;
          activePushStatus = { status: 'missing', installation_id: activeInstallationId };
          const regA = await reconcileOysterunNativePushWithResult();
          assert.equal(regA.outcome, 'registered');

          // Inject Host B ONLY on the 1st /devices/push/status call during Send test notification!
          let statusCfgCalls = 0;
          activePushConfigOverride = () => {
            statusCfgCalls += 1;
            return {
              enabled: true,
              cloud_delivery: true,
              cloud_api_url: 'https://api.oysterun.com',
              cloud_api_stage: 'prod',
              host_id: statusCfgCalls === 1 ? `host-${plat}-r5-B` : `host-${plat}-r5-A`,
            };
          };
          activeTestPushCalls = 0;
          resetCalls();
          await assert.rejects(
            () => sendOysterunNativePushTestNotification(),
            /Sign-in state changed during push check\./
          );
          assert.equal(activeTestPushCalls, 0, `B4.1 (${plat}): 0 test POSTs when 1st config returns Host B`);
          assert.equal(
            recordedNativeCalls.filter((c) => c.options.hostId === `host-${plat}-r5-B`).length,
            0,
            `B4.1 (${plat}): 0 native plugin calls to Host B`
          );
          assert.equal(
            getActiveOysterunHostId(),
            `host-${plat}-r5-A`,
            `B4.1 (${plat}): active verified Host A must NOT be overwritten by Host B`
          );

          // Subsequent normal Re-check on Host A MUST succeed without any manual reset!
          activePushConfigOverride = null;
          activePushStatus = { status: 'missing', installation_id: activeInstallationId };
          const recoverA = await reconcileOysterunNativePushWithResult();
          assert.equal(
            recoverA.outcome,
            'registered',
            `B4.1 (${plat}): subsequent Re-check on Host A must recover cleanly`
          );
        }

        // 11b. B4.2 (epochEntry4 / wrapper4, both iOS & Android, WITHOUT logout):
        //      Switch E1 -> E2 synchronously on iOS (same JS turn) and while getCapabilities is paused on Android ->
        //      old Enable MUST abort with 0 permission prompts, 0 registerPushToken calls, and E2 stays unregistered!
        activePlatform = 'ios';
        activeBoundHostId = 'host-ios-r5-b42';
        activeCloudStage = 'prod';
        activeInstallationId = 'inst-ios-r5-b42';
        activePermissionState = 'prompt';
        activePermissionRequests = 0;
        (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
        globals.CapacitorCustomPlatform = { name: 'ios' };
        dom.window.localStorage.clear();
        dom.window.sessionStorage.clear();
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r5-b42-E1');
        activePushStatus = { status: 'missing', installation_id: activeInstallationId };
        resetCalls();
        const iosEpochEnable = requestOysterunNativePushRegistrationFromUser();
        // Flip ONLY registrationEpoch E1 -> E2 synchronously (NO logout!)
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-r5-b42-E2');
        assert.equal(await iosEpochEnable, false, 'B4.2 (iOS wrapper4): E1->E2 without logout must abort');
        assert.equal(activePermissionRequests, 0, 'B4.2 (iOS): 0 permission prompts');
        assert.equal(
          recordedNativeCalls.filter((c) => c.method === 'registerPushToken').length,
          0,
          'B4.2 (iOS): 0 registerPushToken calls'
        );
        assert.equal(isOysterunNativePushRegistered(), false);
        // Normal Enable on E2 succeeds cleanly!
        assert.equal(await requestOysterunNativePushRegistrationFromUser(), true);
        assert.equal(activePermissionRequests, 1);

        // Android B4.2: pause getCapabilities, switch E1 -> E2 without logout, release -> 0 prompts & 0 register!
        activePlatform = 'android';
        activeBoundHostId = 'host-android-r5-b42';
        activeCloudStage = 'prod';
        activeInstallationId = 'inst-android-r5-b42';
        activePermissionState = 'prompt';
        activePermissionRequests = 0;
        (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'android' };
        globals.CapacitorCustomPlatform = { name: 'android' };
        dom.window.localStorage.clear();
        dom.window.sessionStorage.clear();
        resetOysterunAndroidPushCapabilitiesForTesting();
        setOysterunHostSignedIn(true);
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-android-b42-E1');
        activePushStatus = { status: 'missing', installation_id: activeInstallationId };
        resetCalls();
        let releaseB42Caps!: (v: Record<string, unknown>) => void;
        activeAndroidCapsOverride = () =>
          new Promise<Record<string, unknown>>((resolve) => {
            releaseB42Caps = resolve;
          });
        const androidEpochEnable = requestOysterunNativePushRegistrationFromUser();
        await new Promise((r) => origSetTimeout11(r, 10));
        setActiveOysterunHostIdentity(activeBoundHostId, 'prod', 'epoch-android-b42-E2');
        releaseB42Caps({
          supported: true,
          operational: true,
          platform: 'android',
          transport: 'fcm',
          firebaseConfigured: true,
          playIntegritySupported: true,
          applicationId: activeBundleId,
        });
        assert.equal(
          await androidEpochEnable,
          false,
          'B4.2 (Android epochEntry4): E1->E2 without logout during getCapabilities must abort'
        );
        assert.equal(activePermissionRequests, 0, 'B4.2 (Android): 0 permission prompts');
        assert.equal(
          recordedNativeCalls.filter((c) => c.method === 'registerPushToken').length,
          0,
          'B4.2 (Android): 0 registerPushToken calls'
        );
        assert.equal(isOysterunNativePushRegistered(), false);
        activeAndroidCapsOverride = null;
        // Normal Enable on E2 succeeds cleanly!
        assert.equal(await requestOysterunNativePushRegistrationFromUser(), true);
        assert.equal(activePermissionRequests, 1);

        // 11c. B4.3 (unknownStage4 / dev / beta + stage-flip rejection, both iOS & Android):
        //      When hostId & epoch are known but cloudStage is NOT yet verified (fallback 'prod'),
        //      1st valid 'dev' (iOS) or 'beta' (Android) config MUST establish verified stage and register!
        //      A subsequent stage flip ('dev' -> 'prod' / 'beta' -> 'prod') MUST STILL be rejected!
        for (const [plat, targetStage] of [
          ['ios', 'dev'],
          ['android', 'beta'],
        ] as const) {
          activePlatform = plat;
          activeBoundHostId = `host-${plat}-r5-stage-${targetStage}`;
          activeCloudStage = targetStage;
          activeInstallationId = `inst-${plat}-r5-stage-${targetStage}`;
          activePermissionState = 'granted';
          (dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: plat };
          globals.CapacitorCustomPlatform = { name: plat };
          dom.window.localStorage.clear();
          dom.window.sessionStorage.clear();
          if (plat === 'android') {
            resetOysterunAndroidPushCapabilitiesForTesting();
          }
          setOysterunHostSignedIn(true);
          // Setting a new hostId WITHOUT cloudStage leaves activeVerifiedCloudStageKnown=false (fallback='prod')!
          setActiveOysterunHostIdentity(activeBoundHostId, undefined, `epoch-${plat}-r5-stage-1`);
          assert.equal(
            getActiveOysterunVerifiedCloudStage(),
            null,
            `B4.3 (${plat}): verified stage must start null before first config`
          );
          activePushStatus = { status: 'missing', installation_id: activeInstallationId };
          resetCalls();
          const rStageInit = await reconcileOysterunNativePushWithResult();
          assert.equal(
            rStageInit.outcome,
            'registered',
            `B4.3 (${plat} ${targetStage}): first valid non-prod config must establish stage and register`
          );
          assert.equal(getActiveOysterunVerifiedCloudStage(), targetStage);
          assert.equal(
            recordedNativeCalls.filter((c) => c.method === 'registerPushToken').length,
            1
          );

          // Now verify stage flip (targetStage -> 'prod') on 2nd config call is strictly rejected (0 native register calls)!
          activePushStatus = { status: 'missing', installation_id: activeInstallationId };
          let flipStageCalls = 0;
          activePushConfigOverride = () => {
            flipStageCalls += 1;
            return {
              enabled: true,
              cloud_delivery: true,
              cloud_api_url: 'https://api.oysterun.com',
              cloud_api_stage: flipStageCalls === 1 ? targetStage : 'prod',
              host_id: activeBoundHostId,
            };
          };
          resetCalls();
          const rStageFlip = await reconcileOysterunNativePushWithResult();
          assert.equal(
            rStageFlip.outcome,
            'unavailable',
            `B4.3 (${plat}): subsequent stage flip ${targetStage}->prod must abort`
          );
          assert.equal(rStageFlip.reason, 'stale_auth_epoch');
          assert.equal(
            recordedNativeCalls.filter((c) => c.method === 'registerPushToken').length,
            0,
            `B4.3 (${plat}): stage flip must produce 0 native registerPushToken calls`
          );
          activePushConfigOverride = null;
        }
      } finally {
        activeAndroidCapsOverride = null;
        activePushConfigOverride = null;
        dom.window.setTimeout = origSetTimeout11;
      }
      console.log('11/11 PASS: Wave 1 fix-r5 B4.1 firstVerified4/firstStage4, B4.2 epochEntry4/wrapper4, B4.3 unknownStage4/dev/beta');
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
