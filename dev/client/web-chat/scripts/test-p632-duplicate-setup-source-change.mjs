// P632: a second Duplicate Setup opened while Session Setup is already shown (the sidebar Session
// menu stays on screen) must load the new source Session. Compiles and mounts the real component.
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
  { id: 'claude', label: 'Claude', command_available: true, default_model: 'claude-opus',
    models: [{ id: 'claude-opus' }, { id: 'opus' }, { id: 'sonnet' }], permission_mode_options: ['default'] },
  { id: 'codex', label: 'Codex', command_available: true, default_model: 'gpt-5',
    models: [{ id: 'gpt-5' }, { id: 'gpt-5-mini' }], approval_policy_options: ['never'] },
];
const preferences = {
  resolved_default_browse_path: '/tmp/home',
  provider_permission: { debug_mode_dropdown_enable: false },
  session_defaults: { default_provider: 'claude', claude: {}, codex: {} },
};
const rows = [
  { session_id: 'aaaaaaaa-0000-4000-8000-000000000001', kind: 'history', agent_id: 'agent-a',
    session_name: 'Agent A', agent_folder: '/tmp/folder-a', runtime: 'claude', tags: ['alpha'] },
  { session_id: 'bbbbbbbb-0000-4000-8000-000000000002', kind: 'running', running: true, agent_id: 'agent-b',
    session_name: 'Agent B', agent_folder: '/tmp/folder-b', runtime: 'codex', tags: ['beta'] },
];
const liveB = {
  session_id: rows[1].session_id, alive: true, agent_id: 'agent-b', agent_folder: '/tmp/folder-b',
  runtime: 'codex', model: 'gpt-5-mini', approval_policy: 'never',
};
const flush = async () => {
  for (let index = 0; index < 12; index += 1) await new Promise((resolve) => setImmediate(resolve));
};
const memoryStorage = () => ({ getItem: () => null, setItem() {}, removeItem() {} });

function eventTarget(visibility = 'visible') {
  const listeners = new Map();
  return {
    visibilityState: visibility,
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name, listener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    dispatch(name) { listeners.get(name)?.(); },
  };
}

function loadComponent({ responseFor, captureProviderTimeout = false, route } = {}) {
  const requests = [];
  const notices = [];
  const document = eventTarget();
  const windowEvents = eventTarget();
  const providerTimeouts = [];
  let statusListener = null;
  let providerAttempt = 0;
  const request = (requestPath, init = {}) => {
    if (requestPath === '/providers') providerAttempt += 1;
    const attempt = providerAttempt || 1;
    requests.push({ path: requestPath, init, attempt });
    const custom = responseFor?.({ path: requestPath, init, attempt, requests });
    if (custom !== undefined) return custom;
    if (requestPath === '/providers') return Promise.resolve({ providers });
    if (requestPath === '/dev/preferences') return Promise.resolve(preferences);
    if (requestPath === '/sessions/tags/recent') return Promise.resolve({ tags: [] });
    throw new Error(`Unexpected request ${requestPath}`);
  };
  const module = { exports: {} };
  const window = {
    ...windowEvents,
    location: { pathname: '/app/session-setup', get search() { return `?${route.search}`; } },
    requestAnimationFrame: (callback) => callback(),
    setTimeout: captureProviderTimeout
      ? (callback, delay) => {
          if (delay === 60_000) providerTimeouts.push(callback);
          return providerTimeouts.length;
        }
      : setTimeout,
    clearTimeout: captureProviderTimeout ? () => {} : clearTimeout,
  };
  vm.runInNewContext(compiled, {
    AbortController, Error, FormData, JSON, Map, Math, Object, Promise, React, Set, String,
    URLSearchParams, console, crypto: globalThis.crypto, document, exports: module.exports,
    globalThis: { crypto: globalThis.crypto }, module, sessionStorage: memoryStorage(), setTimeout,
    clearTimeout, window,
    require(id) {
      if (id === '../../sessionIdentity') return sessionIdentity;
      if (id === '../../OysterunControls') return { OysterunSwitch: 'input', OysterunRefreshIcon: 'span' };
      if (id === 'react') return React;
      if (id === 'react-router-dom') return {
        useLocation: () => ({ pathname: '/app/session-setup', search: `?${route.search}`, state: null }),
        useNavigate: () => () => {},
        useSearchParams: () => [new URLSearchParams(route.search)],
      };
      if (id === '../../../../../connectivity/managed-host-browser.mjs') return {
        subscribeManagedHostConnectionStatus: (listener) => {
          statusListener = listener;
          listener({ connection_state: 'connected' });
          return () => {};
        },
      };
      if (id === '../../OysterunHostClient') return {
        oysterunHostPageErrorText: (reason) => reason?.data?.error || reason?.message || String(reason),
        recordOysterunHostTelemetryFeature: () => {},
        requestOysterunSessionSurface: request,
      };
      if (id === '../../OysterunSessionSetupDiagnostics') return { createSessionSetupProviderCheckDiagnostics: () => null };
      if (id === '../../OysterunShellNotice') return {
        showOysterunShellNotice: (message, options) => notices.push({ message, options }),
      };
      if (id === '../profile/SessionTagPicker') return {
        SessionTagPicker: ({ commitRef }) => {
          commitRef.current = () => [];
          return React.createElement('div');
        },
      };
      if (id === '../shared/SharedHostFrame') return {
        SharedHostFrame: ({ children }) => React.createElement('div', null, children),
      };
      if (id.endsWith('.css')) return {};
      if (id === './sessionSetupProviderPicker') return providerPickerModule.exports;
      if (id === '../../OysterunInAppNavigation') return { reopenOysterunSessionChat: () => {}, openOysterunAppPath: () => {} };
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === '../../oysterunTrafficLimit') return { isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.' };
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return {
    Component: module.exports.SessionSetupSurface,
    document,
    notices,
    providerTimeouts,
    requests,
    restore: (status = { connection_state: 'connected' }) => statusListener?.(status),
  };
}

const byId = (renderer, id) => renderer.root.find((node) => node.props.id === id);
const responseFor = ({ path }) => {
  if (path === '/sessions/collection?view=all') return Promise.resolve({ rows });
  if (path.startsWith('/session/status?session_id=')) {
    const id = decodeURIComponent(path.split('=')[1]);
    return Promise.resolve(id === liveB.session_id ? liveB : { session_id: id, alive: false });
  }
  if (path.startsWith('/dev/folder-config?path=')) {
    const folder = decodeURIComponent(path.split('path=')[1].split('&')[0]);
    return Promise.resolve({ agent_folder: folder, config_exists: false });
  }
  if (path.startsWith('/agent/provider-skill-status?')) return Promise.resolve({ default_checked: false });
  return undefined;
};
const fields = (renderer) => ({
  name: byId(renderer, 'create-session-name').props.value.replace(/-[a-z0-9]{5}$/, ''),
  folder: byId(renderer, 'create-agent-folder').props.value,
  provider: byId(renderer, 'create-runtime').props.value,
});
const duplicateSearch = (row) => `source_session_id=${encodeURIComponent(row.session_id)}`;

async function openThenSwitch(first, second) {
  const route = { search: duplicateSearch(first) };
  const harness = loadComponent({ route, responseFor });
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(harness.Component));
    await flush();
  });
  const before = fields(renderer);
  // The sidebar Duplicate navigates to the same /app/session-setup route with a new query; React
  // Router re-renders the mounted route element instead of mounting a new one.
  route.search = duplicateSearch(second);
  await act(async () => {
    renderer.update(React.createElement(harness.Component));
    await flush();
  });
  return { before, after: fields(renderer), renderer, harness };
}

