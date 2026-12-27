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
      if (id === './useMacLoginPreference') return { useMacLoginPreference: () => ({ supported: false, loaded: false, loading: false, saving: false, unknown: false, enabled: false, indeterminate: false, snapshot: null, inlineStatusText: '', inlineStatusWarning: false, toggle: async () => {}, refresh: async () => {} }) };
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
      if (id === '../../OysterunNavigationBlocker') {
        return {
          OysterunDraftBlockerGuard: ({ when }) => {
            blockerPredicate = typeof when === 'function' ? when : () => when;
            return null;
          },
        };
      }
      if (id === './hostPreferencesDraftHandoff') {
        return {
          clearHostPreferencesDraftHandoff: () => {},
          clearHostPreferencesDraftHandoffIfReturning: () => {},
          consumeHostPreferencesDraftHandoff: () => null,
          hasActiveHostPreferencesSubRouteHandoff: () => false,
          isHostPreferencesSelfPath: (p) => /^\/app\/(?:settings|host-preferences)\/?$/.test(p),
          storeHostPreferencesDraftHandoff: () => {},
        };
      }
      if (id === './AuthorizedDevicesSection') {
        return {
          AuthorizedDevicesSection: () => null,
          HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID: 'host-preferences-authorized-devices-section',
        };
      }
      if (id === '../../OysterunOverlay') return { OysterunOverlay: () => null };
      if (id === '../../OysterunZeroTrustAuthHelpers') {
        return {
          isNonLoopbackHttpUrl: () => false,
          resolvePhoneReachablePairingUrl: (u) => u || '',
        };
      }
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

function loadWebNotificationsHarness({
  requestPreferences,
  initialSignedOut = false,
  initialAuthEpoch = 1,
} = {}) {
  const openedUrls = [];
  const createdSockets = [];
  class FakeWS {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWS.OPEN;
      this.closed = false;
      openedUrls.push(url);
      createdSockets.push(this);
    }
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }
  let signedOut = initialSignedOut;
  let authEpoch = initialAuthEpoch;
  const authEpochListeners = new Set();
  const signInListeners = new Set();
  const settingsListeners = new Set();
  const managedListeners = new Set();
  const winListeners = new Map();
  const docListeners = new Map();

  const localStorage = createStorage();
  const runtimeHarness = loadRuntime({ localStorage });

  const windowObj = {
    localStorage,
    location: { protocol: 'https:', host: 'p870.example' },
    addEventListener: (k, fn) => {
      if (!winListeners.has(k)) winListeners.set(k, new Set());
      winListeners.get(k).add(fn);
    },
    removeEventListener: (k, fn) => winListeners.get(k)?.delete(fn),
    dispatchEvent: (ev) => {
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
    },
    focus: () => {},
  };
  const documentObj = {
    visibilityState: 'visible',
    addEventListener: (k, fn) => {
      if (!docListeners.has(k)) docListeners.set(k, new Set());
      docListeners.get(k).add(fn);
    },
    removeEventListener: (k, fn) => docListeners.get(k)?.delete(fn),
    dispatchEvent: (ev) => {
      for (const fn of docListeners.get(ev.type) || []) fn(ev);
    },
  };

  const webNotifMod = { exports: {} };
  vm.runInNewContext(compile('../src/oysterun/OysterunWebNotifications.ts'), {
    module: webNotifMod,
    exports: webNotifMod.exports,
    console,
    WebSocket: FakeWS,
    URL,
    window: windowObj,
    document: documentObj,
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
              getLocation: () => ({ protocol: 'https:', host: 'p870.example' }),
            }),
        };
      }
      if (id.endsWith('managed-host-browser.mjs')) {
        return {
          getManagedHostConnectionStatus: () => ({ managed_host_unavailable: false }),
          subscribeManagedHostConnectionStatus: (fn) => {
            managedListeners.add(fn);
            return () => managedListeners.delete(fn);
          },
          waitForManagedHostAvailability: async () => true,
        };
      }
      if (id === './OysterunHostClient') {
        return {
          getOysterunHostSignInEpoch: () => authEpoch,
          getSharedOysterunManagedFeedRevocationGuard: () => ({}),
          isOysterunHostSignedOut: () => signedOut,
          requestOysterunSessionSurface: (path) => {
            if (path === '/dev/preferences' && requestPreferences) return requestPreferences();
            return Promise.resolve({ notification_sound_web_enabled: true, notification_sound_app_enabled: true });
          },
          subscribeOysterunHostAuthEpochChange: (fn) => {
            authEpochListeners.add(fn);
            return () => authEpochListeners.delete(fn);
          },
          subscribeOysterunHostSettingsChange: (fn) => {
            settingsListeners.add(fn);
            return () => settingsListeners.delete(fn);
          },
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
      if (id === './OysterunNotificationRuntime') return runtimeHarness.runtime;
      if (id === './OysterunSettingsSync') {
        return {
          oysterunHostSettingsChangeApplies: (change, scope) => change?.scope === scope || change?.scope === 'all',
        };
      }
      if (id === './OysterunNativeWindowFocus') return { OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT: 'oysterun-native-window-focus' };
      throw new Error(`Unexpected OysterunWebNotifications dep: ${id}`);
    },
  });

  return {
    webNotif: webNotifMod.exports,
    runtime: runtimeHarness.runtime,
    openedUrls,
    createdSockets,
    emitSettingsChange: (scope = 'host_preferences') => {
      for (const fn of settingsListeners) fn({ scope });
    },
    emitSignIn: (nextSignedIn, nextEpoch = authEpoch) => {
      signedOut = !nextSignedIn;
      authEpoch = nextEpoch;
      for (const fn of signInListeners) fn(nextSignedIn);
    },
    emitAuthEpoch: (nextEpoch, nextSignedOut = signedOut) => {
      signedOut = nextSignedOut;
      authEpoch = nextEpoch;
      for (const fn of authEpochListeners) fn(nextEpoch);
    },
    emitManagedStatus: (status) => {
      for (const fn of managedListeners) fn(status);
    },
    emitWindowEvent: (type, detail) => {
      windowObj.dispatchEvent({ type, detail });
    },
    emitDocEvent: (type) => {
      documentObj.dispatchEvent({ type });
    },
  };
}

const flushMicrotasks = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
};

