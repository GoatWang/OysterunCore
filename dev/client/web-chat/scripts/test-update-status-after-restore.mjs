// Owner walk 2026-11-04 case 2: a page kept open across restart must refresh
// the checked versions before its next Update & Restart confirmation.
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
const P732 = oysterunSharedModules(React);
import { assertConfirmedUpdateTarget } from '../../../../host-service/lifecycle-continuity.mjs';
// P781: the Relay traffic-limit helpers (oysterunTrafficLimit.ts); a refused request is not part of this test.
const P781_TRAFFIC_LIMIT_STUB = { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached', OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.', OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached', OYSTERUN_TRAFFIC_LIMIT_TEXT: '', isOysterunTrafficLimitError: () => false, throwIfOysterunTrafficLimit: () => undefined };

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
const document = { getElementById: (id) => id === 'host-default-session-defaults-json' ? { textContent: JSON.stringify(defaults) } : null,
  createElement: () => ({ click() {} }) };
const windowObject = { setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, removeEventListener() {}, confirm: () => true,
  isSecureContext: true, location: { origin: 'https://host.test', port: '4402' } };
let reconnectState = 'restored';
let managedListener = null;
let harness;
const stableNavigate = () => undefined;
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
    if (id.endsWith('managed-host-browser.mjs')) return { getManagedHostConnectionStatus: () => ({ managed_transport_enabled: false }),
      subscribeManagedHostConnectionStatus: (listener) => { managedListener = listener; return () => { if (managedListener === listener) managedListener = null; }; } };
    if (id.endsWith('browser-notification-capability.mjs')) return { resolveBrowserNotificationCapability: () => ({ state: 'enabled', supported: true, secure: true, permission: 'granted' }) };
    if (id === '../../OysterunHostClient') return { oysterunHostPageErrorText: (reason) => reason?.message || String(reason || ''),
      requestOysterunSessionSurface: (...args) => harness.request(...args), requestOysterunSessionSurfaceDownload: (...args) => harness.download(...args) };
    if (id === '../../OysterunHostAuthBoundary') return { expireOysterunHostSession() {}, isOysterunHostRequestSignInRejected: async () => false,
      useOysterunHostAuthReconnectState: () => reconnectState };
    if (id === '../../OysterunHostRestartHandoff') return {
      describeHostRestartHandoff: () => ({ updateRunning: false, restartLoading: false, updateStatus: '', restartStatus: '', betaStatus: '', updateError: '', betaError: '', betaConfirmation: false, recoveryConfirmation: false }),
      hasOysterunLifecycleFailure: () => false, getOysterunUpdatePhase: () => '', isOysterunBetaInstallAvailable: () => false,
      isOysterunUpdateOperationBlocking: () => false, isOysterunUpdateOperationRunning: () => false,
      useHostRestartHandoff: () => [harness.lifecycle, harness.controller],
    };
    if (id === '../../OysterunUpdateReminder') return { subscribeOysterunAutomaticUpdateResult: () => () => undefined };
    if (id === '../../OysterunLifecycleOverlay') return { describeOysterunLifecycleOverlay: () => null, OysterunLifecycleOverlay: () => null };
    if (id === '../../OysterunLifecycleResult') return { markOysterunLifecycleResultSeen() {}, readOysterunLifecycleResult: () => null };
    if (id === '../../OysterunLifecycleResultNotice') return { showOysterunLifecycleResultNotice() {} };
    if (id === '../../device/OysterunDevice') return { isOysterunAndroidApp: () => false };
    if (id === '../../OysterunSaveFile') return { saveOysterunFile: async () => ({ where: 'browser' }) };
    if (id === '../../OysterunNotificationRuntime') return { getOysterunPushReconciliationSnapshot: () => ({}), isOysterunCapacitorIOSRuntime: () => false,
      isOysterunIOSRemoteAPNsRegistered: () => false, reconcileOysterunIOSPushRegistration: async () => undefined,
      sendOysterunIOSPushTestNotification: async () => undefined, subscribeOysterunPushReconciliation: () => () => undefined };
    if (id === '../../OysterunShellNotice') return { showOysterunShellNotice() {} };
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
const stale = { current_version: '1.6.0', newest_version: '1.6.1', update_supported: true, update_available: true };
const fresh = { current_version: '1.6.0', newest_version: '1.6.2', update_supported: true, update_available: true };
const updateMutationCalls = (calls) => calls.filter((pathname) => pathname === '/admin/update-check' || pathname === '/admin/update-run');

async function mount() {
  storage.clear(); reconnectState = 'restored'; managedListener = null;
  const calls = []; const confirmations = [];
  harness = {
    lifecycle: { confirmationVisible: false, running: false, result: null, update: null, updateRevision: 0, betaUpdate: null, betaUpdateRevision: 0 },
    controller: { cancelUpdateConfirmation() {}, restartHost() {}, openBetaConfirmation() {}, confirmUpdate() {},
      openUpdateConfirmation(update) { confirmations.push(update); } },
    async request(pathname) {
      calls.push(pathname);
      if (pathname === '/dev/preferences') return { host_restart_supported: true, default_browse_path: '/tmp', notification_sound_web_enabled: true,
        restore_previous_sessions_after_restart: true, update: stale };
      if (pathname === '/providers') return { providers: [] };
      if (pathname === '/admin/update-status') return fresh;
      throw new Error(`Unexpected request ${pathname}`);
    },
    async download() { return { blob: new Blob(['sample']) }; },
  };
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(HostPreferencesSurface)); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const rerender = async () => act(async () => { renderer.update(React.createElement(HostPreferencesSurface)); await new Promise((resolve) => setImmediate(resolve)); });
  const byId = (id) => renderer.root.findAll((node) => node.props.id === id);
  return { renderer, calls, confirmations, rerender, byId, unmount: () => act(() => renderer.unmount()) };
}

