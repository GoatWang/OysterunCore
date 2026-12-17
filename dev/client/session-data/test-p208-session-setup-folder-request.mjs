// P208/P289: a slower, superseded Start Folder response must never overwrite
// the newer folder currently shown by the migrated React Session Setup page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../web-chat/package.json', import.meta.url));
const { JSDOM } = require('jsdom');
const root = new URL('../../../', import.meta.url).pathname;
const entry = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { BrowserRouter } from 'react-router-dom';
  import { SessionSetupSurface } from '${root}dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx';
  createRoot(document.getElementById('root')).render(
    React.createElement(BrowserRouter, null, React.createElement(SessionSetupSurface))
  );
`;
const hostClient = `
  const pending = new Map();
  export const oysterunHostPageErrorText = (reason) => reason?.data?.error || (reason instanceof Error ? reason.message : String(reason));
  export const recordOysterunHostTelemetryFeature = () => {};
  export const forgetOysterunMatrixBootstrapForSession = () => {}; export const forgetOysterunSessionStopJump = () => {}; export const getOysterunBootstrappedHostSessionId = () => undefined; export const isOysterunCurrentChatReadOnly = () => false; // P398 resume
  export const requestOysterunSessionSurface = async (path) => {
    if (path === '/providers') return { providers: [{
      id: 'codex', label: 'Codex', commandAvailable: true, defaultModel: 'fixture-model',
      models: [{ id: 'fixture-model', reasoningEffortOptions: ['medium'] }],
      reasoningEffortOptions: ['medium'], approvalPolicyOptions: ['never'],
      commandStatus: { status: 'available', command: '/fixture/codex' },
    }] };
    if (path === '/dev/preferences') return {
      resolved_default_browse_path: '',
      session_defaults: { default_provider: 'codex', codex: { model: 'fixture-model' } },
    };
    if (path === '/sessions/tags/recent') return { tags: [] };
    if (path.startsWith('/dev/folder-config?')) {
      const folder = new URL(path, 'https://fixture.invalid').searchParams.get('path');
      return new Promise((resolve) => pending.set(folder, resolve));
    }
    throw new Error('Unexpected P208 request: ' + path);
  };
  window.__p208PendingFolders = pending;
  window.__p208ResolveFolder = (folder, data) => pending.get(folder)?.(data);
`;
const frame = `export const SharedHostFrame = ({ children }) => children;`;
const tagPicker = `export const SessionTagPicker = () => null;`;
const bundle = await require('esbuild').build({
  stdin: { contents: entry, resolveDir: root + 'dev/client/web-chat' },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  write: false,
  loader: { '.css': 'empty' },
  plugins: [{
    name: 'p208-react-setup-seams',
    setup(build) {
      build.onResolve({ filter: /OysterunHostClient$/ }, () => ({
        path: 'host-client', namespace: 'p208',
      }));
      build.onResolve({ filter: /SharedHostFrame$/ }, () => ({
        path: 'shared-frame', namespace: 'p208',
      }));
      build.onResolve({ filter: /SessionTagPicker$/ }, () => ({
        path: 'tag-picker', namespace: 'p208',
      }));
      build.onLoad({ filter: /host-client/, namespace: 'p208' }, () => ({
        contents: hostClient, loader: 'js',
      }));
      build.onLoad({ filter: /shared-frame/, namespace: 'p208' }, () => ({
        contents: frame, loader: 'js',
      }));
      build.onLoad({ filter: /tag-picker/, namespace: 'p208' }, () => ({
        contents: tagPicker, loader: 'js',
      }));
    },
  }],
});

const waitFor = async (description, predicate, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const flushFrames = async (window, count = 2) => {
  for (let index = 0; index < count; index += 1) {
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  }
};
const setInput = (window, input, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
};

test('P208 React Session Setup keeps the newest folder when responses finish out of order', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'https://synthetic.invalid/app/session-setup',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  dom.window.TextEncoder = TextEncoder;
  dom.window.TextDecoder = TextDecoder;
  dom.window.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  dom.window.eval(bundle.outputFiles[0].text);
  t.after(() => dom.window.close());
  await waitFor('React Session Setup provider bootstrap', () => dom.window.document.querySelector('#create-agent-folder'));
  const input = dom.window.document.querySelector('#create-agent-folder');

  setInput(dom.window, input, '/fixture/older');
  await waitFor('older folder request', () => dom.window.__p208PendingFolders.has('/fixture/older'));
  setInput(dom.window, input, '/fixture/newer');
  await waitFor('newer folder request', () => dom.window.__p208PendingFolders.has('/fixture/newer'));

  dom.window.__p208ResolveFolder('/fixture/newer', {
    agent_folder: '/fixture/newer', hasConfig: true,
  });
  const name = dom.window.document.querySelector('#create-session-name');
  await waitFor('newer folder response', () => input.value === '/fixture/newer'
    && /^newer-[a-z0-9]{5}$/.test(name.value));
  assert.equal(input.value, '/fixture/newer');
  const newerName = name.value;

  dom.window.__p208ResolveFolder('/fixture/older', {
    agent_folder: '/fixture/older', hasConfig: true,
  });
  await flushFrames(dom.window);
  assert.equal(input.value, '/fixture/newer', 'older response cannot replace the visible folder');
  assert.equal(
    name.value,
    newerName,
    'older response cannot replace folder-derived identity'
  );
});
