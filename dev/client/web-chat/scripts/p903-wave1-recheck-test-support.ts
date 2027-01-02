/**
 * Synchronous JSDOM + Capacitor real-device bridge bootstrap for test-p903-wave1-recheck-ui.tsx.
 * Imported statically FIRST so window/document/Capacitor are initialized before React or
 * OysterunHostClient / HostPreferencesSurface evaluate, avoiding both top-level await (TS1378)
 * and post-eval dynamic import races with vite-node server shutdown.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { Capacitor } from '@capacitor/core';

interface JsdomWindowLike {
  document: Document;
  location: Location;
  history: History;
  localStorage: Storage;
  sessionStorage: Storage;
  HTMLElement: typeof HTMLElement;
  HTMLInputElement: typeof HTMLInputElement;
  HTMLButtonElement: typeof HTMLButtonElement;
  Node: typeof Node;
  KeyboardEvent: typeof KeyboardEvent;
  MouseEvent: typeof MouseEvent;
  CustomEvent: typeof CustomEvent;
  PopStateEvent: typeof PopStateEvent;
  MutationObserver: typeof MutationObserver;
  getComputedStyle: typeof getComputedStyle;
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

export const WAVE1_HOST_ORIGIN = 'https://h-wave1-ui.tunnel.oysterun.com';
export const WAVE1_HOST_ID = 'host-wave1-ui-001';
// B1: Deliberately distinct from matched target row short_code ('K7Q2') so diagnostics
// must read short_code from the matched Push Devices row instead of slicing installation_id!
export const WAVE1_INST_ID = '7999599d-42f0-44a7-941d-ea09999f9999';
export const WAVE1_TARGET_SHORT_CODE = 'K7Q2';
export const WAVE1_BUNDLE_ID = 'com.example.oysteruncore.beta';
export const WAVE1_NEXT_APNS_TOKEN =
  '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

const dom = new JSDOM(
  `<!doctype html><html><head><script id="host-default-session-defaults-json" type="application/json">${JSON.stringify({
    claude: { model: 'claude-sonnet', reasoning_effort: 'medium', permission_mode: 'default' },
    codex: { model: 'gpt-5', reasoning_effort: 'medium', approval_policy: 'on-request' },
    xai: { model: 'grok-4', reasoning_effort: 'medium', approval_policy: 'always-approve' },
    agy: { model: 'gemini-3', reasoning_effort: 'medium' },
    opencode: { model: 'opencode-default', reasoning_effort: 'medium' },
  })}</script></head><body><div id="root"></div></body></html>`,
  { url: `${WAVE1_HOST_ORIGIN}/app/settings`, pretendToBeVisual: true }
);

const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
const activeIntervals = new Set<ReturnType<typeof setInterval>>();
export const trackedSetTimeout = ((
  fn: (...args: unknown[]) => void,
  ms?: number,
  ...args: unknown[]
) => {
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
const trackedSetInterval = ((
  fn: (...args: unknown[]) => void,
  ms?: number,
  ...args: unknown[]
) => {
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
globals.history = dom.window.history;
globals.localStorage = dom.window.localStorage;
globals.sessionStorage = dom.window.sessionStorage;
globals.HTMLElement = dom.window.HTMLElement;
globals.HTMLInputElement = dom.window.HTMLInputElement;
globals.HTMLButtonElement = dom.window.HTMLButtonElement;
globals.Node = dom.window.Node;
globals.KeyboardEvent = dom.window.KeyboardEvent;
globals.MouseEvent = dom.window.MouseEvent;
globals.CustomEvent = dom.window.CustomEvent;
globals.PopStateEvent = dom.window.PopStateEvent;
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
globals.requestAnimationFrame = (cb: FrameRequestCallback) =>
  trackedSetTimeout(() => cb(Date.now()), 0);
globals.cancelAnimationFrame = (id: number) =>
  trackedClearTimeout(id as unknown as ReturnType<typeof setTimeout>);
if (!dom.window.HTMLElement.prototype.scrollIntoView) {
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
}

function sha256Prefix8(token: string): string {
  return createHash('sha256').update(token.trim().toLowerCase()).digest('hex').slice(0, 8);
}

const pushListeners = new Map<string, Array<(payload: unknown) => void>>();

export const wave1UiFixture = {
  copiedClipboardText: '',
  nativePushStatus: {
    status: 'missing',
    reason: 'host_not_paired',
    installation_id: WAVE1_INST_ID,
  } as Record<string, unknown>,
  nativePushStatusError: null as Error | null,
  nativePushStatusQueue: [] as Array<Record<string, unknown> | Error>,
  permissionReceive: 'granted' as 'granted' | 'denied' | 'prompt',
  pushTargetsReads: 0,
  testPushPosts: 0,
  pushTargetsGate: null as null | (() => Promise<void>),
  pushTargetsPayload: {
    status: 'ready',
    host_id: WAVE1_HOST_ID,
    cloud_stage: 'prod',
    registration_epoch: 'ep_wave1_001',
    targets: [
      {
        installation_id: WAVE1_INST_ID,
        platform: 'ios',
        display_label: `iPhone · ${WAVE1_TARGET_SHORT_CODE}`,
        short_code: WAVE1_TARGET_SHORT_CODE,
        enabled: true,
        registered: false,
        permission_state: 'unknown',
        target_policy_version: 1,
      },
    ],
  } as Record<string, unknown>,
  testPushResponseStatus: 200,
  testPushResponseHeaders: {} as Record<string, string>,
  testPushResponseBody: {
    status: 'sent',
    results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 0 }],
  } as Record<string, unknown>,
  cleanup() {
    for (const id of activeTimeouts) clearTimeout(id);
    for (const id of activeIntervals) clearInterval(id);
    dom.window.close();
  },
};

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) OysterunIOS',
    clipboard: {
      writeText: async (text: string) => {
        wave1UiFixture.copiedClipboardText = text;
      },
    },
  },
});
Object.defineProperty(dom.window, 'navigator', {
  configurable: true,
  value: globalThis.navigator,
});

const nativePromiseImpl = async (
  pluginName: string,
  methodName: string,
  options: Record<string, unknown>
): Promise<unknown> => {
  if (pluginName === 'App' && methodName === 'getInfo') {
    return { id: WAVE1_BUNDLE_ID, name: 'OysterunBeta', version: '1.7.16', build: '33' };
  }
  if (pluginName === 'OysterunAppBuild' && methodName === 'getBuildInfo') {
    return { apsEnvironment: 'production', teamId: 'AB12CD34EF' };
  }
  if (pluginName === 'PushNotifications') {
    if (methodName === 'checkPermissions') return { receive: wave1UiFixture.permissionReceive };
    if (methodName === 'requestPermissions') return { receive: wave1UiFixture.permissionReceive };
    if (methodName === 'register') {
      const list = pushListeners.get('registration') ?? [];
      trackedSetTimeout(() => {
        for (const cb of list) cb({ value: WAVE1_NEXT_APNS_TOKEN });
      }, 2);
      return {};
    }
    return {};
  }
  if (pluginName === 'OysterunAppAttest') {
    if (methodName === 'syncTrustedHostPushMetadata') return { ok: true };
    if (methodName === 'ensureInstallation') {
      return { installation_id: WAVE1_INST_ID, cloud_stage: 'prod', registered: true };
    }
    if (methodName === 'getPushStatus') {
      if (wave1UiFixture.nativePushStatusQueue.length > 0) {
        const next = wave1UiFixture.nativePushStatusQueue.shift()!;
        if (next instanceof Error) {
          throw next;
        }
        return { ...next };
      }
      if (wave1UiFixture.nativePushStatusError) {
        throw wave1UiFixture.nativePushStatusError;
      }
      return { ...wave1UiFixture.nativePushStatus };
    }
    if (methodName === 'registerPushToken') {
      const perm = String(options?.permissionState || 'authorized');
      if (perm === 'denied') {
        return { status: 'removed', token_hash_prefix: null };
      }
      const prefix = sha256Prefix8(String(options?.token || ''));
      wave1UiFixture.nativePushStatus = {
        status: 'registered',
        installation_id: WAVE1_INST_ID,
        token_hash_prefix: prefix,
        topic: WAVE1_BUNDLE_ID,
        environment: 'production',
      };
      return {
        status: 'registered',
        installation_id: WAVE1_INST_ID,
        token_hash_prefix: prefix,
        topic: WAVE1_BUNDLE_ID,
        environment: 'production',
      };
    }
  }
  throw new Error(`Unexpected nativePromise call in UI test: ${pluginName}.${methodName}`);
};

const capGlobal = Capacitor as unknown as Record<string, unknown> & {
  Plugins: Record<string, unknown>;
};
capGlobal.isNativePlatform = () => true;
capGlobal.getPlatform = () => 'ios';
capGlobal.isPluginAvailable = (name: string) =>
  name === 'OysterunAppAttest' ||
  name === 'OysterunAppBuild' ||
  name === 'App' ||
  name === 'PushNotifications';
capGlobal.nativePromise = nativePromiseImpl;
capGlobal.nativeCallback = (
  pluginName: string,
  methodName: string,
  options: Record<string, unknown>,
  callback: (payload: unknown) => void
) => {
  if (pluginName === 'PushNotifications' && methodName === 'addListener') {
    const eventName = String(options?.eventName || '');
    const list = pushListeners.get(eventName) ?? [];
    list.push(callback);
    pushListeners.set(eventName, list);
    return `cb-${eventName}`;
  }
  return '';
};
capGlobal.PluginHeaders = [
  { name: 'App', methods: [{ name: 'getInfo', rtype: 'promise' }] },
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
(dom.window as unknown as Record<string, unknown>).CapacitorCustomPlatform = { name: 'ios' };
globals.CapacitorCustomPlatform = { name: 'ios' };

const mockFetch = (async (input: RequestInfo | URL) => {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const jsonResp = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  if (url.includes('/dev/preferences')) {
    return jsonResp({
      port: 4402,
      display_name: 'Wave 1 Test Host',
      default_browse_path: '/tmp/wave1',
      notification_sound_web_enabled: true,
      notification_sound_app_enabled: true,
      debug_notification_diagnostics_ui_enabled: true,
      ios_push: {
        config: {
          enabled: true,
          cloud_delivery: true,
          host_id: WAVE1_HOST_ID,
          cloud_api_url: 'https://api.oysterun.com',
          cloud_api_stage: 'prod',
        },
      },
      session_defaults: { default_provider: 'codex' },
      debug_options: { entries: [] },
    });
  }
  if (url.includes('/devices/push/status')) {
    return jsonResp({
      config: {
        enabled: true,
        cloud_delivery: true,
        host_id: WAVE1_HOST_ID,
        cloud_api_url: 'https://api.oysterun.com',
        cloud_api_stage: 'prod',
      },
    });
  }
  if (url.includes('/devices/push/targets')) {
    wave1UiFixture.pushTargetsReads += 1;
    if (wave1UiFixture.pushTargetsGate) {
      await wave1UiFixture.pushTargetsGate();
    }
    return jsonResp(wave1UiFixture.pushTargetsPayload);
  }
  if (url.includes('/devices/push/test')) {
    wave1UiFixture.testPushPosts += 1;
    return new Response(JSON.stringify(wave1UiFixture.testPushResponseBody), {
      status: wave1UiFixture.testPushResponseStatus,
      headers: {
        'Content-Type': 'application/json',
        ...wave1UiFixture.testPushResponseHeaders,
      },
    });
  }
  if (url.includes('/auth/devices')) {
    return jsonResp({ devices: [] });
  }
  if (url.includes('/health')) {
    return jsonResp({ status: 'ok', remote_ready: true, local_host_id: WAVE1_HOST_ID });
  }
  if (url.includes('/account')) {
    return jsonResp({ bound: false });
  }
  if (url.includes('/update/status')) {
    return jsonResp({ update_available: false, current_version: '1.6.0-beta.62' });
  }
  if (url.includes('/providers/catalog')) {
    return jsonResp({ providers: { codex: { available: true, models: [] } } });
  }
  if (url.includes('/skills')) {
    return jsonResp({ skills: [], enabled: true });
  }
  return jsonResp({ ok: true });
}) as typeof fetch;

dom.window.fetch = mockFetch;
globals.fetch = mockFetch;
