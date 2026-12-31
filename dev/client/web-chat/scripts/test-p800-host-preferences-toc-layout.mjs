import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { chromium } from 'playwright';
import { oysterunSharedModules } from './p732-shared-modules.mjs';

const P732 = oysterunSharedModules(React);
const P781_TRAFFIC_LIMIT_STUB = {
  OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached',
  OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.',
  OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached',
  OYSTERUN_TRAFFIC_LIMIT_TEXT: '',
  isOysterunTrafficLimitError: () => false,
  throwIfOysterunTrafficLimit: () => undefined,
  getOysterunTrafficLimitHostUrl: () => '',
};

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, '../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx');
const sharedFramePath = path.resolve(here, '../src/oysterun/surfaces/shared/SharedHostFrame.tsx');
const legacyStylesPath = path.resolve(here, '../../web/src/styles.css');

const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  fileName: sourcePath,
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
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

const storage = new Map();
const sessionStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

const scrollIntoViewCalls = [];
const mockDocument = {
  getElementById(id) {
    if (id === 'host-default-session-defaults-json') {
      return { textContent: JSON.stringify(defaults) };
    }
    return {
      id,
      classList: { contains: () => false },
      scrollIntoView(options) {
        scrollIntoViewCalls.push({ id, options });
      },
    };
  },
  createElement: () => ({ href: '', download: '', click() {} }),
};

const windowObject = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  addEventListener() {},
  removeEventListener() {},
  confirm: () => true,
  isSecureContext: true,
  location: { origin: 'https://host.test', port: '4402', pathname: '/app/settings', search: '', hash: '' },
};

const stableNavigate = () => undefined;
let activeHarness;
const module = { exports: {} };

