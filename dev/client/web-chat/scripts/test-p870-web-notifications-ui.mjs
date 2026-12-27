// P870 (CP-07, CP-09, Proposal §3 A-D & §4.1):
// Exercises real transpiled web-chat modules:
// - Host single sound switch truth & cross-tab BroadcastChannel/storage sync (ignoring legacy Cinny settings)
// - HostPreferencesSurface `Send test notification` exact N03/CP-07 matrix (saved vs dirty draft, permission denied/insecure, zero PUT writes, unsaved guard intact)
// - Mail unread real-time cross-tab sync (`useMailUnreadCount` + `publishMailUnreadCount`)
// - iOS 3 zero-App-rebuild fixes (single `/notifications/mail` feed, multi-device selected_token_count=1 no false registration, Host `notification_sound_app_enabled` sync)
// - Auth epoch / logout / revocation immediately closing notification feeds and blocking wake/online `resume()`
// - Retained Chat single-pipeline deduplication invariants
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { sha256Hex } from '../../connectivity/sha256.mjs';
import * as capabilityMod from '../../notifications/browser-notification-capability.mjs';
import * as coordinationMod from '../../notifications/web-notification-coordination.mjs';
import * as openTargetMod from '../../notifications/notification-open-target.mjs';
import * as feedMod from '../../web/src/host-notification-feed.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const compile = (rel, jsx = false) => {
  const file = new URL(rel, import.meta.url);
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: {
      esModuleInterop: true,
      jsx: jsx ? ts.JsxEmit.React : undefined,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
};

const readSrc = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

function createStorage() {
  const map = new Map();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function createChannelHub() {
  const channels = new Map();
  return class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      if (!channels.has(name)) channels.set(name, new Set());
      channels.get(name).add(this);
    }
    postMessage(data) {
      for (const peer of channels.get(this.name) || []) {
        if (peer !== this) peer.onmessage?.({ data });
      }
    }
    close() {
      channels.get(this.name)?.delete(this);
    }
  };
}

