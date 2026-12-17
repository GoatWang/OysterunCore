// P467: Session Setup provider check diagnostics in the page: compile and mount
// the real component with the real diagnostics module and transport reporting.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import { oysterunSharedModules } from './p732-shared-modules.mjs';
const P732 = oysterunSharedModules(React);

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const here = path.dirname(fileURLToPath(import.meta.url));
// P541 moved the runtime picker rule into its own module; the real module is loaded, not a stub.
const providerPickerModule = { exports: {} };
new Function('module', 'exports', ts.transpileModule(
  fs.readFileSync(path.resolve(here, '../src/oysterun/surfaces/sessions/sessionSetupProviderPicker.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }
).outputText)(providerPickerModule, providerPickerModule.exports);
const compile = (relative) => {
  const fileName = path.resolve(here, relative);
  return ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
};
const surfaceSource = compile('../src/oysterun/surfaces/sessions/SessionSetupSurface.tsx');
const diagnosticsSource = compile('../src/oysterun/OysterunSessionSetupDiagnostics.ts');

const providers = [{
  id: 'claude', label: 'Claude', command_available: true, default_model: 'claude-opus',
  models: [{ id: 'claude-opus' }], permission_mode_options: ['default'],
}];
const preferences = {
  resolved_default_browse_path: '',
  provider_permission: { debug_mode_dropdown_enable: false },
  session_defaults: { default_provider: 'claude', claude: {} },
};
const flush = async () => {
  for (let index = 0; index < 12; index += 1) await new Promise((resolve) => setImmediate(resolve));
};
const memoryStorage = () => ({ getItem: () => null, setItem() {}, removeItem() {} });

function eventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name, listener) {
      if (listeners.get(name) === listener) listeners.delete(name);
    },
    dispatch(name, event = {}) { listeners.get(name)?.(event); },
  };
}

function loadPage({ flag, responseFor, pathKinds = {} }) {
  const records = [];
  const requests = [];
  const document = {
    ...eventTarget(),
    visibilityState: 'visible',
    getElementById: (id) =>
      id === 'host-session-setup-provider-check-diagnostics-json' ? { textContent: String(flag) } : null,
  };
  Object.assign(document, { listeners: document.listeners });
  const windowEvents = eventTarget();
  const window = {
    ...windowEvents,
    location: { pathname: '/app/session-setup', search: '' },
    requestAnimationFrame: (callback) => callback(),
    setTimeout,
    clearTimeout,
  };
  const diagnosticsModule = { exports: {} };
  vm.runInNewContext(diagnosticsSource, {
    Date, Math, document, exports: diagnosticsModule.exports, module: diagnosticsModule,
    performance: { timeOrigin: Date.now() - 5_000 }, window,
    require(id) {
      assert.equal(id, '../../../connectivity/managed-host-browser.mjs');
      return { recordSessionSetupProviderCheckDiagnostic: (event) => records.push(event) };
    },
  });
  // The Host client's own branch: no diagnostics object means the unchanged call.
  const request = (requestPath, init = {}, diagnostics = null) => {
    requests.push({ path: requestPath, init, diagnostics });
    const respond = (onDispatch) => {
      onDispatch?.(pathKinds[requestPath] ?? 'webrtc');
      const custom = responseFor?.(requestPath);
      if (custom !== undefined) return custom;
      if (requestPath === '/providers') return Promise.resolve({ providers });
      if (requestPath === '/dev/preferences') return Promise.resolve(preferences);
      if (requestPath === '/sessions/tags/recent') return Promise.resolve({ tags: [] });
      if (requestPath === '/sessions/collection?view=all') return Promise.resolve({ rows: [] });
      throw new Error(`Unexpected request ${requestPath}`);
    };
    return diagnostics ? diagnostics.track(requestPath, respond) : respond();
  };
  const module = { exports: {} };
  vm.runInNewContext(surfaceSource, {
    AbortController, Error, FormData, JSON, Map, Math, Object, Promise, React, Set, String,
    URLSearchParams, console, crypto: globalThis.crypto, document, exports: module.exports,
    globalThis: { crypto: globalThis.crypto }, module, sessionStorage: memoryStorage(), setTimeout,
    clearTimeout, window,
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-router-dom') return {
        useLocation: () => ({ pathname: '/app/session-setup', search: '', state: null }),
        useNavigate: () => () => {},
        useSearchParams: () => [new URLSearchParams()],
      };
      if (id === '../../../../../connectivity/managed-host-browser.mjs') return {
        subscribeManagedHostConnectionStatus: () => () => {},
      };
      if (id === '../../OysterunHostClient') return {
        oysterunHostPageErrorText: (reason) => reason?.message || String(reason),
        recordOysterunHostTelemetryFeature: () => {},
        requestOysterunSessionSurface: request,
      };
      if (id === '../../OysterunSessionSetupDiagnostics') return diagnosticsModule.exports;
      if (id === '../../OysterunShellNotice') return { showOysterunShellNotice() {} };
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
      if (id === '../../sessionIdentity') return P732.sessionIdentity; // P735: real Agent ID / Session name helpers
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === '../../oysterunTrafficLimit') return { isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.' };
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return {
    Component: module.exports.SessionSetupSurface,
    diagnostics: diagnosticsModule.exports,
    document,
    records,
    requests,
    window,
  };
}

async function mount(page) {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(page.Component));
    await flush();
  });
  return renderer;
}