test('reconnecting -> restored refreshes status exactly once and the next confirmation receives fresh versions', async (t) => {
  const h = await mount(); t.after(h.unmount);
  const initial = h.calls.filter((path) => path === '/admin/update-status').length;
  reconnectState = 'reconnecting'; await h.rerender();
  assert.equal(h.calls.filter((path) => path === '/admin/update-status').length, initial);
  reconnectState = 'restored'; await h.rerender();
  assert.equal(h.calls.filter((path) => path === '/admin/update-status').length, initial + 1);
  assert.match(h.byId('host-update-status')[0].children.join(''), /1\.6\.2/);
  await act(async () => h.byId('host-update-run-btn')[0].props.onClick());
  assert.equal(h.confirmations.at(-1).newest_version, '1.6.2');
  await h.rerender();
  assert.equal(h.calls.filter((path) => path === '/admin/update-status').length, initial + 1, 'restored -> restored does not refetch');
  assert.deepEqual(updateMutationCalls(h.calls), [], 'auth restore reads status without checking or running an update');
});

test('Managed reconnect refreshes only on disconnected -> connected', async (t) => {
  const h = await mount(); t.after(h.unmount);
  const initial = h.calls.filter((path) => path === '/admin/update-status').length;
  await act(async () => managedListener({ connection_state: 'connected' }));
  assert.equal(h.calls.filter((path) => path === '/admin/update-status').length, initial);
  await act(async () => managedListener({ connection_state: 'disconnected' }));
  await act(async () => { managedListener({ connection_state: 'connected' }); await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(h.calls.filter((path) => path === '/admin/update-status').length, initial + 1);
  assert.match(h.byId('host-update-status')[0].children.join(''), /1\.6\.2/);
  assert.deepEqual(updateMutationCalls(h.calls), [], 'Managed restore reads status without checking or running an update');
});

test('the Host still rejects omitted or stale frozen update targets', () => {
  const request = { currentVersion: '1.6.0', targetVersion: '1.6.2', expectedCurrentVersion: '1.6.0', expectedTargetVersion: '1.6.2', source: 'host_preferences' };
  assert.doesNotThrow(() => assertConfirmedUpdateTarget(request));
  assert.throws(() => assertConfirmedUpdateTarget({ ...request, expectedTargetVersion: null }), /confirmed update changed/);
  assert.throws(() => assertConfirmedUpdateTarget({ ...request, targetVersion: '1.6.3' }), /confirmed update changed/);
});
