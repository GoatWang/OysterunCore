import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import * as hostFeedback from '../../connectivity/host-connection-feedback.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let time = 0,
  id = 0;
const timers = new Map(),
  queued = [];
const clock = {
  setTimeout(f, d) {
    timers.set(++id, { f, at: time + d });
    queued.push(f);
    return id;
  },
  clearTimeout: (i) => timers.delete(i),
};
globalThis.window = clock;
const DateImpl = class extends Date {
  static now() {
    return time;
  }
};
const SyncState = {
  Catchup: 'CATCHUP',
  Reconnecting: 'RECONNECTING',
  Error: 'ERROR',
  Syncing: 'SYNCING',
  Prepared: 'PREPARED',
};
function compile(path, deps = {}) {
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(readFileSync(resolve(root, 'src', path), 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.React,
        esModuleInterop: true,
      },
    }).outputText,
    {
      module,
      exports: module.exports,
      window: clock,
      Date: DateImpl,
      require: (n) =>
        n === 'react'
          ? React
          : n === 'matrix-js-sdk'
          ? { SyncState, ClientEvent: { Sync: 'sync' } }
          : n in deps
          ? deps[n]
          : (() => {
              throw new Error('Unexpected dependency ' + n);
            })(),
    }
  );
  return module.exports;
}
const hook = compile('app/hooks/useSyncState.ts');
const folds = {
  Box: (p) => React.createElement('div', p),
  Text: (p) => React.createElement('span', p),
  Line: (p) => React.createElement('hr', p),
  config: { space: { S100: '1px' } },
};
const { SyncStatus, SYNC_RECONNECT_WARNING_DELAY_MS, SYNC_CONNECTION_LOST_DELAY_MS } = compile(
  'app/pages/client/SyncStatus.tsx',
  {
    folds: folds,
    '../../hooks/useSyncState': hook,
    '../../styles/ContainerColor.css': { ContainerColor: () => '' },
  }
);
assert.equal(SYNC_RECONNECT_WARNING_DELAY_MS, 5000);
assert.equal(SYNC_CONNECTION_LOST_DELAY_MS, 30000);
function client(state) {
  const listeners = new Set();
  return {
    getSyncState: () => state,
    on: (name, f) => listeners.add(f),
    removeListener: (name, f) => listeners.delete(f),
    emit(next) {
      const previous = state;
      state = next;
      for (const f of listeners) f(next, previous);
    },
    listeners,
  };
}
function advance(ms) {
  act(() => {
    time += ms;
    for (const [i, t] of [...timers])
      if (t.at <= time) {
        timers.delete(i);
        t.f();
      }
  });
}
let tree;
const mx = client(SyncState.Syncing);
act(() => {
  tree = TestRenderer.create(React.createElement(SyncStatus, { mx }));
});
assert.equal(tree.toJSON(), null);
assert.equal(timers.size, 0);
act(() => mx.emit(SyncState.Error));
advance(1500);
act(() => mx.emit(SyncState.Reconnecting));
advance(3499);
assert.equal(tree.toJSON(), null, 'replayed recovery does not bypass or restart suppression');
advance(1);
assert.match(JSON.stringify(tree.toJSON()), /Reconnecting/);
advance(24999);
assert.doesNotMatch(JSON.stringify(tree.toJSON()), /Connection Lost/);
advance(1);
assert.match(JSON.stringify(tree.toJSON()), /Connection Lost/);
act(() => mx.emit(SyncState.Syncing));
assert.equal(tree.toJSON(), null, 'visible recovery clears immediately');
assert.equal(timers.size, 0);
for (let repeat = 0; repeat < 3; repeat++) {
  act(() => mx.emit(SyncState.Error));
  advance(4999);
  assert.equal(tree.toJSON(), null, 'each quick recovery remains quiet');
  act(() => mx.emit(SyncState.Syncing));
  assert.equal(tree.toJSON(), null);
  act(() => queued.forEach((f) => f()));
  assert.equal(tree.toJSON(), null, 'cancelled timer cannot bring warning back');
}
act(() => mx.emit(SyncState.Error));
act(() => tree.unmount());
assert.equal(timers.size, 0);
assert.equal(mx.listeners.size, 0);
act(() => queued.forEach((f) => f()));
// Re-enter while SDK already reports a failure: truthful state, fresh suppression.
act(() => {
  tree = TestRenderer.create(React.createElement(SyncStatus, { mx }));
});
assert.equal(tree.toJSON(), null);
assert.equal(timers.size, 2, 'initial SDK state schedules warning/lost timers');
advance(4999);
assert.equal(tree.toJSON(), null);
advance(1);
assert.match(JSON.stringify(tree.toJSON()), /Reconnecting/);
act(() => mx.emit(SyncState.Prepared));
assert.equal(tree.toJSON(), null);
act(() => tree.unmount());
assert.equal(timers.size, 0);
// A state change between initial render and subscription must also be read.
let raceState = SyncState.Syncing;
const raceClient = {
  getSyncState: () => raceState,
  on() {
    raceState = SyncState.Error;
  },
  removeListener() {},
};
act(() => {
  tree = TestRenderer.create(React.createElement(SyncStatus, { mx: raceClient }));
});
assert.equal(tree.toJSON(), null);
assert.equal(timers.size, 2);
advance(4999);
assert.equal(tree.toJSON(), null);
advance(1);
assert.match(JSON.stringify(tree.toJSON()), /Reconnecting/);
act(() => tree.unmount());
assert.equal(timers.size, 0);

