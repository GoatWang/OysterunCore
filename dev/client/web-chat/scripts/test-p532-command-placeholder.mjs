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
// P532 test (loader copied from test-p439-update-recovery.mjs).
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
    if (id === '../../OysterunSaveFile') return { saveOysterunFile: async () => ({ where: 'browser' }) };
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

// P532 (Owner 2026-11-14 "can we also fill the cmd for all provider in the host preference"):
// a command Oysterun found by itself is the field's grey hint; saving keeps it automatic.
let codexAutoChange = null; // P759
const installed = (path, source = 'automatic') => ({ state: 'installed', source, command_path: path, version: '1.0.0' });
const providers = () => [
  { id: 'claude', label: 'Claude', installation: installed('/opt/tools/bin/claude') },
  { id: 'codex', label: 'Codex', installation: installed('/opt/tools/bin/codex'), command_auto_change: codexAutoChange },
  { id: 'xai', label: 'Grok', installation: installed('/Users/me/bin/grok-custom', 'configured') },
  { id: 'agy', label: 'Antigravity', installation: { state: 'not_installed', reason: 'not_found', source: 'automatic', command_path: null } },
  { id: 'opencode', label: 'OpenCode', installation: { state: 'not_installed', reason: 'not_found', source: 'automatic', command_path: null } },
];
const savedPreferences = () => ({ host_restart_supported: true, default_browse_path: '/tmp', notification_sound_web_enabled: true,
  restore_previous_sessions_after_restart: true, display_name: 'Host', claude_command: null, codex_command: null,
  grok_command: '/Users/me/bin/grok-custom', agy_command: null, opencode_command: null });

async function mount() {
  storage.clear();
  const puts = [];
  let stored = savedPreferences();
  activeHarness = {
    requests: [], downloads: [], notices: [], shellNotices: [],
    lifecycle: { confirmationVisible: false, confirmationMode: '', running: false, result: null, update: null, updateRevision: 0, betaUpdate: null, betaUpdateRevision: 0 },
    controller: { cancelUpdateConfirmation() {}, restartHost() {}, openUpdateConfirmation() {}, openBetaConfirmation() {}, confirmUpdate() {}, openRecoveryConfirmation() {} },
    async request(pathname, init) {
      if (pathname === '/providers') return { providers: providers() };
      if (pathname === '/dev/preferences' && init?.method === 'PUT') {
        const body = JSON.parse(init.body);
        puts.push(body);
        stored = { ...stored, ...body };
        return { preferences: stored };
      }
      if (pathname === '/dev/preferences') return stored;
      throw new Error(`Unexpected request ${pathname}`);
    },
    async download() { return { blob: new Blob(['p532']) }; },
  };
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(HostPreferencesSurface)); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const byId = (id) => renderer.root.findAll((node) => node.props.id === id && typeof node.type === 'string')[0];
  return { renderer, byId, puts, stored: () => stored, unmount: () => act(() => renderer.unmount()) };
}

const settle = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

test('P532 an automatically found command is the grey hint, not the value; others keep their hint', async (t) => {
  const h = await mount(); t.after(h.unmount);
  for (const [id, path] of [['claude', '/opt/tools/bin/claude'], ['codex', '/opt/tools/bin/codex']]) {
    const input = h.byId(`host-${id}-command`);
    assert.equal(input.props.value, '', `${id}: the field stays empty (automatic)`);
    assert.equal(input.props.placeholder, path, `${id}: the found path is the hint`);
  }
  const grok = h.byId('host-xai-command');
  assert.equal(grok.props.value, '/Users/me/bin/grok-custom', 'a command set here is the value');
  assert.equal(h.byId('host-agy-command').props.placeholder, '/path/to/agy', 'not installed: plain hint');
  assert.equal(h.byId('host-opencode-command').props.placeholder, '/path/to/opencode', 'not installed: plain hint');
});

