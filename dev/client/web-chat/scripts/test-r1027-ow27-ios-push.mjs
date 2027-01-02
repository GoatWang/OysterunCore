// R1027-OW27: beta.32 iOS push registration parity on React Host pages.
// The real notification runtime and SessionSurfaceStatus are transpiled and run;
// only Capacitor, Host/Cloud requests, storage, and connection presentation are faked.
import { sha256Hex } from '../../connectivity/sha256.mjs';
import { translateHostErrorToUserMessage } from '../../../../host-service/user-error-translation.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const compile = (url, jsx = false) => {
  const file = new URL(url, import.meta.url);
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: {
      esModuleInterop: true,
      jsx: jsx ? ts.JsxEmit.React : undefined,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;
};

const runtimeSource = compile('../src/oysterun/OysterunNotificationRuntime.ts');
const statusSource = compile('../src/oysterun/surfaces/SessionSurfaceStatus.tsx', true);
const hostPreferencesSource = readFileSync(
  new URL('../src/oysterun/surfaces/settings/HostPreferencesSurface.tsx', import.meta.url),
  'utf8'
);
const hostClientSource = readFileSync(
  new URL('../src/oysterun/OysterunHostClient.ts', import.meta.url),
  'utf8'
);

const storage = () => {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
};

function loadRuntime({
  permissionState = 'prompt',
  initialPushStatus = null,
  cachedToken = '',
  seedProcessMarker = true,
} = {}) {
  const localStorage = storage();
  const sessionStorage = storage();
  const cachedTokenHashPrefix = cachedToken
    ? createHash('sha256').update(cachedToken.trim().toLowerCase()).digest('hex').slice(0, 8)
    : '';
  if (cachedToken) {
    localStorage.setItem('oysterun-ios-apns-remote-registered-v1', '1');
    localStorage.setItem('oysterun-ios-apns-token-v1', cachedToken);
    if (seedProcessMarker) {
      sessionStorage.setItem(
        'oysterun-ios-apns-process-registration-v1',
        JSON.stringify({
          token_hash_prefix: cachedTokenHashPrefix,
          topic: 'com.example.oysteruncore',
          environment: 'production',
        })
      );
    }
  }
  const calls = {
    permissionRequests: 0,
    nativeRegisters: 0,
    cloudRegisters: [],
    appListeners: [],
    statusReads: 0,
  };
  let registrationListener;
  let registrationErrorListener;
  let pushStatus = initialPushStatus || {
    status: 'missing',
    reason: null,
    token_hash_prefix: null,
    topic: 'com.example.oysteruncore',
    environment: 'production',
  };
  let testResponse = {
    status: 'sent',
    results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
  };
  const PushNotifications = {
    addListener: async (name, listener) => {
      if (name === 'registration') registrationListener = listener;
      if (name === 'registrationError') registrationErrorListener = listener;
    },
    checkPermissions: async () => ({ receive: permissionState }),
    requestPermissions: async () => {
      calls.permissionRequests += 1;
      return { receive: 'granted' };
    },
    register: async () => {
      calls.nativeRegisters += 1;
      await registrationListener({ value: 'production-apns-token' });
    },
  };
  const hostClient = {
    readOysterunPushRegistrationStatus: async () => {
      calls.statusReads += 1;
      return pushStatus;
    },
    registerOysterunPushToken: async (body) => {
      calls.cloudRegisters.push(body);
      const tokenPrefix = createHash('sha256')
        .update(body.apns_token.trim().toLowerCase())
        .digest('hex')
        .slice(0, 8);
      pushStatus = {
        status: 'registered',
        reason: null,
        token_hash_prefix: tokenPrefix,
        topic: 'com.example.oysteruncore',
        environment: 'production',
      };
      return { status: 'registered', token_hash_prefix: tokenPrefix };
    },
    resolveOysterunIOSPushRegistrationIdentity: async () => ({
      topic: 'com.example.oysteruncore',
      environment: 'production',
    }),
    recordOysterunRouteCNavigationDiagnostic: () => undefined,
    sendOysterunPushTestNotification: async () => testResponse,
  };
  const window = {
    localStorage,
    sessionStorage,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    location: { replace: () => undefined },
  };
  const module = { exports: {} };
  vm.runInNewContext(runtimeSource, {
    module,
    exports: module.exports,
    console,
    window,
    TextEncoder,
    URL,
    require(id) {
      if (id === '@capacitor/app') {
        return {
          App: {
            addListener: async (name, listener) => calls.appListeners.push({ name, listener }),
          },
        };
      }
      if (id === '@capacitor/core') {
        return { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' } };
      }
      if (id === '@capacitor/push-notifications') return { PushNotifications };
      if (id === './OysterunHostClient') return hostClient;
      if (id === './device/OysterunDevice') return { isOysterunIOSApp: () => true };
      if (id === '../../../notifications/notification-open-target.mjs') {
        return { getSessionChatUrlSessionId: () => '' };
      }
      if (id === '../../../connectivity/sha256.mjs') return { sha256Hex };
      if (id === './OysterunInAppNavigation') return { reopenOysterunSessionChat: () => {}, openOysterunAppPath: () => {} };
      throw new Error(`Unexpected notification runtime dependency: ${id}`);
    },
  });
  return {
    runtime: module.exports,
    calls,
    localStorage,
    sessionStorage,
    setTestResponse(value) {
      testResponse = value;
    },
    registrationError: (error) => registrationErrorListener?.({ error }),
  };
}

test('authenticated Host bootstrap is single-flight and records its process registration', async () => {
  // P903-I4: Passive boot (ensureOysterunIOSPushRegistered) binds lifecycle listeners WITHOUT
  // prompting for OS notification permission or auto-pairing.
  const passive = loadRuntime({ permissionState: 'prompt' });
  await Promise.all([
    passive.runtime.ensureOysterunIOSPushRegistered(),
    passive.runtime.ensureOysterunIOSPushRegistered(),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(passive.calls.permissionRequests, 0, 'passive boot must not prompt permission');
  assert.equal(passive.calls.nativeRegisters, 0, 'passive boot must not register before permission granted');
  assert.equal(
    passive.calls.appListeners.filter((entry) => entry.name === 'appStateChange').length,
    1,
    'one process-scoped foreground listener is bound'
  );

  // Explicit user-triggered registration requests permission once, registers once, and records process marker.
  const h = loadRuntime({ permissionState: 'prompt' });
  let snapshotChanges = 0;
  const unsubscribe = h.runtime.subscribeOysterunPushReconciliation(() => {
    snapshotChanges += 1;
  });
  await h.runtime.requestOysterunIOSRemotePushRegistrationFromUser();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.calls.permissionRequests, 1);
  assert.equal(h.calls.nativeRegisters, 1);
  assert.equal(h.calls.cloudRegisters.length, 1);
  assert.equal(h.calls.cloudRegisters[0].apns_token, 'production-apns-token');
  assert.equal(h.calls.cloudRegisters[0].permission_state, 'authorized');
  assert.equal(h.runtime.isOysterunIOSRemoteAPNsRegistered(), true);
  assert.equal(h.runtime.getOysterunPushReconciliationSnapshot().state, 'registered');
  assert.ok(snapshotChanges >= 2, 'Host Preferences subscribers see checking and registered');
  assert.ok(
    h.sessionStorage.values.has('oysterun-ios-apns-process-registration-v1'),
    'successful native registration records the process identity tuple'
  );

  unsubscribe();
});

test('foreground activation reconciles while background activation does not', async () => {
  const h = loadRuntime({ permissionState: 'granted' });
  await h.runtime.bindOysterunIOSPushLifecycleReconciliation();
  const foreground = h.calls.appListeners.find(
    (entry) => entry.name === 'appStateChange'
  );
  assert.ok(foreground);
  foreground.listener({ isActive: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.calls.statusReads, 0);
  foreground.listener({ isActive: true });
  for (let attempt = 0; attempt < 20 && h.calls.statusReads === 0; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(h.calls.statusReads >= 1, 'foreground activation reads Cloud push status');
});

test('matching Cloud and process identity skip duplicate native registration', async () => {
  const cachedToken = 'cached-production-apns-token';
  const tokenHashPrefix = createHash('sha256')
    .update(cachedToken)
    .digest('hex')
    .slice(0, 8);
  const h = loadRuntime({
    permissionState: 'granted',
    cachedToken,
    initialPushStatus: {
      status: 'registered',
      reason: null,
      token_hash_prefix: tokenHashPrefix,
      topic: 'com.example.oysteruncore',
      environment: 'production',
    },
  });
  await h.runtime.reconcileOysterunIOSPushRegistration();
  assert.equal(h.calls.statusReads, 1);
  assert.equal(h.calls.nativeRegisters, 0);
  assert.equal(h.calls.cloudRegisters.length, 0);
  assert.equal(h.runtime.getOysterunPushReconciliationSnapshot().state, 'registered');
});

test('a new process without its registration marker performs native registration again', async () => {
  const cachedToken = 'cached-new-process-token';
  const tokenHashPrefix = createHash('sha256')
    .update(cachedToken)
    .digest('hex')
    .slice(0, 8);
  const h = loadRuntime({
    permissionState: 'granted',
    cachedToken,
    seedProcessMarker: false,
    initialPushStatus: {
      status: 'registered',
      reason: null,
      token_hash_prefix: tokenHashPrefix,
      topic: 'com.example.oysteruncore',
      environment: 'production',
    },
  });
  await h.runtime.reconcileOysterunIOSPushRegistration();
  assert.equal(h.calls.nativeRegisters, 1);
  assert.equal(h.calls.cloudRegisters.length, 1);
});

for (const mismatch of [
  { field: 'topic', topic: 'com.other.app', environment: 'production' },
  { field: 'environment', topic: 'com.example.oysteruncore', environment: 'sandbox' },
]) {
  test(`a Cloud ${mismatch.field} mismatch performs native registration again`, async () => {
    const cachedToken = `cached-${mismatch.field}-mismatch-token`;
    const tokenHashPrefix = createHash('sha256')
      .update(cachedToken)
      .digest('hex')
      .slice(0, 8);
    const h = loadRuntime({
      permissionState: 'granted',
      cachedToken,
      initialPushStatus: {
        status: 'registered',
        reason: null,
        token_hash_prefix: tokenHashPrefix,
        topic: mismatch.topic,
        environment: mismatch.environment,
      },
    });
    await h.runtime.reconcileOysterunIOSPushRegistration();
    assert.equal(h.calls.nativeRegisters, 1);
    assert.equal(h.calls.cloudRegisters.length, 1);
  });
}

test('user registration and test push preserve honest no-token and success behavior', async () => {
  const h = loadRuntime({ permissionState: 'granted' });
  assert.equal(await h.runtime.requestOysterunIOSRemotePushRegistrationFromUser(), true);
  h.setTestResponse({
    status: 'sent',
    results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 0 }],
  });
  await assert.rejects(
    h.runtime.sendOysterunIOSPushTestNotification(),
    /No eligible push token was selected for this iPhone\..*push registration hasn't completed.*Re-check/
  );
  // Missing / null / fractional / negative selected_token_count must NEVER be coerced or accepted (B8).
  for (const abnormalCount of [null, undefined, 0.5, -1, Number.NaN, '1', true]) {
    h.setTestResponse({
      status: 'sent',
      results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: abnormalCount }],
    });
    await assert.rejects(
      h.runtime.sendOysterunIOSPushTestNotification(),
      /Could not confirm whether a push token was selected for this iPhone\./
    );
  }
  // When OS permission is denied, guide user to iOS Settings.
  const denied = loadRuntime({ permissionState: 'denied' });
  denied.setTestResponse({
    status: 'sent',
    results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 0 }],
  });
  await assert.rejects(
    denied.runtime.sendOysterunIOSPushTestNotification(),
    /No eligible push token was selected for this iPhone\. Allow notifications for Oysterun in iOS Settings, then tap Re-check\./
  );
  h.setTestResponse({
    status: 'sent',
    results: [{ ok: true, delivery: 'cloud', status_code: 200, selected_token_count: 1 }],
  });
  let refreshed = 0;
  const unsubscribe = h.runtime.subscribeOysterunPushReconciliation(() => {
    refreshed += 1;
  });
  await h.runtime.sendOysterunIOSPushTestNotification();
  assert.equal(h.runtime.isOysterunIOSRemoteAPNsRegistered(), true);
  assert.equal(h.runtime.getOysterunPushReconciliationSnapshot().state, 'registered');
  assert.equal(refreshed, 1, 'successful Cloud test refreshes mounted status');
  unsubscribe();
});

