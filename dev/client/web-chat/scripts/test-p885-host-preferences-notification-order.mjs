// P885 (Owner 1049856, 1049923, 1051009 N14):
// Verifies Host Preferences moves singular `Notification` to the end of `Host Management`
// (immediately after `Update`, before the group divider / `Advanced & AI` / `Voice Input`)
// in TOC, narrow collapse bar, and card DOM order while preserving unique `#host-notification-card`,
// accessible info button/popover labels, Session Defaults Notifications, P875 unsaved draft protection,
// and P870 Send test notification behavior.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { chromium } from 'playwright';
import { oysterunSharedModules } from './p732-shared-modules.mjs';
import { sha256Hex } from '../../connectivity/sha256.mjs';
import { hashDashboardPassword } from '../../../../host-service/dashboard-password.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const P732 = oysterunSharedModules(React);
const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, '../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx');

const compileTs = (relPath, jsx = false) =>
  ts.transpileModule(fs.readFileSync(new URL(relPath, import.meta.url), 'utf8'), {
    fileName: new URL(relPath, import.meta.url).pathname,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: jsx ? ts.JsxEmit.React : undefined,
      esModuleInterop: true,
    },
  }).outputText;

const defaults = {
  claude: { model: 'claude', reasoning_effort: '', permission_mode: 'default' },
  codex: { model: 'codex', reasoning_effort: '', approval_policy: 'on-request' },
  xai: { model: 'grok', reasoning_effort: '', approval_policy: 'always-approve' },
  agy: { model: 'gemini', reasoning_effort: '' },
  opencode: { model: '', reasoning_effort: '' },
};

