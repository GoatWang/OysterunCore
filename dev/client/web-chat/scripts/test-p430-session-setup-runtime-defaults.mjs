// P430/P432: mount the real Session Setup component and verify Runtime/model defaults plus
// the dismissible Setup error banner used for provider startup failures.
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
const sourcePath = path.resolve(here, '../src/oysterun/surfaces/sessions/SessionSetupSurface.tsx');
const schedulerSourcePath = path.resolve(
  here,
  '../src/oysterun/surfaces/scheduler/SchedulerSurface.tsx'
);
const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  fileName: sourcePath,
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
}).outputText;

const providers = [
  {
    id: 'claude',
    label: 'Claude',
    command_available: true,
    default_model: 'claude-opus',
    models: [
      {
        id: 'claude-opus',
        reasoning_effort_options: ['low', 'high', 'xhigh'],
        default_reasoning_effort: 'high',
      },
    ],
    permission_mode_options: ['default', 'bypassPermissions'],
  },
  {
    id: 'codex',
    label: 'Codex',
    command_available: true,
    default_model: 'codex-fast',
    models: [
      {
        id: 'codex-fast',
        reasoning_effort_options: ['low', 'high'],
        default_reasoning_effort: 'low',
      },
      {
        id: 'codex-deep',
        reasoning_effort_options: ['low', 'xhigh'],
        default_reasoning_effort: 'xhigh',
      },
    ],
    approval_policy_options: ['on-request', 'never'],
  },
  {
    id: 'xai',
    label: 'Grok',
    command_available: true,
    default_model: 'grok-4.6',
    models: [
      {
        id: 'grok-4.6',
        reasoning_effort_options: ['low', 'high', 'xhigh'],
        default_reasoning_effort: 'high',
      },
    ],
    approval_policy_options: ['default', 'always-approve'],
  },
];

const hostDefaults = (defaultProvider) => ({
  resolved_default_browse_path: '/tmp/p430-agent',
  provider_permission: { debug_mode_dropdown_enable: false },
  session_defaults: {
    default_provider: defaultProvider,
    notifications: { enabled: true },
    web: { enabled: false, access: 'owner_only' },
    claude: {
      model: 'claude-opus',
      reasoning_effort: 'xhigh',
      permission_mode: 'bypassPermissions',
    },
    codex: {
      model: 'codex-fast',
      reasoning_effort: 'high',
      approval_policy: 'never',
    },
    xai: {
      model: 'grok-4.6',
      reasoning_effort: 'xhigh',
      approval_policy: 'always-approve',
    },
  },
});

const flush = async () => {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));
};

const memoryStorage = () => {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
};

