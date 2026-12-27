import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { oysterunSharedModules } from './p732-shared-modules.mjs';
// P781: the Relay traffic-limit helpers (oysterunTrafficLimit.ts); a refused request is not part of this test.
const P781_TRAFFIC_LIMIT_STUB = { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached', OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.', OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached', OYSTERUN_TRAFFIC_LIMIT_TEXT: '', isOysterunTrafficLimitError: () => false, throwIfOysterunTrafficLimit: () => undefined };
const P732 = oysterunSharedModules(React);

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, '../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx');
const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), { fileName: sourcePath, compilerOptions: {
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
} }).outputText;
const defaults = {
  claude: { model: 'claude', reasoning_effort: '', permission_mode: 'default' },
  codex: { model: 'codex', reasoning_effort: '', approval_policy: 'on-request' },
  xai: { model: 'grok', reasoning_effort: '', approval_policy: 'on-request' },
};
const storage = new Map();
const sessionStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) };
const clickedDownloads = [];
const document = {
  getElementById: (id) => id === 'host-default-session-defaults-json' ? { textContent: JSON.stringify(defaults) } : null,
  createElement(tag) { assert.equal(tag, 'a'); return { href: '', download: '', click() { clickedDownloads.push({ href: this.href, download: this.download }); } }; },
};
const windowObject = { setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, removeEventListener() {}, confirm: () => true,
  isSecureContext: true, location: { origin: 'https://host.test', port: '4402' } };
