// P547 (Release HP B15): "Enable Oysterun notifications?" -> Not now was not remembered; the prompt came back on every
// page load. The real SessionSurfaceStatus is transpiled and mounted in browser mode (as in test-r1027-ow27-ios-push);
// only connection status, Host requests and the iOS runtime are faked. A page load is a fresh mount with the same
// browser storage.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { afterEach } from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const file = new URL('../src/oysterun/surfaces/SessionSurfaceStatus.tsx', import.meta.url);
const statusSource = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname,
  compilerOptions: { esModuleInterop: true, jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

const browserStorage = () => {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    keys: () => [...values.keys()],
  };
};

// One page load: a fresh module and mount over the same browser (storage, permission).
async function loadPage(browser) {
  const module = { exports: {} };
  vm.runInNewContext(statusSource, {
    module,
    exports: module.exports,
    console,
    window: {
      Notification: { permission: browser.permission, requestPermission: async () => browser.permission },
      localStorage: browser.storage,
      requestAnimationFrame: (callback) => callback(),
      cancelAnimationFrame: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    require(id) {
      if (id === 'react') return React;
      if (id === '../../../../connectivity/managed-host-browser.mjs') {
        return { getManagedHostConnectionStatus: () => ({}), subscribeManagedHostConnectionStatus: () => () => undefined };
      }
      if (id === '../../../../connectivity/host-connection-feedback.mjs') {
        return {
          connectionFeedbackPresentation: () => ({ visible: false, state: 'connected', label: '', qualifier: '' }),
          createHostConnectionFeedbackController: () => ({ handleStatus: () => undefined, close: () => undefined }),
          hostPageConnectionStatus: (value) => value,
          normalizeHostConnectionStatus: (value) => value,
        };
      }
      if (id === '../OysterunHostClient') return { requestOysterunSessionSurface: async () => ({}) };
      if (id === '../OysterunNotificationRuntime') {
        return {
          getOysterunPushReconciliationSnapshot: () => ({ state: 'idle' }),
          isOysterunCapacitorIOSRuntime: () => false,
          isOysterunIOSRemoteAPNsRegistered: () => false,
          requestOysterunIOSRemotePushRegistrationFromUser: async () => false,
          subscribeOysterunPushReconciliation: () => () => undefined,
        };
      }
      if (id === '../OysterunShellNotice') return { showOysterunShellNotice: () => undefined };
      if (id === '../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === './SessionSurfaceStatus.css') return {};
      throw new Error(`Unexpected status surface dependency: ${id}`);
    },
  });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(module.exports.SessionSurfaceStatus, { appearance: 'original' }));
    await new Promise((resolve) => setImmediate(resolve));
  });
  mounted.add(tree);
  return tree;
}
// Every mounted page is unmounted after each test, also when an assertion fails (a failure must end the run).
const mounted = new Set();
const unmountAll = () => {
  for (const tree of mounted) act(() => tree.unmount());
  mounted.clear();
};
afterEach(unmountAll);
const textOf = (node) => (typeof node === 'string' ? node : (node.children || []).map(textOf).join(''));
const promptOf = (tree) =>
  tree.root.findAll((node) => node.props.className === 'session-notification-row notification-permission-prompt')[0];
// Booleans only: a failed comparison must not print (and inspect) a whole React test tree.
const asks = (tree) => Boolean(promptOf(tree));
const press = async (tree, matches) => {
  const button = tree.root.findAll((node) => node.type === 'button' && matches(node))[0];
  assert.ok(button, 'button present');
  await act(async () => {
    button.props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
};

test('Not now is remembered in this browser: the next page load does not ask again', async () => {
  const browser = { permission: 'default', storage: browserStorage() };
  const first = await loadPage(browser);
  assert.equal(asks(first), true, 'first load asks');
  assert.match(textOf(promptOf(first)), /Enable Oysterun notifications\?/);
  await press(first, (node) => textOf(node).trim() === 'Not now');
  assert.equal(asks(first), false, 'hidden at once');
  const reloaded = await loadPage(browser);
  assert.equal(asks(reloaded), false, 'not asked again after a reload');
  // Another browser (its own storage) still asks.
  const otherBrowser = await loadPage({ permission: 'default', storage: browserStorage() });
  assert.equal(asks(otherBrowser), true);
});

test('the × close only hides the prompt for this view (unchanged)', async () => {
  const browser = { permission: 'default', storage: browserStorage() };
  const first = await loadPage(browser);
  await press(first, (node) => node.props['aria-label'] === 'Dismiss notification prompt');
  assert.equal(asks(first), false);
  const reloaded = await loadPage(browser);
  assert.equal(asks(reloaded), true, 'asked again after a reload');
  assert.deepEqual(browser.storage.keys(), []);
});

test('a browser that already allowed or blocked notifications is never asked (unchanged)', async () => {
  for (const permission of ['granted', 'denied']) {
    const page = await loadPage({ permission, storage: browserStorage() });
    assert.equal(asks(page), false, permission);
  }
});
