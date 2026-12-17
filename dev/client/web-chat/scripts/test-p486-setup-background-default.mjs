// P645 (Owner 2026-11-23): OpenCode runs without subagents inside Oysterun, so Session Setup no longer offers the
// P486 "Run subagents in the background" switch and never sends a value, in every path that opens Setup, even when
// the Host default, the folder or the source Session still has an old saved value.
// Default model (Owner A, 2026-11-13; matrix M*): OpenCode's own configured default, else the folder's or the
// Host's saved model (as for the other providers), else no model — Start stays disabled until one is chosen; a
// Session source keeps its own model.
// The Host side is test-p486-background-subagents-paths-http.mjs.
import * as sessionIdentity from '../src/oysterun/sessionIdentity.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const here = path.dirname(fileURLToPath(import.meta.url));
// P541 moved the runtime picker rule into its own module; the real module is loaded, not a stub.
const providerPickerModule = { exports: {} };
new Function('module', 'exports', ts.transpileModule(
  fs.readFileSync(path.resolve(here, '../src/oysterun/surfaces/sessions/sessionSetupProviderPicker.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }
).outputText)(providerPickerModule, providerPickerModule.exports);
const src = path.resolve(here, '../src');
const setupPath = path.join(src, 'oysterun/surfaces/sessions/SessionSetupSurface.tsx');
const setupSource = fs.readFileSync(setupPath, 'utf8');


// ── The real Session Setup component (harness as in test-p430-session-setup-runtime-defaults.mjs) ──
const compiledSetup = ts.transpileModule(setupSource, {
  fileName: setupPath,
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;

const SPARK = 'openai/gpt-5.3-codex-spark';
const LUNA = 'openai/gpt-6-luna';
const SOL = 'openai/gpt-6-sol';
// configuredModel: OpenCode's own configured default (the Host marks it as default_model; null when none).
// hostModel: the Host's saved OpenCode model (Host Preferences).
const providersFor = ({ configuredModel = null, hostModel = null }) => [
  { id: 'claude', label: 'Claude', command_available: true, default_model: 'claude-opus',
    models: [{ id: 'claude-opus', reasoning_effort_options: ['high'], default_reasoning_effort: 'high' }],
    permission_mode_options: ['bypassPermissions'] },
  { id: 'opencode', label: 'OpenCode', command_available: true, default_model: configuredModel,
    saved_default_model: hostModel, saved_default_model_available: Boolean(hostModel),
    installation: { state: 'installed', version: '1.19.5', background_subagents_supported: true },
    models: [SPARK, LUNA, SOL].map((id) => ({ id, reasoning_effort_options: ['none', 'high'], default_reasoning_effort: 'none' })) },
];
const DEFAULT_FOLDER = '/tmp/p486-agent';
const flush = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));
};
const memoryStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key) };
};
const notFound = () => Object.assign(new Error('Session not found'), { status: 404, data: { error: 'Session not found' } });