function loadRuntime({
  nativeIOS = false,
  cachedToken = '',
  pushStatus = { status: 'missing', reason: null, token_hash_prefix: null, topic: 'com.oysterun.app', environment: 'production' },
  testResponse = { status: 'sent', results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }] },
  localStorage = createStorage(),
  BroadcastChannelCtor = createChannelHub(),
} = {}) {
  const sessionStorage = createStorage();
  if (cachedToken) {
    localStorage.setItem('oysterun-ios-apns-token-v1', cachedToken);
  }
  const winListeners = new Map();
  const windowObj = {
    localStorage,
    sessionStorage,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    location: { replace: () => undefined },
    addEventListener: (name, fn) => {
      if (!winListeners.has(name)) winListeners.set(name, new Set());
      winListeners.get(name).add(fn);
    },
    removeEventListener: (name, fn) => winListeners.get(name)?.delete(fn),
    dispatchEvent: (ev) => {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(compile('../src/oysterun/OysterunNotificationRuntime.ts'), {
    module,
    exports: module.exports,
    console,
    window: windowObj,
    BroadcastChannel: BroadcastChannelCtor,
    TextEncoder,
    URL,
    require(id) {
      if (id === '@capacitor/app') return { App: { addListener: async () => ({ remove() {} }) } };
      if (id === '@capacitor/push-notifications') return { PushNotifications: { addListener: async () => {}, checkPermissions: async () => ({ receive: 'granted' }) } };
      if (id === './device/OysterunDevice') return { isOysterunIOSApp: () => nativeIOS };
      if (id === '../../../notifications/notification-open-target.mjs') return { getSessionChatUrlSessionId: () => '' };
      if (id === '../../../connectivity/sha256.mjs') return { sha256Hex };
      if (id === './OysterunInAppNavigation') return { openOysterunAppPath: () => {} };
      if (id === './OysterunHostClient') {
        return {
          readOysterunPushRegistrationStatus: async () => pushStatus,
          recordOysterunRouteCNavigationDiagnostic: () => {},
          registerOysterunPushToken: async () => ({ status: 'registered' }),
          resolveOysterunIOSPushRegistrationIdentity: async () => ({ topic: 'com.oysterun.app', environment: 'production' }),
          sendOysterunPushTestNotification: async () => testResponse,
        };
      }
      throw new Error(`Unexpected dep in OysterunNotificationRuntime: ${id}`);
    },
  });
  return { runtime: module.exports, localStorage, windowObj };
}

test('U1 (CP-07): Host notification_sound_web_enabled is single truth across tabs and ignores conflicting legacy Cinny localStorage settings', () => {
  const SharedChannel = createChannelHub();
  const storageA = createStorage();
  const storageB = createStorage();
  // Seed conflicting legacy Cinny localStorage key (`isNotificationSounds: false, showNotifications: false`).
  storageA.setItem('settings', JSON.stringify({ isNotificationSounds: false, showNotifications: false }));
  storageB.setItem('settings', JSON.stringify({ isNotificationSounds: false, showNotifications: false }));

  const tabA = loadRuntime({ localStorage: storageA, BroadcastChannelCtor: SharedChannel });
  const tabB = loadRuntime({ localStorage: storageB, BroadcastChannelCtor: SharedChannel });

  // Default is true despite conflicting legacy localStorage.
  assert.equal(tabA.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, true);
  assert.equal(tabB.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, true);

  let tabBNotifications = 0;
  tabB.runtime.subscribeOysterunNotificationSoundPreferences(() => {
    tabBNotifications += 1;
  });

  // Tab A saves OFF -> Tab B updates immediately via BroadcastChannel!
  tabA.runtime.applyOysterunHostNotificationSoundPreferences({ notification_sound_web_enabled: false });
  assert.equal(tabA.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, false);
  assert.equal(tabB.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, false);
  assert.equal(tabBNotifications, 1);

  // Tab A saves ON -> Tab B updates back to ON immediately!
  tabA.runtime.applyOysterunHostNotificationSoundPreferences({ notification_sound_web_enabled: true });
  assert.equal(tabB.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, true);
  assert.equal(tabBNotifications, 2);
});

test('U2 (CP-07 & N03): HostPreferencesSurface Send test notification obeys SAVED sound switch (ignoring dirty draft & legacy settings), denies cleanly, and writes ZERO preferences', async () => {
  const runtimeSrc = compile('../src/oysterun/OysterunNotificationRuntime.ts');
  const prefsSrc = compile('../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx', true);
  const settingsSyncSrc = compile('../src/oysterun/OysterunSettingsSync.ts');

  const localStorage = createStorage();
  const sessionStorage = createStorage();
  // Conflicting legacy Cinny settings MUST be ignored!
  localStorage.setItem('settings', JSON.stringify({ isNotificationSounds: false, showNotifications: false }));

  let savedPrefs = {
    display_name: 'P870 Test Host',
    default_browse_path: '/tmp/p870',
    default_provider: 'codex',
    notification_sound_web_enabled: true,
    notification_sound_app_enabled: true,
    managed_endpoint: 'https://p870.oysterun.com',
  };
  let putCalls = 0;
  const notices = [];
  const presentedTests = [];
  let blockerPredicate = null;

  let browserPermission = 'granted';
  let browserSecure = true;

  const MockNotification = function Notification() {};
  Object.defineProperty(MockNotification, 'permission', {
    configurable: true,
    enumerable: true,
    get: () => browserPermission,
  });
  MockNotification.requestPermission = async () => browserPermission;

  const winListeners = new Map();
  const windowObj = {
    localStorage,
    sessionStorage,
    isSecureContext: true,
    Notification: MockNotification,
    location: {
      origin: 'https://p870.oysterun.com',
      host: 'p870.oysterun.com',
      hostname: 'p870.oysterun.com',
      protocol: 'https:',
      port: '',
      pathname: '/app/settings',
      search: '',
      hash: '',
      replace: () => {},
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: (k, fn) => {
      if (!winListeners.has(k)) winListeners.set(k, new Set());
      winListeners.get(k).add(fn);
    },
    removeEventListener: (k, fn) => winListeners.get(k)?.delete(fn),
    focus: () => {},
    crypto: globalThis.crypto,
  };
  const navigatorObj = {
    clipboard: { writeText: async () => {} },
  };
  const defaultsScript = {
    textContent: JSON.stringify({
      claude: { model: 'opus', reasoning_effort: 'high', permission_mode: 'acceptEdits' },
      codex: { model: 'gpt-5.4', reasoning_effort: 'high', approval_policy: 'never' },
      xai: { model: 'grok-4', reasoning_effort: '', approval_policy: 'always-approve' },
      agy: { model: 'gemini', reasoning_effort: '' },
      opencode: { model: 'opencode', reasoning_effort: '' },
    }),
  };
  const documentObj = {
    getElementById: (id) => (id === 'host-default-session-defaults-json' ? defaultsScript : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  // Load real OysterunNotificationRuntime and register unified test presenter double.
  const runtimeMod = { exports: {} };
  vm.runInNewContext(runtimeSrc, {
    module: runtimeMod,
    exports: runtimeMod.exports,
    console,
    window: windowObj,
    TextEncoder,
    URL,
    require(id) {
      if (id === '@capacitor/app') return { App: { addListener: async () => ({ remove() {} }) } };
      if (id === '@capacitor/push-notifications') return { PushNotifications: { addListener: async () => {} } };
      if (id === './device/OysterunDevice') return { isOysterunIOSApp: () => false };
      if (id === '../../../notifications/notification-open-target.mjs') return { getSessionChatUrlSessionId: () => '' };
      if (id === '../../../connectivity/sha256.mjs') return { sha256Hex };
      if (id === './OysterunInAppNavigation') return { openOysterunAppPath: () => {} };
      if (id === './OysterunHostClient') return {};
      throw new Error(`Unexpected runtime dep: ${id}`);
    },
  });
  runtimeMod.exports.setOysterunWebTestNotificationPresenter(async (input) => {
    presentedTests.push(input);
    if (input.soundEnabled) {
      capabilityMod.recordBrowserNotificationSoundStatus('played', { storage: localStorage });
    }
    return { bannerShown: true, soundPlayed: input.soundEnabled };
  });

  const settingsSyncMod = { exports: {} };
  vm.runInNewContext(settingsSyncSrc, { module: settingsSyncMod, exports: settingsSyncMod.exports });

  const stableNavigate = () => {};
  const stableSearchParams = [new URLSearchParams(), () => {}];
  const stableLocation = { pathname: '/app/settings', search: '', state: null };
  const stableLifecycle = { running: false, confirmationVisible: false, updateRevision: 0, betaUpdateRevision: 0 };
  const stableLifecycleController = { cancelUpdateConfirmation() {} };
  const stableBlocker = { state: 'unblocked', location: { key: '' }, proceed() {}, reset() {} };
  const stableSkills = {};
  const stableConfirmation = { ask: async () => false, dialog: null };

  const prefsMod = { exports: {} };
  vm.runInNewContext(prefsSrc, {
    module: prefsMod,
    exports: prefsMod.exports,
    console,
    window: windowObj,
    navigator: navigatorObj,
    document: documentObj,
    sessionStorage,
    localStorage,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-router-dom') {
        return {
          useNavigate: () => stableNavigate,
          useSearchParams: () => stableSearchParams,
          useLocation: () => stableLocation,
          useBlocker: (fn) => {
            blockerPredicate = fn;
            return stableBlocker;
          },
        };
      }
      if (id === '@capacitor/app') return { App: { getInfo: async () => ({ version: '' }) } };
      if (id === '@capacitor/core') return { Capacitor: { isNativePlatform: () => false } };
      if (id === '../../useOysterunConfirmation') return { unsavedChangesQuestion: {}, useOysterunConfirmation: () => stableConfirmation };
      if (id === '../../OysterunControls') {
        return {
          OysterunChevron: () => null,
          OysterunSwitch: ({ id: cid, checked, onChange, disabled }) =>
            React.createElement('input', { id: cid, type: 'checkbox', checked, onChange, disabled }),
        };
      }
      if (id === '../../OysterunInfoButton') return { OysterunInfoButton: () => null };
      if (id === '../../OysterunRestoreFailureText') return { oysterunRestoreFailureReason: () => '' };
      if (id === '../../oysterunUserError') return { oysterunHostActionErrorText: (_p, r) => String(r), oysterunTranslateUserError: (r) => String(r) };
      if (id === '../../device/OysterunDevice') return { isOysterunAndroidApp: () => false };
      if (id === '../../OysterunSaveFile') return { saveOysterunFile: async () => ({}) };
      if (id === './managedRelayUsageText') return { managedRelayUsageLines: () => [], managedRelayUsageStatus: () => '' };
      if (id === '../../oysterunTrafficLimit') return { getOysterunTrafficLimitHostUrl: () => '', isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_TEXT: '', OYSTERUN_TRAFFIC_LIMIT_TITLE: '' };
      if (id === '../../TrafficLimitIncreaseLine') return { TrafficLimitIncreaseLine: () => null };
      if (id === '../../formatOysterunBytes') return { formatOysterunBytes: () => '' };
      if (id === '../../../../../connectivity/managed-host-browser.mjs') return { getManagedHostConnectionStatus: () => ({}), subscribeManagedHostConnectionStatus: () => () => {} };
      if (id === '../../../../../notifications/browser-notification-capability.mjs') {
        return {
          resolveBrowserNotificationCapability: (opts) =>
            capabilityMod.resolveBrowserNotificationCapability({
              ...opts,
              windowObject: { ...windowObj, isSecureContext: browserSecure },
            }),
        };
      }
      if (id === '../../OysterunHostClient') {
        return {
          oysterunHostPageErrorText: (e) => String(e),
          requestOysterunSessionSurfaceDownload: async () => {},
          requestOysterunSessionSurface: async (path, opts) => {
            if (path === '/dev/preferences' && opts?.method === 'PUT') {
              putCalls += 1;
              const patch = JSON.parse(opts.body);
              savedPrefs = { ...savedPrefs, ...patch };
              return { preferences: { ...savedPrefs } };
            }
            if (path === '/dev/preferences') return { ...savedPrefs };
            if (path === '/providers') return { providers: [] };
            if (path === '/sessions/provider-updates') return { report: null };
            return {};
          },
        };
      }
      if (id === './ManagedCustomAddress') return { ManagedCustomAddressField: () => null };
      if (id === './HostAccountSection') return { HostAccountSection: () => null };
      if (id === './OysterunSkillsSection') return { OysterunSkillsSection: () => null, useOysterunSkills: () => stableSkills };
      if (id === '../../OysterunHostAuthBoundary') return { expireOysterunHostSession: () => {}, classifyOysterunHostRequestAuthRejection: () => null, isOysterunHostRequestSignInRejected: async () => false, useOysterunHostAuthReconnectState: () => 'connected' };
      if (id === '../../OysterunHostRestartHandoff') {
        return {
          describeHostRestartHandoff: () => ({ updateRunning: false, restartLoading: false }),
          hasOysterunLifecycleFailure: () => false,
          getOysterunUpdatePhase: () => '',
          isOysterunBetaInstallAvailable: () => false,
          isOysterunUpdateOperationBlocking: () => false,
          isOysterunUpdateOperationRunning: () => false,
          useHostRestartHandoff: () => [stableLifecycle, stableLifecycleController],
        };
      }
      if (id === '../../OysterunUpdateReminder') return { subscribeOysterunAutomaticUpdateResult: () => () => {} };
      if (id === '../../useOysterunSettingsResync') return { useOysterunSettingsResync: () => {} };
      if (id === '../../OysterunSettingsSync') return settingsSyncMod.exports;
      if (id === '../../OysterunLifecycleOverlay') return { describeOysterunLifecycleOverlay: () => null, OysterunLifecycleOverlay: () => null };
      if (id === '../../OysterunLifecycleResult') return { markOysterunLifecycleResultSeen: () => {}, OYSTERUN_RECOVERY_PROMPT_COPIED: '', readOysterunLifecycleResult: () => null };
      if (id === '../../OysterunLifecycleResultNotice') return { showOysterunLifecycleResultNotice: () => {} };
      if (id === '../../OysterunNotificationRuntime') return runtimeMod.exports;
      if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: (text, opts) => notices.push({ text, error: Boolean(opts?.error) }) };
      if (id === '../shared/SharedHostFrame') return { SharedHostFrame: ({ children }) => React.createElement('main', null, children) };
      throw new Error(`Unexpected HostPreferencesSurface dep: ${id}`);
    },
  });

  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(prefsMod.exports.HostPreferencesSurface));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });

  const findById = (id) => tree.root.find((n) => n.props?.id === id);
  const findWebSoundToggle = () => findById('host-notification-web-sound-toggle');
  const findTestButton = () => findById('host-notification-test-btn');
  const findRecheckButton = () => findById('host-notification-recheck-btn');
  const findSaveButton = () => findById('host-preferences-save-btn');

  // Case (a): Saved ON, dirty draft toggled OFF -> test plays sound (uses SAVED true), 0 PUT writes, draft stays OFF & leave blocker stays active!
  await act(async () => {
    findWebSoundToggle().props.onChange({ target: { checked: false } });
  });
  assert.equal(findWebSoundToggle().props.checked, false);
  assert.equal(blockerPredicate({ nextLocation: { pathname: '/app/sessions' } }), true, 'unsaved-leave guard active');

  await act(async () => {
    await findTestButton().props.onClick();
  });
  assert.equal(presentedTests.length, 1);
  assert.equal(presentedTests[0].soundEnabled, true, 'saved ON + dirty draft OFF -> test MUST play sound');
  assert.equal(putCalls, 0, 'Send test notification MUST perform zero /dev/preferences writes');
  assert.equal(findWebSoundToggle().props.checked, false, 'dirty draft remains OFF');
  assert.equal(blockerPredicate({ nextLocation: { pathname: '/app/sessions' } }), true, 'unsaved-leave guard remains intact');
  assert.equal(notices.at(-1).text, 'Test notification sent.');
  assert.equal(notices.at(-1).error, false);

  // Save draft (now Host SAVED = OFF)!
  await act(async () => {
    await findSaveButton().props.onClick();
  });
  assert.equal(putCalls, 1);
  assert.equal(savedPrefs.notification_sound_web_enabled, false);

  // Case (b): Saved OFF, dirty draft toggled ON -> test shows banner ONLY (soundEnabled=false), 0 PUT writes, draft stays ON & leave blocker stays active!
  await act(async () => {
    findWebSoundToggle().props.onChange({ target: { checked: true } });
  });
  assert.equal(blockerPredicate({ nextLocation: { pathname: '/app/sessions' } }), true);
  await act(async () => {
    await findTestButton().props.onClick();
  });
  assert.equal(presentedTests.length, 2);
  assert.equal(presentedTests[1].soundEnabled, false, 'saved OFF + dirty draft ON -> test MUST NOT play sound');
  assert.equal(putCalls, 1, 'still zero writes from test click');
  assert.equal(findWebSoundToggle().props.checked, true, 'dirty draft remains ON');
  assert.equal(blockerPredicate({ nextLocation: { pathname: '/app/sessions' } }), true, 'unsaved-leave guard remains intact');

  // Case (c): Save draft (now Host SAVED = ON) -> re-test plays sound!
  await act(async () => {
    await findSaveButton().props.onClick();
  });
  assert.equal(putCalls, 2);
  assert.equal(savedPrefs.notification_sound_web_enabled, true);
  await act(async () => {
    await findTestButton().props.onClick();
  });
  assert.equal(presentedTests.length, 3);
  assert.equal(presentedTests[2].soundEnabled, true, 'after saving ON, test plays sound');

  // Case (d-1): Denied permission -> P449 error notice, ZERO banner, ZERO sound, ZERO writes, dirty draft intact!
  browserPermission = 'denied';
  await act(async () => {
    findWebSoundToggle().props.onChange({ target: { checked: false } });
  });
  await act(async () => {
    await findTestButton().props.onClick();
  });
  assert.equal(presentedTests.length, 3, 'denied permission must NOT call unified test presenter (zero banner, zero sound)');
  assert.equal(notices.at(-1).error, true, 'denied permission shows P449 error notice');
  assert.equal(putCalls, 2);
  assert.equal(findWebSoundToggle().props.checked, false, 'dirty draft preserved on denied test');

  // Case (d-2): Insecure origin -> P449 error notice, ZERO banner, ZERO sound, ZERO writes!
  browserPermission = 'granted';
  browserSecure = false;
  await act(async () => {
    findRecheckButton().props.onClick();
  });
  await act(async () => {
    await findTestButton().props.onClick();
  });
  assert.equal(presentedTests.length, 3, 'insecure origin must NOT call unified test presenter (zero banner, zero sound)');
  assert.equal(notices.at(-1).error, true, 'insecure origin shows P449 error notice');
  assert.match(notices.at(-1).text, /HTTPS/);
  assert.equal(putCalls, 2);

  await act(async () => {
    tree.unmount();
  });
});