const stableNavigate = () => undefined;
let activeHarness;
const module = { exports: {} };
// P506: the pure settings sync rules (changed fields, read again) run as they are.
const settingsSyncModule = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(fs.readFileSync(new URL('../src/oysterun/OysterunSettingsSync.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText,
  { module: settingsSyncModule, exports: settingsSyncModule.exports }
);
// P591 / P594: the restore-failure wording and byte helpers import nothing, so the real modules are loaded.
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
  module, exports: module.exports, require(id) {
    if (id === '../../OysterunSettingsSync') return settingsSyncModule.exports;
    if (id === '../../useOysterunSettingsResync') return { useOysterunSettingsResync() {} };
    if (id === 'react') return React;
    if (id === 'react-router-dom') return { useNavigate: () => stableNavigate, useSearchParams: () => [new URLSearchParams()],
      useLocation: () => ({ pathname: '/app/settings', search: '', state: null }), useBlocker: () => ({ state: 'unblocked' }) };
    if (id === '@capacitor/app') return { App: { getInfo: async () => ({ version: '1.6.0' }) } };
    if (id === '@capacitor/core') return { Capacitor: { isPluginAvailable: () => false } };
    if (id.endsWith('managed-host-browser.mjs')) return { getManagedHostConnectionStatus: () => ({ managed_transport_enabled: false }), subscribeManagedHostConnectionStatus: () => () => undefined };
    if (id.endsWith('browser-notification-capability.mjs')) return { resolveBrowserNotificationCapability: () => ({ state: 'enabled', supported: true, secure: true, permission: 'granted' }) };
    if (id === '../../OysterunHostClient') return { oysterunHostPageErrorText: (reason) => reason?.message || String(reason || ''),
      requestOysterunSessionSurface: (...args) => activeHarness.request(...args), requestOysterunSessionSurfaceDownload: (...args) => activeHarness.download(...args) };
    if (id === '../../OysterunHostAuthBoundary') return { expireOysterunHostSession() {}, isOysterunHostRequestSignInRejected: async () => false, useOysterunHostAuthReconnectState: () => 'restored' };
    if (id === '../../OysterunHostRestartHandoff') return {
      describeHostRestartHandoff: () => ({ updateRunning: false, restartLoading: false, updateStatus: '', restartStatus: '', betaStatus: '', updateError: '', betaError: '',
        betaConfirmation: false, recoveryConfirmation: activeHarness.lifecycle.confirmationVisible }),
      hasOysterunLifecycleFailure: (operation) => Boolean(operation?.root_failure), getOysterunUpdatePhase: () => '', isOysterunBetaInstallAvailable: () => false,
      isOysterunUpdateOperationBlocking: (payload) => payload?.update_operation?.blocking === true,
      isOysterunUpdateOperationRunning: (payload) => payload?.update_operation?.running === true,
      useHostRestartHandoff: () => [activeHarness.lifecycle, activeHarness.controller],
    };
    if (id === '../../OysterunUpdateReminder') return { subscribeOysterunAutomaticUpdateResult: () => () => undefined };
    if (id === '../../OysterunLifecycleOverlay') return { describeOysterunLifecycleOverlay: ({ state }) => state.confirmationVisible ? { phase: 'confirm', mode: state.confirmationMode } : null,
      OysterunLifecycleOverlay: ({ view }) => view ? React.createElement('div', { id: 'runtime-lifecycle-overlay', 'data-mode': view.mode }) : null };
    if (id === '../../OysterunLifecycleResult') return { markOysterunLifecycleResultSeen() {}, readOysterunLifecycleResult: (result) => result || null };
    if (id === '../../OysterunLifecycleResultNotice') return { showOysterunLifecycleResultNotice: (...args) => activeHarness.notices.push(args) };
    if (id === '../../device/OysterunDevice') return { isOysterunAndroidApp: () => false };
    if (id === '../../OysterunSaveFile') return { saveOysterunFile: async (_blob, download) => (clickedDownloads.push({ href: 'blob:p439', download }), { where: 'browser' }) };
    if (id === '../../OysterunNotificationRuntime') return { getOysterunPushReconciliationSnapshot: () => ({}), isOysterunCapacitorIOSRuntime: () => false,
      isOysterunIOSRemoteAPNsRegistered: () => false, reconcileOysterunIOSPushRegistration: async () => undefined,
      sendOysterunIOSPushTestNotification: async () => undefined, subscribeOysterunPushReconciliation: () => () => undefined };
    if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: (...args) => activeHarness.shellNotices.push(args) };
    if (id === '../shared/SharedHostFrame') return { SharedHostFrame: ({ children }) => React.createElement('main', null, children) };
    if (id === '../../OysterunRestoreFailureText' || id === '../../formatOysterunBytes') return realLeafModule(id);
    // P746: the real Host Preferences relay-usage text (its only import is the real byte formatter).
    if (id === './managedRelayUsageText') {
      const leaf = { exports: {} };
      vm.runInNewContext(
        ts.transpileModule(fs.readFileSync(new URL('../src/oysterun/surfaces/settings/managedRelayUsageText.ts', import.meta.url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
        }).outputText,
        { module: leaf, exports: leaf.exports, require: (dep) => {
          if (dep === '../../formatOysterunBytes') return realLeafModule(dep);
          throw new Error(`unexpected import ${dep}`);
        } }
      );
      return leaf.exports;
    }
    // P484: the custom Managed address field is its own component; not part of these update cases.
    if (id === './ManagedCustomAddress') return { ManagedCustomAddressField: () => null };
    if (id === './useMacLoginPreference') return { useMacLoginPreference: () => ({ supported: false, loaded: false, loading: false, saving: false, unknown: false, enabled: false, indeterminate: false, snapshot: null, inlineStatusText: '', inlineStatusWarning: false, toggle: async () => {}, refresh: async () => {} }) };
    if (id === './HostAccountSection') return { HostAccountSection: () => null };
    // P610: the Oysterun Skills card has its own tests (OysterunSkillsSection.component.test.tsx).
    if (id === './OysterunSkillsSection') return { OysterunSkillsReminder: () => null, OysterunSkillsSection: () => null, useOysterunSkills: () => ({}) };
    if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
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
          document,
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
  console, URL, URLSearchParams, Date, Math, JSON, Promise, Blob, FormData, AbortController, document, window: windowObject, sessionStorage,
  navigator: { mediaDevices: { getUserMedia: async () => undefined } }, MediaRecorder: class {}, setTimeout, clearTimeout, setInterval, clearInterval,
});
const { HostPreferencesSurface } = module.exports;

const recoveryUpdate = (kind = 'restore_and_restart', webAction = undefined) => ({
  update_supported: true, update_available: false,
  update_operation: { operation_id: 'p439-op', status: 'update_recovery_required', running: false, blocking: true,
    transaction_kind: kind === 'restart_only' ? 'restart_only' : 'update_latest_and_restart' },
  recovery_plan: { user_action: { kind, web_action: webAction, label: kind === 'restore_and_restart' ? 'Go back to 1.6.0' : 'Restart Host',
    title: 'The new version could not start', confirmation: 'Go back?' } },
});
const preferences = (update) => ({ host_restart_supported: true, default_browse_path: '/tmp', notification_sound_web_enabled: true,
  restore_previous_sessions_after_restart: true, update });

const restartDiagnosticUpdate = () => {
  const update = recoveryUpdate('restart_only');
  update.recovery_plan.user_action = { kind: 'export_diagnostics', label: 'Download diagnostic summary' };
  return update;
};

const failedLifecycleUpdate = () => ({
  update_supported: true,
  update_available: false,
  update_operation: {
    operation_id: 'p439-failed-op',
    status: 'failed',
    running: false,
    blocking: true,
    transaction_kind: 'update_latest_and_restart',
    root_failure: { message: 'Host restart failed' },
  },
});

async function mount(update) {
  storage.clear(); clickedDownloads.length = 0;
  const calls = { requests: [], downloads: [], recovery: [], notices: [], shellNotices: [] };
  const lifecycle = { confirmationVisible: false, confirmationMode: '', running: false, result: null, update: null, updateRevision: 0, betaUpdate: null, betaUpdateRevision: 0 };
  const controller = { cancelUpdateConfirmation() {}, restartHost() {}, openUpdateConfirmation() {}, openBetaConfirmation() {}, confirmUpdate() {},
    openRecoveryConfirmation(payload) { calls.recovery.push(payload); lifecycle.confirmationVisible = true; lifecycle.confirmationMode = 'restore_and_restart'; } };
  activeHarness = { ...calls, lifecycle, controller,
    async request(pathname) { calls.requests.push(pathname); if (pathname === '/dev/preferences') return preferences(update); if (pathname === '/providers') return { providers: [] }; throw new Error(`Unexpected request ${pathname}`); },
    async download(pathname) { calls.downloads.push(pathname); return { blob: new Blob(['p439']) }; },
  };
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(HostPreferencesSurface)); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const byId = (id) => renderer.root.findAll((node) => node.props.id === id);
  return { ...calls, lifecycle, controller, renderer, byId, unmount: () => act(() => renderer.unmount()) };
}

