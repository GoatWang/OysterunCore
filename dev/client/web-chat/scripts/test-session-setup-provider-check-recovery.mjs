// Session Setup provider-check recovery: compile and mount the real component.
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

function loadComponent({ responseFor, captureProviderTimeout = false, queueRaf = false } = {}) {
  const requests = [];
  const notices = [];
  const document = { ...eventTarget(), activeElement: null };
  const windowEvents = eventTarget();
  const providerTimeouts = [];
  const rafCallbacks = [];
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
    if (requestPath === '/sessions/collection?view=all') return Promise.resolve({ rows: [] });
    throw new Error(`Unexpected request ${requestPath}`);
  };
  const module = { exports: {} };
  const window = {
    ...windowEvents,
    location: { pathname: '/app/session-setup', search: '' },
    requestAnimationFrame: queueRaf
      ? (callback) => {
          rafCallbacks.push(callback);
          return rafCallbacks.length;
        }
      : (callback) => callback(),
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
      if (id === 'react') return React;
      if (id === 'react-router-dom') return {
        useLocation: () => ({ pathname: '/app/session-setup', search: '', state: null }),
        useNavigate: () => () => {},
        useSearchParams: () => [new URLSearchParams()],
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
      if (id === '../../sessionIdentity') return P732.sessionIdentity; // P735: real Agent ID / Session name helpers
      if (id === '../../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === '../../oysterunTrafficLimit') return { isOysterunTrafficLimitError: () => false, OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.' };
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return {
    Component: module.exports.SessionSetupSurface,
    document,
    notices,
    providerTimeouts,
    rafCallbacks,
    requests,
    restore: (status = { connection_state: 'connected' }) => statusListener?.(status),
  };
}

const byId = (renderer, id) => renderer.root.find((node) => node.props.id === id);
const transportAbort = () => new Error('User-Initiated Abort, reason=');
async function mount(harness, options) {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(harness.Component), options);
    await flush();
  });
  return renderer;
}

test('a sibling transport interruption cancels the provider-check attempt and leaves Retry', async (t) => {
  const harness = loadComponent({
    responseFor: ({ path }) => path === '/dev/preferences' ? Promise.reject(transportAbort()) : undefined,
  });
  const renderer = await mount(harness);
  t.after(() => renderer.unmount());
  assert.equal(byId(renderer, 'runtime-hint').children.join(''), 'Could not load provider status. Retry the provider check.');
  assert.ok(byId(renderer, 'create-provider-retry-btn'));
  assert.equal(harness.requests.length, 4);
  assert.ok(harness.requests.every(({ init }) => init.signal instanceof AbortSignal));
  assert.ok(harness.requests.every(({ init }) => init.signal.aborted));
  assert.equal(harness.notices.at(-1).message, 'The Host connection was interrupted while checking providers. Retry the provider check.');
});

test('a provider DataChannel failure is normalized instead of leaking its native message', async (t) => {
  const harness = loadComponent({
    responseFor: ({ path }) => path === '/providers' ? Promise.reject(new Error('DataChannel control closed')) : undefined,
  });
  const renderer = await mount(harness);
  t.after(() => renderer.unmount());
  assert.equal(harness.notices.at(-1).message, 'The Host connection was interrupted while checking providers. Retry the provider check.');
  assert.doesNotMatch(harness.notices.at(-1).message, /DataChannel/);
});

test('transport restoration retries once and a successful attempt restores the Runtime picker', async (t) => {
  const harness = loadComponent({
    responseFor: ({ path, attempt }) => path === '/dev/preferences' && attempt === 1
      ? Promise.reject(transportAbort())
      : undefined,
  });
  const renderer = await mount(harness);
  t.after(() => renderer.unmount());
  await act(async () => { harness.restore(); await flush(); });
  assert.equal(harness.requests.filter(({ path }) => path === '/providers').length, 2);
  assert.equal(byId(renderer, 'create-runtime').props.disabled, false);
  await act(async () => { harness.restore(); harness.document.dispatch('visibilitychange'); await flush(); });
  assert.equal(harness.requests.filter(({ path }) => path === '/providers').length, 2, 'recovery events cannot loop retries');
});