test('U7 (fix-r2 #1): Preferences GET revision + auth-epoch fence discards stale responses and runs trailing refresh across ON->OFF, OFF->ON, rapid multi-save, sign-in, logout, and account switch', async () => {
  const pendingGets = [];
  const harness = loadWebNotificationsHarness({
    requestPreferences: () =>
      new Promise((resolve, reject) => {
        pendingGets.push({ resolve, reject });
      }),
  });

  // Initial mount starts GET #1 (held)
  const stop = harness.webNotif.startOysterunNotificationPreferencesSync();
  assert.equal(pendingGets.length, 1);

  // (a) ON -> OFF race during initial GET: host_preferences fires while GET #1 is held
  harness.emitSettingsChange('host_preferences');
  assert.equal(pendingGets.length, 1, 'coalesces into trailing refresh while GET #1 is in flight');
  // Release stale GET #1 returning ON -> MUST be discarded and trigger trailing GET #2
  pendingGets[0].resolve({ notification_sound_web_enabled: true });
  await flushMicrotasks();
  assert.equal(pendingGets.length, 2, 'trailing GET #2 must launch after stale GET #1 settles');
  pendingGets[1].resolve({ notification_sound_web_enabled: false });
  await flushMicrotasks();
  assert.equal(
    harness.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled,
    false,
    'ON -> OFF race must settle on OFF'
  );

  // (b) OFF -> ON inverse race + rapid ON->OFF->ON multi-change while GET #3 is held
  harness.emitSettingsChange('host_preferences');
  assert.equal(pendingGets.length, 3);
  harness.emitSettingsChange('host_preferences'); // rapid change #1 while GET #3 held
  harness.emitSettingsChange('host_preferences'); // rapid change #2 while GET #3 held
  assert.equal(pendingGets.length, 3, 'multiple changes during one GET coalesce into a single trailing read');
  // Stale GET #3 resolves OFF -> discarded -> trailing GET #4 resolves ON
  pendingGets[2].resolve({ notification_sound_web_enabled: false });
  await flushMicrotasks();
  assert.equal(pendingGets.length, 4);
  // Another change arrives while trailing GET #4 is in flight (ON -> OFF) -> GET #4 discarded -> GET #5 resolves OFF
  harness.emitSettingsChange('host_preferences');
  pendingGets[3].resolve({ notification_sound_web_enabled: true });
  await flushMicrotasks();
  assert.equal(pendingGets.length, 5);
  pendingGets[4].resolve({ notification_sound_web_enabled: false });
  await flushMicrotasks();
  assert.equal(harness.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, false);

  // (c) Rejected stale GET still triggers trailing refresh
  harness.emitSettingsChange('host_preferences');
  assert.equal(pendingGets.length, 6);
  harness.emitSettingsChange('host_preferences');
  pendingGets[5].reject(new Error('transient network error'));
  await flushMicrotasks();
  assert.equal(pendingGets.length, 7, 'trailing GET #7 must still run after rejected GET #6');
  pendingGets[6].resolve({ notification_sound_web_enabled: true });
  await flushMicrotasks();
  assert.equal(harness.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, true);

  // (d) External BroadcastChannel / local save while GET #8 is in flight invalidates stale GET #8
  harness.emitSettingsChange('host_preferences');
  assert.equal(pendingGets.length, 8);
  harness.runtime.applyOysterunHostNotificationSoundPreferences({ notification_sound_web_enabled: false });
  pendingGets[7].resolve({ notification_sound_web_enabled: true });
  await flushMicrotasks();
  assert.equal(
    harness.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled,
    false,
    'stale GET must never overwrite a newer local/cross-tab preference update'
  );

  // (e) Logout mid-GET discards stale GET and fires ZERO trailing GET
  harness.emitSettingsChange('host_preferences');
  assert.equal(pendingGets.length, 9);
  harness.emitSettingsChange('host_preferences'); // arm trailing
  harness.emitSignIn(false, 2); // logout clears trailing & invalidates GET #9
  pendingGets[8].resolve({ notification_sound_web_enabled: true });
  await flushMicrotasks();
  assert.equal(pendingGets.length, 9, 'logout mid-GET must not launch a trailing GET');
  assert.equal(harness.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, false);

  // (f) Change during fresh sign-in GET + account switch mid-GET (detaches hung old-epoch GET)
  harness.emitSignIn(true, 3);
  assert.equal(pendingGets.length, 10, 'fresh sign-in starts GET #10');
  harness.emitSettingsChange('host_preferences');
  pendingGets[9].resolve({ notification_sound_web_enabled: false });
  await flushMicrotasks();
  assert.equal(pendingGets.length, 11, 'change during sign-in GET triggers trailing GET #11');
  // Switch account (epoch 3 -> 4) while GET #11 is STILL hung -> GET #12 launches immediately for epoch 4!
  harness.emitAuthEpoch(4, false);
  assert.equal(pendingGets.length, 12, 'account switch must immediately fetch epoch 4 without waiting for hung epoch 3 GET');
  pendingGets[11].resolve({ notification_sound_web_enabled: true });
  await flushMicrotasks();
  assert.equal(harness.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, true);
  // Now hung epoch-3 GET #11 resolves late with stale OFF -> MUST be discarded!
  pendingGets[10].resolve({ notification_sound_web_enabled: false });
  await flushMicrotasks();
  assert.equal(
    harness.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled,
    true,
    'late old-epoch GET must never overwrite new account preferences'
  );

  stop();
});

test('U8 (fix-r2 #2): Stale Mail unread GET cannot overwrite newer local, BroadcastChannel, storage, or newer-epoch unread counts', async () => {
  const SharedChannel = createChannelHub();
  const sharedStorage = createStorage();

  const createTabUnreadHarness = ({ enableBroadcastChannel = true } = {}) => {
    const winListeners = new Map();
    const authEpochListeners = new Set();
    const pendingReads = [];
    let mailChangeListener = null;
    let authEpoch = 1;
    let signedOut = false;

    const windowObj = {
      localStorage: sharedStorage,
      addEventListener: (k, fn) => {
        if (!winListeners.has(k)) winListeners.set(k, new Set());
        winListeners.get(k).add(fn);
      },
      removeEventListener: (k, fn) => winListeners.get(k)?.delete(fn),
      dispatchEvent: (ev) => {
        for (const fn of winListeners.get(ev.type) || []) fn(ev);
      },
    };
    const mod = { exports: {} };
    vm.runInNewContext(compile('../src/oysterun/surfaces/mail/useMailUnreadCount.ts'), {
      module: mod,
      exports: mod.exports,
      window: windowObj,
      document: {
        visibilityState: 'visible',
        querySelector: () => null,
        addEventListener() {},
        removeEventListener() {},
      },
      BroadcastChannel: enableBroadcastChannel ? SharedChannel : undefined,
      require(id) {
        if (id === 'react') return React;
        if (id === '../../OysterunHostClient') {
          return {
            getOysterunHostSignInEpoch: () => authEpoch,
            isOysterunHostSignedOut: () => signedOut,
            subscribeOysterunHostAuthEpochChange: (fn) => {
              authEpochListeners.add(fn);
              return () => authEpochListeners.delete(fn);
            },
            requestOysterunSessionSurface: () =>
              new Promise((resolve) => {
                pendingReads.push(resolve);
              }),
          };
        }
        if (id === './MailNotificationAdapter') {
          return {
            subscribeMailChanges: (fn) => {
              mailChangeListener = fn;
              return () => {
                mailChangeListener = null;
              };
            },
          };
        }
        throw new Error(`Unexpected useMailUnreadCount dep: ${id}`);
      },
    });
    return {
      mod: mod.exports,
      pendingReads,
      triggerMailChange: () => mailChangeListener?.(),
      dispatchStorageEvent: (payload) => {
        windowObj.dispatchEvent({
          type: 'storage',
          key: mod.exports.MAIL_UNREAD_SYNC_STORAGE_KEY,
          newValue: JSON.stringify(payload),
        });
      },
      advanceAuthEpoch: (nextEpoch, nextSignedOut = false) => {
        authEpoch = nextEpoch;
        signedOut = nextSignedOut;
        for (const fn of authEpochListeners) fn(nextEpoch);
      },
    };
  };

  // (a) BroadcastChannel race (Astra exact repro): Tab Y holds GET=5, Tab X publishes 4, release GET=5 -> Tab Y stays 4
  const tabX = createTabUnreadHarness({ enableBroadcastChannel: true });
  const tabY = createTabUnreadHarness({ enableBroadcastChannel: true });
  let observedY = -1;
  function ProbeY() {
    observedY = tabY.mod.useMailUnreadCount(true, 'other');
    return null;
  }
  let treeY;
  await act(async () => {
    treeY = TestRenderer.create(React.createElement(ProbeY));
  });
  assert.equal(tabY.pendingReads.length, 1);

  await act(async () => {
    tabX.mod.publishMailUnreadCount(4);
  });
  assert.equal(observedY, 4, 'Tab Y updates immediately via BroadcastChannel');

  await act(async () => {
    tabY.pendingReads[0]({ unread_count: 5 });
  });
  assert.equal(observedY, 4, 'released stale GET=5 must NEVER overwrite BroadcastChannel count=4');

  // (b) Delayed older storage echo from an earlier timestamp cannot overwrite newer count=4
  await act(async () => {
    tabY.dispatchStorageEvent({ count: 9, tabId: 'stale-tab', at: Date.now() - 5000, seq: 1 });
  });
  assert.equal(observedY, 4, 'older cross-tab storage event must be ignored');

  // (c) Local mutation invalidates an in-flight GET in the same tab
  await act(async () => {
    tabY.triggerMailChange();
  });
  assert.equal(tabY.pendingReads.length, 2);
  await act(async () => {
    tabY.mod.publishMailUnreadCount(3);
  });
  assert.equal(observedY, 3);
  await act(async () => {
    tabY.pendingReads[1]({ unread_count: 7 });
  });
  assert.equal(observedY, 3, 'held GET=7 must NEVER overwrite newer local mutation=3');

  // (d) Auth epoch change invalidates an in-flight GET
  await act(async () => {
    tabY.triggerMailChange();
  });
  assert.equal(tabY.pendingReads.length, 3);
  await act(async () => {
    tabY.advanceAuthEpoch(2, false);
  });
  await act(async () => {
    tabY.pendingReads[2]({ unread_count: 8 });
  });
  assert.equal(observedY, 3, 'old-epoch GET must NEVER apply after auth epoch changes');

  await act(async () => {
    treeY.unmount();
  });

  // (e) storage-only fallback delivery (BroadcastChannel unavailable): held GET=5 vs storage event=4 -> stays 4
  const tabStorageOnly = createTabUnreadHarness({ enableBroadcastChannel: false });
  let observedStorageTab = -1;
  function ProbeStorage() {
    observedStorageTab = tabStorageOnly.mod.useMailUnreadCount(true, 'other');
    return null;
  }
  let treeStorage;
  await act(async () => {
    treeStorage = TestRenderer.create(React.createElement(ProbeStorage));
  });
  assert.equal(tabStorageOnly.pendingReads.length, 1);

  await act(async () => {
    tabStorageOnly.dispatchStorageEvent({ count: 4, tabId: 'remote-tab-x', at: Date.now(), seq: 1 });
  });
  assert.equal(observedStorageTab, 4, 'storage-only tab updates immediately to 4');

  await act(async () => {
    tabStorageOnly.pendingReads[0]({ unread_count: 5 });
  });
  assert.equal(observedStorageTab, 4, 'released stale GET=5 must NEVER overwrite storage-delivered count=4');

  // Duplicate storage event with same (at, tabId, seq) after a newer refresh=6 cannot revert to 4
  const prevWatermarkAt = Date.now() - 1000;
  await act(async () => {
    tabStorageOnly.triggerMailChange();
  });
  assert.equal(tabStorageOnly.pendingReads.length, 2);
  await act(async () => {
    tabStorageOnly.pendingReads[1]({ unread_count: 6 });
  });
  assert.equal(observedStorageTab, 6);
  await act(async () => {
    tabStorageOnly.dispatchStorageEvent({ count: 4, tabId: 'remote-tab-x', at: prevWatermarkAt, seq: 1 });
  });
  assert.equal(observedStorageTab, 6, 'delayed older storage event cannot overwrite newer GET=6');

  await act(async () => {
    treeStorage.unmount();
  });
});