// folders: path -> the folder's own saved value (true/false) or null when it has none.
// folderModels: path -> the folder's own saved OpenCode model.
function loadSetup({ hostBackground, folders, search = '', state = null, rows = [], status = null, storage = {},
  configuredModel = null, hostModel = null, folderModels = {} }) {
  const providers = providersFor({ configuredModel, hostModel });
  const sent = [];
  const navigations = [];
  const request = async (requestPath, init = {}) => {
    if (init.method && init.method !== 'GET') {
      sent.push({ path: requestPath, body: init.body ? JSON.parse(init.body) : null });
      if (requestPath === '/session/start' || requestPath === '/session/resume') return { session_id: 'p486-started' };
      throw new Error(`Unexpected Host write: ${requestPath}`);
    }
    if (requestPath === '/providers') return { providers };
    if (requestPath === '/dev/preferences') return {
      resolved_default_browse_path: DEFAULT_FOLDER,
      provider_permission: { debug_mode_dropdown_enable: false },
      session_defaults: {
        default_provider: 'opencode', notifications: { enabled: true }, web: { enabled: false, access: 'owner_only' },
        claude: { model: 'claude-opus', reasoning_effort: 'high', permission_mode: 'bypassPermissions' },
        opencode: { model: hostModel, reasoning_effort: null, background_subagents: hostBackground },
      },
    };
    if (requestPath === '/sessions/tags/recent') return { tags: [] };
    if (requestPath === '/sessions/collection?view=all') return { rows };
    if (requestPath.startsWith('/session/status?')) {
      if (status) return status;
      throw notFound();
    }
    if (requestPath.startsWith('/dev/folder-config?')) {
      const folder = new URLSearchParams(requestPath.split('?')[1]).get('path');
      assert.ok(Object.hasOwn(folders, folder), `folder fixture ${folder}`);
      const own = folders[folder];
      // P812 Option A: Host-saved provider model defaults are no longer preselected; only configured default or folder's saved model.
      return {
        agent_folder: folder, hasConfig: true, websiteEligible: false, provider: 'opencode',
        model: configuredModel || folderModels[folder] || null, reasoningEffort: null,
        backgroundSubagents: typeof own === 'boolean' ? own : hostBackground === true,
        folderBackgroundSubagents: typeof own === 'boolean' ? own : null,
      };
    }
    if (requestPath.startsWith('/agent/provider-skill-status?')) return { disabled: true, can_install: false, default_checked: false };
    throw new Error(`Unexpected Host request: ${requestPath}`);
  };
  const router = {
    useLocation: () => ({ pathname: '/app/session-setup', search: search ? `?${search}` : '', state }),
    useNavigate: () => (to, options) => navigations.push({ to, options }),
    useSearchParams: () => [new URLSearchParams(search)],
  };
  const module = { exports: {} };
  vm.runInNewContext(compiledSetup, {
    AbortController, Error, FormData, JSON, Map, Math, Object, Promise, React, Set, String, URLSearchParams, console,
    crypto: globalThis.crypto,
    document: { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' },
    exports: module.exports,
    globalThis: { crypto: globalThis.crypto },
    module,
    require(id) {
      if (id === '../../sessionIdentity') return sessionIdentity;
      if (id === '../../OysterunControls') return { OysterunSwitch: 'input', OysterunRefreshIcon: 'span' };
      if (id === 'react') return React;
      if (id === 'react-router-dom') return router;
      if (id === '../../../../../connectivity/managed-host-browser.mjs') return { subscribeManagedHostConnectionStatus: () => () => {} };
      if (id === '../../OysterunHostClient') return {
        forgetOysterunMatrixBootstrapForSession: () => {}, forgetOysterunSessionStopJump: () => {},
        getOysterunBootstrappedHostSessionId: () => null, isOysterunCurrentChatReadOnly: () => false,
        oysterunHostPageErrorText: (reason) => reason?.message || String(reason), recordOysterunHostTelemetryFeature: () => {}, requestOysterunSessionSurface: request };
      if (id === '../../OysterunSessionSetupDiagnostics') return { createSessionSetupProviderCheckDiagnostics: () => null };
      if (id === '../../OysterunShellNotice') return { showOysterunShellNotice: () => {} };
      if (id === '../profile/SessionTagPicker') return { SessionTagPicker: ({ tags, commitRef }) => {
        commitRef.current = () => tags; return React.createElement('div'); } };
      if (id === '../shared/SharedHostFrame') return { SharedHostFrame: (props) => React.createElement('div', null, props.children) };
      if (id.endsWith('.css')) return {};
      if (id === './sessionSetupProviderPicker') return providerPickerModule.exports;
      if (id === '../../OysterunInAppNavigation') return { reopenOysterunSessionChat: () => {}, openOysterunAppPath: () => {} };
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === '../../oysterunTrafficLimit') return { isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.' };
      throw new Error(`Unexpected component dependency: ${id}`);
    },
    sessionStorage: memoryStorage(storage),
    setTimeout,
    clearTimeout,
    window: { addEventListener() {}, clearTimeout, location: { pathname: '/app/session-setup', search: search ? `?${search}` : '' },
      removeEventListener() {}, requestAnimationFrame: (callback) => callback(), setTimeout },
  });
  return { Component: module.exports.SessionSetupSurface, sent, navigations };
}

const byId = (renderer, id) => renderer.root.find((node) => node.props.id === id);
const modelOf = (renderer) => byId(renderer, 'create-model').props.value;
const startDisabled = (renderer) => renderer.root.find((node) =>
  node.props['data-oysterun-session-setup-scheduler-mode-primary-action'] !== undefined).props.disabled;
const placeholderShown = (renderer) => byId(renderer, 'create-model').findAll((node) =>
  node.type === 'option' && node.props.value === '').length === 1;
// Supply the required identity and folder so these cases can isolate model selection.
async function fillIdentity(renderer) {
  if (!byId(renderer, 'create-agent-folder').props.value) await typeFolder(renderer, DEFAULT_FOLDER);
  await act(async () => {
    byId(renderer, 'create-session-name').props.onChange({ target: { value: 'P486 model' } });
    await flush();
  });
}
const switchOn = (renderer) => renderer.root.findAll((node) => node.props.id === 'create-opencode-background-subagents')[0]?.props.checked;

async function mount(options) {
  const loaded = loadSetup(options);
  await act(async () => {
    loaded.renderer = TestRenderer.create(React.createElement(loaded.Component));
    await flush();
  });
  return loaded;
}
async function typeFolder(renderer, folder) {
  await act(async () => {
    byId(renderer, 'create-agent-folder').props.onChange({ target: { value: folder } });
    await flush();
  });
  await act(async () => {
    byId(renderer, 'create-agent-folder').props.onBlur?.({ target: { value: folder } });
    await flush();
  });
}
async function switchRuntime(renderer, provider) {
  await act(async () => {
    byId(renderer, 'create-runtime').props.onChange({ target: { value: provider } });
    await flush();
  });
}
async function submit(renderer) {
  await act(async () => {
    byId(renderer, 'session-setup-form-controls').props.onSubmit({ preventDefault() {} });
    await flush();
  });
}
async function awayAndBack(renderer) {
  await switchRuntime(renderer, 'claude');
  assert.equal(switchOn(renderer), undefined, 'no switch for Claude');
  await switchRuntime(renderer, 'opencode');
  return switchOn(renderer);
}

const SOURCE_ID = 'p486-source-session';
const sourceRow = (kind, backgroundSubagents) => ({
  kind, running: kind === 'running', session_id: SOURCE_ID, agent_id: 'p486-agent', session_name: 'P486 source',
  agent_folder: DEFAULT_FOLDER, runtime: 'opencode', model: 'openai/gpt-6-luna', reasoning_effort: 'high',
  approval_policy: '', ...(typeof backgroundSubagents === 'boolean' ? { background_subagents: backgroundSubagents } : {}),
});
const liveStatus = (backgroundSubagents) => ({
  ...sourceRow('running', backgroundSubagents), alive: true, provider: 'opencode', cwd: DEFAULT_FOLDER,
  notification_settings: { notifications_enabled: true },
});

test('P645: no Background subagents switch and no value sent, whatever was saved before', async () => {
  const sentWithout = (page, path) => {
    const entry = page.sent.find((item) => item.path === path);
    assert.ok(entry, JSON.stringify(page.sent));
    assert.equal(Object.hasOwn(entry.body, 'background_subagents'), false, `${path} sends no background value`);
  };
  // Plain New Session: Host default ON and the folder saved ON; also after a Runtime switch.
  const plain = await mount({ hostBackground: true, folders: { [DEFAULT_FOLDER]: true } });
  assert.equal(switchOn(plain.renderer), undefined, 'no switch');
  assert.equal(await awayAndBack(plain.renderer), undefined, 'no switch after a Runtime switch');
  // Duplicate of a live Session saved ON, and of a History Session.
  const live = await mount({ hostBackground: true, search: `source_session_id=${SOURCE_ID}`,
    folders: { [DEFAULT_FOLDER]: true }, rows: [sourceRow('running', true)], status: liveStatus(true) });
  assert.equal(switchOn(live.renderer), undefined);
  await submit(live.renderer);
  sentWithout(live, '/session/start');
  const history = await mount({ hostBackground: true, search: `source_session_id=${SOURCE_ID}`,
    folders: { [DEFAULT_FOLDER]: true }, rows: [sourceRow('history', true)] });
  assert.equal(switchOn(history.renderer), undefined);
  // Resume from Setup.
  const resume = await mount({ hostBackground: true, search: `source_session_id=${SOURCE_ID}&resume=1`,
    folders: { [DEFAULT_FOLDER]: true }, rows: [sourceRow('history', true)] });
  assert.equal(switchOn(resume.renderer), undefined);
  await submit(resume.renderer);
  sentWithout(resume, '/session/resume');
  // A folder-picker return with an old draft that still holds the value.
  const picked = '/tmp/p486-picked';
  const draft = {
    agentId: 'p486-agent', sessionName: 'P486 draft', tags: [], folder: DEFAULT_FOLDER, notifications: true,
    provider: 'opencode', model: 'openai/gpt-6-luna', effort: 'none', policy: '', installSkills: false,
    websiteEnabled: false, websiteAccess: 'owner_only', websitePassword: '', telegramEnabled: false, telegramTools: false,
    telegramToken: '', telegramUsers: '', telegramTestTarget: '', persistConfig: false, backgroundSubagents: true,
    effortNote: '', namePolicy: 'manualFill', nameAuto: '', nameTouched: true, runtimeEdited: true, websiteEdited: false,
  };
  const returned = await mount({ hostBackground: true, search: `folder_picker_draft=d1&folder=${encodeURIComponent(picked)}`,
    folders: { [picked]: true }, storage: { 'oysterun_session_setup_react_draft:d1': JSON.stringify(draft) } });
  assert.equal(switchOn(returned.renderer), undefined);
  await submit(returned.renderer);
  sentWithout(returned, '/session/start');
  // Scheduler copy from a Session saved ON and Scheduler new.
  const handoff = (copySource, setupDraft) => ({ oysterunSchedulerSetup: {
    returnDraft: {}, returnMode: copySource ? 'copy' : 'setup', setupDraft, copySource, banner: '' } });
  const copy = await mount({ hostBackground: true, folders: { [DEFAULT_FOLDER]: true },
    state: handoff({ label: 'P486 source', record: { ...sourceRow('history', true), tags: [] } }, null) });
  const scheduled = await mount({ hostBackground: true, folders: { [DEFAULT_FOLDER]: true },
    state: handoff(null, { agentId: 'p486-agent', agentFolder: DEFAULT_FOLDER, provider: 'opencode',
      model: 'openai/gpt-6-luna', sessionSetupPayload: { provider: 'opencode', session_name: 'P486 schedule' } }) });
  for (const page of [copy, scheduled]) {
    assert.equal(byId(page.renderer, 'create-runtime').props.value, 'opencode');
    assert.equal(switchOn(page.renderer), undefined);
    await submit(page.renderer);
    const schedulerDraft = page.navigations.at(-1)?.options?.state?.schedulerDraft;
    assert.ok(schedulerDraft, JSON.stringify(page.navigations));
    assert.equal(Object.hasOwn(schedulerDraft.sessionSetupPayload, 'background_subagents'), false, 'never sent');
  }
  // The Setup source has no switch or rule left.
  assert.doesNotMatch(setupSource, /create-opencode-background-subagents|opencodeBackgroundSubagentsDefault|background_subagents/);
});

// ── Default model per path (Owner A, 2026-11-13) ──
const sourceWithModel = (kind, model) => ({ ...sourceRow(kind, false), model, reasoning_effort: 'none' });

test('model M1 — plain New Session: configured default, else Host saved, else none (Start disabled)', async () => {
  const none = await mount({ hostBackground: false, folders: { [DEFAULT_FOLDER]: null } });
  await fillIdentity(none.renderer);
  assert.equal(modelOf(none.renderer), '', 'no first-listed model is preselected');
  assert.equal(placeholderShown(none.renderer), true, 'the list asks for a model');
  assert.equal(startDisabled(none.renderer), true, 'Start needs a model');
  await act(async () => {
    byId(none.renderer, 'create-model').props.onChange({ target: { value: SOL } });
    await flush();
  });
  assert.equal(modelOf(none.renderer), SOL);
  assert.equal(placeholderShown(none.renderer), false);
  await submit(none.renderer);
  assert.equal(none.sent.find((entry) => entry.path === '/session/start')?.body.model, SOL, 'the chosen model is sent');
  // P812 Option A: legacy Host-saved model is ignored when OpenCode has no configured default.
  const hostSaved = await mount({ hostBackground: false, hostModel: LUNA, folders: { [DEFAULT_FOLDER]: null } });
  assert.equal(modelOf(hostSaved.renderer), '', 'legacy Host saved model is ignored under P812');
  const configured = await mount({ hostBackground: false, configuredModel: SPARK, hostModel: LUNA, folders: { [DEFAULT_FOLDER]: null } });
  assert.equal(modelOf(configured.renderer), SPARK, 'OpenCode\'s configured default comes first');
});

test('model M2 — New Session from Explorer and a typed folder: configured, else folder, else Host saved, else none', async () => {
  const folder = '/tmp/p486-models';
  const search = `folder=${encodeURIComponent(folder)}`;
  const folderModel = await mount({ hostBackground: false, hostModel: LUNA, search, folders: { [folder]: null }, folderModels: { [folder]: SOL } });
  assert.equal(modelOf(folderModel.renderer), SOL, 'the folder\'s saved model');
  const configured = await mount({ hostBackground: false, configuredModel: SPARK, search, folders: { [folder]: null }, folderModels: { [folder]: SOL } });
  assert.equal(modelOf(configured.renderer), SPARK, 'OpenCode\'s configured default before the folder\'s');
  const none = await mount({ hostBackground: false, search, folders: { [folder]: null } });
  await fillIdentity(none.renderer);
  assert.equal(modelOf(none.renderer), '');
  assert.equal(startDisabled(none.renderer), true);
  const typed = await mount({ hostBackground: false, folders: { [DEFAULT_FOLDER]: null, [folder]: null }, folderModels: { [folder]: SOL } });
  await typeFolder(typed.renderer, folder);
  assert.equal(modelOf(typed.renderer), SOL, 'typed folder: its saved model');
});

test('model M3 — Runtime switch to OpenCode: configured, else none (P812 ignores legacy Host saved)', async () => {
  for (const [options, expected] of [[{}, ''], [{ hostModel: LUNA }, ''], [{ configuredModel: SPARK, hostModel: LUNA }, SPARK]]) {
    const page = await mount({ hostBackground: false, folders: { [DEFAULT_FOLDER]: null }, ...options });
    await fillIdentity(page.renderer);
    await switchRuntime(page.renderer, 'claude');
    await switchRuntime(page.renderer, 'opencode');
    assert.equal(modelOf(page.renderer), expected, JSON.stringify(options));
    assert.equal(startDisabled(page.renderer), expected === '', JSON.stringify(options));
  }
});

test('model M4 — Duplicate (live or stopped) and Resume keep the Session\'s own model', async () => {
  const live = await mount({ hostBackground: false, configuredModel: SOL, search: `source_session_id=${SOURCE_ID}`,
    folders: { [DEFAULT_FOLDER]: null }, rows: [sourceWithModel('running', SPARK)],
    status: { ...liveStatus(false), model: SPARK, reasoning_effort: 'none' } });
  assert.equal(modelOf(live.renderer), SPARK, 'live Duplicate: the Session\'s model');
  const resume = await mount({ hostBackground: false, configuredModel: SOL, search: `source_session_id=${SOURCE_ID}&resume=1`,
    folders: { [DEFAULT_FOLDER]: null }, rows: [sourceWithModel('history', SPARK)] });
  assert.equal(modelOf(resume.renderer), SPARK, 'Resume: the Session\'s model');
  await submit(resume.renderer);
  assert.equal(resume.sent.find((entry) => entry.path === '/session/resume')?.body.model, SPARK);
  const history = await mount({ hostBackground: false, search: `source_session_id=${SOURCE_ID}`,
    folders: { [DEFAULT_FOLDER]: null }, folderModels: { [DEFAULT_FOLDER]: SOL }, rows: [sourceWithModel('history', SPARK)] });
  // O1 (walk R3; P632 acceptance: Duplicate shows that Session's provider/model): a stopped source keeps its own
  // model, also when its folder saved another one or nothing.
  assert.equal(modelOf(history.renderer), SPARK, 'History Duplicate: the Session\'s model, not the folder\'s');
  const historyNone = await mount({ hostBackground: false, search: `source_session_id=${SOURCE_ID}`,
    folders: { [DEFAULT_FOLDER]: null }, rows: [sourceWithModel('history', SPARK)] });
  assert.equal(modelOf(historyNone.renderer), SPARK, 'History Duplicate with nothing saved: the Session\'s model');
});

test('model M5 — folder-picker return keeps the draft\'s model; Scheduler copy keeps the Session\'s; Scheduler new needs one', async () => {
  const picked = '/tmp/p486-picked-model';
  const draft = {
    agentId: 'p486-agent', sessionName: 'P486 draft', tags: [], folder: DEFAULT_FOLDER, notifications: true,
    provider: 'opencode', model: SPARK, effort: 'none', policy: '', installSkills: false,
    websiteEnabled: false, websiteAccess: 'owner_only', websitePassword: '', telegramEnabled: false, telegramTools: false,
    telegramToken: '', telegramUsers: '', telegramTestTarget: '', persistConfig: false, backgroundSubagents: false,
    effortNote: '', namePolicy: 'manualFill', nameAuto: '', nameTouched: true, runtimeEdited: true, websiteEdited: false,
  };
  const picker = await mount({ hostBackground: false, configuredModel: SOL,
    search: `folder_picker_draft=m1&folder=${encodeURIComponent(picked)}`, folders: { [picked]: null },
    storage: { 'oysterun_session_setup_react_draft:m1': JSON.stringify(draft) } });
  assert.equal(modelOf(picker.renderer), SPARK, 'the draft\'s model stays');
  const handoff = (copySource, setupDraft) => ({ oysterunSchedulerSetup: {
    returnDraft: {}, returnMode: copySource ? 'copy' : 'setup', setupDraft, copySource, banner: '' } });
  const copy = await mount({ hostBackground: false, configuredModel: SOL, folders: { [DEFAULT_FOLDER]: null },
    state: handoff({ label: 'P486 source', record: { ...sourceWithModel('history', SPARK), tags: [] } }, null) });
  assert.equal(modelOf(copy.renderer), SPARK, 'Scheduler copy: the Session\'s model');
  const fresh = await mount({ hostBackground: false, folders: { [DEFAULT_FOLDER]: null },
    state: handoff(null, { agentId: 'p486-agent', agentFolder: DEFAULT_FOLDER, provider: 'opencode',
      sessionSetupPayload: { provider: 'opencode', session_name: 'P486 schedule' } }) });
  assert.equal(modelOf(fresh.renderer), '', 'Scheduler new with nothing saved: none');
  assert.equal(startDisabled(fresh.renderer), true, 'Use Setup needs a model');
  const freshConfigured = await mount({ hostBackground: false, configuredModel: SOL, folders: { [DEFAULT_FOLDER]: null },
    state: handoff(null, { agentId: 'p486-agent', agentFolder: DEFAULT_FOLDER, provider: 'opencode',
      sessionSetupPayload: { provider: 'opencode', session_name: 'P486 schedule' } }) });
  assert.equal(modelOf(freshConfigured.renderer), SOL, 'Scheduler new: OpenCode\'s configured default');
});