test('U3 (CP-09): Mail unread count syncs across tabs in real time on read, archive, and delete', async () => {
  const SharedChannel = createChannelHub();
  const sharedStorage = createStorage();
  const loadMailUnreadHook = () => {
    const winListeners = new Map();
    const windowObj = {
      localStorage: sharedStorage,
      addEventListener: (k, fn) => {
        if (!winListeners.has(k)) winListeners.set(k, new Set());
        winListeners.get(k).add(fn);
      },
      removeEventListener: (k, fn) => winListeners.get(k)?.delete(fn),
    };
    const mod = { exports: {} };
    vm.runInNewContext(compile('../src/oysterun/surfaces/mail/useMailUnreadCount.ts'), {
      module: mod,
      exports: mod.exports,
      window: windowObj,
      document: { addEventListener() {}, removeEventListener() {} },
      BroadcastChannel: SharedChannel,
      require(id) {
        if (id === 'react') return React;
        if (id === '../../OysterunHostClient') return { requestOysterunSessionSurface: async () => ({ unread_count: 3 }) };
        if (id === './MailNotificationAdapter') return { subscribeMailChanges: () => () => {} };
        throw new Error(`Unexpected useMailUnreadCount dep: ${id}`);
      },
    });
    return mod.exports;
  };

  const tabA = loadMailUnreadHook();
  const tabB = loadMailUnreadHook();
  let observedTabB = -1;
  function Probe() {
    observedTabB = tabB.useMailUnreadCount(true, 'other');
    return null;
  }
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(Probe));
  });

  // Tab A publishes unread=3, then read -> 2, archive -> 1, delete -> 0: Tab B updates immediately!
  for (const next of [3, 2, 1, 0]) {
    await act(async () => {
      tabA.publishMailUnreadCount(next);
    });
    assert.equal(observedTabB, next, `Tab B unread count must sync immediately to ${next}`);
  }

  await act(async () => {
    tree.unmount();
  });
});