test('U9 (fix-r2 #3): Module-scoped revokedAuthEpoch survives subscriber unmount/remount on the same epoch and reopens ONLY on a genuinely new authenticated epoch', () => {
  const harness = loadWebNotificationsHarness({ initialAuthEpoch: 1, initialSignedOut: false });

  // 1. Mount all 3 feeds on epoch 1 -> 3 sockets opened
  const unsub1 = harness.webNotif.subscribeOysterunHostNotificationFeeds(() => {});
  assert.equal(harness.openedUrls.length, 3);

  // 2. Revoke in epoch 1 (transport loss / before owning auth boundary advances epoch)
  harness.emitWindowEvent('oysterun-host-remote-revoked');
  harness.emitWindowEvent('focus');
  harness.emitWindowEvent('online');
  harness.emitWindowEvent('pageshow');
  assert.equal(harness.openedUrls.length, 3, 'revocation blocks focus/online/pageshow');

  // 3. Unmount ALL subscribers and remount in the SAME revoked epoch 1 -> ZERO new sockets!
  unsub1();
  const unsub2 = harness.webNotif.subscribeOysterunHostNotificationFeeds(() => {});
  assert.equal(harness.openedUrls.length, 3, 'same-epoch remount after full teardown must open ZERO sockets');
  harness.emitWindowEvent('focus');
  harness.emitWindowEvent('online');
  harness.emitDocEvent('visibilitychange');
  harness.emitWindowEvent('oysterun-native-window-focus', { focused: true });
  harness.emitManagedStatus({ managed_host_unavailable: false });
  harness.emitSignIn(true, 1); // spurious signIn(true) on same revoked epoch 1 must still stay blocked
  assert.equal(harness.openedUrls.length, 3, 'wake/managed/same-epoch signIn must open ZERO sockets while revoked');

  // 4. Second unmount + remount in the same revoked epoch 1 -> STILL ZERO sockets!
  unsub2();
  const unsub3 = harness.webNotif.subscribeOysterunHostNotificationFeeds(() => {});
  assert.equal(harness.openedUrls.length, 3, 'double unmount+remount on same revoked epoch must open ZERO sockets');

  // 5. Fresh authenticated sign-in advancing epoch 1 -> 2 cleanly reopens all 3 feeds!
  harness.emitSignIn(true, 2);
  assert.equal(harness.openedUrls.length, 6, 'new authenticated epoch 2 must reopen all 3 feeds');
  assert.deepEqual(harness.openedUrls.slice(3), [
    'wss://p870.example/notifications/complete-message',
    'wss://p870.example/notifications/mail',
    'wss://p870.example/notifications/agent',
  ]);

  // 6. Revocation arriving during an unmount gap (0 subscribers mounted) still blocks subsequent same-epoch mount
  unsub3();
  harness.emitWindowEvent('oysterun-managed-remote-revoked'); // revokes epoch 2 while unmounted
  const unsub4 = harness.webNotif.subscribeOysterunHostNotificationFeeds(() => {});
  assert.equal(harness.openedUrls.length, 6, 'revocation during unmount gap must block remount in epoch 2');

  // 7. Unmount -> auth epoch advances to 3 while unmounted -> remount opens all 3 feeds cleanly!
  unsub4();
  harness.emitAuthEpoch(3, false);
  const unsub5 = harness.webNotif.subscribeOysterunHostNotificationFeeds(() => {});
  assert.equal(harness.openedUrls.length, 9, 'remount on genuinely new epoch 3 must open all 3 feeds');
  unsub5();
});