function loadComponent({
  defaultProvider,
  duplicate = false,
  schedulerCopy = false,
  schedulerFromPicker = false,
  schedulerReturnDraft = null,
  startError = null,
}) {
  const requests = [];
  const navigations = [];
  const frameProps = [];
  const notices = [];
  const source = duplicate
    ? {
        session_id: 'source-session',
        agent_id: 'duplicate-agent',
        session_name: 'Source Session',
        agent_folder: '/tmp/p430-agent',
        runtime: defaultProvider,
        model: defaultProvider === 'claude' ? 'claude-opus' : 'codex-fast',
        reasoning_effort: 'xhigh',
        permission_mode: defaultProvider === 'claude' ? 'bypassPermissions' : undefined,
        approval_policy: defaultProvider === 'claude' ? undefined : 'never',
        kind: 'running',
        running: true,
      }
    : null;
  const pickerDraftId = 'scheduler-picker-draft';
  const query = schedulerFromPicker
    ? `folder=%2Ftmp%2Fp430-agent&folder_picker_draft=${pickerDraftId}`
    : duplicate
    ? 'source_session_id=source-session'
    : '';
  const schedulerSetup = schedulerCopy
    ? {
        returnDraft: schedulerReturnDraft || { id: '__new__', enabled: true },
        returnMode: 'copy',
        setupDraft: null,
        copySource: {
          label: 'Scheduler source',
          record: {
            session_id: 'scheduler-source-session',
            agent_id: 'scheduler-agent',
            agent_folder: '/tmp/p430-agent',
            tags: [],
            runtime: 'xai',
            model: 'grok-4.6',
            reasoning_effort: 'xhigh',
            approval_policy: 'always-approve',
          },
        },
        banner: 'Copied setup',
      }
    : null;
  const request = async (requestPath, init = {}) => {
    requests.push({ path: requestPath, init });
    if (requestPath === '/providers') return { providers };
    if (requestPath === '/dev/preferences') return hostDefaults(defaultProvider);
    if (requestPath === '/sessions/tags/recent') return { tags: [] };
    if (requestPath === '/sessions/collection?view=all') return { rows: source ? [source] : [] };
    if (requestPath === '/session/status?session_id=source-session')
      return { ...source, alive: true, provider: source.runtime, cwd: source.agent_folder };
    if (requestPath.startsWith('/dev/folder-config?'))
      return {
        agent_folder: '/tmp/p430-agent',
        hasConfig: true,
        websiteEligible: false,
      };
    if (requestPath.startsWith('/agent/provider-skill-status?'))
      return { disabled: true, can_install: false, default_checked: false };
    if (requestPath === '/session/start') {
      if (startError) throw startError;
      return { session_id: `started-${requests.length}` };
    }
    throw new Error(`Unexpected Host request: ${requestPath}`);
  };
  const tagPicker = ({ tags, commitRef }) => {
    commitRef.current = () => tags;
    return React.createElement('div', { 'data-test': 'tag-picker' });
  };
  const frame = (props) => {
    frameProps.push(props);
    return React.createElement('div', null, props.children);
  };
  const router = {
    useLocation: () => ({
      pathname: '/app/session-setup',
      search: query,
      state:
        schedulerSetup && !schedulerFromPicker ? { oysterunSchedulerSetup: schedulerSetup } : null,
    }),
    useNavigate: () => (target, options) => navigations.push({ target, options }),
    useSearchParams: () => [new URLSearchParams(query)],
  };
  const module = { exports: {} };
  const sessionStorage = memoryStorage();
  if (schedulerSetup && schedulerFromPicker) {
    sessionStorage.setItem(
      `oysterun_session_setup_react_draft:${pickerDraftId}:scheduler`,
      JSON.stringify(schedulerSetup)
    );
  }
  const window = {
    addEventListener() {},
    clearTimeout,
    location: { pathname: '/app/session-setup', search: query ? `?${query}` : '' },
    removeEventListener() {},
    requestAnimationFrame: (callback) => callback(),
    setTimeout,
  };
  vm.runInNewContext(compiled, {
    AbortController,
    Error,
    FormData,
    JSON,
    Map,
    Math,
    Object,
    Promise,
    React,
    Set,
    String,
    URLSearchParams,
    console,
    crypto: globalThis.crypto,
    document: {
      addEventListener() {},
      removeEventListener() {},
      visibilityState: 'visible',
    },
    exports: module.exports,
    globalThis: { crypto: globalThis.crypto },
    module,
    require(id) {
      if (id === '../../sessionIdentity') return sessionIdentity;
      if (id === '../../OysterunControls') return { OysterunSwitch: 'input', OysterunRefreshIcon: 'span' };
      if (id === 'react') return React;
      if (id === 'react-router-dom') return router;
      if (id === '../../../../../connectivity/managed-host-browser.mjs')
        return { subscribeManagedHostConnectionStatus: () => () => {} };
      if (id === '../../OysterunHostClient')
        return {
          oysterunHostPageErrorText: (reason) => reason?.message || String(reason),
          recordOysterunHostTelemetryFeature: () => {},
          requestOysterunSessionSurface: request,
        };
      if (id === '../../OysterunSessionSetupDiagnostics') return { createSessionSetupProviderCheckDiagnostics: () => null };
      if (id === '../../OysterunShellNotice')
        return { showOysterunShellNotice: (message, options) => notices.push({ message, options }) };
      if (id === '../profile/SessionTagPicker') return { SessionTagPicker: tagPicker };
      if (id === '../shared/SharedHostFrame') return { SharedHostFrame: frame };
      if (id.endsWith('.css')) return {};
      if (id === './sessionSetupProviderPicker') return providerPickerModule.exports;
      if (id === '../../OysterunInAppNavigation') return { reopenOysterunSessionChat: () => {}, openOysterunAppPath: () => {} };
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === '../../oysterunTrafficLimit') return { isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.' };
      throw new Error(`Unexpected component dependency: ${id}`);
    },
    sessionStorage,
    setTimeout,
    clearTimeout,
    window,
  });
  return { Component: module.exports.SessionSetupSurface, frameProps, navigations, notices, requests };
}

const byId = (renderer, id) => renderer.root.find((node) => node.props.id === id);

