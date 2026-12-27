#!/usr/bin/env node
import '../../../../host-service/production-isolation-test-guard.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const webChatRoot = path.resolve(here, '..');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const esbuild = webChatRequire('esbuild');
const React = webChatRequire('react');
const TestRenderer = webChatRequire('react-test-renderer');
const ReactRouterDom = webChatRequire('react-router-dom');
const { act } = TestRenderer;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const bundle = await esbuild.build({
  stdin: {
    contents: `
      export { HostPreferencesSurface } from './src/oysterun/surfaces/settings/HostPreferencesSurface.tsx';
    `,
    resolveDir: webChatRoot,
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-router-dom', '@capacitor/app', '@capacitor/core', 'folds', 'focus-trap-react'],
  plugins: [
    {
      name: 'p879-mac-login-ui-stubs',
      setup(build) {
        build.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'empty-css' }));
        build.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '' }));
        build.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path: 'host-client', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunShellNotice$/ }, () => ({ path: 'shell-notice', namespace: 'p879-stub' }));
        build.onResolve({ filter: /SharedHostFrame$/ }, () => ({ path: 'shared-frame', namespace: 'p879-stub' }));
        build.onResolve({ filter: /HostAccountSection$/ }, () => ({ path: 'host-account', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunSkillsSection$/ }, () => ({ path: 'skills', namespace: 'p879-stub' }));
        build.onResolve({ filter: /ManagedCustomAddress$/ }, () => ({ path: 'custom-addr', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunHostAuthBoundary$/ }, () => ({ path: 'auth-boundary', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunHostRestartHandoff$/ }, () => ({ path: 'restart-handoff', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunUpdateReminder$/ }, () => ({ path: 'update-reminder', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunLifecycleOverlay$/ }, () => ({ path: 'lifecycle-overlay', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunLifecycleResult$/ }, () => ({ path: 'lifecycle-result', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunLifecycleResultNotice$/ }, () => ({ path: 'lifecycle-result-notice', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunNotificationRuntime$/ }, () => ({ path: 'notif-runtime', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunSaveFile$/ }, () => ({ path: 'save-file', namespace: 'p879-stub' }));
        build.onResolve({ filter: /OysterunDevice$/ }, () => ({ path: 'device', namespace: 'p879-stub' }));
        build.onResolve({ filter: /oysterunTrafficLimit$/ }, () => ({ path: 'traffic-limit', namespace: 'p879-stub' }));
        build.onResolve({ filter: /TrafficLimitIncreaseLine$/ }, () => ({ path: 'traffic-line', namespace: 'p879-stub' }));
        build.onResolve({ filter: /managed-host-browser\.mjs$/ }, () => ({ path: 'managed-host', namespace: 'p879-stub' }));

        build.onLoad({ filter: /.*/, namespace: 'p879-stub' }, (args) => {
          switch (args.path) {
            case 'host-client':
              return {
                loader: 'js',
                contents: `
                  const rt = () => globalThis.__p879UiRt;
                  exports.requestOysterunSessionSurface = (p, init) => rt().request(p, init);
                  exports.requestOysterunSessionSurfaceDownload = () => Promise.resolve({ blob: { size: 0 } });
                  exports.oysterunHostPageErrorText = (e, opts) => (e instanceof Error ? e.message : (opts && opts.fallback) || String(e || 'error'));
                  exports.subscribeOysterunHostSettingsChange = () => () => {};
                  exports.subscribeOysterunAppForeground = () => () => {};
                  exports.getOysterunHostSignInEpoch = () => 1;
                `,
              };
            case 'shell-notice':
              return {
                loader: 'js',
                contents: `exports.showOysterunShellNotice = (msg, opts) => globalThis.__p879UiRt.notices.push({ msg, opts: opts || {} });`,
              };
            case 'shared-frame':
              return {
                loader: 'js',
                contents: `const React = require('react'); exports.SharedHostFrame = ({ children }) => React.createElement('div', null, children);`,
              };
            case 'host-account':
              return {
                loader: 'js',
                contents: `exports.HOST_PREFERENCES_ACCOUNT_SECTION_ID = 'host-preferences-account-section'; exports.HostAccountSection = () => null;`,
              };
            case 'skills':
              return {
                loader: 'js',
                contents: `exports.HOST_PREFERENCES_SKILLS_SECTION_ID = 'host-oysterun-skills-section'; exports.OysterunSkillsSection = () => null; exports.useOysterunSkills = () => ({});`,
              };
            case 'custom-addr':
              return { loader: 'js', contents: `exports.ManagedCustomAddressField = () => null;` };
            case 'auth-boundary':
              return {
                loader: 'js',
                contents: `
                  exports.expireOysterunHostSession = () => {};
                  exports.classifyOysterunHostRequestAuthRejection = async () => null;
                  exports.isOysterunHostRequestSignInRejected = async () => false;
                  exports.useOysterunHostAuthReconnectState = () => 'connected';
                `,
              };
            case 'restart-handoff':
              return {
                loader: 'js',
                contents: `
                  const stableController = { cancelUpdateConfirmation() {}, restartHost() {} };
                  exports.describeHostRestartHandoff = () => ({ updateRunning: false, restartLoading: false });
                  exports.hasOysterunLifecycleFailure = () => false;
                  exports.getOysterunUpdatePhase = () => '';
                  exports.isOysterunBetaInstallAvailable = () => false;
                  exports.isOysterunUpdateOperationBlocking = () => false;
                  exports.isOysterunUpdateOperationRunning = () => false;
                  exports.useHostRestartHandoff = () => [
                    {
                      running: false,
                      confirmationVisible: false,
                      updateRevision: 0,
                      betaUpdateRevision: 0,
                      updateStatus: globalThis.__p879UiRt?.updatePayload || null,
                    },
                    stableController,
                  ];
                `,
              };
            case 'update-reminder':
              return { loader: 'js', contents: `exports.subscribeOysterunAutomaticUpdateResult = () => () => {};` };
            case 'lifecycle-overlay':
              return { loader: 'js', contents: `exports.describeOysterunLifecycleOverlay = () => null; exports.OysterunLifecycleOverlay = () => null;` };
            case 'lifecycle-result':
              return { loader: 'js', contents: `exports.markOysterunLifecycleResultSeen = () => {}; exports.OYSTERUN_RECOVERY_PROMPT_COPIED = ''; exports.readOysterunLifecycleResult = () => null;` };
            case 'lifecycle-result-notice':
              return { loader: 'js', contents: `exports.showOysterunLifecycleResultNotice = () => {};` };
            case 'notif-runtime':
              return {
                loader: 'js',
                contents: `
                  let seq = 0;
                  exports.beginOysterunHostPreferencesSync = () => ({ seq: ++seq });
                  exports.commitOysterunHostPreferencesSync = () => true;
                  exports.invalidateOysterunHostPreferencesSync = () => {};
                  exports.applyOysterunHostNotificationSoundPreferences = () => ({ webSoundEnabled: true, appSoundEnabled: true, loaded: true });
                  exports.getOysterunNotificationSoundPreferences = () => ({ webSoundEnabled: true, appSoundEnabled: true, loaded: true });
                  exports.subscribeOysterunNotificationSoundPreferences = () => () => {};
                  exports.getOysterunPushReconciliationSnapshot = () => ({});
                  exports.getOysterunNativePushAdapter = () => null;
                  exports.isOysterunCapacitorIOSRuntime = () => false;
                  exports.isOysterunNativePushRuntime = () => false;
                  exports.isOysterunNativePushRegistered = () => false;
                  exports.reconcileOysterunNativePushRegistration = async () => {};
                  exports.sendOysterunNativePushTestNotification = async () => {};
                  exports.isOysterunIOSRemoteAPNsRegistered = () => false;
                  exports.reconcileOysterunIOSPushRegistration = async () => {};
                  exports.sendOysterunIOSPushTestNotification = async () => {};
                  exports.subscribeOysterunPushReconciliation = () => () => {};
                `,
              };
            case 'save-file':
              return { loader: 'js', contents: `exports.saveOysterunFile = async () => ({});` };
            case 'device':
              return { loader: 'js', contents: `exports.isOysterunAndroidApp = () => false;` };
            case 'traffic-limit':
              return { loader: 'js', contents: `exports.getOysterunTrafficLimitHostUrl = () => ''; exports.isOysterunTrafficLimitError = () => false; exports.OYSTERUN_TRAFFIC_LIMIT_TEXT = ''; exports.OYSTERUN_TRAFFIC_LIMIT_TITLE = '';` };
            case 'traffic-line':
              return { loader: 'js', contents: `exports.TrafficLimitIncreaseLine = () => null;` };
            case 'managed-host':
              return { loader: 'js', contents: `exports.getManagedHostConnectionStatus = () => ({ managed_transport_enabled: false }); exports.subscribeManagedHostConnectionStatus = () => () => {};` };
            default:
              return { loader: 'js', contents: '' };
          }
        });
      },
    },
  ],
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  (id) => {
    if (id === 'react') return React;
    if (id === 'react-dom') return { createPortal: (n) => n };
    if (id === 'react-router-dom') return ReactRouterDom;
    if (id === '@capacitor/app') return { App: { getInfo: async () => ({ version: '' }), addListener: async () => ({ remove() {} }) } };
    if (id === '@capacitor/core') return { Capacitor: { isNativePlatform: () => false, isPluginAvailable: () => false } };
    if (id === 'folds') {
      const p = new Proxy({}, { get: (_t, k) => String(k) });
      return { config: p, color: p, Icons: p };
    }
    if (id === 'focus-trap-react') return ({ children }) => children;
    return webChatRequire(id);
  },
  mod,
  mod.exports
);

const { HostPreferencesSurface } = mod.exports;

function createStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
}

function installGlobals() {
  const s = createStorage();
  const win = {
    location: { origin: 'http://127.0.0.1:8802', pathname: '/app/settings', search: '', hash: '' },
    isSecureContext: true,
    sessionStorage: s,
    localStorage: createStorage(),
    setTimeout: (...args) => { const t = setTimeout(...args); t?.unref?.(); return t; },
    clearTimeout,
    setInterval: (...args) => { const t = setInterval(...args); t?.unref?.(); return t; },
    clearInterval,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const defaultsJson = JSON.stringify({
    claude: { model: 'opus', reasoning_effort: 'high', permission_mode: 'acceptEdits' },
    codex: { model: 'gpt-5.4', reasoning_effort: 'high', approval_policy: 'never' },
    xai: { model: 'grok-4', reasoning_effort: '', approval_policy: 'always-approve' },
    agy: { model: 'gemini', reasoning_effort: '' },
    opencode: { model: 'opencode', reasoning_effort: '' },
  });
  Object.assign(globalThis, {
    window: win,
    document: {
      visibilityState: 'visible',
      activeElement: null,
      getElementById: (id) => (id === 'host-default-session-defaults-json' ? { textContent: defaultsJson } : null),
      addEventListener() {},
      removeEventListener() {},
    },
    sessionStorage: s,
    localStorage: win.localStorage,
    HTMLElement: class HTMLElement {},
    Element: class Element {},
  });
}

const settle = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};

test('Q9-1/Q9-4/§07.1: Mac login row placement, approved copy, clickable Info, immediate save preserving drafts, error/unknown reconciliation, and non-Mac hidden', async () => {
  installGlobals();

  let macLoginState = {
    host_key: 'hk-1',
    enabled: true,
    source: 'fresh',
    revision: 1,
    etag: '"maclogin:hk-1:g1:1"',
    registration: 'registered',
    approval: 'approved',
    effective: 'active',
    reason: null,
  };
  let macPutCalls = [];
  let generalPutCalls = [];
  let nextPutFailure = null;
  let updatePayload = {
    current_version: '1.6.0-beta.63',
    update_available: false,
    update_conflict: {
      code: 'app_replace_permission_denied',
      message: "Oysterun can’t replace the app in Applications. Use Finder with an administrator’s help.",
      requires_app_replacement: true,
      guide_url: 'https://oysterun.com/guides/update-and-restart/en/index.html#macos-finder-replace',
    },
    error: "Oysterun can’t replace the app in Applications. Use Finder with an administrator’s help.",
  };

  globalThis.__p879UiRt = {
    notices: [],
    updatePayload,
    request: async (reqPath, init) => {
      if (reqPath === '/dev/preferences') {
        if (init?.method === 'PUT') {
          generalPutCalls.push(JSON.parse(init.body));
          return { preferences: { display_name: 'Saved' } };
        }
        return {
          platform: 'darwin',
          login_start_supported: true,
          display_name: 'Studio Mac',
          default_browse_path: '/Users/example/Projects',
          config_path: '/Users/example/.oysterun/config/host.json',
          local_url: 'http://localhost:8802',
          host_restart_supported: true,
          account: { bound: false },
          managed_tunnel_enabled: false,
          remote_runtime_enabled: false,
          notification_sound_web_enabled: true,
          notification_sound_app_enabled: true,
          debug_options: { entries: [] },
          update: updatePayload,
        };
      }
      if (reqPath === '/dev/preferences/mac-login') {
        if (init?.method === 'PUT') {
          const parsed = JSON.parse(init.body);
          macPutCalls.push({ body: parsed, headers: init.headers || {} });
          if (nextPutFailure) {
            const err = nextPutFailure;
            nextPutFailure = null;
            throw err;
          }
          macLoginState = {
            ...macLoginState,
            enabled: parsed.enabled,
            revision: macLoginState.revision + 1,
            etag: `"maclogin:hk-1:g1:${macLoginState.revision + 1}"`,
            effective: parsed.enabled ? 'active' : 'inactive',
          };
          return { ...macLoginState };
        }
        return { ...macLoginState };
      }
      if (reqPath === '/admin/update-status') return updatePayload;
      if (reqPath === '/providers') return { providers: [] };
      if (reqPath === '/sessions/provider-updates') return { report: null };
      if (reqPath === '/dev/debug-options') return { entries: [] };
      return {};
    },
  };

  const router = ReactRouterDom.createMemoryRouter(
    [{ path: '/app/settings', element: React.createElement(HostPreferencesSurface) }],
    { initialEntries: ['/app/settings'] }
  );
  let tree;
  try {
    await act(async () => {
      tree = TestRenderer.create(React.createElement(ReactRouterDom.RouterProvider, { router }));
      await settle(12);
    });

    // 1. Exact label & placement inside Connection & QR: AFTER Remote Access and BEFORE Restart Host!
    const connSection = tree.root.findByProps({ id: 'host-preferences-connection-section' });
    const idsInOrder = connSection
      .findAll((n) => typeof n.props?.id === 'string')
      .map((n) => n.props.id);
    const remoteIdx = idsInOrder.indexOf('host-remote-access-toggle');
    const macLoginIdx = idsInOrder.indexOf('host-mac-login-toggle');
    const restartIdx = idsInOrder.indexOf('host-restart-btn');
    assert.ok(remoteIdx >= 0 && macLoginIdx > remoteIdx && restartIdx > macLoginIdx,
      `Mac login must sit after Remote Access and before Restart Host: ${JSON.stringify(idsInOrder)}`);

    assert.equal(
      tree.root.findByProps({ id: 'host-mac-login-label' }).props.children,
      'Start Oysterun Host when I log in to this Mac'
    );
    // Zero always-visible helper text when active
    assert.equal(tree.root.findAll((n) => n.props?.id === 'host-mac-login-status-hint').length, 0);

    // 2. Clicking Info button shows approved tooltip text WITHOUT toggling or calling PUT!
    const infoBtn = tree.root.find(
      (n) => n.type === 'button' && String(n.props?.['aria-label'] || '').includes('Mac login')
    );
    await act(async () => {
      infoBtn.props.onClick({ stopPropagation() {}, preventDefault() {} });
      await settle();
    });
    assert.equal(macPutCalls.length, 0, 'Clicking Info must NEVER trigger PUT');
    const popovers = tree.root.findAll((n) => n.type === 'p' && String(n.props?.children || '').includes('Saves immediately. Starts in the background without opening a browser.'));
    assert.equal(popovers.length, 1, 'Info popover must show exact approved copy');

    // 3. Edit an unrelated draft (Host Display Name), then toggle Mac login OFF -> immediate PUT, draft preserved, general PUT NOT called!
    await act(async () => {
      tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: 'Unsaved Studio Name' } });
      await settle();
    });
    await act(async () => {
      tree.root.findByProps({ id: 'host-mac-login-toggle' }).props.onChange({ target: { checked: false } });
      await settle(10);
    });
    assert.equal(macPutCalls.length, 1);
    assert.deepEqual(macPutCalls[0].body, { enabled: false });
    assert.equal(macPutCalls[0].headers['If-Match'], '"maclogin:hk-1:g1:1"');
    assert.ok(macPutCalls[0].headers['Idempotency-Key']);
    assert.equal(generalPutCalls.length, 0, 'Mac login toggle must NEVER submit general Preferences');
    assert.equal(
      tree.root.findByProps({ id: 'host-display-name' }).props.value,
      'Unsaved Studio Name',
      'Mac login toggle must preserve other unsaved drafts (Q9-1)'
    );
    assert.equal(tree.root.findByProps({ id: 'host-mac-login-toggle' }).props.checked, false);

    // 4. Confirmed 403 error retains prior value & shows P449 error notice!
    nextPutFailure = Object.assign(new Error('Unauthorized'), { status: 403 });
    await act(async () => {
      tree.root.findByProps({ id: 'host-mac-login-toggle' }).props.onChange({ target: { checked: true } });
      await settle(10);
    });
    assert.equal(tree.root.findByProps({ id: 'host-mac-login-toggle' }).props.checked, false, 'Confirmed failure must retain prior value');
    assert.equal(globalThis.__p879UiRt.notices.at(-1)?.opts?.error, true);

    // 5. §07.1: Approved Applications admin error renders under Current Version even when update_available=false,
    //    AND shows the conditional Open update guide link ONLY when requires_app_replacement=true!
    const conflictErr = tree.root.findByProps({ id: 'host-update-approved-conflict-error' });
    assert.match(conflictErr.props.children, /replace the app in Applications/);
    const guideBtn = tree.root.findByProps({ id: 'host-update-open-guide-btn' });
    assert.match(guideBtn.props.href, /#macos-finder-replace/);
    assert.equal(
      globalThis.__p879UiRt.notices.some((n) => n.opts?.error && String(n.msg).includes('replace the app in Applications')),
      true,
      'Approved conflict must also trigger shared closable P449 error notice'
    );

    // 6. Finding 8 + fix-r3: Raw POSIX errors & OS paths (/private, /Volumes, /etc, EIO) are sanitized in BOTH inline hint and P449 notice!
    nextPutFailure = null;
    const origReq = globalThis.__p879UiRt.request;
    for (const rawWarning of [
      "EEXIST: file already exists, mkdir '/private/var/tmp/LaunchAgents'",
      "EIO: i/o error, open '/Volumes/ExternalDisk/oysterun/plist'",
      "Failed updating /etc/oysterun/launchd.conf",
    ]) {
      globalThis.__p879UiRt.request = async (reqPath, init) => {
        if (reqPath === '/dev/preferences/mac-login' && init?.method === 'PUT') {
          return {
            ...macLoginState,
            enabled: true,
            saved: true,
            effective: 'unknown',
            warning: rawWarning,
          };
        }
        return origReq(reqPath, init);
      };
      await act(async () => {
        tree.root.findByProps({ id: 'host-mac-login-toggle' }).props.onChange({ target: { checked: true } });
        await settle(10);
      });
      const sanitizedHint = String(tree.root.findByProps({ id: 'host-mac-login-status-hint' }).props.children);
      assert.doesNotMatch(sanitizedHint, /EEXIST|EIO|\/private\/var|\/Volumes|\/etc/, `Inline status leaked OS details: ${sanitizedHint}`);
      assert.doesNotMatch(String(globalThis.__p879UiRt.notices.at(-1)?.msg || ''), /EEXIST|EIO|\/private\/var|\/Volumes|\/etc/, 'P449 notice leaked OS details');
    }

    // 7. fix-r3: Open update guide MUST require explicit requires_app_replacement === true even when code === app_replace_permission_denied!
    for (const falseyCase of [
      { code: 'app_replace_permission_denied', message: "Oysterun can’t replace the app in Applications. Use Finder with an administrator’s help.", requires_app_replacement: false, guide_url: 'https://oysterun.com/guides/update-and-restart/en/index.html#macos-finder-replace' },
      { code: 'app_replace_permission_denied', message: "Oysterun can’t replace the app in Applications. Use Finder with an administrator’s help.", guide_url: 'https://oysterun.com/guides/update-and-restart/en/index.html#macos-finder-replace' },
    ]) {
      updatePayload = {
        current_version: '1.6.0-beta.63',
        update_available: false,
        update_conflict: falseyCase,
        error: falseyCase.message,
      };
      globalThis.__p879UiRt.updatePayload = updatePayload;
      await act(async () => {
        tree.root.findByProps({ id: 'host-preferences-reload-btn' }).props.onClick();
        await settle(12);
      });
      assert.match(tree.root.findByProps({ id: 'host-update-approved-conflict-error' }).props.children, /replace the app in Applications/);
      assert.equal(
        tree.root.findAll((n) => n.props?.id === 'host-update-open-guide-btn').length,
        0,
        `Open update guide MUST stay hidden when requires_app_replacement=${String(falseyCase.requires_app_replacement)}`
      );
    }

    // 8. Finding 8: startup_missing_cli conflict shows inline + P449 WITHOUT Open update guide; clearing conflict removes inline banner!
    updatePayload = {
      current_version: '1.6.0-beta.63',
      update_available: false,
      update_conflict: {
        code: 'startup_missing_cli',
        message: 'Update paused. This Host may not restart because its startup setting points to a missing CLI.',
        requires_app_replacement: false,
        guide_url: null,
      },
      error: 'Update paused. This Host may not restart because its startup setting points to a missing CLI.',
    };
    globalThis.__p879UiRt.updatePayload = updatePayload;
    await act(async () => {
      tree.root.findByProps({ id: 'host-preferences-reload-btn' }).props.onClick();
      await settle(12);
    });
    assert.match(tree.root.findByProps({ id: 'host-update-approved-conflict-error' }).props.children, /startup setting points to a missing CLI/);
    assert.equal(tree.root.findAll((n) => n.props?.id === 'host-update-open-guide-btn').length, 0, 'Open update guide must NOT show when app replacement is not required');

    updatePayload = { current_version: '1.6.0-beta.63', update_available: false, update_conflict: null, error: null };
    globalThis.__p879UiRt.updatePayload = updatePayload;
    await act(async () => {
      tree.root.findByProps({ id: 'host-preferences-reload-btn' }).props.onClick();
      await settle(12);
    });
    assert.equal(tree.root.findAll((n) => n.props?.id === 'host-update-approved-conflict-error').length, 0, 'Conflict must clear on revalidation');
  } finally {
    await act(async () => {
      tree?.unmount();
    });
  }
});