test('Host Preferences wires native test delivery before the browser-only enabled guard', () => {
  const nativeBranch = hostPreferencesSource.indexOf('if (notification.nativeIOS)');
  const send = hostPreferencesSource.indexOf(
    'await sendOysterunNativePushTestNotification()',
    nativeBranch
  );
  const browserGuard = hostPreferencesSource.indexOf("if (notification.state !== 'enabled')", send);
  assert.ok(nativeBranch > 0 && send > nativeBranch && browserGuard > send);
  assert.match(hostPreferencesSource, /subscribeOysterunPushReconciliation/);
  assert.match(
    hostClientSource,
    /hostJson<OysterunPushTestResponse>\('\/devices\/push\/test',\s*\{\s*method: 'POST'/s
  );
});

function loadStatusSurface({
  configured = true,
  cloudDelivery = configured,
  registrationResult = true,
  registrationError = null,
  cloudStatus = undefined,
} = {}) {
  let registered = false;
  let registrationRequests = 0;
  const reconciliationListeners = new Set();
  const notices = [];
  const module = { exports: {} };
  vm.runInNewContext(statusSource, {
    module,
    exports: module.exports,
    console,
    window: {},
    require(id) {
      if (id === 'react') return React;
      if (id === '../../../../connectivity/managed-host-browser.mjs') {
        return {
          getManagedHostConnectionStatus: () => ({}),
          subscribeManagedHostConnectionStatus: () => () => undefined,
        };
      }
      if (id === '../../../../connectivity/host-connection-feedback.mjs') {
        return {
          connectionFeedbackPresentation: () => ({
            visible: false,
            state: 'connected',
            label: '',
            qualifier: '',
          }),
          createHostConnectionFeedbackController: () => ({
            handleStatus: () => undefined,
            close: () => undefined,
          }),
          hostPageConnectionStatus: (value) => value,
          normalizeHostConnectionStatus: (value) => value,
        };
      }
      if (id === '../OysterunHostClient') {
        return {
          requestOysterunSessionSurface: async () => ({
            config: { enabled: configured, cloud_delivery: cloudDelivery },
          }),
        };
      }
      if (id === '../OysterunNotificationRuntime') {
        return {
          getOysterunNativePushAdapter: () => ({
            platform: 'ios',
            deviceLabel: 'iPhone',
            settingsLabel: 'iOS Settings',
            isRegistered: () => registered,
            requestUserRegistration: async () => {
              registrationRequests += 1;
              if (registrationError) throw registrationError;
              registered = registrationResult;
              reconciliationListeners.forEach((listener) => listener());
              return registrationResult;
            },
          }),
          getOysterunPushReconciliationSnapshot: () => ({
            state: registered ? 'registered' : 'idle',
            cloudStatus,
          }),
          isOysterunCapacitorIOSRuntime: () => true,
          isOysterunIOSRemoteAPNsRegistered: () => registered,
          isOysterunNativePushRegistered: () => registered,
          isOysterunNativePushRuntime: () => true,
          isOysterunNativePushEligibleForCurrentHost: () => true,
          requestOysterunNativePushRegistrationFromUser: async () => {
            registrationRequests += 1;
            if (registrationError) throw registrationError;
            registered = registrationResult;
            reconciliationListeners.forEach((listener) => listener());
            return registrationResult;
          },
          requestOysterunIOSRemotePushRegistrationFromUser: async () => {
            registrationRequests += 1;
            if (registrationError) throw registrationError;
            registered = registrationResult;
            reconciliationListeners.forEach((listener) => listener());
            return registrationResult;
          },
          subscribeOysterunPushReconciliation: (listener) => {
            reconciliationListeners.add(listener);
            return () => reconciliationListeners.delete(listener);
          },
        };
      }
      if (id === '../OysterunShellNotice') {
        return { showOysterunShellNotice: (...args) => notices.push(args) };
      }
      if (id === '../oysterunUserError') {
        return { oysterunTranslateUserError: translateHostErrorToUserMessage };
      }
      if (id === './SessionSurfaceStatus.css') return {};
      throw new Error(`Unexpected status surface dependency: ${id}`);
    },
  });
  return {
    Surface: module.exports.SessionSurfaceStatus,
    registrationRequests: () => registrationRequests,
    notices,
  };
}

test('iPhone Host Preferences restores beta.32 Enable action, copy, conditions, and refresh', async () => {
  const enabled = loadStatusSurface({ cloudDelivery: false });
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(enabled.Surface, { appearance: 'original' }));
    await new Promise((resolve) => setImmediate(resolve));
  });
  const prompt = tree.root.findByProps({
    className: 'session-notification-row notification-permission-prompt',
  });
  const textOf = (node) =>
    typeof node === 'string' ? node : (node.children || []).map(textOf).join('');
  assert.match(textOf(prompt), /Enable Oysterun iPhone notifications/);
  assert.match(
    JSON.stringify(tree.toJSON()),
    /Oysterun can notify this iPhone when assistant replies complete, even when the app is backgrounded\./
  );
  const enable = prompt
    .findAllByType('button')
    .find((button) => button.children.join('') === 'Enable');
  assert.ok(enable);
  await act(async () => {
    await enable.props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(enabled.registrationRequests(), 1);
  assert.equal(
    tree.root.findAllByProps({
      className: 'session-notification-row notification-permission-prompt',
    }).length,
    0,
    'background reconciliation refresh removes the stale prompt'
  );
  assert.equal(enabled.notices.length, 1);
  assert.equal(enabled.notices[0][0], 'Notifications enabled');
  act(() => tree.unmount());

  const unresolved = loadStatusSurface({ registrationResult: false });
  await act(async () => {
    tree = TestRenderer.create(
      React.createElement(unresolved.Surface, { appearance: 'original' })
    );
    await new Promise((resolve) => setImmediate(resolve));
  });
  await act(async () => {
    const unresolvedEnable = tree.root
      .findByProps({
        className: 'session-notification-row notification-permission-prompt',
      })
      .findAllByType('button')
      .find((button) => button.children.join('') === 'Enable');
    await unresolvedEnable.props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(
    tree.root.findAllByProps({
      className: 'session-notification-row notification-permission-prompt',
    }).length,
    0,
    'beta.32 hides the prompt after a resolved iPhone request'
  );
  assert.equal(unresolved.notices[0][0], "Couldn't enable notifications right now. Try again.");
  assert.equal(unresolved.notices[0][1].error, true);
  assert.equal('durationMs' in unresolved.notices[0][1], false);
  act(() => tree.unmount());

  const denied = loadStatusSurface({ registrationResult: false, cloudStatus: 'permission_denied' });
  await act(async () => {
    tree = TestRenderer.create(
      React.createElement(denied.Surface, { appearance: 'original' })
    );
    await new Promise((resolve) => setImmediate(resolve));
  });
  await act(async () => {
    const deniedEnable = tree.root
      .findByProps({
        className: 'session-notification-row notification-permission-prompt',
      })
      .findAllByType('button')
      .find((button) => button.children.join('') === 'Enable');
    await deniedEnable.props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(
    denied.notices[0][0],
    'Notifications are not enabled. Allow notifications in iOS Settings to receive alerts.'
  );
  assert.equal(denied.notices[0][1].error, true);
  assert.equal('durationMs' in denied.notices[0][1], false);
  act(() => tree.unmount());

  const failed = loadStatusSurface({ registrationError: new Error('APNs unavailable') });
  await act(async () => {
    tree = TestRenderer.create(React.createElement(failed.Surface, { appearance: 'original' }));
    await new Promise((resolve) => setImmediate(resolve));
  });
  await act(async () => {
    const failedEnable = tree.root
      .findByProps({
        className: 'session-notification-row notification-permission-prompt',
      })
      .findAllByType('button')
      .find((button) => button.children.join('') === 'Enable');
    await failedEnable.props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(
    tree.root.findAllByProps({
      className: 'session-notification-row notification-permission-prompt',
    }).length,
    0,
    'beta.32 hides the prompt after a failed iPhone request'
  );
  assert.equal(failed.notices[0][0], "Couldn't enable notifications right now. Try again.");
  assert.equal(failed.notices[0][1].error, true);
  assert.equal('durationMs' in failed.notices[0][1], false);
  act(() => tree.unmount());

  const unavailable = loadStatusSurface({ configured: false });
  await act(async () => {
    tree = TestRenderer.create(
      React.createElement(unavailable.Surface, { appearance: 'original' })
    );
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(
    tree.root.findAllByProps({
      className: 'session-notification-row notification-permission-prompt',
    }).length,
    0,
    'beta.32 does not offer Enable before Cloud push is configured'
  );
  act(() => tree.unmount());
});