test('P532 saving other preferences keeps the found commands automatic (null)', async (t) => {
  const h = await mount(); t.after(h.unmount);
  await act(async () => h.byId('host-display-name').props.onChange({ target: { value: 'Studio' } }));
  await act(async () => h.byId('host-preferences-save-btn').props.onClick());
  await settle();
  assert.equal(h.puts.length, 1);
  assert.equal(h.puts[0].display_name, 'Studio');
  for (const key of ['claude_command', 'codex_command', 'agy_command', 'opencode_command']) {
    assert.ok(!(key in h.puts[0]) || h.puts[0][key] === null, `${key} is not saved as a path`);
    assert.equal(h.stored()[key], null, `${key} stays automatic`);
  }
  assert.equal(h.byId('host-claude-command').props.value, '');
  assert.equal(h.byId('host-claude-command').props.placeholder, '/opt/tools/bin/claude');
});

test('P532 a typed command path is saved and becomes the value', async (t) => {
  const h = await mount(); t.after(h.unmount);
  await act(async () => h.byId('host-codex-command').props.onChange({ target: { value: '/custom/codex' } }));
  await act(async () => h.byId('host-preferences-save-btn').props.onClick());
  await settle();
  assert.equal(h.puts.length, 1);
  assert.equal(h.puts[0].codex_command, '/custom/codex');
  assert.equal(h.stored().codex_command, '/custom/codex');
  assert.equal(h.byId('host-codex-command').props.value, '/custom/codex');
});

// P759 + A2 (Owner 2026-12-25): automatic detection follows the user's terminal PATH;
// a move to another copy is shown inside the provider's OysterunInfoButton (i) popover
// (NOT inline below the input box) in automatic mode only.
test('P759 / A2: an automatic command change is moved into the provider info popover until a path is typed', async (t) => {
  codexAutoChange = { previous: '/old/oysterun-node/bin/codex', current: '/opt/tools/bin/codex', changed_at: '2026-12-06T08:00:00.000Z', source: 'user_path' };
  t.after(() => { codexAutoChange = null; });
  const h = await mount(); t.after(h.unmount);

  // Not rendered inline when popover is closed; inline command status for installed and missing providers stays intact.
  assert.equal(h.byId('host-codex-command-auto-change'), undefined, 'auto-change line must NOT render inline below input');
  assert.equal(h.byId('host-codex-command').props.placeholder, '/opt/tools/bin/codex', 'the hint is the current copy');
  assert.ok(h.byId('host-codex-command-status'), 'installed command status remains inline');
  assert.ok(h.byId('host-agy-command-status'), 'missing/not-installed provider status remains inline');

  // Open Codex Runtime Defaults info popover -> auto-change line is inside the popover.
  const codexInfoBtn = h.renderer.root.findAll(
    (n) => n.type === 'button' && n.props?.['data-oysterun-info-btn'] === 'host-preferences-provider-codex-section'
  )[0];
  assert.ok(codexInfoBtn, 'Codex info button must exist');
  await act(async () => codexInfoBtn.props.onClick({ stopPropagation() {} }));
  const line = h.byId('host-codex-command-auto-change');
  assert.ok(line, 'the change line must be inside the opened Codex info popover');
  assert.equal(line.props.children,
    'Automatic detection: changed from /old/oysterun-node/bin/codex to /opt/tools/bin/codex (the copy your terminal uses now).');

  // Claude has no change -> no auto-change line even when Claude popover is opened.
  const claudeInfoBtn = h.renderer.root.findAll(
    (n) => n.type === 'button' && n.props?.['data-oysterun-info-btn'] === 'host-preferences-provider-claude-section'
  )[0];
  await act(async () => claudeInfoBtn.props.onClick({ stopPropagation() {} }));
  assert.equal(h.byId('host-claude-command-auto-change'), undefined, 'no line without a change');

  // Re-open Codex popover and type a custom path -> auto-change line disappears (no longer automatic).
  await act(async () => codexInfoBtn.props.onClick({ stopPropagation() {} }));
  assert.ok(h.byId('host-codex-command-auto-change'));
  await act(async () => h.byId('host-codex-command').props.onChange({ target: { value: '/custom/codex' } }));
  assert.equal(h.byId('host-codex-command-auto-change'), undefined, 'a typed path is not automatic');
});