test('U4 (Proposal §3 D1-D3): iOS Mail adapter subscribes ONLY to /notifications/mail, multi-device test does not falsely register unregistered phone, and iOS fallback sound follows Host notification_sound_app_enabled', async () => {
  // D1: MailNotificationAdapter requests ONLY `{ feeds: ['mail'] }` and OysterunWebNotifications opens ONLY `/notifications/mail`.
  const openedUrls = [];
  class FakeWS {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWS.OPEN;
      openedUrls.push(url);
    }
    close() {
      this.readyState = 3;
    }
  }
  let signedOut = false;
  let authEpoch = 1;
  const authEpochListeners = new Set();
  const signInListeners = new Set();
  const winListeners = new Map();
  const docListeners = new Map();
  const webNotifMod = { exports: {} };
  vm.runInNewContext(compile('../src/oysterun/OysterunWebNotifications.ts'), {
    module: webNotifMod,
    exports: webNotifMod.exports,
    console,
    WebSocket: FakeWS,
    URL,
    window: {
      localStorage: createStorage(),
      location: { protocol: 'https:', host: 'ios.example' },
      addEventListener: (k, fn) => {
        if (!winListeners.has(k)) winListeners.set(k, new Set());
        winListeners.get(k).add(fn);
      },
      removeEventListener: (k, fn) => winListeners.get(k)?.delete(fn),
      focus: () => {},
    },
    document: {
      visibilityState: 'visible',
      addEventListener: (k, fn) => {
        if (!docListeners.has(k)) docListeners.set(k, new Set());
        docListeners.get(k).add(fn);
      },
      removeEventListener: (k, fn) => docListeners.get(k)?.delete(fn),
    },
    navigator: {},
    require(id) {
      if (id.endsWith('notification.ogg')) return '/sound/notification.ogg';
      if (id.endsWith('notification.mp3')) return '/sound/notification.mp3';
      if (id.endsWith('host-notification-feed.mjs')) {
        return {
          createHostNotificationFeedController: (opts) =>
            feedMod.createHostNotificationFeedController({
              ...opts,
              WebSocketCtor: FakeWS,
              getLocation: () => ({ protocol: 'https:', host: 'ios.example' }),
            }),
        };
      }
      if (id.endsWith('managed-host-browser.mjs')) {
        return {
          getManagedHostConnectionStatus: () => ({ managed_host_unavailable: false }),
          subscribeManagedHostConnectionStatus: () => () => {},
          waitForManagedHostAvailability: async () => true,
        };
      }
      if (id === './OysterunHostClient') {
        return {
          getOysterunHostSignInEpoch: () => authEpoch,
          getSharedOysterunManagedFeedRevocationGuard: () => ({}),
          isOysterunHostSignedOut: () => signedOut,
          requestOysterunSessionSurface: async () => ({ notification_sound_web_enabled: true, notification_sound_app_enabled: true }),
          subscribeOysterunHostAuthEpochChange: (fn) => {
            authEpochListeners.add(fn);
            return () => authEpochListeners.delete(fn);
          },
          subscribeOysterunHostSettingsChange: () => () => {},
          subscribeOysterunHostSignInState: (fn) => {
            signInListeners.add(fn);
            return () => signInListeners.delete(fn);
          },
        };
      }
      if (id === './oysterunTrafficLimit') {
        return {
          OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit',
          OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT: 'oysterun-traffic-limit-cleared',
          isOysterunTrafficLimitActive: () => false,
        };
      }
      if (id.endsWith('web-notification-coordination.mjs')) return coordinationMod;
      if (id.endsWith('notification-open-target.mjs')) return openTargetMod;
      if (id.endsWith('browser-notification-capability.mjs')) return capabilityMod;
      if (id.endsWith('completed-unread-favicon.mjs')) return { OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH: '/oysterun.png' };
      if (id === '../app/utils/dom') return { notificationPermission: () => true };
      if (id === './OysterunCompleteMessageNotification') return { showOysterunBrowserNotification: async () => true };
      if (id === './OysterunNotificationRuntime') {
        return {
          applyOysterunHostNotificationSoundPreferences: () => {},
          getOysterunNotificationSoundPreferences: () => ({ webSoundEnabled: true, appSoundEnabled: true, loaded: true }),
          setOysterunWebTestNotificationPresenter: () => {},
        };
      }
      if (id === './OysterunSettingsSync') return { oysterunHostSettingsChangeApplies: () => true };
      if (id === './OysterunNativeWindowFocus') return { OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT: 'oysterun-native-window-focus' };
      throw new Error(`Unexpected OysterunWebNotifications dep: ${id}`);
    },
  });

  const adapterMod = { exports: {} };
  vm.runInNewContext(compile('../src/oysterun/surfaces/mail/MailNotificationAdapter.ts'), {
    module: adapterMod,
    exports: adapterMod.exports,
    queueMicrotask,
    require(id) {
      if (id === '../../OysterunWebNotifications') return webNotifMod.exports;
      throw new Error(`Unexpected MailNotificationAdapter dep: ${id}`);
    },
  });

  const stopMail = adapterMod.exports.subscribeMailChanges(() => {});
  assert.deepEqual(
    openedUrls,
    ['wss://ios.example/notifications/mail'],
    'D1: MailNotificationAdapter must open ONLY /notifications/mail (zero reply/agent WS)'
  );

  // U5 (CP-09): Logout / revocation during loss stops feeds and blocks online/focus resume()!
  for (const fn of winListeners.get('oysterun-host-remote-revoked') || []) fn({ type: 'oysterun-host-remote-revoked' });
  const countAfterRevoke = openedUrls.length;
  for (const fn of winListeners.get('online') || []) fn({ type: 'online' });
  for (const fn of winListeners.get('focus') || []) fn({ type: 'focus' });
  assert.equal(openedUrls.length, countAfterRevoke, 'revoked epoch must NEVER reconnect on online/focus resume()');

  signedOut = true;
  authEpoch += 1;
  for (const fn of signInListeners) fn(false);
  for (const fn of winListeners.get('online') || []) fn({ type: 'online' });
  assert.equal(openedUrls.length, countAfterRevoke, 'logged-out epoch must NEVER reconnect on online/focus resume()');

  stopMail();
  await Promise.resolve();

  // D2: Multi-device test returning selected_token_count=1 MUST NOT mark unregistered local phone as registered!
  const unregisteredPhone = loadRuntime({
    nativeIOS: true,
    cachedToken: '',
    pushStatus: { status: 'missing', reason: null, token_hash_prefix: null, topic: 'com.oysterun.app', environment: 'production' },
    testResponse: { status: 'sent', results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }] },
  });
  await unregisteredPhone.runtime.sendOysterunIOSPushTestNotification();
  assert.equal(
    unregisteredPhone.runtime.isOysterunIOSRemoteAPNsRegistered(),
    false,
    'D2: another device token (selected_token_count=1) must NEVER falsely mark unregistered local iPhone registered'
  );

  // Registered local phone whose cached token matches Cloud status DOES confirm registered!
  const matchingToken = 'local-iphone-token-abc';
  const matchingPrefix = createHash('sha256').update(matchingToken).digest('hex').slice(0, 8);
  const registeredPhone = loadRuntime({
    nativeIOS: true,
    cachedToken: matchingToken,
    pushStatus: { status: 'registered', reason: null, token_hash_prefix: matchingPrefix, topic: 'com.oysterun.app', environment: 'production' },
    testResponse: { status: 'sent', results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }] },
  });
  await registeredPhone.runtime.sendOysterunIOSPushTestNotification();
  assert.equal(registeredPhone.runtime.isOysterunIOSRemoteAPNsRegistered(), true);

  // D3: iOS local fallback sound follows Host notification_sound_app_enabled!
  assert.equal(unregisteredPhone.runtime.isOysterunIOSNotificationSoundEnabled(), true);
  unregisteredPhone.runtime.applyOysterunHostNotificationSoundPreferences({ notification_sound_app_enabled: false });
  assert.equal(unregisteredPhone.runtime.isOysterunIOSNotificationSoundEnabled(), false);
  unregisteredPhone.runtime.applyOysterunHostNotificationSoundPreferences({ notification_sound_app_enabled: true });
  assert.equal(unregisteredPhone.runtime.isOysterunIOSNotificationSoundEnabled(), true);
});