test('P439 renders only Go back plus the diagnostic action, and Restart Host stays blocked', async (t) => {
  const h = await mount(recoveryUpdate()); t.after(h.unmount);
  assert.equal(h.byId('host-update-recovery-btn').length, 1);
  assert.equal(h.byId('host-update-recovery-btn')[0].children.join(''), 'Go back to 1.6.0');
  assert.equal(h.byId('host-update-card-diagnostics-btn').length, 1);
  assert.equal(h.byId('host-restart-btn')[0].props.disabled, true);
  await act(async () => h.byId('host-update-recovery-btn')[0].props.onClick());
  assert.equal(h.recovery.length, 1); assert.equal(h.recovery[0].update_operation.operation_id, 'p439-op');
});

test('P439 Copy recovery prompt and restart-only operations do not create a Go back entry', async () => {
  for (const update of [recoveryUpdate('restore_and_restart', 'copy_recovery_prompt'), recoveryUpdate('restart_only'), recoveryUpdate('repair_and_restart')]) {
    const h = await mount(update); assert.equal(h.byId('host-update-recovery-btn').length, 0); await h.unmount();
  }
});

test('P439 diagnostic action downloads the redacted summary and reports completion', async (t) => {
  const h = await mount(recoveryUpdate()); t.after(h.unmount);
  await act(async () => { await h.byId('host-update-card-diagnostics-btn')[0].props.onClick(); });
  assert.deepEqual(h.downloads, ['/dev/preferences/voice-input/sample', '/admin/lifecycle-diagnostics']);
  assert.equal(clickedDownloads.at(-1).download, 'oysterun-host-recovery-diagnostic.json');
  assert.match(h.byId('host-update-recovery-status')[0].children.join(''), /Redacted diagnostic summary downloaded/);
});

test('P439 restart failure renders a usable diagnostic action on the Restart Host card', async (t) => {
  const h = await mount(restartDiagnosticUpdate()); t.after(h.unmount);
  assert.equal(h.byId('host-restart-diagnostics-btn').length, 1);
  assert.equal(h.byId('host-restart-recovery-status').length, 1);
  await act(async () => { await h.byId('host-restart-diagnostics-btn')[0].props.onClick(); });
  assert.equal(h.downloads.at(-1), '/admin/lifecycle-diagnostics');
  assert.match(h.byId('host-restart-recovery-status')[0].children.join(''), /Redacted diagnostic summary downloaded/);
});

test('P439 lifecycle failure without a recovery plan still renders a usable diagnostic action', async (t) => {
  const h = await mount(failedLifecycleUpdate()); t.after(h.unmount);
  assert.equal(h.byId('host-update-card-diagnostics-btn').length, 1);
  await act(async () => { await h.byId('host-update-card-diagnostics-btn')[0].props.onClick(); });
  assert.equal(h.downloads.at(-1), '/admin/lifecycle-diagnostics');
  assert.match(h.byId('host-update-recovery-status')[0].children.join(''), /Redacted diagnostic summary downloaded/);
});

test('P450 recovery uses the shared overlay and unresolved exceptions keep their notice', async (t) => {
  const update = recoveryUpdate(); update.lifecycle_result = { operation_id: 'p439-op', outcome: 'needs_action', completed_at: '2026-11-08T00:00:00Z' };
  const h = await mount(update); t.after(h.unmount);
  await act(async () => h.byId('host-update-recovery-btn')[0].props.onClick());
  await act(async () => h.renderer.update(React.createElement(HostPreferencesSurface)));
  assert.equal(h.byId('runtime-lifecycle-overlay').length, 1);
  assert.equal(h.byId('runtime-lifecycle-overlay')[0].props['data-mode'], 'restore_and_restart');
  assert.equal(h.notices.length, 1); assert.equal(h.notices[0][2].whileUnresolved, true);
});