const settingsSyncModule = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(fs.readFileSync(new URL('../src/oysterun/OysterunSettingsSync.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText,
  { module: settingsSyncModule, exports: settingsSyncModule.exports }
);

const realLeafModule = (id) => {
  const leaf = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(new URL(`../src/oysterun/${id.slice('../../'.length)}.ts`, import.meta.url), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText,
    { module: leaf, exports: leaf.exports }
  );
  return leaf.exports;
};

vm.runInNewContext(compiled, {
  module,
  exports: module.exports,
  require(id) {
    if (id === '../../OysterunSettingsSync') return settingsSyncModule.exports;
    if (id === '../../useOysterunSettingsResync') return { useOysterunSettingsResync() {} };
    if (id === 'react') return React;
    if (id === 'react-router-dom') {
      return {
        useNavigate: () => stableNavigate,
        useSearchParams: () => [new URLSearchParams()],
        useLocation: () => ({ pathname: '/app/settings', search: '', state: null }),
        useBlocker: () => ({ state: 'unblocked' }),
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
      return { resolveBrowserNotificationCapability: () => ({ state: 'enabled', supported: true, secure: true, permission: 'granted' }) };
    }
    if (id === '../../OysterunHostClient') {
      return {
        oysterunHostPageErrorText: (reason) => reason?.message || String(reason || ''),
        requestOysterunSessionSurface: (...args) => activeHarness.request(...args),
        requestOysterunSessionSurfaceDownload: (...args) => activeHarness.download(...args),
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
        useHostRestartHandoff: () => [activeHarness.lifecycle, activeHarness.controller],
      };
    }
    if (id === '../../OysterunUpdateReminder') return { subscribeOysterunAutomaticUpdateResult: () => () => undefined };
    if (id === '../../OysterunLifecycleOverlay') return { describeOysterunLifecycleOverlay: () => null, OysterunLifecycleOverlay: () => null };
    if (id === '../../OysterunLifecycleResult') return { markOysterunLifecycleResultSeen() {}, readOysterunLifecycleResult: () => null };
    if (id === '../../OysterunLifecycleResultNotice') return { showOysterunLifecycleResultNotice() {} };
    if (id === '../../device/OysterunDevice') return { isOysterunAndroidApp: () => false };
    if (id === '../../OysterunSaveFile') return { saveOysterunFile: async () => ({ where: 'browser' }) };
    if (id === '../../OysterunNotificationRuntime') {
      return {
        beginOysterunHostPreferencesSync: () => ({ seq: 1 }),
        commitOysterunHostPreferencesSync: () => true,
        invalidateOysterunHostPreferencesSync: () => {},
        applyOysterunHostNotificationSoundPreferences: () => ({ webSoundEnabled: true, appSoundEnabled: true, loaded: true }),
        getOysterunNotificationSoundPreferences: () => ({ webSoundEnabled: true, appSoundEnabled: true, loaded: true }),
        subscribeOysterunNotificationSoundPreferences: () => () => undefined,
        getOysterunNativePushAdapter: () => null,
        getOysterunPushReconciliationSnapshot: () => ({}),
        isOysterunCapacitorIOSRuntime: () => false,
        isOysterunNativePushRuntime: () => false,
        isOysterunNativePushRegistered: () => false,
        reconcileOysterunNativePushRegistration: async () => undefined,
        sendOysterunNativePushTestNotification: async () => undefined,
        isOysterunIOSRemoteAPNsRegistered: () => false,
        reconcileOysterunIOSPushRegistration: async () => undefined,
        sendOysterunIOSPushTestNotification: async () => undefined,
        subscribeOysterunPushReconciliation: () => () => undefined,
      };
    }
    if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: (...args) => activeHarness.shellNotices.push(args) };
    if (id === '../shared/SharedHostFrame') return { SharedHostFrame: ({ children }) => React.createElement('main', null, children) };
    if (id === '../../OysterunRestoreFailureText' || id === '../../formatOysterunBytes') return realLeafModule(id);
    if (id === './managedRelayUsageText') {
      const leaf = { exports: {} };
      vm.runInNewContext(
        ts.transpileModule(fs.readFileSync(new URL('../src/oysterun/surfaces/settings/managedRelayUsageText.ts', import.meta.url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
        }).outputText,
        {
          module: leaf,
          exports: leaf.exports,
          require: (dep) => {
            if (dep === '../../formatOysterunBytes') return realLeafModule(dep);
            throw new Error(`unexpected import ${dep}`);
          },
        }
      );
      return leaf.exports;
    }
    if (id === './ManagedCustomAddress') return { ManagedCustomAddressField: () => null };
    if (id === './useMacLoginPreference') return { useMacLoginPreference: () => ({ supported: false, loaded: false, loading: false, saving: false, unknown: false, enabled: false, indeterminate: false, snapshot: null, inlineStatusText: '', inlineStatusWarning: false, toggle: async () => {}, refresh: async () => {} }) };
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
    if (id === './HostAccountSection') {
      return {
        HostAccountSection: () => React.createElement('div', { id: 'host-preferences-account-section' }, 'Account'),
      };
    }
    if (id === './OysterunSkillsSection') {
      return {
        OysterunSkillsReminder: () => null,
        OysterunSkillsSection: () => React.createElement('section', { id: 'host-oysterun-skills-section', className: 'table-panel' }, 'Skills'),
        useOysterunSkills: () => ({}),
      };
    }
    if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation;
    if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') return P781_TRAFFIC_LIMIT_STUB;
    if (id === './TrafficLimitIncreaseLine' || id === '../../TrafficLimitIncreaseLine') return { TrafficLimitIncreaseLine: () => null };
    if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
    if (id === '../../OysterunInfoButton') {
      const leaf = { exports: {} };
      vm.runInNewContext(
        ts.transpileModule(fs.readFileSync(new URL('../src/oysterun/OysterunInfoButton.tsx', import.meta.url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
        }).outputText,
        {
          module: leaf,
          exports: leaf.exports,
          require: (dep) => {
            if (dep === 'react') return React;
            if (dep === 'react-dom') return { createPortal: (node) => node };
            throw new Error(`unexpected import ${dep}`);
          },
          document: mockDocument,
          window: windowObject,
        }
      );
      return leaf.exports;
    }
    if (id === '../../OysterunNavigationBlocker') return { OysterunDraftBlockerGuard: () => null };
    if (id === './hostPreferencesDraftHandoff') return { clearHostPreferencesDraftHandoff: () => {}, clearHostPreferencesDraftHandoffIfReturning: () => {}, consumeHostPreferencesDraftHandoff: () => null, hasActiveHostPreferencesSubRouteHandoff: () => false, isHostPreferencesSelfPath: (p) => /^\/app\/(?:settings|host-preferences)\/?$/.test(p), storeHostPreferencesDraftHandoff: () => {} };
    if (id === 'react-dom') return { createPortal: (node) => node };
    throw new Error(`Unexpected dependency ${id}`);
  },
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
  navigator: { mediaDevices: { getUserMedia: async () => undefined } },
  MediaRecorder: class {},
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
});

const { HostPreferencesSurface, buildHostPreferencesTocItems, computeHostPreferencesTocScrollTop } = module.exports;

const basePreferences = (overrides = {}) => ({
  platform: 'linux',
  display_name: 'Studio Host',
  default_browse_path: '/tmp/workspace',
  host_restart_supported: true,
  folder_access_settings_supported: false,
  debug_host_preferences_full_disk_access_block_enabled: false,
  notification_sound_web_enabled: true,
  restore_previous_sessions_after_restart: true,
  debug_options: { enabled: false, entries: [] },
  ...overrides,
});

async function mountSurface(prefsOverrides = {}, onPut = null, { onPostRemoteAccess = null } = {}) {
  storage.clear();
  scrollIntoViewCalls.length = 0;
  const calls = { requests: [], shellNotices: [], puts: [] };
  const lifecycle = {
    confirmationVisible: false,
    confirmationMode: '',
    running: false,
    result: null,
    update: null,
    updateRevision: 0,
    betaUpdate: null,
    betaUpdateRevision: 0,
  };
  const controller = {
    cancelUpdateConfirmation() {},
    restartHost() {},
    openUpdateConfirmation() {},
    openBetaConfirmation() {},
    confirmUpdate() {},
    openRecoveryConfirmation() {},
  };
  const prefs = basePreferences(prefsOverrides);
  activeHarness = {
    ...calls,
    lifecycle,
    controller,
    async request(pathname, init) {
      calls.requests.push({ pathname, init });
      if (pathname === '/dev/preferences/remote-access' && init?.method === 'POST' && onPostRemoteAccess) {
        return await onPostRemoteAccess(JSON.parse(init.body || '{}'), prefs);
      }
      if (pathname === '/dev/preferences' && init?.method === 'PUT') {
        const body = JSON.parse(init.body);
        calls.puts.push(body);
        return { preferences: onPut ? onPut(body, prefs) : { ...prefs, ...body } };
      }
      if (pathname === '/dev/preferences') return { ...prefs };
      if (pathname === '/providers') return { providers: [] };
      throw new Error(`Unexpected request ${pathname}`);
    },
    async download() {
      return { blob: new Blob(['sample']) };
    },
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(HostPreferencesSurface));
  });
  await act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
  return {
    ...calls,
    renderer,
    byId: (id) => renderer.root.findAll((node) => node.props?.id === id),
    unmount: () => act(() => renderer.unmount()),
  };
}

test('P800/P885/P901 TOC lists 18 permanent sections with Connection (4 sub-sections) first, Notification at end of Host Management after Update, and dynamically includes conditional sections', async (t) => {
  const permanent = buildHostPreferencesTocItems({ folderAccessVisible: false, debugOptionsVisible: false });
  assert.equal(permanent.length, 18);
  assert.equal(permanent[0].id, 'host-preferences-connection-section');
  assert.equal(permanent[0].label, 'Connection');
  assert.equal(permanent[1].id, 'host-preferences-authorized-devices-section');
  assert.equal(permanent[2].id, 'host-preferences-local-section');
  assert.equal(permanent[3].id, 'host-preferences-remote-section');
  assert.equal(permanent[4].id, 'host-preferences-pairing-qr-section');
  assert.equal(permanent[5].id, 'host-preferences-identity-section');
  assert.equal(permanent[5].label, 'Host Settings');
  assert.equal(permanent[6].id, 'host-preferences-update-section');
  assert.equal(permanent[7].id, 'host-notification-card');
  assert.equal(permanent[7].label, 'Notification');
  assert.equal(permanent[7].group, 'host-management');
  assert.equal(permanent[8].id, 'host-preferences-voice-input-section');
  assert.equal(permanent[8].group, 'advanced-ai');
  assert.deepEqual(
    Array.from(permanent.filter((item) => item.sub), (item) => item.label),
    [
      'Authorized Devices',
      'Local Access',
      'Remote Access',
      'Pairing QR code',
      'Claude',
      'Codex',
      'Grok',
      'Antigravity',
      'OpenCode',
    ]
  );

  const both = buildHostPreferencesTocItems({ folderAccessVisible: true, debugOptionsVisible: true });
  assert.equal(both.length, 20);
  assert.equal(both[0].id, 'host-preferences-connection-section');
  assert.equal(both[5].id, 'host-folder-access-card');
  assert.equal(both[6].id, 'host-preferences-identity-section');
  assert.equal(both[both.length - 1].id, 'host-debug-options');

  const hDefault = await mountSurface();
  t.after(hDefault.unmount);
  const defaultLinks = hDefault.renderer.root.findAll((node) => node.type === 'a' && node.props.className === 'hp-toc-link');
  assert.equal(defaultLinks.length, 18);
  assert.equal(defaultLinks[0].props['data-toc-target'], 'host-preferences-connection-section');
  assert.equal(defaultLinks[0].props['aria-current'], 'location');
  assert.equal(defaultLinks[6].props['data-toc-target'], 'host-preferences-update-section');
  assert.equal(defaultLinks[7].props['data-toc-target'], 'host-notification-card');

  // Verify DOM stack order: Local -> Remote -> Pairing QR -> Folder Permissions (hidden) -> Host Settings -> Update -> Notification -> Voice Input.
  const stack = hDefault.renderer.root.find((node) => node.props?.['data-oysterun-p75-shared-settings-list'] === 'host-preferences');
  const sectionIds = stack.findAll((node) => (node.type === 'section' || node.type === 'div') && typeof node.props?.id === 'string' && node.props.className?.includes('table-panel'))
    .map((node) => node.props.id);
  const localIdx = sectionIds.indexOf('host-preferences-local-section');
  const remoteIdx = sectionIds.indexOf('host-preferences-remote-section');
  const qrIdx = sectionIds.indexOf('host-preferences-pairing-qr-section');
  const folderIdx = sectionIds.indexOf('host-folder-access-card');
  const identityIdx = sectionIds.indexOf('host-preferences-identity-section');
  const updateIdx = sectionIds.indexOf('host-preferences-update-section');
  const notificationIdx = sectionIds.indexOf('host-notification-card');
  const voiceIdx = sectionIds.indexOf('host-preferences-voice-input-section');
  assert.ok(
    localIdx >= 0 &&
      remoteIdx === localIdx + 1 &&
      qrIdx === remoteIdx + 1 &&
      folderIdx === qrIdx + 1 &&
      identityIdx === folderIdx + 1 &&
      updateIdx === identityIdx + 1 &&
      notificationIdx === updateIdx + 1 &&
      voiceIdx === notificationIdx + 1,
    `Expected P901 Connection -> Folder -> Host Settings -> Update -> Notification -> Voice Input order, got ${JSON.stringify(sectionIds)}`
  );

  const hConditional = await mountSurface({
    platform: 'darwin',
    folder_access_settings_supported: true,
    debug_host_preferences_full_disk_access_block_enabled: true,
    debug_options: { enabled: true, entries: [] },
  });
  t.after(hConditional.unmount);
  const conditionalLinks = hConditional.renderer.root.findAll((node) => node.type === 'a' && node.props.className === 'hp-toc-link');
  assert.equal(conditionalLinks.length, 20);
  assert.equal(conditionalLinks[5].props['data-toc-target'], 'host-folder-access-card');
  assert.equal(conditionalLinks[19].props['data-toc-target'], 'host-debug-options');
});

test('P800 TOC click updates active highlight, scrolls target smoothly, and collapses narrow drawer', async (t) => {
  const h = await mountSurface();
  t.after(h.unmount);

  const tocAside = () => h.byId('host-preferences-toc')[0];
  const summaryBtn = () => h.byId('host-preferences-toc-summary')[0];
  const currentLabel = () => h.byId('host-preferences-toc-current')[0].children.join('');

  assert.equal(tocAside().props['data-open'], 'false');
  assert.equal(summaryBtn().props['aria-expanded'], false);
  assert.equal(currentLabel(), 'Connection');

  await act(async () => {
    summaryBtn().props.onClick();
  });
  assert.equal(tocAside().props['data-open'], 'true');
  assert.equal(summaryBtn().props['aria-expanded'], true);

  const updateLink = h.renderer.root.find(
    (node) => node.type === 'a' && node.props['data-toc-target'] === 'host-preferences-update-section'
  );
  let prevented = false;
  await act(async () => {
    updateLink.props.onClick({ preventDefault() { prevented = true; } });
  });

  assert.equal(prevented, true);
  assert.equal(tocAside().props['data-open'], 'false');
  assert.equal(currentLabel(), 'Update');
  const refreshedUpdateLink = h.renderer.root.find(
    (node) => node.type === 'a' && node.props['data-toc-target'] === 'host-preferences-update-section'
  );
  assert.equal(refreshedUpdateLink.props['aria-current'], 'location');
  assert.deepEqual(
    JSON.parse(JSON.stringify(scrollIntoViewCalls[scrollIntoViewCalls.length - 1])),
    {
      id: 'host-preferences-update-section',
      options: { behavior: 'smooth', block: 'start' },
    }
  );
});

test('P800 preserves existing Host Preferences save and browse-root validation behavior', async (t) => {
  const h = await mountSurface();
  t.after(h.unmount);

  const saveBtn = () => h.byId('host-preferences-save-btn')[0];
  const displayNameInput = () => h.byId('host-display-name')[0];
  const browseInput = () => h.byId('host-default-browse-path')[0];

  assert.equal(saveBtn().props.disabled, true);

  // Validation: blank Default Browse Root is rejected with P449 shell notice.
  await act(async () => {
    browseInput().props.onChange({ target: { value: '   ' } });
  });
  assert.equal(saveBtn().props.disabled, false);
  await act(async () => {
    await saveBtn().props.onClick();
  });
  assert.equal(h.puts.length, 0);
  assert.ok(h.shellNotices.some(([msg, opts]) => msg === 'Enter a default folder path before saving.' && opts?.error === true));

  // Restore valid browse root and edit display name -> PUT /dev/preferences sends changed field.
  await act(async () => {
    browseInput().props.onChange({ target: { value: '/tmp/workspace' } });
    displayNameInput().props.onChange({ target: { value: 'Renamed Studio Host' } });
  });
  await act(async () => {
    await saveBtn().props.onClick();
  });
  assert.equal(h.puts.length, 1);
  assert.deepEqual(h.puts[0], { display_name: 'Renamed Studio Host' });
});

test('P800/P822 unified phone card UI + stepped responsive TOC across desktop, foldables (Pixel Fold, iPhone Duo), tablet, and narrow phones', async (t) => {
  const sharedFrameSource = fs.readFileSync(sharedFramePath, 'utf8');
  const legacyStyles = fs.readFileSync(legacyStylesPath, 'utf8');
  const primaryCss = sharedFrameSource.match(/const HOST_PREFERENCES_PRIMARY_ACTIONS = `([\s\S]*?)`;/)?.[1];
  const wideTocCss = sharedFrameSource.match(/export const HOST_PREFERENCES_WIDE_TOC_LAYOUT = `([\s\S]*?)`;/)?.[1];
  assert.ok(primaryCss, 'HOST_PREFERENCES_PRIMARY_ACTIONS exists');
  assert.ok(wideTocCss, 'HOST_PREFERENCES_WIDE_TOC_LAYOUT exists');
  assert.doesNotMatch(
    wideTocCss,
    /@container\s+host-prefs\s*\(\s*min-width:\s*600px\s*\)/,
    'P822 removes the legacy desktop 600px container query branch'
  );
  assert.doesNotMatch(
    wideTocCss,
    /\.kv-table\s*\{[^}]*grid-template-columns\s*:\s*minmax\(165px/s,
    'P822 removes the legacy desktop two-column .kv-table override'
  );

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  await page.setContent(`
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; }
      .frame { display: flex; width: 100vw; height: 100vh; overflow: hidden; }
      .sidebar { width: 248px; flex: 0 0 248px; background: #efe8dc; }
      .sidebar.collapsed { display: none; }
      .oysterun-shared-host-shell { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; height: 100%; }
      .oysterun-shared-host-shell .app-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; }
      .oysterun-shared-host-shell .topbar { height: 56px; flex: 0 0 56px; }
      .oysterun-shared-host-shell .workspace { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
      ${legacyStyles}
      ${primaryCss}
      ${wideTocCss}
    </style>
    <div class="frame">
      <aside id="sidebar" class="sidebar"></aside>
      <div class="oysterun-shared-host-shell">
        <div class="app-shell">
          <header class="topbar">Host Preferences</header>
          <main class="workspace">
            <section id="host-preferences-view" class="view view-page-scroll active" data-oysterun-p800-layout="toc-wide">
              <div class="page-screen">
                <section class="panel page-form-panel settings-list-page hp-shell has-toc">
                  <aside id="host-preferences-toc" class="hp-toc-panel" data-open="false">
                    <button id="host-preferences-toc-summary" class="hp-toc-summary" type="button">On this page · Account</button>
                    <nav id="host-preferences-toc-nav" class="hp-toc-nav">
                      <p class="hp-toc-heading">On this page</p>
                      <ol class="hp-toc-list">
                        <li><a class="hp-toc-link" href="#host-preferences-account-section" data-toc-target="host-preferences-account-section" aria-current="location">Account</a></li>
                        <li><a class="hp-toc-link" href="#host-preferences-update-section" data-toc-target="host-preferences-update-section">Update</a></li>
                        <li><a class="hp-toc-link" href="#host-preferences-provider-opencode-section" data-toc-target="host-preferences-provider-opencode-section">OpenCode</a></li>
                      </ol>
                    </nav>
                  </aside>
                  <div class="hp-main-col">
                    <div class="host-preferences-table-stack settings-list-stack">
                      <section id="host-preferences-account-section" class="table-panel" style="min-height: 1800px;">
                        <div class="table-title"><div class="table-title-main"><strong>Account</strong><div class="table-title-copy">Account copy</div></div></div>
                        <div class="kv-table">
                          <div class="kv-label">Oysterun Account</div>
                          <div class="kv-value"><button id="bind-btn" class="btn-primary" type="button">Bind this Host</button></div>
                          <div class="kv-label">Bound At</div>
                          <div class="kv-value"><div id="host-account-claimed-at">12/14/2026, 9:55:51 AM</div></div>
                          <div class="kv-label">Actions</div>
                          <div class="kv-value"><div class="toolbar"><button id="host-account-unbind-btn" class="btn-ghost" type="button">Unbind Account</button></div></div>
                        </div>
                      </section>
                      <section id="host-preferences-update-section" class="table-panel" style="min-height: 3200px;">
                        <div class="table-title"><div class="table-title-main"><strong>Update</strong></div></div>
                        <div class="kv-table">
                          <div class="kv-label">Local address</div>
                          <div class="kv-value"><div class="settings-copy-url-control"><input value="http://127.0.0.1:4402" readonly /><button id="copy-url-btn" class="btn-primary btn-compact settings-copy-url-btn">Copy</button></div></div>
                          <div class="kv-label">Custom address</div>
                          <div class="kv-value">
                            <div class="p584-custom-address">
                              <div class="p584-custom-address-field">
                                <input value="my-host" placeholder="my-host" />
                                <span class="p584-custom-address-suffix">.tunnel.oysterun.com</span>
                              </div>
                              <div class="p584-custom-address-full">Full address: <span class="p584-custom-address-name">my-host</span><span class="p584-custom-address-domain">.tunnel.oysterun.com</span></div>
                              <button class="btn-ghost settings-copy-url-btn p584-custom-address-copy" type="button">Copy</button>
                            </div>
                          </div>
                        </div>
                      </section>
                      <section id="host-preferences-provider-opencode-section" class="table-panel" style="min-height: 1400px;">
                        <div class="table-title"><div class="table-title-main"><strong>OpenCode Runtime Defaults</strong></div></div>
                        <div class="kv-table">
                          <div class="kv-label">OpenCode Command</div>
                          <div class="kv-value"><input value="" placeholder="/path/to/opencode" /></div>
                        </div>
                      </section>
                    </div>
                  </div>
                </section>
              </div>
            </section>
          </main>
        </div>
      </div>
    </div>
    <script>
      const toc = document.getElementById('host-preferences-toc');
      const summary = document.getElementById('host-preferences-toc-summary');
      const view = document.getElementById('host-preferences-view');
      window.__p800LastRequestedScrollTop = null;
      summary.addEventListener('click', () => {
        toc.setAttribute('data-open', toc.getAttribute('data-open') === 'true' ? 'false' : 'true');
      });
      document.querySelectorAll('.hp-toc-link').forEach((link) => {
        link.addEventListener('click', (e) => {
          e.preventDefault();
          const wasOpen = toc.getAttribute('data-open') === 'true';
          toc.setAttribute('data-open', 'false');
          const runScroll = () => {
            const target = document.getElementById(link.dataset.tocTarget);
            if (!target) return;
            const offset = view.clientWidth >= 440 ? 18 : 66;
            const rawTop = view.scrollTop + (target.getBoundingClientRect().top - view.getBoundingClientRect().top) - offset;
            const maxScrollTop = Math.max(0, view.scrollHeight - view.clientHeight);
            const clampedTop = Math.min(maxScrollTop, Math.max(0, rawTop));
            window.__p800LastRequestedScrollTop = clampedTop;
            view.scrollTo({ top: clampedTop, behavior: 'smooth' });
          };
          if (wasOpen) {
            requestAnimationFrame(() => requestAnimationFrame(runScroll));
          } else {
            runScroll();
          }
        });
      });
    </script>
  `);

  const measure = () => page.evaluate(() => {
    const view = document.getElementById('host-preferences-view');
    const shell = document.querySelector('.hp-shell');
    const toc = document.getElementById('host-preferences-toc');
    const summary = document.getElementById('host-preferences-toc-summary');
    const nav = document.getElementById('host-preferences-toc-nav');
    const mainCol = document.querySelector('.hp-main-col');
    const account = document.getElementById('host-preferences-account-section');
    const titleCopy = account.querySelector('.table-title-copy');
    const kvTable = account.querySelector('.kv-table');
    const bindBtn = document.getElementById('bind-btn');
    const bindCell = bindBtn.closest('.kv-value');
    const claimedAt = document.getElementById('host-account-claimed-at');
    const unbindBtn = document.getElementById('host-account-unbind-btn');
    const copyUrlBtn = document.getElementById('copy-url-btn');
    const claimedCell = claimedAt.closest('.kv-value');
    const unbindCell = unbindBtn.closest('.kv-value');
    const innerWidth = (el) => {
      const style = getComputedStyle(el);
      return el.getBoundingClientRect().width - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0');
    };
    return {
      viewRect: view.getBoundingClientRect().toJSON(),
      viewWidth: Math.round(view.getBoundingClientRect().width),
      viewScrollWidth: view.scrollWidth,
      viewClientWidth: view.clientWidth,
      shellWidth: Math.round(shell.getBoundingClientRect().width),
      shellHeight: Math.round(shell.getBoundingClientRect().height),
      tocRect: toc.getBoundingClientRect().toJSON(),
      summaryRect: summary.getBoundingClientRect().toJSON(),
      mainRect: mainCol.getBoundingClientRect().toJSON(),
      summaryDisplay: getComputedStyle(summary).display,
      navDisplay: getComputedStyle(nav).display,
      tocPosition: getComputedStyle(toc).position,
      tocOpen: toc.getAttribute('data-open'),
      titleCopyDisplay: getComputedStyle(titleCopy).display,
      scrollTop: view.scrollTop,
      scrollMarginTop: getComputedStyle(account).scrollMarginTop,
      kvColumns: getComputedStyle(kvTable).gridTemplateColumns.split(' ').length,
      bindBtnWidth: Math.round(bindBtn.getBoundingClientRect().width),
      bindCellInnerWidth: Math.round(innerWidth(bindCell)),
      unbindBtnWidth: Math.round(unbindBtn.getBoundingClientRect().width),
      unbindCellInnerWidth: Math.round(innerWidth(unbindCell)),
      copyUrlBtnWidth: Math.round(copyUrlBtn.getBoundingClientRect().width),
      claimedAtLeftDelta: Math.round(claimedAt.getBoundingClientRect().left - (claimedCell.getBoundingClientRect().left + parseFloat(getComputedStyle(claimedCell).paddingLeft || '0'))),
      unbindBtnLeftDelta: Math.round(unbindBtn.getBoundingClientRect().left - (unbindCell.getBoundingClientRect().left + parseFloat(getComputedStyle(unbindCell).paddingLeft || '0'))),
    };
  });

  // 1440px with Sidebar open (248px) -> remaining content >= 860px -> centered 236px Left TOC + 640px unified phone card column
  let m = await measure();
  assert.ok(m.viewWidth >= 1100, `1440px content width >= 1100 (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `1440px has no horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(m.tocPosition, 'sticky');
  assert.equal(Math.round(m.tocRect.width), 236, `1440px Left TOC width is 236px (${m.tocRect.width})`);
  assert.equal(Math.round(m.mainRect.width), 640, `1440px main card column width is 640px (${m.mainRect.width})`);
  assert.ok(
    Math.abs((m.tocRect.left - m.viewRect.left) - (m.viewRect.right - m.mainRect.right)) <= 2,
    `1440px TOC + 640px card column are horizontally centered (left=${m.tocRect.left - m.viewRect.left}, right=${m.viewRect.right - m.mainRect.right})`
  );
  assert.ok(m.shellHeight > 5000, `shell expands to full content height (${m.shellHeight}px)`);
  assert.ok(m.tocRect.right <= m.mainRect.left + 1, 'Left TOC sits strictly left of main form');
  assert.ok(Math.abs(m.tocRect.top - m.mainRect.top) <= 2, 'Left TOC aligns at top with main form');
  assert.equal(m.kvColumns, 1, 'P822 desktop uses single-column phone card layout');
  assert.equal(m.titleCopyDisplay, 'none', 'P822 desktop hides legacy inline .table-title-copy');
  assert.ok(Math.abs(m.bindBtnWidth - m.bindCellInnerWidth) <= 2, `1440px primary button is 100% full width (${m.bindBtnWidth} vs ${m.bindCellInnerWidth})`);
  assert.ok(Math.abs(m.unbindBtnWidth - m.unbindCellInnerWidth) <= 2, `1440px Unbind Account button is 100% full width (${m.unbindBtnWidth} vs ${m.unbindCellInnerWidth})`);
  assert.ok(m.copyUrlBtnWidth < 120, `1440px inline Copy button remains compact (${m.copyUrlBtnWidth}px)`);
  assert.equal(m.scrollMarginTop, '20px');
  assert.ok(Math.abs(m.claimedAtLeftDelta) <= 2, `1440px BOUND AT value must be left-aligned (delta=${m.claimedAtLeftDelta})`);
  assert.ok(Math.abs(m.unbindBtnLeftDelta) <= 2, `1440px Unbind Account button must be left-aligned (delta=${m.unbindBtnLeftDelta})`);

  // D1 guard: scrolling down to Update (1850px) and OpenCode (5100px) keeps sticky Left TOC pinned inside scrollport
  for (const scrollY of [1850, 5100]) {
    await page.evaluate((y) => {
      document.getElementById('host-preferences-view').scrollTop = y;
    }, scrollY);
    const afterScroll = await measure();
    assert.ok(
      afterScroll.tocRect.top >= afterScroll.viewRect.top + 8 && afterScroll.tocRect.top <= afterScroll.viewRect.top + 32,
      `D1: Sticky Left TOC stays pinned at scrollTop=${scrollY} (tocTop=${afterScroll.tocRect.top}, viewTop=${afterScroll.viewRect.top})`
    );
  }
  await page.evaluate(() => {
    document.getElementById('host-preferences-view').scrollTop = 0;
  });

  // 1280x860 desktop with Sidebar open (248px) -> remaining content >= 860px -> centered 236px Left TOC + 640px card column
  await page.setViewportSize({ width: 1280, height: 860 });
  m = await measure();
  assert.ok(m.viewWidth >= 860, `1280px content width >= 860 (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `1280px has no horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(Math.round(m.tocRect.width), 236, `1280px Left TOC width is 236px (${m.tocRect.width})`);
  assert.equal(Math.round(m.mainRect.width), 640, `1280px main card column width is 640px (${m.mainRect.width})`);
  assert.ok(
    Math.abs((m.tocRect.left - m.viewRect.left) - (m.viewRect.right - m.mainRect.right)) <= 2,
    `1280px TOC + 640px card column are horizontally centered (left=${m.tocRect.left - m.viewRect.left}, right=${m.viewRect.right - m.mainRect.right})`
  );
  assert.equal(m.kvColumns, 1);
  assert.ok(Math.abs(m.bindBtnWidth - m.bindCellInnerWidth) <= 2, `1280px primary button is 100% full width (${m.bindBtnWidth} vs ${m.bindCellInnerWidth})`);
  assert.ok(Math.abs(m.unbindBtnWidth - m.unbindCellInnerWidth) <= 2, `1280px Unbind Account button is 100% full width (${m.unbindBtnWidth} vs ${m.unbindCellInnerWidth})`);

  const setSidebar = async (widthPx) => {
    await page.evaluate((w) => {
      const sb = document.getElementById('sidebar');
      if (w <= 0) {
        sb.classList.add('collapsed');
      } else {
        sb.classList.remove('collapsed');
        sb.style.width = `${w}px`;
        sb.style.flex = `0 0 ${w}px`;
      }
    }, widthPx);
  };

  // 1024px with Sidebar open (248px) -> remaining content 776px in [680, 860) -> medium 196px Left TOC + single-column cards
  await page.setViewportSize({ width: 1024, height: 800 });
  await setSidebar(248);
  m = await measure();
  assert.ok(m.viewWidth >= 680 && m.viewWidth < 860, `1024px sidebar-open content width in [680,860) (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `1024px sidebar-open has no horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(m.tocPosition, 'sticky');
  assert.equal(Math.round(m.tocRect.width), 196, `1024px sidebar-open medium Left TOC width is 196px (${m.tocRect.width})`);
  assert.ok(m.tocRect.right <= m.mainRect.left + 1);
  assert.equal(m.kvColumns, 1);
  assert.ok(m.mainRect.width <= 640 + 1, `1024px sidebar-open main card column <= 640px (${m.mainRect.width})`);
  assert.equal(m.scrollMarginTop, '20px');

  // 1024px with Sidebar collapsed -> remaining content >= 860px -> full 236px Left TOC alongside 640px single-column cards
  await setSidebar(0);
  m = await measure();
  assert.ok(m.viewWidth >= 860, `1024px sidebar-collapsed content width >= 860 (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `1024px sidebar-collapsed has no horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(Math.round(m.tocRect.width), 236);
  assert.ok(m.mainRect.width <= 640 + 1);
  assert.ok(m.tocRect.right <= m.mainRect.left + 1);
  assert.equal(m.kvColumns, 1);

  // Pixel 9 Pro Fold unfolded (791x820 and 847x878) — BOTH with 300px sidebar open and without sidebar -> left side TOC visible, zero overflow, full-width primary buttons
  for (const vp of [{ width: 791, height: 820, label: 'Pixel Fold 791x820' }, { width: 847, height: 878, label: 'Pixel Fold 847x878' }]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });

    // With 300px sidebar open -> compact 152px side TOC
    await setSidebar(300);
    m = await measure();
    assert.ok(m.viewWidth >= 440 && m.viewWidth < 680, `${vp.label} sidebar-open width in [440,680) (${m.viewWidth})`);
    assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `${vp.label} sidebar-open zero horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
    assert.equal(m.summaryDisplay, 'none', `${vp.label} sidebar-open hides top TOC summary`);
    assert.equal(m.navDisplay, 'block', `${vp.label} sidebar-open shows side TOC nav`);
    assert.equal(m.tocPosition, 'sticky');
    assert.equal(Math.round(m.tocRect.width), 152, `${vp.label} sidebar-open compact Left TOC is 152px (${m.tocRect.width})`);
    assert.ok(m.tocRect.right <= m.mainRect.left + 1, `${vp.label} sidebar-open TOC sits strictly left of cards`);
    assert.equal(m.kvColumns, 1);
    assert.ok(Math.abs(m.bindBtnWidth - m.bindCellInnerWidth) <= 2, `${vp.label} sidebar-open primary button full width (${m.bindBtnWidth} vs ${m.bindCellInnerWidth})`);

    // Without sidebar -> medium 196px side TOC
    await setSidebar(0);
    m = await measure();
    assert.ok(m.viewWidth >= 680 && m.viewWidth < 860, `${vp.label} sidebar-closed width in [680,860) (${m.viewWidth})`);
    assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `${vp.label} sidebar-closed zero horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
    assert.equal(m.summaryDisplay, 'none', `${vp.label} sidebar-closed hides top TOC summary`);
    assert.equal(m.navDisplay, 'block', `${vp.label} sidebar-closed shows side TOC nav`);
    assert.equal(m.tocPosition, 'sticky');
    assert.equal(Math.round(m.tocRect.width), 196, `${vp.label} sidebar-closed medium Left TOC is 196px (${m.tocRect.width})`);
    assert.ok(m.tocRect.right <= m.mainRect.left + 1, `${vp.label} sidebar-closed TOC sits strictly left of cards`);
    assert.equal(m.kvColumns, 1);
    assert.ok(Math.abs(m.bindBtnWidth - m.bindCellInnerWidth) <= 2, `${vp.label} sidebar-closed primary button full width (${m.bindBtnWidth} vs ${m.bindCellInnerWidth})`);
  }

  // iPhone Duo unfolded: landscape 951x669 (with 360px sidebar & without) and portrait 669x951 (without sidebar) -> side TOC visible, zero overflow
  await page.setViewportSize({ width: 951, height: 669 });
  await setSidebar(360);
  m = await measure();
  assert.ok(m.viewWidth >= 440 && m.viewWidth < 680, `iPhone Duo 951x669 sidebar-open width in [440,680) (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `iPhone Duo 951x669 sidebar-open zero overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(Math.round(m.tocRect.width), 152);
  assert.ok(m.tocRect.right <= m.mainRect.left + 1);

  await setSidebar(0);
  m = await measure();
  assert.ok(m.viewWidth >= 860, `iPhone Duo 951x669 sidebar-closed width >= 860 (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `iPhone Duo 951x669 sidebar-closed zero overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(Math.round(m.tocRect.width), 236);
  assert.ok(m.tocRect.right <= m.mainRect.left + 1);

  await page.setViewportSize({ width: 669, height: 951 });
  await setSidebar(0);
  m = await measure();
  assert.ok(m.viewWidth >= 440 && m.viewWidth < 680, `iPhone Duo 669x951 portrait width in [440,680) (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `iPhone Duo 669x951 portrait zero overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(Math.round(m.tocRect.width), 152);
  assert.ok(m.tocRect.right <= m.mainRect.left + 1);

  // 820px Tablet (Sidebar collapsed) -> remaining content in [680, 860) -> medium 196px Left TOC + unified single-column cards
  await page.setViewportSize({ width: 820, height: 900 });
  await setSidebar(0);
  m = await measure();
  assert.ok(m.viewWidth >= 680 && m.viewWidth < 860, `820px content width in [680,860) (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `820px has no horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'none');
  assert.equal(m.navDisplay, 'block');
  assert.equal(Math.round(m.tocRect.width), 196);
  assert.ok(m.tocRect.right <= m.mainRect.left + 1);
  assert.equal(m.kvColumns, 1);
  assert.ok(m.mainRect.width <= 640 + 1);
  assert.ok(Math.abs(m.bindBtnWidth - m.bindCellInnerWidth) <= 2, `820px primary button is 100% full width (${m.bindBtnWidth} vs ${m.bindCellInnerWidth})`);

  // 430x932 Narrow Phone -> top floating TOC bar preserved + zero overflow
  await page.setViewportSize({ width: 430, height: 932 });
  await setSidebar(0);
  m = await measure();
  assert.ok(m.viewWidth <= 430, `430px content width <= 430 (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `430px has no horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.equal(m.summaryDisplay, 'flex');
  assert.equal(m.navDisplay, 'none');
  assert.ok(m.tocRect.height >= 40, `430px collapsed TOC panel is not crushed (h=${m.tocRect.height})`);
  assert.equal(m.kvColumns, 1);
  assert.equal(m.scrollMarginTop, '68px');

  // 390px Phone -> single-column layout preserved + clickable sticky top TOC + zero overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await setSidebar(0);
  m = await measure();
  assert.ok(m.viewWidth <= 390, `390px content width <= 390 (${m.viewWidth})`);
  assert.ok(m.viewScrollWidth <= m.viewClientWidth + 1, `390px has no horizontal overflow (${m.viewScrollWidth} <= ${m.viewClientWidth})`);
  assert.ok(m.shellWidth <= 430);
  assert.equal(m.summaryDisplay, 'flex');
  assert.equal(m.navDisplay, 'none');
  assert.ok(m.tocRect.height >= 40, `D2 390px: collapsed TOC panel is not crushed (h=${m.tocRect.height})`);
  assert.ok(m.summaryRect.height >= 40, `D2 390px: summary button is full clickable height (h=${m.summaryRect.height})`);
  assert.equal(m.kvColumns, 1);
  assert.equal(m.scrollMarginTop, '68px');
  assert.ok(Math.abs(m.bindBtnWidth - m.bindCellInnerWidth) <= 2, `390px primary button is 100% full width (${m.bindBtnWidth} vs ${m.bindCellInnerWidth})`);
  assert.ok(Math.abs(m.unbindBtnWidth - m.unbindCellInnerWidth) <= 2, `390px Unbind Account button is 100% full width (${m.unbindBtnWidth} vs ${m.unbindCellInnerWidth})`);
  assert.ok(Math.abs(m.claimedAtLeftDelta) <= 2, `390px BOUND AT value must be left-aligned (delta=${m.claimedAtLeftDelta})`);
  assert.ok(Math.abs(m.unbindBtnLeftDelta) <= 2, `390px Unbind Account button must be left-aligned (delta=${m.unbindBtnLeftDelta})`);

  // Real click on #host-preferences-toc-summary expands TOC as overlay (zero scrollHeight shift)
  const beforeOpenScrollHeight = await page.evaluate(() => document.getElementById('host-preferences-view').scrollHeight);
  await page.click('#host-preferences-toc-summary');
  m = await measure();
  assert.equal(m.tocOpen, 'true');
  assert.equal(m.navDisplay, 'block');
  const whileOpenScrollHeight = await page.evaluate(() => document.getElementById('host-preferences-view').scrollHeight);
  assert.equal(
    whileOpenScrollHeight,
    beforeOpenScrollHeight,
    `390px mobile TOC overlay must not shift scrollHeight (before=${beforeOpenScrollHeight}, open=${whileOpenScrollHeight})`
  );

  // Defect 1 regression: clicking OpenCode from expanded mobile TOC never overshoots maxScrollTop and lands cleanly on OpenCode
  await page.click('.hp-toc-link[data-toc-target="host-preferences-provider-opencode-section"]');
  await page.waitForFunction(() => {
    const view = document.getElementById('host-preferences-view');
    const opencode = document.getElementById('host-preferences-provider-opencode-section');
    const vRect = view.getBoundingClientRect();
    const oRect = opencode.getBoundingClientRect();
    return document.getElementById('host-preferences-toc').getAttribute('data-open') === 'false'
      && view.scrollTop > 4000
      && oRect.top < vRect.bottom
      && oRect.bottom > vRect.top;
  }, { timeout: 5000 });
  const atOpenCode = await page.evaluate(() => {
    const view = document.getElementById('host-preferences-view');
    const opencode = document.getElementById('host-preferences-provider-opencode-section');
    return {
      scrollTop: view.scrollTop,
      maxScrollTop: Math.max(0, view.scrollHeight - view.clientHeight),
      requestedTop: window.__p800LastRequestedScrollTop,
      opencodeTop: opencode.getBoundingClientRect().top,
      viewTop: view.getBoundingClientRect().top,
      viewBottom: view.getBoundingClientRect().bottom,
    };
  });
  assert.ok(
    atOpenCode.requestedTop <= atOpenCode.maxScrollTop + 1,
    `390px OpenCode TOC scroll target must be clamped <= maxScrollTop (req=${atOpenCode.requestedTop}, max=${atOpenCode.maxScrollTop})`
  );
  assert.ok(
    atOpenCode.scrollTop <= atOpenCode.maxScrollTop + 1,
    `390px OpenCode scrollTop must never overshoot bottom (scrollTop=${atOpenCode.scrollTop}, max=${atOpenCode.maxScrollTop})`
  );

  // Defect 2 regression: re-opening mobile TOC at bottom (OpenCode) and clicking Update scrolls UP cleanly to Update (not stuck!)
  await page.click('#host-preferences-toc-summary');
  m = await measure();
  assert.equal(m.tocOpen, 'true');
  assert.equal(m.navDisplay, 'block');
  await page.click('.hp-toc-link[data-toc-target="host-preferences-update-section"]');
  await page.waitForFunction((prevTop) => {
    const view = document.getElementById('host-preferences-view');
    const update = document.getElementById('host-preferences-update-section');
    const vRect = view.getBoundingClientRect();
    const uRect = update.getBoundingClientRect();
    return document.getElementById('host-preferences-toc').getAttribute('data-open') === 'false'
      && view.scrollTop < prevTop - 1500
      && uRect.top >= vRect.top + 30
      && uRect.top <= vRect.top + 110;
  }, atOpenCode.scrollTop, { timeout: 5000 });
  m = await measure();
  assert.equal(m.tocOpen, 'false');
  assert.equal(m.navDisplay, 'none');
  assert.ok(
    m.scrollTop < atOpenCode.scrollTop - 1500,
    `390px second TOC click (Update) scrolled up from OpenCode (prev=${atOpenCode.scrollTop}, now=${m.scrollTop})`
  );
  assert.ok(
    m.tocRect.top >= m.viewRect.top && m.tocRect.top <= m.viewRect.top + 24,
    `390px collapsed top TOC bar stays sticky after second scroll (tocTop=${m.tocRect.top}, viewTop=${m.viewRect.top})`
  );

  // Third consecutive click: reopen TOC at Update -> click Account -> returns to top
  await page.click('#host-preferences-toc-summary');
  await page.click('.hp-toc-link[data-toc-target="host-preferences-account-section"]');
  await page.waitForFunction(() => document.getElementById('host-preferences-view').scrollTop <= 20, { timeout: 5000 });
});

test('P800 mobile TOC fix: computeHostPreferencesTocScrollTop clamps bottom overshoot and negative offsets', () => {
  assert.equal(
    computeHostPreferencesTocScrollTop({
      scrollTop: 0,
      scrollHeight: 6000,
      clientHeight: 750,
      boxTop: 50,
      targetTop: 5800,
      offset: 66,
    }),
    5250,
    'target near bottom clamps strictly to scrollHeight - clientHeight (never overshoots)'
  );
  assert.equal(
    computeHostPreferencesTocScrollTop({
      scrollTop: 2000,
      scrollHeight: 6000,
      clientHeight: 750,
      boxTop: 50,
      targetTop: -100,
      offset: 66,
    }),
    1784,
    'upward jump from bottom computes exact target scrollTop'
  );
  assert.equal(
    computeHostPreferencesTocScrollTop({
      scrollTop: 0,
      scrollHeight: 6000,
      clientHeight: 750,
      boxTop: 50,
      targetTop: 60,
      offset: 66,
    }),
    0,
    'top target clamps to 0'
  );
});

test('B1 HostPreferencesSurface reflects actual runtime Off after Off save fails (immediate error + reload AND reopen), hides managed/custom/QR controls, and shows P449 error notice', async (t) => {
  // 1. Immediate toggle Off write failure (runtime stopped, disk still managed_tunnel_enabled=true).
  const persistenceErrorText =
    'Remote Access was stopped for this session, but the change could not be saved to Host configuration and may turn back on after restart. Check file permissions and try again.';
  const hImmediate = await mountSurface(
    {
      managed_tunnel_enabled: true,
      remote_runtime_enabled: true,
      remote_state: 'remote_ready',
      managed_tunnel_status: 'ready',
      managed_endpoint: 'https://h-b1demo000001.tunnel.oysterun.com',
      account: { bound: true, provider: 'apple', email_display: 'owner@example.test' },
    },
    null,
    {
      onPostRemoteAccess: async (body, prefs) => {
        assert.equal(body.enabled, false);
        prefs.managed_tunnel_enabled = true;
        prefs.remote_runtime_enabled = false;
        prefs.remote_state = 'local_only';
        prefs.managed_tunnel_status = 'disabled';
        throw new Error(persistenceErrorText);
      },
    }
  );
  t.after(hImmediate.unmount);

  // Initially On with Managed Endpoint & QR visible.
  assert.equal(hImmediate.byId('host-remote-access-toggle')[0].props.checked, true);
  assert.equal(hImmediate.byId('host-managed-endpoint').length, 1);
  assert.equal(hImmediate.byId('host-login-qr-btn').length, 1);

  // Trigger toggle Off -> server throws 500 persistence error -> UI refreshes to actual runtime Off!
  await act(async () => {
    await hImmediate.byId('host-remote-access-toggle')[0].props.onChange({ target: { checked: false } });
  });

  assert.equal(hImmediate.byId('host-remote-access-toggle')[0].props.checked, false, 'Switch must be Off when runtime is stopped');
  assert.equal(hImmediate.byId('host-remote-access-status')[0].children.join(''), 'Off');
  assert.match(
    hImmediate.byId('host-remote-access-hint')[0].children.join(''),
    /could not be saved|after restart/i
  );
  assert.equal(hImmediate.byId('host-managed-endpoint').length, 0, 'Managed Endpoint must be hidden when runtime is Off');
  assert.equal(hImmediate.byId('host-managed-tunnel-status').length, 0, 'Managed Tunnel Status must be hidden when runtime is Off');
  assert.equal(hImmediate.byId('host-managed-relay-usage').length, 0, 'Managed Relay Usage must be hidden when runtime is Off');
  // P851: Local-only Pairing QR stays visible so phones can pair over LAN/local without Remote Access.
  assert.equal(hImmediate.byId('host-login-qr-btn').length, 1, 'P851 local-only Pairing QR action stays visible when runtime is Off');
  assert.ok(
    hImmediate.shellNotices.some(
      ([msg, opts]) => opts?.error === true && /could not be saved|after restart/i.test(String(msg || ''))
    ),
    'Explicit P449 persistence failure error notice must be shown'
  );

  // 2. Reopening Host Preferences while managed_tunnel_enabled=true & remote_runtime_enabled=false.
  const hReopen = await mountSurface({
    managed_tunnel_enabled: true,
    remote_runtime_enabled: false,
    remote_state: 'local_only',
    managed_tunnel_status: 'disabled',
    managed_endpoint: 'https://h-b1demo000001.tunnel.oysterun.com',
    account: { bound: true, provider: 'apple', email_display: 'owner@example.test' },
  });
  t.after(hReopen.unmount);

  assert.equal(hReopen.byId('host-remote-access-toggle')[0].props.checked, false, 'Reopened switch must be Off');
  assert.equal(hReopen.byId('host-remote-access-status')[0].children.join(''), 'Off');
  assert.match(
    hReopen.byId('host-remote-access-hint')[0].children.join(''),
    /could not be saved|after restart/i
  );
  assert.equal(hReopen.byId('host-managed-endpoint').length, 0);
  assert.equal(hReopen.byId('host-managed-tunnel-status').length, 0);
  assert.equal(hReopen.byId('host-managed-relay-usage').length, 0);
  assert.equal(hReopen.byId('host-login-qr-btn').length, 1, 'P851 local-only Pairing QR stays visible on reopen');
  assert.ok(
    hReopen.shellNotices.some(
      ([msg, opts]) => opts?.error === true && /could not be saved|after restart/i.test(String(msg || ''))
    ),
    'Reopening with unsaved Off state must surface explicit P449 persistence failure notice'
  );
});

test('A1 (Owner 2026-12-25) / P901: Remote Access moves bound non-error hints into OysterunInfoButton popover while keeping Suspended warnings inline', async (t) => {
  const nonErrorCases = [
    {
      name: 'Off',
      prefs: {
        managed_tunnel_enabled: false,
        remote_runtime_enabled: false,
        remote_state: 'local_only',
        managed_tunnel_status: 'disabled',
        account: { bound: true, bound_provider: 'google', bound_email_display: 'owner@example.test' },
      },
      expectedLabel: 'Off',
      expectedPopover: 'Remote access is off. Your account binding stays linked and local access continues normally. Turn on Remote Access anytime without re-binding.',
    },
    {
      name: 'Connecting…',
      prefs: {
        managed_tunnel_enabled: true,
        remote_runtime_enabled: true,
        remote_state: 'connecting',
        managed_tunnel_status: 'pending',
        managed_tunnel_status_detail: 'Managed Connector authority is unavailable. The Tunnel URL is not reachable while Oysterun retries.',
        account: { bound: true, bound_provider: 'google', bound_email_display: 'owner@example.test' },
      },
      expectedLabel: 'Connecting…',
      expectedPopover: 'Managed Connector authority is unavailable. The Tunnel URL is not reachable while Oysterun retries.',
    },
  ];

  const textOf = (n) => (typeof n === 'string' ? n : (n?.children || []).map(textOf).join(''));

  for (const c of nonErrorCases) {
    const h = await mountSurface(c.prefs);
    t.after(h.unmount);
    assert.equal(h.byId('host-remote-access-status')[0].children.join(''), c.expectedLabel, `${c.name}: status label`);
    assert.equal(h.byId('host-remote-access-hint').length, 0, `${c.name}: must NOT render inline helper below label`);
    const infoBtn = h.renderer.root.findAll(
      (n) => n.type === 'button' && n.props?.['data-oysterun-info-btn'] === 'host-remote-access-status'
    )[0];
    assert.ok(infoBtn, `${c.name}: must render OysterunInfoButton beside status label`);
    await act(async () => infoBtn.props.onClick({ stopPropagation() {} }));
    const pop = h.renderer.root.findAll(
      (n) => n.type === 'div' && n.props?.['data-oysterun-info-popover'] === 'host-remote-access-status'
    )[0];
    assert.ok(pop, `${c.name}: popover must open on click`);
    assert.equal(textOf(pop), c.expectedPopover, `${c.name}: popover text`);
    await h.unmount();
  }

  for (const [reason, expectedMatch] of [
    ['account_suspended', /account is suspended/i],
    ['host_abuse_suspended', /suspended for this Host/i],
    ['connectivity_route_suspended', /suspended for this Host/i],
  ]) {
    const h = await mountSurface({
      managed_tunnel_enabled: false,
      remote_runtime_enabled: false,
      remote_state: 'local_only',
      managed_tunnel_status: 'disabled',
      managed_tunnel_status_reason: reason,
      account: { bound: true, bound_provider: 'google', bound_email_display: 'owner@example.test' },
    });
    t.after(h.unmount);
    assert.equal(h.byId('host-remote-access-status')[0].children.join(''), 'Suspended', `${reason}: status label`);
    const inlineHints = h.byId('host-remote-access-hint');
    assert.equal(inlineHints.length, 1, `${reason}: Suspended warning MUST stay directly visible inline`);
    assert.match(String(inlineHints[0].props.className || ''), /\bfield-warning\b/, `${reason}: must keep red warning class`);
    assert.match(inlineHints[0].children.join(''), expectedMatch, `${reason}: inline warning text`);
    const infoBtns = h.renderer.root.findAll(
      (n) => n.type === 'button' && n.props?.['data-oysterun-info-btn'] === 'host-remote-access-status'
    );
    assert.equal(infoBtns.length, 0, `${reason}: must not hide Suspended warning inside info popover`);
    await h.unmount();
  }
});