test('U6 (Retained Chat & Zero-Legacy-Decoupling): ClientNonUIFeatures & OysterunHostPageNotifications delegate cleanly to the single root pipeline', () => {
  const nonUi = readSrc('../src/app/pages/client/ClientNonUIFeatures.tsx');
  const hostPage = readSrc('../src/oysterun/OysterunHostPageNotifications.tsx');
  const webNotif = readSrc('../src/oysterun/OysterunWebNotifications.ts');

  assert.doesNotMatch(nonUi, /<audio\b/, 'ClientNonUIFeatures must not mount a duplicate <audio> element');
  assert.doesNotMatch(nonUi, /isNotificationSounds/, 'ClientNonUIFeatures must not read legacy isNotificationSounds');
  assert.doesNotMatch(nonUi, /showNotifications/, 'ClientNonUIFeatures must not read legacy showNotifications');
  assert.doesNotMatch(nonUi, /subscribeOysterunHostNotificationFeeds/, 'ClientNonUIFeatures must not open a second feed subscription');
  assert.match(nonUi, /dispatchOysterunWebNotification\(/, 'ClientNonUIFeatures delegates Web replies to unified pipeline');

  assert.doesNotMatch(hostPage, /new Audio\(/, 'OysterunHostPageNotifications must not construct a duplicate Audio element');
  assert.doesNotMatch(hostPage, /isNotificationSounds|showNotifications/, 'OysterunHostPageNotifications must not read legacy Cinny settings');
  assert.match(hostPage, /startOysterunNotificationPreferencesSync\(\)/);
  assert.match(hostPage, /dispatchOysterunWebNotification\(/);

  assert.match(webNotif, /notification\.ogg/);
  assert.match(webNotif, /notification\.mp3/);
  assert.match(webNotif, /OYSTERUN_TRAFFIC_LIMIT_EVENT/);
  assert.match(webNotif, /OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT/);
  assert.match(webNotif, /setOysterunWebTestNotificationPresenter/);
});