test('Duplicate A, then Duplicate B while Setup stays open, shows B', async (t) => {
  const { before, after, renderer } = await openThenSwitch(rows[0], rows[1]);
  t.after(() => renderer.unmount());
  assert.deepEqual(before, { name: 'folder-a', folder: '/tmp/folder-a', provider: 'claude' });
  assert.deepEqual(after, { name: 'folder-b', folder: '/tmp/folder-b', provider: 'codex' });
});

test('Duplicate B, then Duplicate A while Setup stays open, shows A', async (t) => {
  const { before, after, renderer } = await openThenSwitch(rows[1], rows[0]);
  t.after(() => renderer.unmount());
  assert.deepEqual(before, { name: 'folder-b', folder: '/tmp/folder-b', provider: 'codex' });
  assert.deepEqual(after, { name: 'folder-a', folder: '/tmp/folder-a', provider: 'claude' });
});

test('New Session pressed while a Duplicate Setup is shown opens an empty Setup', async (t) => {
  const route = { search: duplicateSearch(rows[1]) };
  const harness = loadComponent({ route, responseFor });
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(harness.Component));
    await flush();
  });
  t.after(() => renderer.unmount());
  assert.equal(fields(renderer).name, 'folder-b');
  route.search = '';
  await act(async () => {
    renderer.update(React.createElement(harness.Component));
    await flush();
  });
  assert.deepEqual(fields(renderer), { name: '', folder: '', provider: 'claude' });
  assert.equal(byId(renderer, 'create-start-btn').props.disabled, true);
  assert.equal(harness.requests.some(({ path }) => path.includes(encodeURIComponent('/tmp/home'))), false);
});

test('the same source again keeps the mounted Setup (no reload)', async (t) => {
  const { before, after, renderer, harness } = await openThenSwitch(rows[0], rows[0]);
  t.after(() => renderer.unmount());
  assert.deepEqual(after, before);
  assert.equal(harness.requests.filter(({ path }) => path === '/providers').length, 1);
});