test('Scheduler Create new keeps the current draft separate from its cleared setup seed', () => {
  const schedulerSource = fs.readFileSync(schedulerSourcePath, 'utf8');
  assert.match(
    schedulerSource,
    /onEnterSetup\(\{\s*\/\/[^]*?returnDraft:\s*draft,\s*returnMode:\s*'create',\s*setupDraft:\s*baseDraft,/,
    'Create new must return the untouched Scheduler draft while seeding a cleared Setup copy'
  );
  assert.match(
    schedulerSource,
    /const keepDraftForReturn = \(\) =>\s*navigate\(`\$\{location\.pathname\}\$\{location\.search\}`, \{\s*replace: true,\s*state: \{ schedulerDraft: draft, schedulerDraftBase: draftBaseRef\.current, schedulerDuplicate: duplicate \},/,
    'the Scheduler history entry must contain the exact draft before Setup is pushed'
  );
  assert.match(
    schedulerSource,
    /data-oysterun-scheduler-create-new-setup-entry="true"[^]*?onOpenCopy\(\);\s*onEnterSetup\(/,
    'Create new must snapshot the Scheduler history entry before entering Setup'
  );
});

async function mountSetup(options) {
  const harness = loadComponent(options);
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(harness.Component));
    await flush();
  });
  assert.equal(byId(renderer, 'create-runtime').props.disabled, false);
  return { ...harness, renderer };
}

async function switchRuntime(renderer, provider) {
  await act(async () => {
    byId(renderer, 'create-runtime').props.onChange({ target: { value: provider } });
    await flush();
  });
}

async function prepareFreshIdentity(renderer) {
  await act(async () => {
    byId(renderer, 'create-agent-folder').props.onChange({ target: { value: '/tmp/p430-agent' } });
    await flush();
  });
  await act(async () => {
    await byId(renderer, 'create-agent-folder').props.onBlur();
  });
  await act(async () => {
    byId(renderer, 'create-session-name').props.onChange({
      target: { value: 'P430 component test' },
    });
    await flush();
  });
}

async function submit(renderer) {
  await act(async () => {
    await renderer.root.findByType('form').props.onSubmit({ preventDefault() {} });
    await flush();
  });
}

const startPayload = (requests) => {
  const start = requests.find((entry) => entry.path === '/session/start');
  assert.ok(start, 'the component should submit /session/start');
  return JSON.parse(start.init.body);
};

test('fresh Setup uses each Provider official default model and effort (P812)', async (t) => {
  const { renderer, requests } = await mountSetup({ defaultProvider: 'claude' });
  t.after(() => renderer.unmount());
  assert.equal(byId(renderer, 'create-model').props.value, 'claude-opus');
  // P812: official catalog default effort ('high') wins over legacy Host Preferences effort ('xhigh').
  assert.equal(byId(renderer, 'create-reasoning-effort').props.value, 'high');
  await prepareFreshIdentity(renderer);
  await submit(renderer);
  const payload = startPayload(requests);
  assert.equal(payload.provider, 'claude');
  assert.equal(payload.model, 'claude-opus');
  assert.equal(payload.reasoning_effort, 'high');
  assert.equal(payload.permission_mode, 'bypassPermissions');
});

test('Scheduler Copy keeps the source Session runtime fields in its setup payload', async (t) => {
  const { renderer, navigations } = await mountSetup({
    defaultProvider: 'claude',
    schedulerCopy: true,
  });
  t.after(() => renderer.unmount());
  assert.equal(byId(renderer, 'create-runtime').props.value, 'xai');
  assert.equal(byId(renderer, 'create-model').props.value, 'grok-4.6');
  assert.equal(byId(renderer, 'create-reasoning-effort-xai').props.value, 'xhigh');
  await submit(renderer);
  const draft = navigations.at(-1)?.options?.state?.schedulerDraft;
  assert.ok(draft, 'Scheduler Setup should return a draft');
  assert.equal(draft.provider, 'xai');
  assert.equal(draft.model, 'grok-4.6');
  assert.equal(draft.permissionMode, 'always-approve');
  assert.equal(draft.sessionSetupPayload.reasoning_effort, 'xhigh');
  assert.equal(draft.sessionSetupPayload.approval_policy, 'always-approve');
  assert.equal(draft.sessionSetupPayload.permission_mode, undefined);
});

const schedulerDraft = (id = '__new__') => ({
  id,
  commandText: 'Keep this unsaved prompt',
  enabled: false,
  ruleType: 'once',
  time: '14:37',
  weekday: 'thursday',
  monthDay: 23,
  onceAt: '2026-11-08T14:37',
  endAt: '2026-11-09T15:42',
  savedEndAt: '2026-11-09T15:42',
  scheduleStatus: 'paused',
  startAt: '2026-11-08T14:37:00.000Z',
  timezone: 'Asia/Taipei',
  runTimeoutPreset: 'custom',
  runTimeoutCustomValue: '37',
  runTimeoutCustomUnit: 'minutes',
  agentId: 'old-agent',
  provider: 'claude',
  model: 'claude-opus',
  agentFolder: '/tmp/old-agent',
  permissionMode: 'bypassPermissions',
  sessionSetupPayload: { provider: 'claude', model: 'claude-opus' },
});

for (const [label, id, target] of [
  ['Create', '__new__', '/app/scheduler?mode=new'],
  ['Edit', 'schedule-7', '/app/scheduler?schedule_id=schedule-7'],
]) {
  test(`Scheduler ${label} Use Setup changes only setup fields`, async (t) => {
    const before = schedulerDraft(id);
    const { renderer, navigations } = await mountSetup({
      defaultProvider: 'claude',
      schedulerCopy: true,
      schedulerReturnDraft: before,
    });
    t.after(() => renderer.unmount());
    await submit(renderer);
    const navigation = navigations.at(-1);
    const returned = navigation?.options?.state?.schedulerDraft;
    assert.equal(navigation?.target, target);
    assert.ok(returned, 'Use Setup should return the Scheduler draft');
    for (const key of [
      'commandText',
      'enabled',
      'ruleType',
      'time',
      'weekday',
      'monthDay',
      'onceAt',
      'endAt',
      'savedEndAt',
      'scheduleStatus',
      'startAt',
      'timezone',
      'runTimeoutPreset',
      'runTimeoutCustomValue',
      'runTimeoutCustomUnit',
    ]) {
      assert.deepEqual(returned[key], before[key], `${key} should survive Use Setup`);
    }
    assert.equal(returned.provider, 'xai');
    assert.equal(returned.model, 'grok-4.6');
    assert.equal(returned.permissionMode, 'always-approve');
  });
}

for (const [label, id, target] of [
  ['Create', '__new__', '/app/scheduler?mode=new'],
  ['Edit', 'schedule-7', '/app/scheduler?schedule_id=schedule-7'],
]) {
  test(`Scheduler ${label} top-left Back restores the exact unsaved draft`, async (t) => {
    const before = schedulerDraft(id);
    const { renderer, frameProps, navigations } = await mountSetup({
      defaultProvider: 'claude',
      schedulerCopy: true,
      schedulerReturnDraft: before,
    });
    t.after(() => renderer.unmount());
    await act(async () => {
      frameProps.at(-1).onBack();
      await flush();
    });
    const navigation = navigations.at(-1);
    assert.equal(navigation?.target, target);
    assert.equal(navigation?.options?.replace, true);
    assert.deepEqual(navigation?.options?.state?.schedulerDraft, before);
  });
}

test('Scheduler folder picker return keeps the exact draft on top-left Back', async (t) => {
  const before = schedulerDraft('__new__');
  const { renderer, frameProps, navigations } = await mountSetup({
    defaultProvider: 'claude',
    schedulerCopy: true,
    schedulerFromPicker: true,
    schedulerReturnDraft: before,
  });
  t.after(() => renderer.unmount());
  await act(async () => {
    frameProps.at(-1).onBack();
    await flush();
  });
  const navigation = navigations.at(-1);
  assert.equal(navigation?.target, '/app/scheduler?mode=new');
  assert.equal(navigation?.options?.replace, true);
  assert.deepEqual(navigation?.options?.state?.schedulerDraft, before);
});

test('Scheduler folder picker return keeps non-Setup fields when using Setup', async (t) => {
  const before = schedulerDraft('schedule-7');
  const { renderer, navigations } = await mountSetup({
    defaultProvider: 'claude',
    schedulerCopy: true,
    schedulerFromPicker: true,
    schedulerReturnDraft: before,
  });
  t.after(() => renderer.unmount());
  await submit(renderer);
  const navigation = navigations.at(-1);
  const returned = navigation?.options?.state?.schedulerDraft;
  assert.equal(navigation?.target, '/app/scheduler?schedule_id=schedule-7');
  assert.ok(returned, 'Use Setup should return the Scheduler draft after choosing a folder');
  for (const key of [
    'commandText',
    'enabled',
    'ruleType',
    'time',
    'weekday',
    'monthDay',
    'onceAt',
    'endAt',
    'savedEndAt',
    'scheduleStatus',
    'startAt',
    'timezone',
    'runTimeoutPreset',
    'runTimeoutCustomValue',
    'runTimeoutCustomUnit',
  ]) {
    assert.deepEqual(returned[key], before[key], `${key} should survive the folder picker`);
  }
  assert.equal(returned.agentFolder, '/tmp/p430-agent');
  assert.equal(returned.provider, 'xai');
  assert.equal(returned.model, 'grok-4.6');
  assert.equal(returned.permissionMode, 'always-approve');
});

test('Session Setup provider errors use the shared error notice', async (t) => {
  const message = 'Grok does not currently provide model grok-4.6';
  const { renderer, notices } = await mountSetup({
    defaultProvider: 'xai',
    startError: Object.assign(new Error(message), {
      status: 409,
      data: {
        error: message,
        code: 'grok_model_unavailable',
      },
    }),
  });
  t.after(() => renderer.unmount());
  await prepareFreshIdentity(renderer);
  await submit(renderer);

  assert.equal(notices.at(-1).message, message);
  assert.equal(notices.at(-1).options.error, true);
  assert.equal(renderer.root.findAll((node) => node.props.id === 'global-banner').length, 0);
  assert.equal(renderer.root.findAll((node) => node.props.id === 'create-error').length, 0);
});

for (const scenario of [
  {
    name: 'Claude to Codex',
    from: 'claude',
    to: 'codex',
    model: 'codex-fast',
    effort: 'low',
    policyField: 'approval_policy',
    policy: 'never',
  },
  {
    name: 'Codex to Claude',
    from: 'codex',
    to: 'claude',
    model: 'claude-opus',
    effort: 'high',
    policyField: 'permission_mode',
    policy: 'bypassPermissions',
  },
  {
    name: 'Claude to Grok',
    from: 'claude',
    to: 'xai',
    model: 'grok-4.6',
    effort: 'high',
    policyField: 'approval_policy',
    policy: 'always-approve',
  },
]) {
  test(`${scenario.name} uses catalog effort and Host-fixed permission in Start`, async (t) => {
    const { renderer, requests, navigations } = await mountSetup({
      defaultProvider: scenario.from,
    });
    t.after(() => renderer.unmount());
    await switchRuntime(renderer, scenario.to);
    assert.equal(byId(renderer, 'create-model').props.value, scenario.model);
    assert.equal(
      byId(
        renderer,
        scenario.to === 'codex'
          ? 'create-reasoning-effort-codex'
          : scenario.to === 'xai'
          ? 'create-reasoning-effort-xai'
          : 'create-reasoning-effort'
      ).props.value,
      scenario.effort
    );
    await prepareFreshIdentity(renderer);
    await submit(renderer);
    const payload = startPayload(requests);
    assert.equal(payload.provider, scenario.to);
    assert.equal(payload.model, scenario.model);
    assert.equal(payload.reasoning_effort, scenario.effort);
    assert.equal(payload[scenario.policyField], scenario.policy);
    assert.match(String(navigations.at(-1)?.target), /^\/app\/sessions\/started-/);
  });
}

test('Duplicate Setup runtime switch submits the new runtime defaults', async (t) => {
  const { renderer, requests } = await mountSetup({ defaultProvider: 'claude', duplicate: true });
  t.after(() => renderer.unmount());
  await switchRuntime(renderer, 'codex');
  await submit(renderer);
  const payload = startPayload(requests);
  assert.equal(payload.provider, 'codex');
  assert.equal(payload.model, 'codex-fast');
  assert.equal(payload.reasoning_effort, 'low');
  assert.equal(payload.approval_policy, 'never');
});

test('changing models resets effort even when the old effort is allowed by the new model', async (t) => {
  const { renderer } = await mountSetup({ defaultProvider: 'claude' });
  t.after(() => renderer.unmount());
  await switchRuntime(renderer, 'codex');
  assert.equal(byId(renderer, 'create-reasoning-effort-codex').props.value, 'low');
  await act(async () => {
    byId(renderer, 'create-model').props.onChange({ target: { value: 'codex-deep' } });
    await flush();
  });
  assert.equal(byId(renderer, 'create-reasoning-effort-codex').props.value, 'xhigh');
});