test('P759 / A2: fallback_location and older auto-change records render inside the provider info popover', async (t) => {
  t.after(() => { codexAutoChange = null; });
  codexAutoChange = { previous: '/old/codex', current: '/opt/homebrew/bin/codex', changed_at: '2026-12-06T08:00:00.000Z', source: 'fallback_location' };
  let h = await mount();
  assert.equal(h.byId('host-codex-command-auto-change'), undefined, 'must not render inline when popover is closed');
  let codexInfoBtn = h.renderer.root.findAll(
    (n) => n.type === 'button' && n.props?.['data-oysterun-info-btn'] === 'host-preferences-provider-codex-section'
  )[0];
  await act(async () => codexInfoBtn.props.onClick({ stopPropagation() {} }));
  assert.equal(h.byId('host-codex-command-auto-change').props.children,
    'Automatic detection: changed from /old/codex to /opt/homebrew/bin/codex (found in /opt/homebrew/bin, not on your terminal PATH).');
  await h.unmount();

  codexAutoChange = { previous: '/old/codex', current: '/opt/homebrew/bin/codex', changed_at: '2026-12-06T08:00:00.000Z' };
  h = await mount(); t.after(h.unmount);
  assert.equal(h.byId('host-codex-command-auto-change'), undefined, 'must not render inline when popover is closed');
  codexInfoBtn = h.renderer.root.findAll(
    (n) => n.type === 'button' && n.props?.['data-oysterun-info-btn'] === 'host-preferences-provider-codex-section'
  )[0];
  await act(async () => codexInfoBtn.props.onClick({ stopPropagation() {} }));
  assert.equal(h.byId('host-codex-command-auto-change').props.children,
    'Automatic detection: changed from /old/codex to /opt/homebrew/bin/codex.');
});

// Owner 2026-12-25 (provider_auto_path_dedup): auto-detected installed providers already display
// their resolved path in the input placeholder, so the status line below shows version only without
// repeating the path; configured ("set here"), not-installed, and dirty states remain unchanged.
test('provider_auto_path_dedup: auto-detected status omits duplicate path while configured, not-installed, and dirty statuses stay intact', async (t) => {
  const h = await mount(); t.after(h.unmount);

  // (a) Auto-detected installed providers (claude, codex): placeholder holds path, status is version only (no path, no '·').
  for (const [id, path] of [['claude', '/opt/tools/bin/claude'], ['codex', '/opt/tools/bin/codex']]) {
    assert.equal(h.byId(`host-${id}-command`).props.placeholder, path, `${id}: placeholder displays detected path`);
    const statusText = String(h.byId(`host-${id}-command-status`).props.children || '');
    assert.equal(statusText, 'Installed: version 1.0.0', `${id}: auto-detected status must omit duplicate command path`);
    assert.equal(statusText.includes('·'), false, `${id}: auto-detected status must not contain '·' separator`);
    assert.equal(statusText.includes(path), false, `${id}: auto-detected status must not repeat detected path`);
  }

  // (b) Manually configured provider (xai / Grok): retains full '(set here)' status with resolved path.
  assert.equal(
    h.byId('host-xai-command-status').props.children,
    'Installed: version 1.0.0 · /Users/me/bin/grok-custom (set here)',
    'configured provider must keep resolved path and (set here)'
  );

  // (c) Not-installed providers and dirty input state remain unchanged.
  assert.match(String(h.byId('host-agy-command-status').props.children || ''), /not installed|not found/i, 'agy keeps not-installed status');
  assert.match(String(h.byId('host-opencode-command-status').props.children || ''), /not installed|not found/i, 'opencode keeps not-installed status');
  await act(async () => h.byId('host-codex-command').props.onChange({ target: { value: '/custom/codex' } }));
  assert.equal(
    h.byId('host-codex-command-status').props.children,
    'Save to check this path.',
    'dirty command input must show Save to check this path.'
  );
});