// O1 (walk R3): Duplicate of a stopped Session showed the Host default model ("Default (recommended)"), and the
// Host default provider when the folder had no saved setup, because only a running source passed its provider and
// model. Duplicate now copies them from the Session's row, stopped or running.
const DUPLICATE_ID = 'dddddddd-0000-4000-8000-000000000004';
async function openDuplicate(row, live = null) {
  const responder = ({ path }) => {
    if (path === '/sessions/collection?view=all') return Promise.resolve({ rows: [row] });
    if (path.startsWith('/session/status?session_id=')) {
      return Promise.resolve(live ? { session_id: row.session_id, alive: true, agent_id: row.agent_id,
        agent_folder: row.agent_folder, ...live } : { session_id: row.session_id, alive: false });
    }
    if (path.startsWith('/dev/folder-config?')) {
      // As the Host (/dev/folder-config): no saved setup here; a requested provider comes back as the runtime.
      const provider = new URLSearchParams(path.split('?')[1]).get('provider');
      return Promise.resolve({ agent_folder: row.agent_folder, hasConfig: false, ...(provider ? { provider } : {}) });
    }
    if (path.startsWith('/agent/provider-skill-status?')) return Promise.resolve({ default_checked: false });
    return undefined;
  };
  const harness = loadComponent({ route: { search: duplicateSearch(row) }, responseFor: responder });
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(harness.Component));
    await flush();
  });
  return {
    renderer,
    shown: { provider: byId(renderer, 'create-runtime').props.value, model: byId(renderer, 'create-model').props.value },
  };
}
const stoppedRow = (runtime, model) => ({ session_id: DUPLICATE_ID, kind: 'history', agent_id: 'agent-o1',
  session_name: 'O1 source', agent_folder: '/tmp/folder-o1', runtime, model, tags: [] });

test('O1: Duplicate of a stopped Claude opus Session with no folder settings shows opus', async (t) => {
  const { renderer, shown } = await openDuplicate(stoppedRow('claude', 'opus'));
  t.after(() => renderer.unmount());
  assert.deepEqual(shown, { provider: 'claude', model: 'opus' });
});

test('O1: Duplicate of a stopped Codex gpt-5-mini Session shows Codex and gpt-5-mini', async (t) => {
  const { renderer, shown } = await openDuplicate(stoppedRow('codex', 'gpt-5-mini'));
  t.after(() => renderer.unmount());
  assert.deepEqual(shown, { provider: 'codex', model: 'gpt-5-mini' });
});

test('O1: Duplicate of a running Session still shows its provider and model', async (t) => {
  const row = { ...stoppedRow('claude', 'sonnet'), kind: 'running', running: true };
  const { renderer, shown } = await openDuplicate(row, { runtime: 'claude', model: 'sonnet', permission_mode: 'default' });
  t.after(() => renderer.unmount());
  assert.deepEqual(shown, { provider: 'claude', model: 'sonnet' });
});

// F1 (Engineer B, iOS Simulator): Setup open, swipe opens the phone drawer, Duplicate another Session.
// The form updated underneath, but the drawer stayed open over it, because the drawer closed only when
// the page path changed. A new Setup entry now closes it like any other page change.
test('a new Setup entry is a page change for the phone drawer', () => {
  // The real helper, compiled from the Session switcher source (the switcher itself needs the whole shell).
  const switcher = fs.readFileSync(path.resolve(here, '../src/oysterun/OysterunSessionSwitcher.tsx'), 'utf8');
  const helperSource = switcher.match(/export const readSessionSetupEntryKey = [\s\S]*?\n\};\n/)?.[0];
  assert.ok(helperSource, 'readSessionSetupEntryKey in OysterunSessionSwitcher.tsx');
  const helperModule = { exports: {} };
  new Function('module', 'exports', ts.transpileModule(helperSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText)(helperModule, helperModule.exports);
  const { readSessionSetupEntryKey } = helperModule.exports;
  const setup = '/app/session-setup';
  const alpha = readSessionSetupEntryKey(setup, '?source_session_id=alpha');
  const bravo = readSessionSetupEntryKey(setup, '?source_session_id=bravo');
  const blank = readSessionSetupEntryKey(setup, '');
  assert.notEqual(alpha, bravo, 'Duplicate of another Session');
  assert.notEqual(alpha, blank, 'New Session after a Duplicate');
  assert.notEqual(alpha, readSessionSetupEntryKey(setup, '?source_session_id=alpha&resume=1'), 'Resume Chat');
  assert.notEqual(blank, readSessionSetupEntryKey(setup, '?folder=%2Ftmp%2Fb'), 'folder Sessions page entry');
  assert.equal(alpha, readSessionSetupEntryKey(setup, '?source_session_id=%20alpha&other=1'), 'same entry');
  assert.equal(readSessionSetupEntryKey('/app/sessions', '?source_session_id=alpha'), '', 'not Session Setup');
  assert.equal(readSessionSetupEntryKey('/app/sessions', '?entry=all'), readSessionSetupEntryKey('/app/sessions', ''));

  // The same three parameters the Setup form remounts on.
  const setupSource = fs.readFileSync(sourcePath, 'utf8');
  for (const param of ["params.get('source_session_id')?.trim()", "params.get('resume') === '1'", "params.get('folder')?.trim()"]) {
    assert.ok(setupSource.includes(param) && helperSource.includes(param), param);
  }
  assert.match(
    switcher,
    /const sessionSetupEntryKey = readSessionSetupEntryKey\(location\.pathname, location\.search\);\s*useEffect\(\(\) => \{\s*if \(!desktop\) setOpen\(false\);\s*\}, \[desktop, location\.pathname, sessionSetupEntryKey\]\);/
  );
});