// Exercise the actual Host-surface initializer, replay subscription and cleanup
// using its real feedback controller with an injected clock.
let hostStatus = { connection_state: 'connected' };
const hostListeners = new Set();
const { SessionSurfaceStatus } = compile('oysterun/surfaces/SessionSurfaceStatus.tsx', {
  '../../../../connectivity/managed-host-browser.mjs': {
    getManagedHostConnectionStatus: () => hostStatus,
    subscribeManagedHostConnectionStatus(listener) {
      hostListeners.add(listener);
      listener(hostStatus);
      return () => hostListeners.delete(listener);
    },
  },
  '../../../../connectivity/host-connection-feedback.mjs': {
    ...hostFeedback,
    createHostConnectionFeedbackController: (options) =>
      hostFeedback.createHostConnectionFeedbackController({
        ...options,
        now: () => time,
        setTimeoutImpl: clock.setTimeout,
        clearTimeoutImpl: clock.clearTimeout,
      }),
  },
  '../OysterunHostClient': {
    requestOysterunSessionSurface: async () => ({ config: { enabled: false } }),
  },
  '../OysterunNotificationRuntime': {
    getOysterunPushReconciliationSnapshot: () => ({ state: 'idle' }),
    isOysterunCapacitorIOSRuntime: () => false,
    isOysterunIOSRemoteAPNsRegistered: () => false,
    requestOysterunIOSRemotePushRegistrationFromUser: async () => false,
    subscribeOysterunPushReconciliation: () => () => undefined,
  },
  '../OysterunShellNotice': { showOysterunShellNotice: () => undefined },
  '../oysterunUserError': { oysterunTranslateUserError: (e) => (e instanceof Error ? e.message : String(e)) },
  './SessionSurfaceStatus.css': {},
});
assert.equal(
  SYNC_RECONNECT_WARNING_DELAY_MS,
  hostFeedback.HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS
);
for (let mount = 0; mount < 3; mount++) {
  act(() => {
    tree = TestRenderer.create(
      React.createElement(SessionSurfaceStatus, { appearance: 'original' })
    );
  });
  assert.doesNotMatch(JSON.stringify(tree.toJSON()), /Reconnecting|Connection Lost/);
  assert.equal(timers.size, 0);
  hostStatus = { origin_kind: 'managed_endpoint', connection_state: 'recovering', last_request_failed: true };
  act(() => hostListeners.forEach((listener) => listener(hostStatus)));
  assert.equal(tree.root.findAll((node) => node.props['data-connection-state']).length, 0);
  advance(4999);
  act(() => hostListeners.forEach((listener) => listener(hostStatus)));
  assert.equal(tree.root.findAll((node) => node.props['data-connection-state']).length, 0);
  advance(1);
  assert.match(JSON.stringify(tree.toJSON()), /Reconnecting/);
  hostStatus = { origin_kind: 'managed_endpoint', connection_state: 'connected' };
  act(() => hostListeners.forEach((listener) => listener(hostStatus)));
  assert.doesNotMatch(JSON.stringify(tree.toJSON()), /Reconnecting|Connection Lost/);
  act(() => tree.unmount());
  assert.equal(hostListeners.size, 0);
  assert.equal(timers.size, 0);
  act(() => queued.forEach((f) => f()));
}
hostStatus = { connection_state: 'recovering', last_request_failed: true };
act(() => {
  tree = TestRenderer.create(React.createElement(SessionSurfaceStatus, { appearance: 'original' }));
});
assert.equal(
  tree.root.findAll((node) => node.props['data-connection-state']).length,
  0,
  'initial unavailable status/replay remains suppressed'
);
advance(4999);
assert.equal(tree.root.findAll((node) => node.props['data-connection-state']).length, 0);
act(() => tree.unmount());
assert.equal(timers.size, 0);
console.log(
  'P285 actual SyncStatus/SessionSurfaceStatus hooks: initial SDK state/race, connected, quick/repeated recovery, replay, 5000/30000 boundaries, immediate recovery and unmount/remount PASS'
);