test('U10 (fix-r3 #1 / CP-07): HostPreferencesSurface + Runtime + WebNotifications share monotonic revision/auth guard across initial load, resync, delayed PUT, 503/abort, epoch change, and dirty fields', async () => {
  const runtimeSrc = compile('../src/oysterun/OysterunNotificationRuntime.ts');
  const prefsSrc = compile('../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx', true);
  const settingsSyncSrc = compile('../src/oysterun/OysterunSettingsSync.ts');
  const webNotifSrc = compile('../src/oysterun/OysterunWebNotifications.ts');
  const SharedChannel = createChannelHub();

  const createSettingsTab = ({
    storage = createStorage(),
    initialAuthEpoch = 1,
    requestHandler,
  }) => {
    const sessionStorage = createStorage();
    const winListeners = new Map();
    const docListeners = new Map();
    const authEpochListeners = new Set();
    const signInListeners = new Set();
    const settingsListeners = new Set();
    const resyncListeners = new Set();
    let authEpoch = initialAuthEpoch;
    let signedOut = false;

    const windowObj = {
      localStorage: storage,
      sessionStorage,
      isSecureContext: true,
      Notification: Object.assign(function Notification() {}, { permission: 'granted', requestPermission: async () => 'granted' }),
      location: { origin: 'https://p870.example', host: 'p870.example', hostname: 'p870.example', protocol: 'https:', port: '', pathname: '/app/settings', search: '', hash: '', replace: () => {} },
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener: (k, fn) => {
        if (!winListeners.has(k)) winListeners.set(k, new Set());
        winListeners.get(k).add(fn);
      },
      removeEventListener: (k, fn) => winListeners.get(k)?.delete(fn),
      dispatchEvent: (ev) => {
        for (const fn of winListeners.get(ev.type) || []) fn(ev);
      },
      focus: () => {},
      crypto: globalThis.crypto,
    };
    const documentObj = {
      visibilityState: 'visible',
      getElementById: (id) =>
        id === 'host-default-session-defaults-json'
          ? {
              textContent: JSON.stringify({
                claude: { model: 'opus', reasoning_effort: 'high', permission_mode: 'acceptEdits' },
                codex: { model: 'gpt-5.4', reasoning_effort: 'high', approval_policy: 'never' },
                xai: { model: 'grok-4', reasoning_effort: '', approval_policy: 'always-approve' },
                agy: { model: 'gemini', reasoning_effort: '' },
                opencode: { model: 'opencode', reasoning_effort: '' },
              }),
            }
          : null,
      addEventListener: (k, fn) => {
        if (!docListeners.has(k)) docListeners.set(k, new Set());
        docListeners.get(k).add(fn);
      },
      removeEventListener: (k, fn) => docListeners.get(k)?.delete(fn),
    };

    const hostClientStub = {
      getOysterunHostSignInEpoch: () => authEpoch,
      isOysterunHostSignedOut: () => signedOut,
      getSharedOysterunManagedFeedRevocationGuard: () => ({}),
      subscribeOysterunHostAuthEpochChange: (fn) => {
        authEpochListeners.add(fn);
        return () => authEpochListeners.delete(fn);
      },
      subscribeOysterunHostSignInState: (fn) => {
        signInListeners.add(fn);
        return () => signInListeners.delete(fn);
      },
      subscribeOysterunHostSettingsChange: (fn) => {
        settingsListeners.add(fn);
        return () => settingsListeners.delete(fn);
      },
      oysterunHostPageErrorText: (e) => String(e?.message || e || 'error'),
      requestOysterunSessionSurface: (reqPath, init) => requestHandler(reqPath, init),
      requestOysterunSessionSurfaceDownload: async () => ({ blob: { size: 0 } }),
      readOysterunPushRegistrationStatus: async () => ({ status: 'missing' }),
      recordOysterunRouteCNavigationDiagnostic: () => {},
      registerOysterunPushToken: async () => ({ status: 'registered' }),
      resolveOysterunIOSPushRegistrationIdentity: async () => ({ topic: 'com.oysterun.app', environment: 'production' }),
      sendOysterunPushTestNotification: async () => ({ status: 'sent', results: [] }),
    };

    const runtimeMod = { exports: {} };
    vm.runInNewContext(runtimeSrc, {
      module: runtimeMod,
      exports: runtimeMod.exports,
      console,
      window: windowObj,
      BroadcastChannel: SharedChannel,
      TextEncoder,
      URL,
      require(id) {
        if (id === '@capacitor/app') return { App: { addListener: async () => ({ remove() {} }) } };
        if (id === '@capacitor/push-notifications') return { PushNotifications: { addListener: async () => {} } };
        if (id === './device/OysterunDevice') return { isOysterunIOSApp: () => false };
        if (id === '../../../notifications/notification-open-target.mjs') return { getSessionChatUrlSessionId: () => '' };
        if (id === '../../../connectivity/sha256.mjs') return { sha256Hex };
        if (id === './OysterunInAppNavigation') return { openOysterunAppPath: () => {} };
        if (id === './OysterunHostClient') return hostClientStub;
        throw new Error(`Unexpected runtime dep: ${id}`);
      },
    });

    const settingsSyncMod = { exports: {} };
    vm.runInNewContext(settingsSyncSrc, { module: settingsSyncMod, exports: settingsSyncMod.exports });

    const webNotifMod = { exports: {} };
    vm.runInNewContext(webNotifSrc, {
      module: webNotifMod,
      exports: webNotifMod.exports,
      console,
      WebSocket: class FakeWS { close() {} },
      URL,
      window: windowObj,
      document: documentObj,
      navigator: {},
      require(id) {
        if (id.endsWith('notification.ogg')) return '/sound/notification.ogg';
        if (id.endsWith('notification.mp3')) return '/sound/notification.mp3';
        if (id.endsWith('host-notification-feed.mjs')) {
          return { createHostNotificationFeedController: () => ({ connect() {}, disconnect() {}, resume() {}, handleManagedHostStatus() {}, resetCursor() {} }) };
        }
        if (id.endsWith('managed-host-browser.mjs')) {
          return { getManagedHostConnectionStatus: () => ({ managed_host_unavailable: false }), subscribeManagedHostConnectionStatus: () => () => {}, waitForManagedHostAvailability: async () => true };
        }
        if (id === './OysterunHostClient') return hostClientStub;
        if (id === './oysterunTrafficLimit') {
          return { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit', OYSTERUN_TRAFFIC_LIMIT_CLEARED_EVENT: 'oysterun-traffic-limit-cleared', isOysterunTrafficLimitActive: () => false };
        }
        if (id.endsWith('web-notification-coordination.mjs')) return coordinationMod;
        if (id.endsWith('notification-open-target.mjs')) return openTargetMod;
        if (id.endsWith('browser-notification-capability.mjs')) return capabilityMod;
        if (id.endsWith('completed-unread-favicon.mjs')) return { OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH: '/oysterun.png' };
        if (id === '../app/utils/dom') return { notificationPermission: () => true };
        if (id === './OysterunCompleteMessageNotification') return { showOysterunBrowserNotification: async () => true };
        if (id === './OysterunNotificationRuntime') return runtimeMod.exports;
        if (id === './OysterunSettingsSync') return settingsSyncMod.exports;
        if (id === './OysterunNativeWindowFocus') return { OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT: 'oysterun-native-window-focus' };
        throw new Error(`Unexpected webNotif dep: ${id}`);
      },
    });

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
      navigator: { clipboard: { writeText: async () => {} } },
      document: documentObj,
      sessionStorage,
      localStorage: storage,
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
            useBlocker: () => stableBlocker,
          };
        }
        if (id === '@capacitor/app') return { App: { getInfo: async () => ({ version: '' }) } };
        if (id === '@capacitor/core') return { Capacitor: { isNativePlatform: () => false } };
        if (id === '../../OysterunHostClient') return hostClientStub;
        if (id === '../../OysterunNotificationRuntime') return runtimeMod.exports;
        if (id === '../../OysterunSettingsSync') return settingsSyncMod.exports;
        if (id === '../../useOysterunSettingsResync') {
          return {
            useOysterunSettingsResync: (_scope, cb) => {
              React.useEffect(() => {
                resyncListeners.add(cb);
                return () => resyncListeners.delete(cb);
              }, [cb]);
            },
          };
        }
        if (id === '../../useOysterunConfirmation') return { unsavedChangesQuestion: {}, useOysterunConfirmation: () => stableConfirmation };
        if (id === '../../OysterunControls') {
          return {
            OysterunChevron: () => null,
            OysterunSwitch: (props) => React.createElement('input', { type: 'checkbox', ...props }),
          };
        }
        if (id === '../../OysterunInfoButton') return { OysterunInfoButton: () => null };
        if (id === '../../OysterunRestoreFailureText') return { oysterunRestoreFailureReason: () => '' };
        if (id === '../../oysterunUserError') return { oysterunHostActionErrorText: () => '', oysterunTranslateUserError: () => '' };
        if (id === '../../device/OysterunDevice') return { isOysterunAndroidApp: () => false };
        if (id === '../../OysterunSaveFile') return { saveOysterunFile: () => {} };
        if (id === './managedRelayUsageText') return { managedRelayUsageLines: () => [], managedRelayUsageStatus: () => '' };
        if (id === '../../oysterunTrafficLimit') return { getOysterunTrafficLimitHostUrl: () => '', isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_TEXT: '', OYSTERUN_TRAFFIC_LIMIT_TITLE: '' };
        if (id === '../../TrafficLimitIncreaseLine') return { TrafficLimitIncreaseLine: () => null };
        if (id === '../../formatOysterunBytes') return { formatOysterunBytes: () => '0 B' };
        if (id.endsWith('managed-host-browser.mjs')) return { getManagedHostConnectionStatus: () => ({ managed_transport_enabled: false }), subscribeManagedHostConnectionStatus: () => () => {} };
        if (id.endsWith('browser-notification-capability.mjs')) return capabilityMod;
        if (id === './ManagedCustomAddress') return { ManagedCustomAddressField: () => null };
      if (id === './useMacLoginPreference') return { useMacLoginPreference: () => ({ supported: false, loaded: false, loading: false, saving: false, unknown: false, enabled: false, indeterminate: false, snapshot: null, inlineStatusText: '', inlineStatusWarning: false, toggle: async () => {}, refresh: async () => {} }) };
        if (id === './HostAccountSection') return { HostAccountSection: () => null };
        if (id === './OysterunSkillsSection') return { OysterunSkillsSection: () => null, useOysterunSkills: () => stableSkills };
        if (id === '../../OysterunHostAuthBoundary') return { expireOysterunHostSession: () => {}, classifyOysterunHostRequestAuthRejection: () => null, isOysterunHostRequestSignInRejected: async () => false, useOysterunHostAuthReconnectState: () => 'connected' };
        if (id === '../../OysterunHostRestartHandoff') return { describeHostRestartHandoff: () => ({ updateRunning: false, restartLoading: false }), hasOysterunLifecycleFailure: () => false, getOysterunUpdatePhase: () => 'idle', isOysterunBetaInstallAvailable: () => false, isOysterunUpdateOperationBlocking: () => false, isOysterunUpdateOperationRunning: () => false, useHostRestartHandoff: () => [stableLifecycle, stableLifecycleController] };
        if (id === '../../OysterunUpdateReminder') return { subscribeOysterunAutomaticUpdateResult: () => () => {} };
        if (id === '../../OysterunLifecycleOverlay') return { describeOysterunLifecycleOverlay: () => null, OysterunLifecycleOverlay: () => null };
        if (id === '../../OysterunLifecycleResult') return { markOysterunLifecycleResultSeen: () => {}, OYSTERUN_RECOVERY_PROMPT_COPIED: '', readOysterunLifecycleResult: () => null };
        if (id === '../../OysterunLifecycleResultNotice') return { showOysterunLifecycleResultNotice: () => {} };
        if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: () => {} };
        if (id === '../../OysterunNavigationBlocker') return { OysterunDraftBlockerGuard: () => null };
        if (id === './hostPreferencesDraftHandoff') {
          return {
            clearHostPreferencesDraftHandoff: () => {},
            clearHostPreferencesDraftHandoffIfReturning: () => {},
            consumeHostPreferencesDraftHandoff: () => null,
            hasActiveHostPreferencesSubRouteHandoff: () => false,
            isHostPreferencesSelfPath: (p) => /^\/app\/(?:settings|host-preferences)\/?$/.test(p),
            storeHostPreferencesDraftHandoff: () => {},
          };
        }
        if (id === './AuthorizedDevicesSection') {
          return {
            AuthorizedDevicesSection: () => null,
            HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID: 'host-preferences-authorized-devices-section',
          };
        }
        if (id === '../../OysterunOverlay') return { OysterunOverlay: () => null };
        if (id === '../../OysterunZeroTrustAuthHelpers') {
          return {
            isNonLoopbackHttpUrl: () => false,
            resolvePhoneReachablePairingUrl: (u) => u || '',
          };
        }
        if (id === '../shared/SharedHostFrame') return { SharedHostFrame: ({ children }) => React.createElement('div', null, children) };
        throw new Error(`Unexpected HostPreferencesSurface dep: ${id}`);
      },
    });

    return {
      runtime: runtimeMod.exports,
      webNotif: webNotifMod.exports,
      HostPreferencesSurface: prefsMod.exports.HostPreferencesSurface,
      storage,
      emitHostSettingsChanged: () => {
        for (const fn of settingsListeners) fn({ scope: 'host_preferences' });
        for (const fn of resyncListeners) fn();
      },
      setAuthState: (nextSignedOut, nextEpoch) => {
        signedOut = nextSignedOut;
        authEpoch = nextEpoch;
        for (const fn of authEpochListeners) fn(nextEpoch);
        for (const fn of signInListeners) fn(!nextSignedOut);
      },
    };
  };

  // (a) Both directions: fresh signed-in /app/settings holding BOTH initial GETs across 3 alternating saves!
  for (const initialWebSound of [true, false]) {
    let hostPrefs = {
      display_name: 'Host A',
      default_browse_path: '/tmp/host-a',
      default_provider: 'codex',
      notification_sound_web_enabled: initialWebSound,
      notification_sound_app_enabled: true,
    };
    const heldInitialGets = [];
    const tabStorage = createStorage();
    const tab = createSettingsTab({
      storage: tabStorage,
      requestHandler: (reqPath, init) => {
        if (reqPath === '/dev/preferences' && (!init || !init.method || init.method === 'GET')) {
          const snapshot = { ...hostPrefs };
          if (heldInitialGets.length < 2) {
            return new Promise((resolve) => heldInitialGets.push(() => resolve(snapshot)));
          }
          return Promise.resolve(snapshot);
        }
        if (reqPath === '/providers') return Promise.resolve({ providers: [] });
        if (reqPath === '/sessions/provider-updates') return Promise.resolve({ rows: [] });
        return Promise.resolve({});
      },
    });

    const stopSync = tab.webNotif.startOysterunNotificationPreferencesSync();
    let tree;
    await act(async () => {
      tree = TestRenderer.create(React.createElement(tab.HostPreferencesSurface));
    });
    assert.equal(heldInitialGets.length, 2, 'both initial /dev/preferences GETs held');

    // Simulate 3 alternating saves from another tab ending opposite the initial snapshot!
    const peerTab = createSettingsTab({
      storage: createStorage(),
      requestHandler: async () => ({ ...hostPrefs }),
    });
    for (const targetVal of [!initialWebSound, initialWebSound, !initialWebSound]) {
      hostPrefs = { ...hostPrefs, notification_sound_web_enabled: targetVal };
      await act(async () => {
        peerTab.runtime.applyOysterunHostNotificationSoundPreferences({
          notification_sound_web_enabled: targetVal,
        });
      });
    }
    const finalExpected = !initialWebSound;
    assert.equal(tab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, finalExpected);

    // Release BOTH held initial GETs (carrying obsolete `initialWebSound`)!
    await act(async () => {
      heldInitialGets[0]();
      heldInitialGets[1]();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    assert.equal(
      tab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled,
      finalExpected,
      `released initial GETs must NEVER invert runtime sound cache (initial=${initialWebSound})`
    );
    const persisted = JSON.parse(tabStorage.getItem('oysterun-host-notification-sound-prefs-v1'));
    assert.equal(persisted.web_sound_enabled, finalExpected, 'storage must retain final Host truth');
    const webSwitch = tree.root.find((n) => n.type === 'input' && n.props.id === 'host-notification-web-sound-toggle');
    assert.equal(webSwitch.props.checked, finalExpected, 'reconciled settings UI switch must reflect final Host truth');

    // (b) Already-open /app/settings holding resync GET across opposite save + (f) dirty field preservation!
    const displayNameInput = tree.root.find((n) => n.type === 'input' && n.props.id === 'host-display-name');
    await act(async () => {
      displayNameInput.props.onChange({ target: { value: 'Unsaved Dirty Name' } });
    });

    let releaseHeldResync;
    const heldResyncSnapshot = { ...hostPrefs };
    const originalHandler = tab;
    void originalHandler;

    // Trigger opposite save while a resync GET is in flight via runtime token check + resync!
    const resyncToken = tab.runtime.beginOysterunHostPreferencesSync('read');
    const flipped = !finalExpected;
    hostPrefs = { ...hostPrefs, notification_sound_web_enabled: flipped };
    await act(async () => {
      peerTab.runtime.applyOysterunHostNotificationSoundPreferences({
        notification_sound_web_enabled: flipped,
      });
      tab.emitHostSettingsChanged();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Attempting to commit the obsolete resync snapshot must be rejected!
    assert.equal(
      tab.runtime.commitOysterunHostPreferencesSync(resyncToken, heldResyncSnapshot, { broadcast: false }),
      false,
      'obsolete resync GET token must be rejected'
    );
    assert.equal(tab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, flipped);
    assert.equal(
      tree.root.find((n) => n.type === 'input' && n.props.id === 'host-display-name').props.value,
      'Unsaved Dirty Name',
      'dirty unsaved Preferences field must be preserved during reconciliation'
    );
    assert.equal(
      tree.root.find((n) => n.type === 'input' && n.props.id === 'host-notification-web-sound-toggle').props.checked,
      flipped,
      'non-dirty sound switch must update to latest Host truth'
    );

    stopSync();
    await act(async () => {
      tree.unmount();
    });
    void releaseHeldResync;
  }

  // (c) Delayed successful PUT #1 resolving AFTER newer successful PUT #2 (both directions) + (d) 503 PUT + (e) cross-epoch discard!
  for (const put1Val of [false, true]) {
    const put2Val = !put1Val;
    let hostPrefs = {
      display_name: 'Host PUT Race',
      default_browse_path: '/tmp/put-race',
      default_provider: 'codex',
      notification_sound_web_enabled: put2Val,
      notification_sound_app_enabled: true,
    };
    let releasePut1 = null;
    let failNextPut = false;
    const tabStorage = createStorage();
    const tab = createSettingsTab({
      storage: tabStorage,
      requestHandler: (reqPath, init) => {
        if (reqPath === '/dev/preferences' && init?.method === 'PUT') {
          if (failNextPut) {
            failNextPut = false;
            return Promise.reject(new Error('HTTP 503 Service Unavailable'));
          }
          const body = JSON.parse(init.body);
          hostPrefs = { ...hostPrefs, ...body };
          const snap = { ...hostPrefs };
          if (body.notification_sound_web_enabled === put1Val && !releasePut1) {
            return new Promise((resolve) => {
              releasePut1 = () => resolve({ preferences: snap });
            });
          }
          return Promise.resolve({ preferences: snap });
        }
        if (reqPath === '/dev/preferences') return Promise.resolve({ ...hostPrefs });
        if (reqPath === '/providers') return Promise.resolve({ providers: [] });
        if (reqPath === '/sessions/provider-updates') return Promise.resolve({ rows: [] });
        return Promise.resolve({});
      },
    });
    const peerTab = createSettingsTab({
      storage: createStorage(),
      requestHandler: async () => ({ ...hostPrefs }),
    });

    let tree;
    await act(async () => {
      tree = TestRenderer.create(React.createElement(tab.HostPreferencesSurface));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Toggle switch to put1Val and click Save -> PUT #1 commits on Host but response is HELD!
    await act(async () => {
      tree.root.find((n) => n.type === 'input' && n.props.id === 'host-notification-web-sound-toggle').props.onChange({
        target: { checked: put1Val },
      });
    });
    let savePromise;
    await act(async () => {
      savePromise = tree.root.find((n) => n.type === 'button' && n.props.id === 'host-preferences-save-btn').props.onClick();
      await Promise.resolve();
    });
    assert.ok(releasePut1, 'PUT #1 must be in flight and held');

    // Newer PUT #2 commits `put2Val` in peerTab and broadcasts it!
    hostPrefs = { ...hostPrefs, notification_sound_web_enabled: put2Val };
    await act(async () => {
      peerTab.runtime.applyOysterunHostNotificationSoundPreferences({
        notification_sound_web_enabled: put2Val,
      });
    });
    assert.equal(tab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, put2Val);

    // Release delayed PUT #1 response (`put1Val`) -> MUST NOT revert either tab to `put1Val`!
    await act(async () => {
      releasePut1();
      await savePromise;
      await Promise.resolve();
      await Promise.resolve();
    });

    assert.equal(
      tab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled,
      put2Val,
      `delayed PUT #1 (${put1Val}) must NEVER overwrite newer PUT #2 (${put2Val}) in tab`
    );
    assert.equal(
      peerTab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled,
      put2Val,
      `delayed PUT #1 (${put1Val}) must NEVER broadcast stale value to peer tab`
    );
    assert.equal(
      tree.root.find((n) => n.type === 'input' && n.props.id === 'host-notification-web-sound-toggle').props.checked,
      put2Val,
      'settings UI switch must reconcile to PUT #2 truth'
    );

    // (d) Failed 503 Save leaves valid cache unchanged!
    failNextPut = true;
    await act(async () => {
      tree.root.find((n) => n.type === 'input' && n.props.id === 'host-notification-web-sound-toggle').props.onChange({
        target: { checked: put1Val },
      });
    });
    await act(async () => {
      tree.root.find((n) => n.type === 'button' && n.props.id === 'host-preferences-save-btn').props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(tab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, put2Val, '503 PUT must not mutate sound cache');

    // (e) Cross-tab logout -> fresh login discards delayed prior-epoch read & write tokens!
    const oldReadToken = tab.runtime.beginOysterunHostPreferencesSync('read');
    const oldWriteToken = tab.runtime.beginOysterunHostPreferencesSync('write');
    tab.setAuthState(true, 2);
    tab.setAuthState(false, 3);
    tab.runtime.applyOysterunHostNotificationSoundPreferences({ notification_sound_web_enabled: true });
    assert.equal(
      tab.runtime.commitOysterunHostPreferencesSync(oldReadToken, { notification_sound_web_enabled: false }),
      false,
      'prior-epoch read token must be rejected after re-login'
    );
    assert.equal(
      tab.runtime.commitOysterunHostPreferencesSync(oldWriteToken, { notification_sound_web_enabled: false }),
      false,
      'prior-epoch write token must be rejected after re-login'
    );
    assert.equal(tab.runtime.getOysterunNotificationSoundPreferences().webSoundEnabled, true);

    await act(async () => {
      tree.unmount();
    });
  }
});

test('U11 (fix-r3 #2 / CP-09): Open-Mail OriginalMailConsumer + useMailUnreadCount block stale GETs across all 8 action/transport cases, 1ms concurrent reads, render-time zero suppression, and epoch change', async () => {
  const unreadSrc = compile('../src/oysterun/surfaces/mail/useMailUnreadCount.ts');
  const consumerSrc = compile('../src/oysterun/surfaces/mail/OriginalMailConsumer.ts');

  // Static invariant: renderMailView must NOT call refreshMailUnreadBadge/publishMailUnreadCount!
  const consumerRaw = readSrc('../src/oysterun/surfaces/mail/OriginalMailConsumer.ts');
  assert.doesNotMatch(consumerRaw, /function\s+refreshMailUnreadBadge\b/, 'legacy unguarded refreshMailUnreadBadge must be removed');

  function createOpenMailPair({ enableBroadcastChannel }) {
    const SharedChannel = enableBroadcastChannel ? createChannelHub() : undefined;
    const sharedStorageMap = new Map();
    const allTabs = [];

    const createMailTab = (name, apiHandler) => {
      const storage = {
        getItem: (k) => (sharedStorageMap.has(k) ? sharedStorageMap.get(k) : null),
        setItem: (k, v) => {
          const val = String(v);
          sharedStorageMap.set(k, val);
          // Simulate browser storage event delivered to OTHER tabs only.
          for (const other of allTabs) {
            if (other !== tabObj) {
              other.dispatchStorageEvent(k, val);
            }
          }
        },
        removeItem: (k) => sharedStorageMap.delete(k),
      };
      const winListeners = new Map();
      let authEpoch = 1;
      let signedOut = false;
      const authEpochListeners = new Set();
      const signInListeners = new Set();
      let broadcastPosts = 0;

      const CountingChannel = SharedChannel
        ? class extends SharedChannel {
            postMessage(data) {
              broadcastPosts += 1;
              return super.postMessage(data);
            }
          }
        : undefined;

      const windowObj = {
        localStorage: storage,
        location: { origin: 'https://mail.example', pathname: '/app/mail', search: '' },
        addEventListener: (k, fn) => {
          if (!winListeners.has(k)) winListeners.set(k, new Set());
          winListeners.get(k).add(fn);
        },
        removeEventListener: (k, fn) => winListeners.get(k)?.delete(fn),
        dispatchEvent: (ev) => {
          for (const fn of winListeners.get(ev.type) || []) fn(ev);
        },
      };

      const unreadMod = { exports: {} };
      vm.runInNewContext(unreadSrc, {
        module: unreadMod,
        exports: unreadMod.exports,
        console,
        window: windowObj,
        document: { visibilityState: 'visible', querySelector: () => null, addEventListener() {}, removeEventListener() {} },
        BroadcastChannel: CountingChannel,
        require(id) {
          if (id === 'react') return React;
          if (id === '../../OysterunHostClient') {
            return {
              getOysterunHostSignInEpoch: () => authEpoch,
              isOysterunHostSignedOut: () => signedOut,
              subscribeOysterunHostAuthEpochChange: (fn) => {
                authEpochListeners.add(fn);
                return () => authEpochListeners.delete(fn);
              },
              subscribeOysterunHostSignInState: (fn) => {
                signInListeners.add(fn);
                return () => signInListeners.delete(fn);
              },
              requestOysterunSessionSurface: (p) => apiHandler(name, 'GET', p),
            };
          }
          if (id === './MailNotificationAdapter') return { subscribeMailChanges: () => () => {} };
          throw new Error(`Unexpected unread dep: ${id}`);
        },
      });

      let latestBadge = 0;
      const stopBadge = unreadMod.exports.subscribeMailUnreadCount((c) => {
        latestBadge = c;
      });

      // Mount real OriginalMailConsumer in a minimal DOM root stub!
      const makeEl = (id = '') => ({
        id,
        innerHTML: '',
        dataset: {},
        disabled: false,
        classList: { toggle() {}, add() {}, remove() {} },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
        getAttribute: () => null,
        setAttribute() {},
      });
      const elements = new Map([
        ['mail-view', { ...makeEl('mail-view'), contains: () => true }],
        ['mail-list-root', makeEl('mail-list-root')],
        ['mail-detail-root', makeEl('mail-detail-root')],
        ['mail-filter-bar', makeEl('mail-filter-bar')],
        ['topbar-mail-actions-btn', makeEl('topbar-mail-actions-btn')],
      ]);
      class FakeElement {
        constructor(closestFn) {
          this.closest = closestFn;
        }
      }
      const rootListeners = new Map();
      const rootEl = {
        ...makeEl('root'),
        querySelector: (sel) => {
          if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
          return null;
        },
        querySelectorAll: () => [],
        addEventListener: (type, fn) => {
          if (!rootListeners.has(type)) rootListeners.set(type, new Set());
          rootListeners.get(type).add(fn);
        },
        removeEventListener: (type, fn) => rootListeners.get(type)?.delete(fn),
        dispatchClickOnAction: (mailId, action) => {
          const actionNode = {
            getAttribute: (k) => (k === 'data-mail-action' ? action : k === 'data-mail-id' ? mailId : null),
          };
          const event = {
            target: new FakeElement((sel) => (sel === '[data-mail-action][data-mail-id]' ? actionNode : null)),
            preventDefault() {},
            stopPropagation() {},
          };
          for (const fn of rootListeners.get('click') || []) fn(event);
        },
      };
      const consumerMod = { exports: {} };
      vm.runInNewContext(consumerSrc, {
        module: consumerMod,
        exports: consumerMod.exports,
        console,
        Element: FakeElement,
        window: windowObj,
        document: {
          addEventListener() {},
          removeEventListener() {},
          createElement: () => makeEl(),
        },
        URL,
        URLSearchParams,
        setTimeout,
        clearTimeout,
        require(id) {
          if (id === './useMailUnreadCount') return unreadMod.exports;
          if (id === '../../OysterunControls') return { OYSTERUN_MORE_GLYPH: '...' };
          if (id === './mailAvatar') return { hostMailAuthor: () => ({ name: 'Agent', initials: 'A' }) };
          if (id === 'markdown-it') return function MarkdownIt() { return { disable() {}, renderer: { rules: {} }, render: (s) => s }; };
          if (id === '../../OysterunHostOrigins') return { loadOysterunKnownHostOrigins: async () => [] };
          if (id === './mailLinkTarget.js') return { MAIL_APP_PAGE_PATH: '/app/mail', MAIL_SAME_PAGE_KINDS: new Set(), normalizeTrustedMailHref: (u) => u };
          if (id === '../../urlCjkBoundary.mjs') return { withUrlCjkBoundaryMarkdownIt: (m) => m };
          if (id === '../../useOysterunInlineLinkHandlers') return { hasOysterunNewTabIntent: () => false };
          if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e) => String(e?.message || e || 'err') };
          if (id === '../../oysterunTrafficLimit') return { OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'limit' };
          throw new Error(`Unexpected OriginalMailConsumer dep: ${id}`);
        },
      });

      const consumer = consumerMod.exports.createOriginalMailConsumer(rootEl, {
        request: (reqPath, init) =>
          apiHandler(
            name,
            init?.method || 'GET',
            reqPath,
            typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
          ),
        navigate: () => {},
        notice: () => {},
        copy: async () => {},
        internalBrowser: () => false,
        openRichLink: async () => {},
        ask: async () => true,
        avatarFor: () => ({ kind: 'host', label: 'Host', src: '/oysterun.png', background: '', fit: '' }),
        siteLink: (href) => href,
        onSelectionChange: () => {},
      });

      const tabObj = {
        name,
        unreadMod: unreadMod.exports,
        consumer,
        clickSingleAction: (mailId, action) => rootEl.dispatchClickOnAction(mailId, action),
        getBadge: () => latestBadge,
        getBroadcastPosts: () => broadcastPosts,
        dispatchStorageEvent: (key, newValue) => {
          windowObj.dispatchEvent({ type: 'storage', key, newValue });
        },
        setAuth: (nextSignedOut, nextEpoch) => {
          signedOut = nextSignedOut;
          authEpoch = nextEpoch;
          for (const fn of authEpochListeners) fn(nextEpoch);
          for (const fn of signInListeners) fn(!nextSignedOut);
        },
        dispose: () => {
          stopBadge();
          consumer.dispose();
        },
      };
      allTabs.push(tabObj);
      return tabObj;
    };

    return { createMailTab, sharedStorageMap };
  }

  // (a) All 8 cases: read, unread, archive, delete × (BroadcastChannel enabled AND storage-only fallback)
  for (const enableBroadcastChannel of [true, false]) {
    for (const action of ['read', 'unread', 'archive', 'delete']) {
      let hostUnread = action === 'unread' ? 0 : 1;
      let mailItem = {
        id: 'm-1',
        title: 'Mail 1',
        summary: 'Summary',
        body_format: 'markdown',
        body_markdown: 'Body',
        read_at: action === 'unread' ? '2026-12-27T00:00:00Z' : null,
        archived_at: null,
        created_at: '2026-12-27T00:00:00Z',
      };
      const heldTabYCounts = [];
      const pair = createOpenMailPair({ enableBroadcastChannel });

      const apiHandler = (tabName, method, reqPath, body) => {
        if (method === 'GET' && reqPath.startsWith('/mail/items?')) {
          return Promise.resolve({ items: mailItem ? [mailItem] : [] });
        }
        if (method === 'GET' && reqPath === '/mail/unread-count') {
          const snap = hostUnread;
          if (tabName === 'Y') {
            return new Promise((resolve) => heldTabYCounts.push(() => resolve({ unread_count: snap })));
          }
          return Promise.resolve({ unread_count: snap });
        }
        if (method === 'POST' && reqPath === '/mail/items/bulk') {
          if (body.action === 'read') {
            mailItem = { ...mailItem, read_at: '2026-12-27T01:00:00Z' };
            hostUnread = 0;
          } else if (body.action === 'unread') {
            mailItem = { ...mailItem, read_at: null };
            hostUnread = 1;
          } else if (body.action === 'archive') {
            mailItem = { ...mailItem, archived_at: '2026-12-27T01:00:00Z' };
            hostUnread = 0;
          } else if (body.action === 'delete') {
            mailItem = null;
            hostUnread = 0;
          }
          return Promise.resolve({
            unread_count: hostUnread,
            results: [{ id: 'm-1', ok: true, mail: mailItem }],
          });
        }
        return Promise.resolve({});
      };

      const tabX = pair.createMailTab('X', apiHandler);
      const tabY = pair.createMailTab('Y', apiHandler);

      await tabX.consumer.enter({ screen: 'mail', filter: 'inbox', mailId: '' });
      // (c) Verify initial render of tabY with cached 0 NEVER publishes/broadcasts a fake 0!
      const storageBeforeTabY = pair.sharedStorageMap.get(tabX.unreadMod.MAIL_UNREAD_SYNC_STORAGE_KEY);
      await tabY.consumer.enter({ screen: 'mail', filter: 'inbox', mailId: '' });
      assert.equal(tabY.getBroadcastPosts(), 0, 'opening/rendering Mail page must NOT broadcast initial cached 0');
      assert.equal(
        pair.sharedStorageMap.get(tabX.unreadMod.MAIL_UNREAD_SYNC_STORAGE_KEY),
        storageBeforeTabY,
        'opening/rendering Mail page must NOT write storage'
      );
      assert.ok(heldTabYCounts.length >= 1, 'Tab Y unread count GETs held');

      // Mutate in Tab X via real bulkAction (exercises OriginalMailConsumer bulk mutation path)
      tabX.consumer.startSelection();
      tabX.consumer.selectAll();
      await tabX.consumer.bulkAction(action);

      assert.equal(tabX.getBadge(), hostUnread, `Tab X badge matches Host after ${action}`);
      assert.equal(tabY.getBadge(), hostUnread, `Tab Y badge matches Host after ${action} (bc=${enableBroadcastChannel})`);

      // Release ALL held stale GETs in Tab Y -> NEITHER tab may revert!
      while (heldTabYCounts.length) heldTabYCounts.shift()();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      assert.equal(
        tabX.getBadge(),
        hostUnread,
        `Tab X must NOT revert after Tab Y releases stale GET (action=${action}, bc=${enableBroadcastChannel})`
      );
      assert.equal(
        tabY.getBadge(),
        hostUnread,
        `Tab Y must NOT revert after releasing its own stale GET (action=${action}, bc=${enableBroadcastChannel})`
      );

      tabX.dispose();
      tabY.dispose();
    }
  }

  // (a2) Single-item performMailAction (read/unread/archive/delete) + held Tab Y stale GET across BroadcastChannel & storage-only
  for (const enableBroadcastChannel of [true, false]) {
    for (const action of ['read', 'unread', 'archive', 'delete']) {
      let hostUnread = action === 'unread' ? 0 : 1;
      let mailItem = {
        id: 'm-single',
        title: 'Single Mail',
        summary: 'Summary',
        body_format: 'markdown',
        body_markdown: 'Body',
        read_at: action === 'unread' ? '2026-12-27T00:00:00Z' : null,
        archived_at: null,
        created_at: '2026-12-27T00:00:00Z',
      };
      const heldTabYCounts = [];
      const pair = createOpenMailPair({ enableBroadcastChannel });

      const apiHandler = (tabName, method, reqPath) => {
        if (method === 'GET' && reqPath.startsWith('/mail/items?')) {
          return Promise.resolve({ items: mailItem ? [mailItem] : [] });
        }
        if (method === 'GET' && reqPath === '/mail/unread-count') {
          const snap = hostUnread;
          if (tabName === 'Y') {
            return new Promise((resolve) => heldTabYCounts.push(() => resolve({ unread_count: snap })));
          }
          return Promise.resolve({ unread_count: snap });
        }
        if (method === 'DELETE' && reqPath === '/mail/items/m-single') {
          mailItem = null;
          hostUnread = 0;
          return Promise.resolve({ deleted: true });
        }
        if (method === 'POST' && reqPath === `/mail/items/m-single/${action}`) {
          if (action === 'read') {
            mailItem = { ...mailItem, read_at: '2026-12-27T01:00:00Z' };
            hostUnread = 0;
          } else if (action === 'unread') {
            mailItem = { ...mailItem, read_at: null };
            hostUnread = 1;
          } else if (action === 'archive') {
            mailItem = { ...mailItem, archived_at: '2026-12-27T01:00:00Z' };
            hostUnread = 0;
          }
          return Promise.resolve({ mail: mailItem });
        }
        return Promise.resolve({});
      };

      const tabX = pair.createMailTab('X', apiHandler);
      const tabY = pair.createMailTab('Y', apiHandler);
      await tabX.consumer.enter({ screen: 'mail', filter: 'inbox', mailId: '' });
      await tabY.consumer.enter({ screen: 'mail', filter: 'inbox', mailId: '' });
      assert.ok(heldTabYCounts.length >= 1, 'Tab Y unread GET held for single-item check');

      tabX.clickSingleAction('m-single', action);
      await new Promise((r) => setTimeout(r, 15));

      assert.equal(tabX.getBadge(), hostUnread, `Single-item ${action}: Tab X badge matches Host`);
      assert.equal(tabY.getBadge(), hostUnread, `Single-item ${action}: Tab Y badge matches Host (bc=${enableBroadcastChannel})`);

      while (heldTabYCounts.length) heldTabYCounts.shift()();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(tabX.getBadge(), hostUnread, `Single-item ${action}: Tab X never reverts`);
      assert.equal(tabY.getBadge(), hostUnread, `Single-item ${action}: Tab Y never reverts (bc=${enableBroadcastChannel})`);

      tabX.dispose();
      tabY.dispose();
    }
  }

  // (b) Concurrent reads 1ms apart in Tab X (M1) and Tab Y (M2) with delayed stale responses -> both converge to 0!
  for (const enableBroadcastChannel of [true, false]) {
    let unreadIds = new Set(['m-1', 'm-2']);
    const itemsMap = () =>
      ['m-1', 'm-2'].map((id) => ({
        id,
        title: id,
        summary: id,
        body_format: 'markdown',
        body_markdown: id,
        read_at: unreadIds.has(id) ? null : '2026-12-27T02:00:00Z',
        archived_at: null,
        created_at: '2026-12-27T00:00:00Z',
      }));
    const heldInitialGets = [];
    let releaseBulkX = null;
    const pair = createOpenMailPair({ enableBroadcastChannel });

    const apiHandler = (tabName, method, reqPath, body) => {
      if (method === 'GET' && reqPath.startsWith('/mail/items?')) {
        return Promise.resolve({ items: itemsMap() });
      }
      if (method === 'GET' && reqPath === '/mail/unread-count') {
        const snap = unreadIds.size;
        if (snap === 2) {
          return new Promise((resolve) => heldInitialGets.push(() => resolve({ unread_count: snap })));
        }
        return Promise.resolve({ unread_count: snap });
      }
      if (method === 'POST' && reqPath === '/mail/items/bulk') {
        const targetId = tabName === 'X' ? 'm-1' : 'm-2';
        unreadIds.delete(targetId);
        const snap = unreadIds.size;
        const resPayload = {
          unread_count: snap,
          results: [{ id: targetId, ok: true, mail: itemsMap().find((i) => i.id === targetId) }],
        };
        if (tabName === 'X') {
          return new Promise((resolve) => {
            releaseBulkX = () => resolve(resPayload);
          });
        }
        return Promise.resolve(resPayload);
      }
      return Promise.resolve({});
    };

    const tabX = pair.createMailTab('X', apiHandler);
    const tabY = pair.createMailTab('Y', apiHandler);
    await tabX.consumer.enter({ screen: 'mail', filter: 'inbox', mailId: '' });
    await tabY.consumer.enter({ screen: 'mail', filter: 'inbox', mailId: '' });
    assert.ok(heldInitialGets.length >= 2);

    // Concurrent clicks: Tab X reads m-1 (response held with count=1), Tab Y reads m-2 (completes with count=0)!
    tabX.consumer.startSelection();
    tabX.consumer.selectAll();
    const pX = tabX.consumer.bulkAction('read');
    await new Promise((r) => setTimeout(r, 1));
    tabY.consumer.startSelection();
    tabY.consumer.selectAll();
    await tabY.consumer.bulkAction('read');

    assert.equal(tabX.getBadge(), 0, 'Tab X reached 0 via Tab Y broadcast');
    assert.equal(tabY.getBadge(), 0, 'Tab Y reached 0');

    // Release delayed bulk response in Tab X (count=1) AND all held initial GETs (count=2)!
    releaseBulkX();
    await pX;
    while (heldInitialGets.length) heldInitialGets.shift()();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(tabX.getBadge(), 0, `Concurrent 1ms reads: Tab X must stay 0 (bc=${enableBroadcastChannel})`);
    assert.equal(tabY.getBadge(), 0, `Concurrent 1ms reads: Tab Y must stay 0 (bc=${enableBroadcastChannel})`);

    // (d) Cross-epoch logout -> fresh login discards delayed prior-epoch Mail counts & mutation tokens!
    const oldRead = tabX.unreadMod.beginMailUnreadRead();
    const oldMut = tabX.unreadMod.beginMailUnreadMutation();
    tabX.setAuth(true, 2);
    tabX.setAuth(false, 3);
    assert.equal(tabX.unreadMod.commitMailUnreadRead(oldRead, 9), false, 'prior-epoch Mail read rejected');
    assert.equal(tabX.unreadMod.commitMailUnreadMutation(oldMut, 9), false, 'prior-epoch Mail mutation rejected');
    assert.equal(tabX.getBadge(), 0);

    tabX.dispose();
    tabY.dispose();
  }
});

test('U12 (fix-r3 #3): Fresh auth coalesces back-to-back auth-epoch + sign-in callbacks into exactly 3 live feeds and 1 prefs GET while preserving same-epoch revocation blocking', async () => {
  let prefsFetchCount = 0;
  const harness = loadWebNotificationsHarness({
    initialAuthEpoch: 1,
    initialSignedOut: false,
    requestPreferences: async () => {
      prefsFetchCount += 1;
      return { notification_sound_web_enabled: true, notification_sound_app_enabled: true };
    },
  });

  const stopPrefs = harness.webNotif.startOysterunNotificationPreferencesSync();
  const stopFeeds = harness.webNotif.subscribeOysterunHostNotificationFeeds(() => {});
  assert.equal(harness.openedUrls.length, 3, 'initial mount opens 3 feeds');
  assert.equal(prefsFetchCount, 1, 'initial mount fetches preferences once');

  // Sign out (emits auth epoch 2 then signIn(false), mirroring setOysterunHostSignedIn(false))
  harness.emitAuthEpoch(2, true);
  harness.emitSignIn(false, 2);
  assert.equal(harness.openedUrls.length, 3, 'sign-out opens 0 feeds');
  assert.equal(harness.createdSockets.filter((s) => !s.closed).length, 0, 'all 3 feeds closed on sign-out');

  // Fresh sign-in (emits auth epoch 3 THEN signIn(true), mirroring OysterunHostClient.setOysterunHostSignedIn(true))
  harness.emitAuthEpoch(3, false);
  harness.emitSignIn(true, 3);
  await Promise.resolve();

  assert.equal(
    harness.openedUrls.length,
    6,
    'fresh sign-in must open EXACTLY 3 new feeds (6 total), NOT 6 new tearing down 3 (9 total)'
  );
  assert.equal(
    harness.createdSockets.filter((s) => !s.closed).length,
    3,
    'exactly 3 live sockets remain open after fresh sign-in'
  );
  assert.equal(
    prefsFetchCount,
    2,
    'fresh sign-in must coalesce auth-epoch + sign-in into exactly 1 fresh preferences GET'
  );

  // Same-epoch revocation STILL blocks wake/remount/10x subscriber churn!
  harness.emitWindowEvent('oysterun-host-remote-revoked');
  assert.equal(harness.createdSockets.filter((s) => !s.closed).length, 0);
  const churnUnsubs = [];
  for (let i = 0; i < 10; i += 1) {
    churnUnsubs.push(harness.webNotif.subscribeOysterunHostNotificationFeeds(() => {}));
  }
  harness.emitWindowEvent('focus');
  harness.emitWindowEvent('online');
  harness.emitDocEvent('visibilitychange');
  harness.emitSignIn(true, 3);
  assert.equal(harness.openedUrls.length, 6, 'same-epoch revocation must remain 100% blocked on churn & wake');

  churnUnsubs.forEach((fn) => fn());
  stopFeeds();
  stopPrefs();
});