const finishedRecords = (page) =>
  page.records.filter((record) => record.event_type === 'session_setup_provider_check_request' && record.stage === 'finished');
const summaries = (page) =>
  page.records.filter((record) => record.event_type === 'session_setup_provider_check_summary');

test('flag off: no records, no listeners, and the requests carry no diagnostics', async (t) => {
  const page = loadPage({ flag: false });
  page.diagnostics.installSessionSetupProviderCheckDiagnostics();
  assert.equal(page.document.listeners.has('visibilitychange'), false);
  assert.equal(page.window.listeners.has('pageshow'), false);
  const listenersBeforeMount = page.document.listeners.size;
  assert.equal(listenersBeforeMount, 0);
  const renderer = await mount(page);
  t.after(() => renderer.unmount());
  assert.deepEqual(page.records, []);
  assert.deepEqual(page.requests.map((request) => request.path).slice(0, 4), [
    '/providers', '/dev/preferences', '/sessions/tags/recent', '/sessions/collection?view=all',
  ]);
  assert.ok(page.requests.every((request) => request.diagnostics === null));
});

test('flag on: every request has a complete record and the summary names the last one', async (t) => {
  let finishPreferences;
  const page = loadPage({
    flag: true,
    pathKinds: { '/dev/preferences': 'bootstrap' },
    responseFor: (requestPath) =>
      requestPath === '/dev/preferences'
        ? new Promise((resolve) => { finishPreferences = () => resolve(preferences); })
        : undefined,
  });
  const renderer = await mount(page);
  t.after(() => renderer.unmount());
  assert.equal(summaries(page).length, 0, 'the screen is still waiting');
  assert.equal(
    page.records.filter((record) => record.stage === 'started').length,
    4,
    'a stuck request is visible before it finishes'
  );
  await act(async () => {
    finishPreferences();
    await flush();
  });
  const records = finishedRecords(page);
  assert.deepEqual(records.map((record) => record.request_name).sort(), [
    'dev_preferences', 'providers', 'sessions_collection', 'sessions_tags_recent',
  ]);
  const loadId = records[0].load_id;
  for (const record of records) {
    assert.equal(record.load_id, loadId);
    assert.equal(record.result, 'ok');
    assert.equal(record.app_entry, 'opened');
    assert.ok(record.since_app_entry_ms >= 5_000);
    assert.equal(record.page_visibility_state, 'visible');
    assert.ok(Date.parse(record.finished_at) >= Date.parse(record.started_at));
    assert.ok(Number.isInteger(record.duration_ms) && record.duration_ms >= 0);
  }
  const held = records.find((record) => record.request_name === 'dev_preferences');
  assert.equal(held.selected_path, 'bootstrap');
  assert.equal(held.dispatched_paths, 'bootstrap');
  assert.equal(records.find((record) => record.request_name === 'providers').selected_path, 'webrtc');
  assert.equal(summaries(page).length, 1);
  const [summary] = summaries(page);
  assert.equal(summary.last_request, 'dev_preferences');
  assert.equal(summary.selected_path, 'bootstrap');
  assert.equal(summary.request_count, 4);
  assert.equal(summary.result, 'ok');
  assert.equal(summary.load_id, loadId);
});

test('flag on: a failed request is recorded and still reaches the screen unchanged', async (t) => {
  const httpError = Object.assign(new Error('Route C Host request failed 503'), { status: 503 });
  const page = loadPage({
    flag: true,
    responseFor: (requestPath) => (requestPath === '/providers' ? Promise.reject(httpError) : undefined),
  });
  const renderer = await mount(page);
  t.after(() => renderer.unmount());
  const failed = finishedRecords(page).find((record) => record.request_name === 'providers');
  assert.equal(failed.result, 'http_error');
  assert.equal(failed.status_code, 503);
  assert.equal(summaries(page)[0].result, 'failed');
  assert.ok(!JSON.stringify(page.records).includes('Route C Host request failed'));
});

test('flag on: leaving the page closes the open requests as aborted', async () => {
  const page = loadPage({
    flag: true,
    responseFor: (requestPath) => {
      if (requestPath !== '/sessions/collection?view=all') return undefined;
      const { init } = page.requests.find((request) => request.path === requestPath);
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    },
  });
  const renderer = await mount(page);
  await act(async () => {
    renderer.unmount();
    await flush();
  });
  const aborted = finishedRecords(page).find((record) => record.request_name === 'sessions_collection');
  assert.equal(aborted.result, 'aborted');
  assert.equal(aborted.error_code, 'AbortError');
  assert.equal(aborted.dispatched_paths, 'webrtc');
  assert.equal(summaries(page)[0].last_request, 'sessions_collection');
});

test('flag on: a load after returning to the App reports the foreground entry', async (t) => {
  const page = loadPage({ flag: true });
  page.diagnostics.installSessionSetupProviderCheckDiagnostics();
  page.document.visibilityState = 'hidden';
  page.document.dispatch('visibilitychange');
  page.document.visibilityState = 'visible';
  page.document.dispatch('visibilitychange');
  const renderer = await mount(page);
  t.after(() => renderer.unmount());
  const [summary] = summaries(page);
  assert.equal(summary.app_entry, 'foregrounded');
  assert.ok(summary.since_app_entry_ms < 5_000);
});