test('one failed automatic retry stops at manual Retry without an infinite recovery loop', async (t) => {
  const harness = loadComponent({
    responseFor: ({ path }) => path === '/dev/preferences' ? Promise.reject(transportAbort()) : undefined,
  });
  const renderer = await mount(harness);
  t.after(() => renderer.unmount());
  await act(async () => { harness.restore(); await flush(); });
  await act(async () => { harness.restore(); harness.document.dispatch('visibilitychange'); await flush(); });
  assert.equal(harness.requests.filter(({ path }) => path === '/providers').length, 2);
  assert.ok(byId(renderer, 'create-provider-retry-btn'));
});

test('the real 60 second deadline keeps its specific timeout copy', async (t) => {
  const harness = loadComponent({
    captureProviderTimeout: true,
    responseFor: ({ path, init }) => path === '/providers'
      ? new Promise((_, reject) => init.signal.addEventListener('abort', () => {
          const error = new Error('The operation was aborted.');
          error.name = 'AbortError';
          reject(error);
        }, { once: true }))
      : undefined,
  });
  const renderer = await mount(harness);
  t.after(() => renderer.unmount());
  await act(async () => { harness.providerTimeouts[0](); await flush(); });
  assert.equal(harness.notices.at(-1).message, 'Provider catalog request timed out. Retry the provider check.');
  assert.ok(byId(renderer, 'create-provider-retry-btn'));
});

test('a concrete Host HTTP error keeps the Host response text', async (t) => {
  const hostError = Object.assign(new Error('request failed'), {
    status: 503,
    data: { error: 'Provider catalog is temporarily unavailable.' },
  });
  const harness = loadComponent({
    responseFor: ({ path }) => path === '/providers' ? Promise.reject(hostError) : undefined,
  });
  const renderer = await mount(harness);
  t.after(() => renderer.unmount());
  assert.equal(harness.notices.at(-1).message, 'Provider catalog is temporarily unavailable.');
  assert.ok(byId(renderer, 'create-provider-retry-btn'));
});

test('P765: Start Folder input scrolls to the tail on path change and blur (plus next frame for WebKit), not while focused', async (t) => {
  const longFolder = '/Users/owner/OysterunTestHosts/r1205e3c/Walk schedules';
  const mockInput = { scrollWidth: 572, scrollLeft: 0 };
  const harness = loadComponent({
    queueRaf: true,
    responseFor: ({ path }) => {
      if (path.startsWith('/dev/folder-config')) return Promise.resolve({ exists: true, config: null });
      if (path.startsWith('/agent/provider-skill-status')) return Promise.resolve({ disabled: true, can_install: false });
      return undefined;
    },
  });
  const renderer = await mount(harness, {
    createNodeMock: (element) => (element.props?.id === 'create-agent-folder' ? mockInput : null),
  });
  t.after(() => renderer.unmount());

  // Path updated while not focused: scrolled to end immediately and again on the next animation frame.
  await act(async () => {
    byId(renderer, 'create-agent-folder').props.onChange({ target: { value: longFolder } });
    await flush();
  });
  assert.equal(byId(renderer, 'create-agent-folder').props.value, longFolder);
  assert.equal(mockInput.scrollLeft, 572);
  mockInput.scrollLeft = 0;
  for (const cb of harness.rafCallbacks.splice(0)) cb();
  assert.equal(mockInput.scrollLeft, 572, 'next-frame callback restores tail scroll after reset');

  // While user is actively focused and typing, scrollLeft is not forced to the end.
  harness.document.activeElement = mockInput;
  mockInput.scrollLeft = 40;
  await act(async () => {
    byId(renderer, 'create-agent-folder').props.onChange({ target: { value: `${longFolder}/nested` } });
    await flush();
  });
  assert.equal(mockInput.scrollLeft, 40, 'active typing keeps user scroll position');
  for (const cb of harness.rafCallbacks.splice(0)) cb();
  assert.equal(mockInput.scrollLeft, 40, 'next-frame callback also respects active focus');

  // On blur, scrollLeft jumps to the tail immediately and survives a simulated WebKit post-blur reset to 0.
  await act(async () => {
    byId(renderer, 'create-session-name').props.onChange({ target: { value: 'walk-schedules-1' } });
    await flush();
  });
  harness.document.activeElement = null;
  await act(async () => {
    byId(renderer, 'create-agent-folder').props.onBlur();
    await flush();
  });
  assert.equal(mockInput.scrollLeft, 572);
  mockInput.scrollLeft = 0;
  for (const cb of harness.rafCallbacks.splice(0)) cb();
  assert.equal(mockInput.scrollLeft, 572, 'WebKit post-blur reset is overridden on the next frame');
});