function createHarness({
  initialHash = '',
  notificationCapability = { state: 'enabled', supported: true, secure: true, permission: 'granted' },
  prefsOverrides = {},
} = {}) {
  const localMap = new Map();
  const sessionMap = new Map();
  const localStorage = {
    getItem: (k) => (localMap.has(k) ? localMap.get(k) : null),
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: (k) => localMap.delete(k),
  };
  const sessionStorage = {
    getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
    setItem: (k, v) => sessionMap.set(k, String(v)),
    removeItem: (k) => sessionMap.delete(k),
  };

  let capability = { ...notificationCapability };
  const scrollIntoViewCalls = [];
  const shellNotices = [];
  const puts = [];
  const presentedTests = [];
  let latestLeaveBlockerWhen = false;
  const classAdded = [];

  const mockDocument = {
    getElementById(id) {
      if (id === 'host-default-session-defaults-json') {
        return { textContent: JSON.stringify(defaults) };
      }
      return {
        id,
        classList: {
          contains: () => false,
          add: (cls) => classAdded.push({ id, cls }),
          remove: () => {},
        },
        scrollIntoView(options) {
          scrollIntoViewCalls.push({ id, options });
        },
      };
    },
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({ href: '', download: '', click() {} }),
  };

  const windowObject = {
    localStorage,
    sessionStorage,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener() {},
    removeEventListener() {},
    confirm: () => true,
    isSecureContext: Boolean(capability.secure),
    location: {
      origin: 'https://host.test',
      host: 'host.test',
      hostname: 'host.test',
      protocol: 'https:',
      port: '',
      pathname: '/app/settings',
      search: '',
      hash: initialHash,
      replace: () => {},
    },
    crypto: globalThis.crypto,
  };

  const settingsSyncMod = { exports: {} };
  vm.runInNewContext(compileTs('../src/oysterun/OysterunSettingsSync.ts'), {
    module: settingsSyncMod,
    exports: settingsSyncMod.exports,
  });

  const runtimeMod = { exports: {} };
  vm.runInNewContext(compileTs('../src/oysterun/OysterunNotificationRuntime.ts'), {
    module: runtimeMod,
    exports: runtimeMod.exports,
    console,
    window: windowObject,
    TextEncoder,
    URL,
    require(id) {
      if (id === '@capacitor/app') return { App: { addListener: async () => ({ remove() {} }) } };
      if (id === '@capacitor/push-notifications') return { PushNotifications: { addListener: async () => {}, checkPermissions: async () => ({ receive: 'granted' }) } };
      if (id === './device/OysterunDevice') return { isOysterunIOSApp: () => false };
      if (id === '../../../notifications/notification-open-target.mjs') return { getSessionChatUrlSessionId: () => '' };
      if (id === '../../../connectivity/sha256.mjs') return { sha256Hex };
      if (id === './OysterunInAppNavigation') return { openOysterunAppPath: () => {} };
      if (id === './OysterunHostClient') {
        return {
          readOysterunPushRegistrationStatus: async () => ({ status: 'missing' }),
          recordOysterunRouteCNavigationDiagnostic: () => {},
          registerOysterunPushToken: async () => ({ status: 'registered' }),
          resolveOysterunIOSPushRegistrationIdentity: async () => ({ topic: 'com.oysterun.app', environment: 'production' }),
          sendOysterunPushTestNotification: async () => ({ status: 'sent' }),
        };
      }
      throw new Error(`Unexpected runtime dep ${id}`);
    },
  });
  runtimeMod.exports.setOysterunWebTestNotificationPresenter(async ({ soundEnabled, title, body }) => {
    presentedTests.push({ soundEnabled, title, body });
    return { shown: true, soundAttempted: soundEnabled };
  });

  const realLeaf = (rel) => {
    const mod = { exports: {} };
    vm.runInNewContext(compileTs(rel), { module: mod, exports: mod.exports });
    return mod.exports;
  };

  const prefs = {
    platform: 'linux',
    display_name: 'Studio Host',
    default_browse_path: '/tmp/workspace',
    host_restart_supported: true,
    folder_access_settings_supported: false,
    notification_sound_web_enabled: true,
    notification_sound_app_enabled: true,
    restore_previous_sessions_after_restart: true,
    debug_options: { enabled: false, entries: [] },
    ...prefsOverrides,
  };

  const stableNavigate = () => undefined;
  const stableSearchParams = [new URLSearchParams(), () => {}];
  const stableLocation = { pathname: '/app/settings', search: '', hash: initialHash, state: null };
  const stableBlocker = { state: 'unblocked' };
  const stableLifecycleTuple = [
    { confirmationVisible: false, confirmationMode: '', running: false, result: null, update: null, updateRevision: 0, betaUpdate: null, betaUpdateRevision: 0 },
    { cancelUpdateConfirmation() {}, restartHost() {}, openUpdateConfirmation() {}, openBetaConfirmation() {}, confirmUpdate() {}, openRecoveryConfirmation() {} },
  ];
  const stableMacLogin = {
    supported: false,
    loaded: false,
    loading: false,
    saving: false,
    unknown: false,
    enabled: false,
    indeterminate: false,
    snapshot: null,
    inlineStatusText: '',
    inlineStatusWarning: false,
    toggle: async () => {},
    refresh: async () => {},
  };
  const stableSkills = {};
  const surfaceMod = { exports: {} };
  vm.runInNewContext(compileTs('../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx', true), {
    module: surfaceMod,
    exports: surfaceMod.exports,
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Promise,
    Blob,
    FormData,
    AbortController,
    document: mockDocument,
    window: windowObject,
    sessionStorage,
    localStorage,
    navigator: { mediaDevices: { getUserMedia: async () => undefined } },
    MediaRecorder: class {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    require(id) {
      if (id === '../../OysterunSettingsSync') return settingsSyncMod.exports;
      if (id === '../../useOysterunSettingsResync') return { useOysterunSettingsResync() {} };
      if (id === 'react') return React;
      if (id === 'react-router-dom') {
        return {
          useNavigate: () => stableNavigate,
          useSearchParams: () => stableSearchParams,
          useLocation: () => stableLocation,
          useBlocker: () => stableBlocker,
        };
      }
      if (id === '@capacitor/app') return { App: { getInfo: async () => ({ version: '1.6.0' }) } };
      if (id === '@capacitor/core') return { Capacitor: { isPluginAvailable: () => false } };
      if (id.endsWith('managed-host-browser.mjs')) {
        return {
          getManagedHostConnectionStatus: () => ({ managed_transport_enabled: false }),
          subscribeManagedHostConnectionStatus: () => () => undefined,
        };
      }
      if (id.endsWith('browser-notification-capability.mjs')) {
        return { resolveBrowserNotificationCapability: () => ({ ...capability }) };
      }
      if (id === '../../OysterunHostClient') {
        return {
          oysterunHostPageErrorText: (reason) => reason?.message || String(reason || ''),
          requestOysterunSessionSurface: async (pathname, init) => {
            if (pathname === '/dev/preferences' && init?.method === 'PUT') {
              const body = JSON.parse(init.body);
              puts.push(body);
              Object.assign(prefs, body);
              return { preferences: { ...prefs } };
            }
            if (pathname === '/dev/preferences') return { ...prefs };
            if (pathname === '/providers') return { providers: [] };
            throw new Error(`Unexpected request ${pathname}`);
          },
          requestOysterunSessionSurfaceDownload: async () => ({ blob: new Blob(['sample']) }),
        };
      }
      if (id === '../../OysterunHostAuthBoundary') {
        return {
          expireOysterunHostSession() {},
          classifyOysterunHostRequestAuthRejection: async () => 'other',
          isOysterunHostRequestSignInRejected: async () => false,
          useOysterunHostAuthReconnectState: () => 'restored',
        };
      }
      if (id === '../../OysterunHostRestartHandoff') {
        return {
          describeHostRestartHandoff: () => ({
            updateRunning: false,
            restartLoading: false,
            updateStatus: '',
            restartStatus: '',
            betaStatus: '',
            updateError: '',
            betaError: '',
            betaConfirmation: false,
            recoveryConfirmation: false,
          }),
          hasOysterunLifecycleFailure: () => false,
          getOysterunUpdatePhase: () => '',
          isOysterunBetaInstallAvailable: () => false,
          isOysterunUpdateOperationBlocking: () => false,
          isOysterunUpdateOperationRunning: () => false,
          useHostRestartHandoff: () => stableLifecycleTuple,
        };
      }
      if (id === '../../OysterunUpdateReminder') return { subscribeOysterunAutomaticUpdateResult: () => () => undefined };
      if (id === '../../OysterunLifecycleOverlay') return { describeOysterunLifecycleOverlay: () => null, OysterunLifecycleOverlay: () => null };
      if (id === '../../OysterunLifecycleResult') return { markOysterunLifecycleResultSeen() {}, readOysterunLifecycleResult: () => null };
      if (id === '../../OysterunLifecycleResultNotice') return { showOysterunLifecycleResultNotice() {} };
      if (id === '../../device/OysterunDevice') return { isOysterunAndroidApp: () => false };
      if (id === '../../OysterunSaveFile') return { saveOysterunFile: async () => ({ where: 'browser' }) };
      if (id === '../../OysterunNotificationRuntime') return runtimeMod.exports;
      if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: (...args) => shellNotices.push(args) };
      if (id === '../shared/SharedHostFrame') return { SharedHostFrame: ({ children }) => React.createElement('main', null, children) };
      if (id === '../../OysterunRestoreFailureText' || id === '../../formatOysterunBytes') {
        return realLeaf(`../src/oysterun/${id.slice('../../'.length)}.ts`);
      }
      if (id === './managedRelayUsageText') {
        const mod = { exports: {} };
        vm.runInNewContext(compileTs('../src/oysterun/surfaces/settings/managedRelayUsageText.ts'), {
          module: mod,
          exports: mod.exports,
          require: (dep) => {
            if (dep === '../../formatOysterunBytes') return realLeaf('../src/oysterun/formatOysterunBytes.ts');
            throw new Error(`unexpected ${dep}`);
          },
        });
        return mod.exports;
      }
      if (id === './ManagedCustomAddress') return { ManagedCustomAddressField: () => null };
      if (id === './useMacLoginPreference') {
        return {
          useMacLoginPreference: () => stableMacLogin,
        };
      }
      if (id === './AuthorizedDevicesSection') {
        return {
          AuthorizedDevicesSection: () =>
            React.createElement('section', { id: 'host-preferences-authorized-devices-section', className: 'table-panel' }, 'Authorized Devices'),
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
      if (id === './HostAccountSection') {
        return {
          HostAccountSection: () => React.createElement('section', { id: 'host-preferences-account-section', className: 'table-panel' }, 'Account'),
        };
      }
      if (id === './OysterunSkillsSection') {
        return {
          OysterunSkillsReminder: () => null,
          OysterunSkillsSection: () => React.createElement('section', { id: 'host-oysterun-skills-section', className: 'table-panel' }, 'Skills'),
          useOysterunSkills: () => stableSkills,
        };
      }
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation;
      if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') {
        return {
          OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached',
          OYSTERUN_TRAFFIC_LIMIT_MESSAGE: '',
          OYSTERUN_TRAFFIC_LIMIT_TITLE: '',
          OYSTERUN_TRAFFIC_LIMIT_TEXT: '',
          isOysterunTrafficLimitError: () => false,
          throwIfOysterunTrafficLimit: () => undefined,
          getOysterunTrafficLimitHostUrl: () => '',
        };
      }
      if (id === './TrafficLimitIncreaseLine' || id === '../../TrafficLimitIncreaseLine') return { TrafficLimitIncreaseLine: () => null };
      if (id === '../../oysterunUserError') {
        return {
          oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')),
          oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}`,
        };
      }
      if (id === '../../OysterunInfoButton') {
        const mod = { exports: {} };
        vm.runInNewContext(compileTs('../src/oysterun/OysterunInfoButton.tsx', true), {
          module: mod,
          exports: mod.exports,
          require: (dep) => {
            if (dep === 'react') return React;
            if (dep === 'react-dom') return { createPortal: (node) => node };
            throw new Error(`unexpected ${dep}`);
          },
          document: mockDocument,
          window: windowObject,
        });
        return mod.exports;
      }
      if (id === '../../OysterunNavigationBlocker') {
        return {
          OysterunDraftBlockerGuard: ({ when }) => {
            latestLeaveBlockerWhen = Boolean(when);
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
      if (id === 'react-dom') return { createPortal: (node) => node };
      throw new Error(`Unexpected dep ${id}`);
    },
  });

  const { HostPreferencesSurface, buildHostPreferencesTocItems } = surfaceMod.exports;

  return {
    HostPreferencesSurface,
    buildHostPreferencesTocItems,
    setCapability: (next) => {
      capability = { ...next };
      windowObject.isSecureContext = Boolean(next.secure);
    },
    scrollIntoViewCalls,
    shellNotices,
    puts,
    presentedTests,
    classAdded,
    getLeaveBlockerWhen: () => latestLeaveBlockerWhen,
    async mount() {
      let renderer;
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(HostPreferencesSurface));
      });
      await act(async () => {
        await new Promise((r) => setImmediate(r));
      });
      return {
        renderer,
        byId: (id) => renderer.root.findAll((node) => typeof node.type === 'string' && node.props?.id === id),
        unmount: () => act(() => renderer.unmount()),
      };
    },
  };
}

const textOf = (node) => (typeof node === 'string' ? node : (node?.children || []).map(textOf).join(''));

test('P885: single singular Notification entry at end of Host Management in TOC, narrow summary, and DOM order (after Update, before group divider & Voice Input)', async (t) => {
  const src = fs.readFileSync(sourcePath, 'utf8');
  assert.doesNotMatch(src, /<strong>Browser Notifications<\/strong>/, 'Old Browser Notifications card title must be removed');
  assert.doesNotMatch(src, /label:\s*'Browser Notifications'/, 'Old Browser Notifications TOC label must be removed');

  const harness = createHarness();
  const items = harness.buildHostPreferencesTocItems({ folderAccessVisible: false, debugOptionsVisible: false });
  const notifItems = items.filter((item) => item.id === 'host-notification-card');
  assert.equal(notifItems.length, 1, 'Exactly one Notification TOC entry');
  assert.equal(notifItems[0].label, 'Notification');
  assert.equal(notifItems[0].group, 'host-management');

  const hostMgmtItems = items.filter((item) => item.group === 'host-management');
  assert.equal(hostMgmtItems[hostMgmtItems.length - 2].id, 'host-preferences-update-section');
  assert.equal(hostMgmtItems[hostMgmtItems.length - 1].id, 'host-notification-card');
  const advancedAiItems = items.filter((item) => item.group === 'advanced-ai');
  assert.equal(advancedAiItems[0].id, 'host-preferences-voice-input-section');
  assert.equal(
    advancedAiItems.some((item) => item.id === 'host-notification-card' || /Browser Notifications/i.test(item.label)),
    false,
    'Advanced & AI must not contain Notification / Browser Notifications'
  );
  const restoreTocIdx = advancedAiItems.findIndex((item) => item.id === 'host-preferences-workspace-restore-section');
  const telemetryTocIdx = advancedAiItems.findIndex((item) => item.id === 'host-preferences-telemetry-section');
  assert.equal(telemetryTocIdx, restoreTocIdx + 1, 'Help improve Oysterun? immediately follows Session Workspace Restore');

  const mounted = await harness.mount();
  t.after(mounted.unmount);

  // Unique #host-notification-card in DOM.
  const cards = mounted.byId('host-notification-card');
  assert.equal(cards.length, 1);

  // Exact DOM order inside host-preferences stack: Update -> #host-notification-card -> divider -> Advanced & AI -> Voice Input,
  // and Session Workspace Restore -> Help improve Oysterun? with no card between them.
  const stack = mounted.renderer.root.find((n) => n.props?.['data-oysterun-p75-shared-settings-list'] === 'host-preferences');
  const stackChildren = stack.children.filter((c) => typeof c === 'object' && c !== null);
  const descriptors = stackChildren.map((child) => {
    if (child.type === 'hr') return 'hr:divider';
    if (typeof child.props?.id === 'string' && child.props.id) {
      const tag = typeof child.type === 'string' ? child.type : 'section';
      return `${tag}:${child.props.id}`;
    }
    const inner = child.findAll((n) => typeof n.props?.id === 'string' && (n.type === 'section' || n.type === 'div'))[0];
    return inner ? `section:${inner.props.id}` : String(child.type);
  });
  const updatePos = descriptors.indexOf('section:host-preferences-update-section');
  const notifPos = descriptors.indexOf('section:host-notification-card');
  const dividerPos = descriptors.indexOf('hr:divider');
  const advHeadingPos = descriptors.indexOf('p:host-preferences-group-advanced-ai');
  const voicePos = descriptors.indexOf('section:host-preferences-voice-input-section');
  const restorePos = descriptors.indexOf('section:host-preferences-workspace-restore-section');
  const telemetryPos = descriptors.indexOf('section:host-preferences-telemetry-section');

  assert.ok(updatePos >= 0, `Update section present (${JSON.stringify(descriptors)})`);
  assert.equal(notifPos, updatePos + 1, 'Notification card sits immediately after Update');
  assert.equal(dividerPos, notifPos + 1, 'Group divider sits immediately after Notification');
  assert.equal(advHeadingPos, dividerPos + 1, 'Advanced & AI heading follows group divider');
  assert.equal(voicePos, advHeadingPos + 1, 'Voice Input remains first card in Advanced & AI');
  assert.equal(telemetryPos, restorePos + 1, 'Help improve Oysterun? immediately follows Session Workspace Restore');

  // Card heading, accessible info button & opened popover labels use singular `Notification`.
  const cardTitleStrong = cards[0].findAll((n) => n.type === 'strong')[0];
  assert.equal(textOf(cardTitleStrong), 'Notification');
  const infoBtn = cards[0].findAll((n) => n.type === 'button' && n.props?.['data-oysterun-info-btn'] === 'host-notification-card')[0];
  assert.ok(infoBtn, 'Notification info button present');
  assert.equal(infoBtn.props['aria-label'], 'Info about Notification');
  await act(async () => infoBtn.props.onClick({ stopPropagation() {} }));
  const popover = mounted.renderer.root.findAll((n) => n.type === 'div' && n.props?.['data-oysterun-info-popover'] === 'host-notification-card')[0];
  assert.ok(popover, 'Notification info popover opens');
  assert.equal(popover.props['aria-label'], 'Notification information');
  assert.match(textOf(popover), /Sound switches mute alert sounds only without disabling notifications\./);

  // Preserved controls: Browser Permission row, Web/App sound toggles, Re-check, Send test notification, and Session Defaults Notifications.
  assert.equal(mounted.byId('host-notification-permission').length, 1);
  assert.equal(mounted.byId('host-notification-web-sound-toggle').length, 1);
  assert.equal(mounted.byId('host-notification-app-sound-toggle').length, 1);
  assert.equal(mounted.byId('host-notification-recheck-btn').length, 1);
  assert.equal(mounted.byId('host-notification-test-btn').length, 1);
  assert.equal(mounted.byId('host-default-notifications-enabled').length, 1);
});

test('P885: #host-notification-card hash bookmark, narrow TOC summary, unsaved draft preservation & P875 leave guard', async (t) => {
  const harness = createHarness({ initialHash: '#host-notification-card' });
  const mounted = await harness.mount();
  t.after(mounted.unmount);

  // Hash bookmark targets #host-notification-card cleanly.
  assert.ok(
    harness.scrollIntoViewCalls.some((c) => c.id === 'host-notification-card'),
    'Initial #host-notification-card hash scrolls to #host-notification-card'
  );

  // Edit display name (unsaved draft) -> P875 leave guard turns active.
  await act(async () => {
    mounted.byId('host-display-name')[0].props.onChange({ target: { value: 'Unsaved Draft Host' } });
  });
  assert.equal(mounted.byId('host-display-name')[0].props.value, 'Unsaved Draft Host');
  assert.equal(harness.getLeaveBlockerWhen(), true, 'P875 leave guard active on dirty draft');

  // Open narrow TOC, click Notification -> collapses drawer, updates current label to 'Notification',
  // scrolls to #host-notification-card, preserves draft, writes ZERO PUTs, keeps leave guard active!
  await act(async () => {
    mounted.byId('host-preferences-toc-summary')[0].props.onClick();
  });
  assert.equal(mounted.byId('host-preferences-toc')[0].props['data-open'], 'true');

  const notifTocLink = mounted.renderer.root.find(
    (n) => n.type === 'a' && n.props['data-toc-target'] === 'host-notification-card'
  );
  assert.equal(textOf(notifTocLink), 'Notification');
  let prevented = false;
  await act(async () => {
    notifTocLink.props.onClick({ preventDefault() { prevented = true; } });
  });
  assert.equal(prevented, true);
  assert.equal(mounted.byId('host-preferences-toc')[0].props['data-open'], 'false');
  assert.equal(textOf(mounted.byId('host-preferences-toc-current')[0]), 'Notification');
  assert.equal(mounted.byId('host-display-name')[0].props.value, 'Unsaved Draft Host', 'TOC jump must preserve unsaved draft');
  assert.equal(harness.puts.length, 0, 'TOC jump must not save draft');
  assert.equal(harness.getLeaveBlockerWhen(), true, 'P875 leave guard stays active after TOC jump');

  // Cross-group TOC jump to Voice Input preserves draft & keeps leave guard active.
  const voiceTocLink = mounted.renderer.root.find(
    (n) => n.type === 'a' && n.props['data-toc-target'] === 'host-preferences-voice-input-section'
  );
  await act(async () => {
    voiceTocLink.props.onClick({ preventDefault() {} });
  });
  assert.equal(textOf(mounted.byId('host-preferences-toc-current')[0]), 'Voice Input');
  assert.equal(mounted.byId('host-display-name')[0].props.value, 'Unsaved Draft Host');
  assert.equal(harness.puts.length, 0);
  assert.equal(harness.getLeaveBlockerWhen(), true);
});

test('P885 + P870 (N14): Send test notification under Host Management -> Notification obeys saved sound, keeps unsaved drafts, and shows P449 error when permission != enabled', async (t) => {
  const harness = createHarness({
    prefsOverrides: { notification_sound_web_enabled: false },
    notificationCapability: { state: 'enabled', supported: true, secure: true, permission: 'granted' },
  });
  const mounted = await harness.mount();
  t.after(mounted.unmount);

  // Dirty both display name and web sound switch (unsaved true, while saved Host preference is false).
  await act(async () => {
    mounted.byId('host-display-name')[0].props.onChange({ target: { value: 'Draft Before Test' } });
    mounted.byId('host-notification-web-sound-toggle')[0].props.onChange({ target: { checked: true } });
  });
  assert.equal(mounted.byId('host-notification-web-sound-toggle')[0].props.checked, true);

  // 1. Permission enabled -> fires shared P870 test presenter with SAVED webSoundEnabled=false, preserves drafts, zero PUTs.
  await act(async () => {
    await mounted.byId('host-notification-test-btn')[0].props.onClick();
  });
  assert.equal(harness.presentedTests.length, 1);
  assert.equal(harness.presentedTests[0].soundEnabled, false, 'Must obey SAVED Host web sound preference (false), not dirty draft');
  assert.equal(mounted.byId('host-display-name')[0].props.value, 'Draft Before Test', 'Unsaved draft preserved');
  assert.equal(mounted.byId('host-notification-web-sound-toggle')[0].props.checked, true, 'Dirty sound toggle preserved');
  assert.equal(harness.puts.length, 0, 'Send test notification must not write preferences');
  assert.equal(harness.getLeaveBlockerWhen(), true);

  // 2. Permission not enabled (denied) -> shows P449 error notice (error: true) and returns without presenting test notification.
  harness.setCapability({ state: 'denied', supported: true, secure: true, permission: 'denied' });
  const noticesBefore = harness.shellNotices.length;
  await act(async () => {
    await mounted.byId('host-notification-test-btn')[0].props.onClick();
  });
  assert.equal(harness.presentedTests.length, 1, 'Denied permission must return without sending test notification');
  const newNotices = harness.shellNotices.slice(noticesBefore);
  assert.ok(
    newNotices.some(([, opts]) => opts?.error === true),
    `Expected P449 error notice when permission != enabled, got ${JSON.stringify(newNotices)}`
  );
  assert.equal(mounted.byId('host-display-name')[0].props.value, 'Draft Before Test');
  assert.equal(harness.puts.length, 0);
});

async function findFreePort() {
  return await new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitForHealth(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return;
    } catch {
      // retry until server starts
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Isolated Host on port ${port} did not become healthy within ${timeoutMs}ms`);
}

test('P885 E2E (real Chromium across 1280x800, 768x1024, 390x844, 844x390): mouse, keyboard, narrow touch drawer, cross-group scroll, #host-notification-card bookmark, draft preservation & Send test notification', async (t) => {
  const repoRoot = path.resolve(here, '../../../..');
  const distIndex = path.join(repoRoot, 'dev/client/web-chat/dist/index.html');
  assert.ok(fs.existsSync(distIndex), `Expected built web-chat dist at ${distIndex}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oysterun-p885-e2e-'));
  const configDir = path.join(tmpRoot, 'config');
  const browseRoot = path.join(tmpRoot, 'projects');
  fs.mkdirSync(path.join(configDir, 'matrix', 'media'), { recursive: true });
  fs.mkdirSync(browseRoot, { recursive: true });
  const port = await findFreePort();
  const sitePort = await findFreePort();
  const password = 'p885-test-pass-123';
  fs.writeFileSync(
    path.join(configDir, 'config.json'),
    JSON.stringify(
      {
        port,
        site_port: sitePort,
        display_name: 'P885 Notification Host',
        local_host_id: 'lh-p885-test-001',
        dashboard_user: 'admin',
        dashboard_password_hash: hashDashboardPassword(password),
        default_browse_path: browseRoot,
        tunnel_provider: 'none',
        managed_tunnel_enabled: false,
        managed_tunnel_status: 'disabled',
        managed_endpoint: null,
        notification_sound_web_enabled: true,
        notification_sound_app_enabled: true,
      },
      null,
      2
    ),
    { mode: 0o600 }
  );

  const serverProc = spawn(process.execPath, [path.join(repoRoot, 'host-service/server.mjs')], {
    cwd: path.join(repoRoot, 'host-service'),
    env: {
      ...process.env,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_DEFAULT_BROWSE_PATH: browseRoot,
      OYSTERUN_PORT: String(port),
      OYSTERUN_SITE_PORT: String(sitePort),
      OYSTERUN_BACKEND_URL: 'http://127.0.0.1:1',
      OYSTERUN_EXPECTED_CLOUD_URL: 'http://127.0.0.1:1',
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: path.join(configDir, 'matrix', 'homeserver.db'),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: path.join(configDir, 'matrix', 'media'),
      OYSTERUN_BOUNDARY_TEST: '1',
      OYSTERUN_REPO_ROOT: repoRoot,
      OYSTERUN_DISABLE_AUTO_UPDATE_CHECK: '1',
      OYSTERUN_DISABLE_MANAGED_TUNNEL_CONNECTOR: '1',
      OYSTERUN_DISABLE_CLOUD_HEARTBEAT: '1',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const archiveUiDir = process.env.P885_ARCHIVE_UI_DIR || '';
  const shotDir = archiveUiDir || path.join(tmpRoot, 'shots');
  fs.mkdirSync(shotDir, { recursive: true });

  let browser;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    if (!serverProc.killed) {
      serverProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      if (!serverProc.killed) serverProc.kill('SIGKILL');
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  await waitForHealth(port);
  const baseUrl = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({ headless: true });

  const signInAndOpen = async (page, targetPath = '/app/settings') => {
    await page.goto(`${baseUrl}${targetPath}`, { waitUntil: 'domcontentloaded' });
    const pwInput = page.locator('input[type="password"]').first();
    await pwInput.waitFor({ state: 'visible', timeout: 15_000 });
    await pwInput.fill(password);
    await page.locator('button[type="submit"]').first().click();
    await page.locator('#host-notification-card').waitFor({ state: 'visible', timeout: 15_000 });
  };

  // 1. Desktop 1280x800: mouse, keyboard, DOM & TOC order, info popover, cross-group scroll, draft preservation & Send test notification (P449 error when permission != enabled)
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors = [];
    let putCount = 0;
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('request', (req) => {
      if (req.method() === 'PUT' && req.url().includes('/dev/preferences')) putCount += 1;
    });

    await signInAndOpen(page, '/app/settings');

    // Verify single singular Notification TOC item at end of Host Management and exact card DOM order.
    const layout = await page.evaluate(() => {
      const tocLinks = Array.from(document.querySelectorAll('.hp-toc-link')).map((el) => ({
        target: el.getAttribute('data-toc-target'),
        text: (el.textContent || '').trim(),
      }));
      const notifLinks = tocLinks.filter((l) => l.target === 'host-notification-card');
      const card = document.getElementById('host-notification-card');
      const updateCard = document.getElementById('host-preferences-update-section');
      const voiceCard = document.getElementById('host-preferences-voice-input-section');
      const restoreCard = document.getElementById('host-preferences-workspace-restore-section');
      const telemetryCard = document.getElementById('host-preferences-telemetry-section');
      const divider = document.querySelector('.hp-section-group-divider');
      const view = document.getElementById('host-preferences-view');
      const cardTitle = card?.querySelector('.table-title-main strong')?.textContent?.trim() || '';
      const infoBtnLabel =
        card?.querySelector('[data-oysterun-info-btn="host-notification-card"]')?.getAttribute('aria-label') || '';
      return {
        tocLinks,
        notifLinkCount: notifLinks.length,
        notifLabel: notifLinks[0]?.text || '',
        hasOldBrowserNotifText: document.body.innerText.includes('Browser Notifications'),
        cardCount: document.querySelectorAll('#host-notification-card').length,
        cardTitle,
        infoBtnLabel,
        updateBeforeNotif: Boolean(
          updateCard && card && (updateCard.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)
        ),
        notifBeforeDivider: Boolean(
          card && divider && (card.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING)
        ),
        dividerBeforeVoice: Boolean(
          divider && voiceCard && (divider.compareDocumentPosition(voiceCard) & Node.DOCUMENT_POSITION_FOLLOWING)
        ),
        restoreImmediatelyBeforeTelemetry: restoreCard?.nextElementSibling === telemetryCard,
        overflowX: view ? view.scrollWidth - view.clientWidth : 0,
      };
    });

    assert.equal(layout.notifLinkCount, 1);
    assert.equal(layout.notifLabel, 'Notification');
    assert.equal(layout.hasOldBrowserNotifText, false, 'Zero Browser Notifications strings visible');
    assert.equal(layout.cardCount, 1, 'Unique #host-notification-card');
    assert.equal(layout.cardTitle, 'Notification');
    assert.equal(layout.infoBtnLabel, 'Info about Notification');
    assert.equal(layout.updateBeforeNotif, true);
    assert.equal(layout.notifBeforeDivider, true);
    assert.equal(layout.dividerBeforeVoice, true);
    assert.equal(layout.restoreImmediatelyBeforeTelemetry, true);
    assert.ok(layout.overflowX <= 1, `Desktop zero horizontal overflow (overflowX=${layout.overflowX})`);

    // Edit display name draft BEFORE TOC navigation & test notification.
    await page.locator('#host-display-name').fill('P885 Unsaved Draft');
    // Mouse click Notification TOC link -> active aria-current & scrolls card into view.
    await page.locator('.hp-toc-link[data-toc-target="host-notification-card"]').click();
    await page.waitForTimeout(400);
    assert.equal(
      await page.locator('.hp-toc-link[data-toc-target="host-notification-card"]').getAttribute('aria-current'),
      'location'
    );
    assert.equal(await page.locator('#host-display-name').inputValue(), 'P885 Unsaved Draft');
    await page.screenshot({ path: path.join(shotDir, '01-desktop-1280x800-notification-toc-and-card.png') });

    // Keyboard: focus Notification info button, press Enter -> popover opens with aria-label="Notification information", screenshot, press Escape -> closes.
    const infoBtn = page.locator('[data-oysterun-info-btn="host-notification-card"]');
    await infoBtn.focus();
    await page.keyboard.press('Enter');
    const popover = page.locator('[data-oysterun-info-popover="host-notification-card"]');
    await popover.waitFor({ state: 'visible', timeout: 5_000 });
    assert.equal(await popover.getAttribute('aria-label'), 'Notification information');
    await page.screenshot({ path: path.join(shotDir, '02-desktop-1280x800-info-popover.png') });
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'hidden', timeout: 5_000 });

    // Keyboard navigation on TOC link across groups (Voice Input -> Notification).
    const voiceLink = page.locator('.hp-toc-link[data-toc-target="host-preferences-voice-input-section"]');
    await voiceLink.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    assert.equal(await voiceLink.getAttribute('aria-current'), 'location');
    const notifLink = page.locator('.hp-toc-link[data-toc-target="host-notification-card"]');
    await notifLink.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    assert.equal(await notifLink.getAttribute('aria-current'), 'location');

    // Send test notification when permission is not enabled (default headless Chromium permission='default' -> not enabled):
    // must show P449 error notice, preserve unsaved draft, and send ZERO PUTs.
    await page.locator('#host-notification-test-btn').click();
    await page.waitForTimeout(300);
    const hasErrorNotice = await page.evaluate(() => {
      const notices = Array.from(document.querySelectorAll('.oysterun-shell-notice, [role="alert"], [data-oysterun-shell-notice]'));
      return notices.some((el) => /notification|permission|enable/i.test(el.textContent || ''));
    });
    assert.equal(hasErrorNotice, true, 'Send test notification when permission != enabled shows P449 error notice');
    assert.equal(await page.locator('#host-display-name').inputValue(), 'P885 Unsaved Draft');
    assert.equal(putCount, 0, 'TOC clicks and Send test notification must never PUT preferences');
    assert.deepEqual(pageErrors, []);
    await context.close();
  }

  // 2. Direct #host-notification-card anchor bookmark on desktop (1280x800, authenticated session opening bookmark URL)
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const loginPage = await context.newPage();
    await signInAndOpen(loginPage, '/app/settings');
    await loginPage.close();

    const page = await context.newPage();
    await page.goto(`${baseUrl}/app/settings#host-notification-card`, { waitUntil: 'domcontentloaded' });
    await page.locator('#host-notification-card').waitFor({ state: 'visible', timeout: 15_000 });
    try {
      await page.waitForFunction(() => {
        const view = document.getElementById('host-preferences-view');
        const card = document.getElementById('host-notification-card');
        if (!view || !card) return false;
        const vRect = view.getBoundingClientRect();
        const cRect = card.getBoundingClientRect();
        return cRect.top < vRect.bottom && cRect.bottom > vRect.top;
      }, undefined, { timeout: 8_000 });
    } catch (err) {
      const diag = await page.evaluate(() => {
        const view = document.getElementById('host-preferences-view');
        const card = document.getElementById('host-notification-card');
        return {
          href: window.location.href,
          hash: window.location.hash,
          scrollTop: view?.scrollTop,
          scrollHeight: view?.scrollHeight,
          clientHeight: view?.clientHeight,
          vRect: view?.getBoundingClientRect()?.toJSON(),
          cRect: card?.getBoundingClientRect()?.toJSON(),
          highlight: card?.getAttribute('data-oysterun-p807-highlight'),
          activeToc: document.querySelector('.hp-toc-link[aria-current="location"]')?.getAttribute('data-toc-target'),
        };
      });
      throw new Error(`#host-notification-card hash anchor did not scroll into view: ${JSON.stringify(diag)} (${err.message})`);
    }
    await context.close();
  }

  // 3. Tablet 768x1024
  {
    const context = await browser.newContext({ viewport: { width: 768, height: 1024 } });
    const page = await context.newPage();
    await signInAndOpen(page, '/app/settings');
    const summaryVisible = await page.locator('#host-preferences-toc-summary').isVisible();
    if (summaryVisible) {
      await page.locator('#host-preferences-toc-summary').click();
      await page.waitForTimeout(150);
    }
    await page.locator('.hp-toc-link[data-toc-target="host-notification-card"]').click();
    await page.waitForTimeout(400);
    const overflowX = await page.evaluate(() => {
      const view = document.getElementById('host-preferences-view');
      return view ? view.scrollWidth - view.clientWidth : 0;
    });
    assert.ok(overflowX <= 1, `Tablet 768x1024 zero overflow (overflowX=${overflowX})`);
    await page.screenshot({ path: path.join(shotDir, '03-tablet-768x1024-notification.png') });
    await context.close();
  }

  // 4. Phone Portrait 390x844 (touch / narrow drawer expand -> tap Notification -> collapses -> summary='Notification')
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await context.newPage();
    await signInAndOpen(page, '/app/settings');
    await page.locator('#host-preferences-toc-summary').tap();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#host-preferences-toc').getAttribute('data-open'), 'true');
    await page.screenshot({ path: path.join(shotDir, '04-phone-portrait-390x844-toc-open.png') });

    await page.locator('.hp-toc-link[data-toc-target="host-notification-card"]').tap();
    await page.waitForFunction(() => {
      const view = document.getElementById('host-preferences-view');
      const card = document.getElementById('host-notification-card');
      const toc = document.getElementById('host-preferences-toc');
      if (!view || !card || !toc) return false;
      const vRect = view.getBoundingClientRect();
      const cRect = card.getBoundingClientRect();
      return toc.getAttribute('data-open') === 'false' && cRect.top >= vRect.top + 40 && cRect.top <= vRect.top + 140;
    }, undefined, { timeout: 5_000 });
    assert.equal(await page.locator('#host-preferences-toc').getAttribute('data-open'), 'false');
    assert.equal((await page.locator('#host-preferences-toc-current').textContent())?.trim(), 'Notification');
    const overflowX = await page.evaluate(() => {
      const view = document.getElementById('host-preferences-view');
      return view ? view.scrollWidth - view.clientWidth : 0;
    });
    assert.ok(overflowX <= 1, `Phone portrait 390x844 zero overflow (overflowX=${overflowX})`);
    await page.screenshot({ path: path.join(shotDir, '05-phone-portrait-390x844-notification-collapsed.png') });
    await context.close();
  }

  // 5. Phone Landscape 844x390
  {
    const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
    const page = await context.newPage();
    await signInAndOpen(page, '/app/settings');
    const summaryVisible = await page.locator('#host-preferences-toc-summary').isVisible();
    if (summaryVisible) {
      await page.locator('#host-preferences-toc-summary').tap();
      await page.waitForTimeout(150);
    }
    await page.locator('.hp-toc-link[data-toc-target="host-notification-card"]').tap();
    await page.waitForFunction(() => {
      const view = document.getElementById('host-preferences-view');
      const card = document.getElementById('host-notification-card');
      if (!view || !card) return false;
      const vRect = view.getBoundingClientRect();
      const cRect = card.getBoundingClientRect();
      return cRect.top >= vRect.top && cRect.top <= vRect.top + 100;
    }, undefined, { timeout: 5_000 });
    const overflowX = await page.evaluate(() => {
      const view = document.getElementById('host-preferences-view');
      return view ? view.scrollWidth - view.clientWidth : 0;
    });
    assert.ok(overflowX <= 1, `Phone landscape 844x390 zero overflow (overflowX=${overflowX})`);
    await page.screenshot({ path: path.join(shotDir, '06-phone-landscape-844x390-notification.png') });
    await context.close();
  }
});
