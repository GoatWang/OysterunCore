import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const webChatRoot = path.join(repoRoot, 'dev/client/web-chat');
const webChatRequire = createRequire(path.join(webChatRoot, 'package.json'));
const esbuild = webChatRequire('esbuild');
const React = webChatRequire('react');
const TestRenderer = webChatRequire('react-test-renderer');
const { act } = TestRenderer;
const ReactRouterDom = webChatRequire('react-router-dom');

const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const settle = async (ticks = 6) => {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

// Bundle ProfileSurface, HostPreferencesSurface, OysterunNavigationBlocker, and
// ProfileModelSwitchFields with real React + react-router-dom and controllable test runtime.
const profileBundle = await esbuild.build({
  stdin: {
    contents: `
      export { ProfileSurface } from './src/oysterun/surfaces/profile/ProfileSurface';
      export { HostPreferencesSurface } from './src/oysterun/surfaces/settings/HostPreferencesSurface';
      export { VoiceInputUsageSurface } from './src/oysterun/surfaces/settings/VoiceInputUsageSurface';
      export { FolderPickerSurface } from './src/oysterun/surfaces/explorer/StandaloneBrowseSurfaces';
      export { clearHostPreferencesDraftHandoff } from './src/oysterun/surfaces/settings/hostPreferencesDraftHandoff';
      export {
        OysterunNavigationBlockerHost,
        OysterunDraftBlockerGuard,
        useOysterunTransitionBlocker,
        useConfirmOysterunDraftLeave,
      } from './src/oysterun/OysterunNavigationBlocker';
      export { ScreenSize, ScreenSizeProvider } from './src/app/hooks/useScreenSize';
    `,
    resolveDir: webChatRoot,
    loader: 'tsx',
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  external: ['react', 'react-dom', 'react-router-dom', 'folds', 'focus-trap-react', '@capacitor/app', '@capacitor/core', '@capacitor/browser', '@capacitor/push-notifications'],
  plugins: [
    {
      name: 'p875-contract-stubs',
      setup(build) {
        build.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'empty-css' }));
        build.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '' }));
        build.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path: 'oysterun-host-client', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunShellNotice$/ }, () => ({ path: 'oysterun-shell-notice', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunSessionSelect$/ }, () => ({ path: 'oysterun-session-select', namespace: 'p875-stub' }));
        build.onResolve({ filter: /SessionSurfaceStatus$/ }, () => ({ path: 'session-surface-status', namespace: 'p875-stub' }));
        build.onResolve({ filter: /SharedHostFrame$/ }, () => ({ path: 'shared-host-frame', namespace: 'p875-stub' }));
        build.onResolve({ filter: /HostAccountSection$/ }, () => ({ path: 'host-account-section', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunSkillsSection$/ }, () => ({ path: 'oysterun-skills-section', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunHostAuthBoundary$/ }, () => ({ path: 'oysterun-auth-boundary', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunHostRestartHandoff$/ }, () => ({ path: 'oysterun-restart-handoff', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunUpdateReminder$/ }, () => ({ path: 'oysterun-update-reminder', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunLifecycleOverlay$/ }, () => ({ path: 'oysterun-lifecycle-overlay', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunLifecycleResult$/ }, () => ({ path: 'oysterun-lifecycle-result', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunLifecycleResultNotice$/ }, () => ({ path: 'oysterun-lifecycle-result-notice', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunNotificationRuntime$/ }, () => ({ path: 'oysterun-notification-runtime', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunInfoButton$/ }, () => ({ path: 'oysterun-info-button', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunSaveFile$/ }, () => ({ path: 'oysterun-save-file', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunDevice$/ }, () => ({ path: 'oysterun-device', namespace: 'p875-stub' }));
        build.onResolve({ filter: /oysterunTrafficLimit$/ }, () => ({ path: 'oysterun-traffic-limit', namespace: 'p875-stub' }));
        build.onResolve({ filter: /TrafficLimitIncreaseLine$/ }, () => ({ path: 'traffic-limit-line', namespace: 'p875-stub' }));
        build.onResolve({ filter: /managed-host-browser\.mjs$/ }, () => ({ path: 'managed-host-browser', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunAppBootstrap$/ }, () => ({ path: 'oysterun-app-bootstrap', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunHostReadiness$/ }, () => ({ path: 'oysterun-host-readiness', namespace: 'p875-stub' }));
        build.onResolve({ filter: /OysterunSessionSwitcher$/ }, () => ({ path: 'oysterun-session-switcher', namespace: 'p875-stub' }));
        build.onResolve({ filter: /ExplorerHostAdapter$/ }, () => ({ path: 'explorer-host-adapter', namespace: 'p875-stub' }));
        build.onResolve({ filter: /FolderSessionsEntry$/ }, () => ({ path: 'folder-sessions-entry', namespace: 'p875-stub' }));
        build.onResolve({ filter: /^\.\.\/\.\.\/explorer$/ }, () => ({ path: 'oysterun-explorer-view', namespace: 'p875-stub' }));

        build.onLoad({ filter: /.*/, namespace: 'p875-stub' }, (args) => {
          switch (args.path) {
            case 'oysterun-host-client':
              return {
                loader: 'js',
                contents: `
                  const rt = () => globalThis.__p875ContractRuntime;
                  exports.getOysterunHostSessionChatPath = () => rt().chatPath || '/app/sessions/s1/chat';
                  exports.getOysterunHostSessionChatPathForSession = (id) => '/app/sessions/' + encodeURIComponent(id) + '/chat';
                  exports.getOysterunSessionDataSnapshot = () => ({ session_rows: rt().sessionRows || [] });
                  exports.subscribeOysterunSessionData = (fn) => {
                    rt().sessionDataListeners.add(fn);
                    return () => rt().sessionDataListeners.delete(fn);
                  };
                  exports.subscribeOysterunHostSettingsChange = (fn) => {
                    rt().settingsListeners.add(fn);
                    return () => rt().settingsListeners.delete(fn);
                  };
                  exports.subscribeOysterunAppForeground = (fn) => {
                    rt().foregroundListeners.add(fn);
                    return () => rt().foregroundListeners.delete(fn);
                  };
                  exports.oysterunHostPageErrorText = (e, opts) => (e instanceof Error ? e.message : (opts && opts.fallback) || String(e || 'error'));
                  exports.requestOysterunSessionSurface = (p, init) => rt().request(p, init);
                  exports.requestOysterunSessionSurfaceDownload = () => Promise.resolve({ blob: { size: 0 } });
                  exports.getOysterunHostSessionModelSwitch = (sid) => rt().getModelSwitch(sid);
                  exports.requestOysterunHostSessionModelSwitch = (sid, body) => rt().requestModelSwitch(sid, body);
                  exports.getOysterunHostSignInEpoch = () => rt().authEpoch || 1;
                  exports.isOysterunHostSignedOut = () => Boolean(rt().signedOut);
                `,
              };
            case 'oysterun-shell-notice':
              return {
                loader: 'js',
                contents: `exports.showOysterunShellNotice = (msg, opts) => globalThis.__p875ContractRuntime.notices.push({ msg, opts: opts || {} });`,
              };
            case 'oysterun-session-select':
              return {
                loader: 'js',
                contents: `exports.useOysterunSessionSelect = () => globalThis.__p875ContractRuntime.selectSession || null;`,
              };
            case 'session-surface-status':
              return { loader: 'js', contents: `exports.SessionSurfaceStatus = () => null;` };
            case 'shared-host-frame':
              return {
                loader: 'js',
                contents: `
                  const React = require('react');
                  const { useNavigate } = require('react-router-dom');
                  exports.SharedHostFrame = ({ backPath, children }) => {
                    const navigate = useNavigate();
                    return React.createElement(
                      'div',
                      { 'data-shared-host-frame': 'true' },
                      backPath
                        ? React.createElement('button', {
                            id: 'p875-shared-frame-back',
                            type: 'button',
                            onClick: () => navigate(backPath),
                          }, 'Back')
                        : null,
                      children
                    );
                  };
                `,
              };
            case 'host-account-section':
              return {
                loader: 'js',
                contents: `
                  const React = require('react');
                  exports.HOST_PREFERENCES_ACCOUNT_SECTION_ID = 'host-preferences-account-section';
                  exports.HostAccountSection = ({ onAccountChanged }) => React.createElement('button', {
                    id: 'p875-test-trigger-account-change',
                    type: 'button',
                    onClick: () => onAccountChanged && onAccountChanged({ bound: false }),
                  }, 'Toggle Account');
                `,
              };
            case 'oysterun-skills-section':
              return {
                loader: 'js',
                contents: `
                  exports.HOST_PREFERENCES_SKILLS_SECTION_ID = 'host-oysterun-skills-section';
                  exports.OysterunSkillsSection = () => null;
                  exports.useOysterunSkills = () => ({});
                `,
              };
            case 'oysterun-auth-boundary':
              return {
                loader: 'js',
                contents: `
                  exports.expireOysterunHostSession = () => {};
                  exports.classifyOysterunHostRequestAuthRejection = async () => null;
                  exports.isOysterunHostRequestSignInRejected = async () => false;
                  exports.useOysterunHostAuthReconnectState = () => 'connected';
                `,
              };
            case 'oysterun-restart-handoff':
              return {
                loader: 'js',
                contents: `
                  const stableLifecycle = { running: false, confirmationVisible: false, updateRevision: 0, betaUpdateRevision: 0 };
                  const stableController = { cancelUpdateConfirmation() {}, restartHost() {} };
                  exports.describeHostRestartHandoff = () => ({ updateRunning: false, restartLoading: false });
                  exports.hasOysterunLifecycleFailure = () => false;
                  exports.getOysterunUpdatePhase = () => '';
                  exports.isOysterunBetaInstallAvailable = () => false;
                  exports.isOysterunUpdateOperationBlocking = () => false;
                  exports.isOysterunUpdateOperationRunning = () => false;
                  exports.useHostRestartHandoff = () => [stableLifecycle, stableController];
                `,
              };
            case 'oysterun-update-reminder':
              return { loader: 'js', contents: `exports.subscribeOysterunAutomaticUpdateResult = () => () => {};` };
            case 'oysterun-lifecycle-overlay':
              return { loader: 'js', contents: `exports.describeOysterunLifecycleOverlay = () => null; exports.OysterunLifecycleOverlay = () => null;` };
            case 'oysterun-lifecycle-result':
              return { loader: 'js', contents: `exports.markOysterunLifecycleResultSeen = () => {}; exports.OYSTERUN_RECOVERY_PROMPT_COPIED = ''; exports.readOysterunLifecycleResult = () => null;` };
            case 'oysterun-lifecycle-result-notice':
              return { loader: 'js', contents: `exports.showOysterunLifecycleResultNotice = () => {};` };
            case 'oysterun-notification-runtime':
              return {
                loader: 'js',
                contents: `
                  let seq = 0;
                  let sound = { webSoundEnabled: true, appSoundEnabled: true, loaded: false };
                  exports.beginOysterunHostPreferencesSync = (kind) => ({ seq: ++seq, kind, authEpoch: 1, startedAt: Date.now() });
                  exports.commitOysterunHostPreferencesSync = (_tok, prefs) => {
                    if (typeof prefs?.notification_sound_web_enabled === 'boolean') sound.webSoundEnabled = prefs.notification_sound_web_enabled;
                    if (typeof prefs?.notification_sound_app_enabled === 'boolean') sound.appSoundEnabled = prefs.notification_sound_app_enabled;
                    sound.loaded = true;
                    return true;
                  };
                  exports.invalidateOysterunHostPreferencesSync = () => {};
                  exports.applyOysterunHostNotificationSoundPreferences = (prefs) => {
                    if (typeof prefs?.notification_sound_web_enabled === 'boolean') sound.webSoundEnabled = prefs.notification_sound_web_enabled;
                    return sound;
                  };
                  exports.getOysterunNotificationSoundPreferences = () => ({ ...sound });
                  exports.subscribeOysterunNotificationSoundPreferences = () => () => {};
                  exports.getOysterunNativePushAdapter = () => null;
                  exports.getOysterunPushReconciliationSnapshot = () => ({});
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
            case 'oysterun-info-button':
              return { loader: 'js', contents: `exports.OysterunInfoButton = () => null;` };
            case 'oysterun-save-file':
              return { loader: 'js', contents: `exports.saveOysterunFile = async () => ({});` };
            case 'oysterun-device':
              return {
                loader: 'js',
                contents: `
                  exports.isOysterunAndroidApp = () => false;
                  exports.isOysterunNativeApp = () => false;
                  exports.OYSTERUN_DESKTOP_MIN_WIDTH = 1024;
                  exports.OYSTERUN_PHONE_MAX_WIDTH = 659;
                  exports.getOysterunLayoutTier = (w) => w >= 1024 ? 'desktop' : w > 659 ? 'tablet' : 'phone';
                `,
              };
            case 'oysterun-traffic-limit':
              return {
                loader: 'js',
                contents: `
                  exports.getOysterunTrafficLimitHostUrl = () => '';
                  exports.isOysterunTrafficLimitError = () => false;
                  exports.OYSTERUN_TRAFFIC_LIMIT_TEXT = '';
                  exports.OYSTERUN_TRAFFIC_LIMIT_TITLE = '';
                `,
              };
            case 'traffic-limit-line':
              return { loader: 'js', contents: `exports.TrafficLimitIncreaseLine = () => null;` };
            case 'managed-host-browser':
              return {
                loader: 'js',
                contents: `
                  exports.getManagedHostConnectionStatus = () => ({ managed_transport_enabled: false });
                  exports.subscribeManagedHostConnectionStatus = () => () => {};
                `,
              };
            case 'oysterun-app-bootstrap':
              return { loader: 'js', contents: `exports.getOysterunAppStartPageUrl = () => '/';` };
            case 'oysterun-host-readiness':
              return { loader: 'js', contents: `exports.waitForOysterunHostAt = async () => {};` };
            case 'oysterun-session-switcher':
              return { loader: 'js', contents: `exports.OysterunPageSidebarToggle = () => null;` };
            case 'explorer-host-adapter':
              return { loader: 'js', contents: `exports.createExplorerHostAdapter = () => ({});` };
            case 'folder-sessions-entry':
              return { loader: 'js', contents: `exports.folderHasRetainedHistory = async () => false;` };
            case 'oysterun-explorer-view':
              return {
                loader: 'js',
                contents: `
                  const React = require('react');
                  exports.buildFolderSessionsUrl = () => '/app/folder-sessions';
                  exports.ExplorerView = React.forwardRef(({ onSelectFolder, callbacks }, _ref) =>
                    React.createElement(
                      'div',
                      { id: 'p875-mock-explorer-view' },
                      React.createElement(
                        'button',
                        {
                          id: 'p875-test-use-folder-btn',
                          type: 'button',
                          onClick: () => onSelectFolder && onSelectFolder('/Users/test/Picked'),
                        },
                        'Use this folder'
                      ),
                      React.createElement(
                        'button',
                        {
                          id: 'p875-test-browse-subfolder-btn',
                          type: 'button',
                          onClick: () => callbacks && callbacks.navigate({ path: '/Users/test/Projects/sub', query: '', history: 'push' }),
                        },
                        'Open subfolder'
                      )
                    )
                  );
                `,
              };
            default:
              return { loader: 'js', contents: '' };
          }
        });
      },
    },
  ],
});

const mod = { exports: {} };
const fn = new Function('require', 'module', 'exports', profileBundle.outputFiles[0].text);
fn(
  (id) => {
    if (id === 'react') return React;
    if (id === 'react-dom') return { createPortal: (node) => node };
    if (id === 'react-router-dom') return ReactRouterDom;
    if (id === '@capacitor/app') {
      return {
        App: {
          getInfo: async () => ({ version: '' }),
          addListener: async () => ({ remove() {} }),
        },
      };
    }
    if (id === '@capacitor/core') return { Capacitor: { isNativePlatform: () => false, isPluginAvailable: () => false } };
    if (id === 'folds') {
      const tokenProxy = new Proxy({}, { get: (_t, k) => String(k) });
      const configProxy = new Proxy({}, { get: () => tokenProxy });
      return {
        config: configProxy,
        color: configProxy,
        Chip: () => null,
        Icon: () => null,
        Icons: tokenProxy,
        PopOut: () => null,
        Text: () => null,
      };
    }
    if (id === 'focus-trap-react') return ({ children }) => children;
    return webChatRequire(id);
  },
  mod,
  mod.exports
);

const {
  ProfileSurface,
  HostPreferencesSurface,
  VoiceInputUsageSurface,
  FolderPickerSurface,
  clearHostPreferencesDraftHandoff,
  OysterunNavigationBlockerHost,
  OysterunDraftBlockerGuard,
  useOysterunTransitionBlocker,
  useConfirmOysterunDraftLeave,
  ScreenSize,
  ScreenSizeProvider,
} = mod.exports;

function createStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    _map: map,
  };
}

function installGlobals({ pathname = '/app/sessions/s1/profile', storage = createStorage() } = {}) {
  const listeners = new Map();
  const defaultsJson = JSON.stringify({
    claude: { model: 'opus', reasoning_effort: 'high', permission_mode: 'acceptEdits' },
    codex: { model: 'gpt-5.4', reasoning_effort: 'high', approval_policy: 'never' },
    xai: { model: 'grok-4', reasoning_effort: '', approval_policy: 'always-approve' },
    agy: { model: 'gemini', reasoning_effort: '' },
    opencode: { model: 'opencode', reasoning_effort: '' },
  });
  const docObj = {
    visibilityState: 'visible',
    activeElement: null,
    getElementById: (id) => (id === 'host-default-session-defaults-json' ? { textContent: defaultsJson } : null),
    addEventListener() {},
    removeEventListener() {},
  };
  const winObj = {
    location: {
      origin: 'http://127.0.0.1:4402',
      host: '127.0.0.1:4402',
      hostname: '127.0.0.1',
      protocol: 'http:',
      port: '4402',
      pathname,
      search: '',
      hash: '',
    },
    isSecureContext: true,
    sessionStorage: storage,
    localStorage: createStorage(),
    setTimeout: (...args) => {
      const t = setTimeout(...args);
      t?.unref?.();
      return t;
    },
    clearTimeout,
    setInterval: (...args) => {
      const t = setInterval(...args);
      t?.unref?.();
      return t;
    },
    clearInterval,
    addEventListener: (t, h) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t).add(h);
    },
    removeEventListener: (t, h) => listeners.get(t)?.delete(h),
    dispatchEvent: (ev) => {
      for (const h of listeners.get(ev.type) || []) h(ev);
    },
  };
  Object.assign(globalThis, {
    window: winObj,
    document: docObj,
    sessionStorage: storage,
    localStorage: winObj.localStorage,
    HTMLElement: class HTMLElement {},
    Element: class Element {},
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => {} }, mediaDevices: { getUserMedia: async () => {} } },
  });
  return { winObj, storage, listeners };
}

const findDialog = (tree) => {
  const dialogs = tree.root.findAll((n) => n.props?.role === 'dialog');
  return dialogs[0] || null;
};

const clickDialogButton = async (tree, label) => {
  const dialog = findDialog(tree);
  assert.ok(dialog, `Expected Unsaved changes dialog before clicking "${label}"`);
  assert.equal(dialog.findByType('h2').props.children, 'Unsaved changes');
  const btn = dialog.findAllByType('button').find((n) => n.props.children === label);
  assert.ok(btn, `Dialog button "${label}" not found`);
  await act(async () => {
    btn.props.onClick();
    await settle();
  });
};

const findSectionButton = (tree, heading, label) => {
  const section = tree.root.find(
    (node) =>
      node.type === 'section' &&
      node.children.some(
        (child) => typeof child !== 'string' && child.type === 'h2' && child.children.join('') === heading
      )
  );
  return section.find((node) => node.type === 'button' && node.children.join('') === label);
};

test('Case 01–05: Profile full field coverage (Tags/pending text, Model/Effort/Config, Website disabled password, Telegram normalized revert, in-flight C after B, secondary failure)', async () => {
  const sessionId = 's1';
  const profilePath = `/app/sessions/${sessionId}/profile`;
  const chatPath = `/app/sessions/${sessionId}/chat`;
  installGlobals({ pathname: profilePath });

  let status = {
    session_id: sessionId,
    session_name: 'Alpha',
    agent_id: 'a1',
    provider: 'codex',
    cwd: '/work/proj',
    agent_folder: '/work/proj',
    tags: ['t1', 't2'],
    model_switch: { supported: true },
    notification_settings: { per_session_notification_enabled: true },
    website: { enabled: false, access: 'owner_only', password: '', browser_root_authorized: true },
    telegram: { enabled: false, send_tool_messages: false, bot_token: '', allowed_users: ['100', '200'], allowed_users_text: '100, 200' },
  };
  let modelSwitchView = {
    models: [
      { id: 'm1', label: 'Model 1', reasoning_effort_options: ['low', 'high'], default_reasoning_effort: 'high' },
      { id: 'm2', label: 'Model 2', reasoning_effort_options: ['low', 'high'], default_reasoning_effort: 'low' },
    ],
    model_switch: {
      supported: true,
      reasoning_effort_supported: true,
      state: 'idle',
      request_id: 'req-0',
      current: { model: 'm1', reasoning_effort: 'high' },
      requested: null,
      last_result: null,
    },
  };
  let heldRename = null;
  let failNextSkill = false;
  let failNextStatus = false;

  globalThis.__p875ContractRuntime = {
    chatPath,
    sessionRows: [],
    sessionDataListeners: new Set(),
    settingsListeners: new Set(),
    foregroundListeners: new Set(),
    notices: [],
    getModelSwitch: async () => structuredClone(modelSwitchView),
    requestModelSwitch: async (_sid, body) => {
      modelSwitchView = {
        ...modelSwitchView,
        model_switch: {
          ...modelSwitchView.model_switch,
          state: 'pending',
          request_id: 'req-1',
          requested: { model: body.model, reasoning_effort: body.reasoning_effort },
        },
      };
      return { changed: true, persist_config_result: body.persist_config ? { status: 'saved' } : null, current: modelSwitchView.model_switch.current };
    },
    request: async (reqPath, init) => {
      if (reqPath.startsWith('/session/status?')) {
        if (failNextStatus) {
          failNextStatus = false;
          throw new Error('secondary status read failed');
        }
        return structuredClone(status);
      }
      if (reqPath.startsWith('/agent/provider-skill-status?')) {
        if (failNextSkill) {
          failNextSkill = false;
          throw new Error('skill probe timeout');
        }
        return { installed: true, can_install: true };
      }
      if (reqPath === '/sessions/tags/recent') return { tags: ['recent-1'] };
      if (reqPath === '/dev/preferences/account') return { account: { bound: true } };
      if (reqPath === '/session/rename') {
        const body = JSON.parse(init.body);
        if (heldRename) {
          const d = heldRename;
          heldRename = null;
          const res = await d.promise;
          status = { ...status, session_name: res.session_name };
          return res;
        }
        status = { ...status, session_name: body.session_name };
        return { session_id: sessionId, session_name: body.session_name };
      }
      if (reqPath === '/session/profile-config') {
        const body = JSON.parse(init.body);
        if (Array.isArray(body.tags)) status = { ...status, tags: body.tags };
        if (typeof body.notifications_enabled === 'boolean') {
          status = { ...status, notification_settings: { per_session_notification_enabled: body.notifications_enabled } };
        }
        if (typeof body.web_enabled === 'boolean') {
          status = { ...status, website: { ...status.website, enabled: body.web_enabled, access: body.web_access } };
        }
        if (typeof body.telegram_enabled === 'boolean') {
          status = {
            ...status,
            telegram: {
              ...status.telegram,
              enabled: body.telegram_enabled,
              send_tool_messages: body.telegram_send_tool_messages,
              ...(body.telegram_bot_token !== undefined ? { bot_token: body.telegram_bot_token } : {}),
              ...(body.telegram_allowed_users !== undefined ? { allowed_users: body.telegram_allowed_users, allowed_users_text: body.telegram_allowed_users.join(', ') } : {}),
            },
          };
        }
        return { ...structuredClone(status), config_mutated: body.update_config === true };
      }
      return {};
    },
  };

  const router = ReactRouterDom.createMemoryRouter(
    [
      {
        element: React.createElement(
          OysterunNavigationBlockerHost,
          null,
          React.createElement(ReactRouterDom.Outlet)
        ),
        children: [
          { path: '/app/sessions/:sessionId/profile', element: React.createElement(ProfileSurface) },
          { path: '/app/sessions/:sessionId/chat', element: React.createElement('div', null, 'Chat') },
        ],
      },
    ],
    { initialEntries: [chatPath, profilePath], initialIndex: 1 }
  );

  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(ReactRouterDom.RouterProvider, { router }));
    await settle(10);
  });

  // Case 02: Website switch owner_only -> password (type secret) -> back to owner_only must NOT block leave!
  await act(async () => {
    tree.root.findByProps({ id: 'oysterun-profile-website-access' }).props.onChange({ target: { value: 'password' } });
    await settle();
  });
  await act(async () => {
    tree.root.findByProps({ id: 'oysterun-profile-website-password' }).props.onChange({ target: { value: 'secret-pw' } });
    await settle();
  });
  await act(async () => {
    tree.root.findByProps({ id: 'oysterun-profile-website-access' }).props.onChange({ target: { value: 'owner_only' } });
    await settle();
  });
  // Telegram normalized equivalent allowed_users (' 100 , 100 , 200 ') + test target must NOT block leave!
  await act(async () => {
    tree.root.findByProps({ id: 'oysterun-profile-telegram-users' }).props.onChange({ target: { value: ' 100 , 100 , 200 ' } });
    tree.root.findByProps({ id: 'oysterun-profile-telegram-test-target' }).props.onChange({ target: { value: '999999' } });
    await settle();
  });
  // Verify Back proceeds with ZERO dialog!
  await act(async () => {
    tree.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Return to Chat').props.onClick();
    await settle();
  });
  assert.equal(findDialog(tree), null, 'Equivalent Website/Telegram/test-target must not show dialog');
  assert.equal(router.state.location.pathname, chatPath);

  // Navigate back to Profile
  await act(async () => {
    await router.navigate(profilePath);
    await settle(10);
  });

  // Case 04: Pending untokenized tag text (tagTyped) blocks leave AND is NOT wiped by saving Name!
  const tagInput = tree.root.find((n) => n.type === 'input' && n.props.placeholder && n.props.placeholder.includes('Type a tag'));
  await act(async () => {
    tagInput.props.onChange({ target: { value: 'uncommitted-tag' } });
    await settle();
  });
  // Rename Alpha -> Beta while tagTyped is pending, AND fail secondary skill & status reads -> Beta MUST still confirm cleanly while tagTyped STILL blocks!
  await act(async () => {
    tree.root.findByProps({ id: 'oysterun-profile-session-name' }).props.onChange({ target: { value: 'Beta' } });
    await settle();
  });
  failNextSkill = true;
  failNextStatus = true;
  await act(async () => {
    tree.root.findByType('form').props.onSubmit({ preventDefault() {} });
    await settle(10);
  });
  assert.equal(tree.root.findByProps({ id: 'oysterun-profile-session-name' }).props.value, 'Beta');
  assert.equal(
    tree.root.find((n) => n.type === 'input' && n.props.placeholder && n.props.placeholder.includes('Type a tag')).props.value,
    'uncommitted-tag',
    'Unrelated Name save must NEVER wipe pending tagTyped text'
  );
  await act(async () => {
    tree.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Return to Chat').props.onClick();
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  assert.equal(router.state.location.pathname, profilePath, 'Pending tagTyped must block leave');
  // Clear tagTyped -> now Profile is clean!
  await act(async () => {
    tree.root.find((n) => n.type === 'input' && n.props.placeholder && n.props.placeholder.includes('Type a tag')).props.onChange({ target: { value: '' } });
    await settle();
  });

  // Case 04: Model / Reasoning Effort / Persist-to-folder checkbox all block leave; accepted queued switch does NOT!
  const modelSelect = tree.root.findByProps({ 'data-oysterun-model-switch-model': 'true' });
  await act(async () => {
    modelSelect.props.onChange({ target: { value: 'm2' } });
    await settle();
  });
  await act(async () => {
    tree.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Return to Chat').props.onClick();
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  assert.equal(router.state.location.pathname, profilePath, 'Unsaved Model change must block leave');

  // Save Model switch (accepted queued state='pending') -> guard clears!
  await act(async () => {
    tree.root.findByProps({ 'data-oysterun-model-switch-apply': 'true' }).props.onClick();
    await settle(10);
  });
  // Also verify ticking persist-config alone blocks leave, then unticking clears it!
  await act(async () => {
    tree.root.findByProps({ 'data-oysterun-model-switch-persist-config': 'true' }).props.onChange({ target: { checked: true } });
    await settle();
  });
  await act(async () => {
    tree.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Return to Chat').props.onClick();
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  await act(async () => {
    tree.root.findByProps({ 'data-oysterun-model-switch-persist-config': 'true' }).props.onChange({ target: { checked: false } });
    await settle();
  });

  // Case 05: Submit 'Name B', type 'Name C' while 'Name B' is in flight -> 'Name C' preserved & stays guarded!
  const renameGate = deferred();
  heldRename = renameGate;
  await act(async () => {
    tree.root.findByProps({ id: 'oysterun-profile-session-name' }).props.onChange({ target: { value: 'Name B' } });
    await settle();
  });
  let submitPromise;
  await act(async () => {
    submitPromise = tree.root.findByType('form').props.onSubmit({ preventDefault() {} });
    await settle();
  });
  // While B is in flight, type C!
  await act(async () => {
    tree.root.findByProps({ id: 'oysterun-profile-session-name' }).props.onChange({ target: { value: 'Name C' } });
    await settle();
  });
  await act(async () => {
    renameGate.resolve({ session_id: sessionId, session_name: 'Name B' });
    await submitPromise;
    await settle(10);
  });
  assert.equal(
    tree.root.findByProps({ id: 'oysterun-profile-session-name' }).props.value,
    'Name C',
    'Newer edit C typed while rename B was in flight must NEVER be overwritten by B response'
  );
  await act(async () => {
    tree.root.find((n) => n.type === 'button' && n.props['aria-label'] === 'Return to Chat').props.onClick();
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  assert.equal(router.state.location.pathname, profilePath, 'Unsaved edit C must still block leave');

  await act(async () => {
    tree.unmount();
  });
});

test('Case 06–08: Host Preferences whitespace normalization, Voice Token & Custom Address independent drafts, mixed Debug/General partial failure, mid-save Grok/Debug preservation, scoped consume-once folder-picker handoff, Remote Access failure, stale readback', async () => {
  const storage = createStorage();
  installGlobals({ pathname: '/app/settings', storage });

  let serverPrefs = {
    config_path: '/Users/test/.oysterun/config.json',
    display_name: 'MyHost',
    default_browse_path: '/Users/test/Projects',
    notification_sound_web_enabled: true,
    notification_sound_app_enabled: true,
    restore_previous_sessions_after_restart: true,
    daily_telemetry_enabled: false,
    managed_tunnel_enabled: true,
    managed_tunnel_status: 'ready',
    managed_endpoint: 'https://h-test.tunnel.oysterun.com',
    account: { bound: true, bound_provider: 'apple' },
    voice_input: { enabled: false, token_configured: false, can_enable: false },
    provider_permission: { debug_mode_dropdown_enable: true },
    session_defaults: {
      default_provider: 'codex',
      interface_type: 'coding',
      notifications: { enabled: true },
      claude: { permission_mode: 'acceptEdits' },
      codex: { approval_policy: 'never' },
      xai: { approval_policy: 'always-approve' },
    },
    debug_options: {
      enabled: true,
      entries: [
        { key: 'flag_a', description: 'Flag A', type: 'boolean', value: false },
        { key: 'flag_b', description: 'Flag B', type: 'boolean', value: false },
      ],
    },
  };
  let failNextGeneralPut = false;
  let heldGeneralPut = null;
  let heldPreSaveGet = null;
  let failNextRemoteAccess = false;
  let debugPutCalls = [];
  let generalPutCalls = [];

  globalThis.__p875ContractRuntime = {
    chatPath: '/app/sessions',
    sessionRows: [],
    sessionDataListeners: new Set(),
    settingsListeners: new Set(),
    foregroundListeners: new Set(),
    notices: [],
    request: async (reqPath, init) => {
      if (reqPath === '/dev/preferences' && init?.method === 'PUT') {
        const body = JSON.parse(init.body);
        generalPutCalls.push(body);
        if (failNextGeneralPut) {
          failNextGeneralPut = false;
          throw new Error('general preferences put failed');
        }
        if (heldGeneralPut) {
          const d = heldGeneralPut;
          heldGeneralPut = null;
          await d.promise;
        }
        if (body.display_name !== undefined) serverPrefs = { ...serverPrefs, display_name: body.display_name || '' };
        if (body.session_defaults?.xai?.approval_policy) {
          serverPrefs = {
            ...serverPrefs,
            session_defaults: {
              ...serverPrefs.session_defaults,
              xai: { approval_policy: body.session_defaults.xai.approval_policy },
            },
          };
        }
        return { preferences: structuredClone(serverPrefs) };
      }
      if (reqPath === '/dev/debug-options' && init?.method === 'PUT') {
        const body = JSON.parse(init.body);
        debugPutCalls.push(body);
        serverPrefs = {
          ...serverPrefs,
          debug_options: {
            ...serverPrefs.debug_options,
            entries: serverPrefs.debug_options.entries.map((e) =>
              Object.prototype.hasOwnProperty.call(body, e.key) ? { ...e, value: body[e.key] } : e
            ),
          },
        };
        return { ok: true };
      }
      if (reqPath === '/dev/preferences') {
        if (heldPreSaveGet) {
          const snap = structuredClone(serverPrefs);
          const d = heldPreSaveGet;
          heldPreSaveGet = null;
          await d.promise;
          return snap;
        }
        return structuredClone(serverPrefs);
      }
      if (reqPath === '/dev/preferences/custom-name') {
        return { state: { managed_endpoint: serverPrefs.managed_endpoint, custom_name: null, custom_endpoint: null } };
      }
      if (reqPath.startsWith('/dev/preferences/custom-name/availability')) {
        return { available: true, current: false };
      }
      if (reqPath === '/dev/preferences/remote-access') {
        if (failNextRemoteAccess) {
          failNextRemoteAccess = false;
          throw new Error('remote access toggle failed');
        }
        return { preferences: structuredClone(serverPrefs) };
      }
      if (reqPath === '/providers') return { providers: [] };
      if (reqPath === '/sessions/provider-updates') return { report: null };
      if (reqPath === '/agents/catalog') return { roots: { home: '/Users/test', default: '/Users/test/Projects' } };
      if (reqPath === '/dev/preferences/voice-input/usage') return { generated_at: '2026-12-27T00:00:00Z', windows: {} };
      return {};
    },
  };

  const makeRouter = (initialPath = '/app/settings') =>
    ReactRouterDom.createMemoryRouter(
      [
        {
          element: React.createElement(
            OysterunNavigationBlockerHost,
            null,
            React.createElement(ReactRouterDom.Outlet)
          ),
          children: [
            { path: '/app/settings', element: React.createElement(HostPreferencesSurface) },
            { path: '/app/folder-picker', element: React.createElement(FolderPickerSurface) },
            { path: '/app/host-preferences/voice-input-usage', element: React.createElement(VoiceInputUsageSurface) },
            { path: '/app/mail', element: React.createElement('div', null, 'Mail') },
            { path: '/app/sessions', element: React.createElement('div', null, 'Sessions') },
          ],
        },
      ],
      { initialEntries: [initialPath] }
    );

  const router = makeRouter('/app/settings');
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(ReactRouterDom.RouterProvider, { router }));
    await settle(12);
  });

  // Case 06: Trailing whitespace on Display Name matches write normalization -> Save disabled AND leave NOT blocked!
  await act(async () => {
    tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: '  MyHost  ' } });
    await settle();
  });
  assert.equal(tree.root.findByProps({ id: 'host-preferences-save-btn' }).props.disabled, true, 'Whitespace-equivalent display name keeps Save disabled');
  await act(async () => {
    await router.navigate('/app/sessions');
    await settle();
  });
  assert.equal(findDialog(tree), null, 'Whitespace-equivalent display name must not trigger leave warning');
  assert.equal(router.state.location.pathname, '/app/sessions');

  await act(async () => {
    await router.navigate('/app/settings');
    await settle(12);
  });

  // Case 06: Independent Voice Token & Custom Address drafts block leave while General Save stays disabled, and General Save NEVER clears them!
  await act(async () => {
    tree.root.findByProps({ id: 'host-voice-input-token' }).props.onChange({ target: { value: 'sk-test-secret-1234567890' } });
    tree.root.findByProps({ id: 'host-custom-name-input' }).props.onChange({ target: { value: 'my-custom' } });
    await settle();
  });
  assert.equal(tree.root.findByProps({ id: 'host-preferences-save-btn' }).props.disabled, true, 'Independent Voice/Custom drafts must not enable General Save');
  await act(async () => {
    await router.navigate('/app/sessions');
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  assert.equal(router.state.location.pathname, '/app/settings', 'Independent Voice/Custom drafts must block leave');

  // Edit Display Name + save General -> Voice Token and Custom Address stay intact!
  await act(async () => {
    tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: 'RenamedHost' } });
    await settle();
  });
  await act(async () => {
    await tree.root.findByProps({ id: 'host-preferences-save-btn' }).props.onClick();
    await settle(10);
  });
  assert.equal(tree.root.findByProps({ id: 'host-voice-input-token' }).props.value, 'sk-test-secret-1234567890', 'General Save must NEVER clear Voice Token draft');
  assert.equal(tree.root.findByProps({ id: 'host-custom-name-input' }).props.value, 'my-custom', 'General Save must NEVER clear Custom Address draft');

  // Case 08: Remote Access toggle failure + refresh preserves Display Name draft AND Voice Token!
  await act(async () => {
    tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: 'DraftDuringRemoteFail' } });
    await settle();
  });
  failNextRemoteAccess = true;
  await act(async () => {
    await tree.root.findByProps({ id: 'host-remote-access-toggle' }).props.onChange({ target: { checked: false } });
    await settle(10);
  });
  assert.equal(tree.root.findByProps({ id: 'host-display-name' }).props.value, 'DraftDuringRemoteFail', 'Remote Access failure must NEVER wipe unsaved Display Name');
  assert.equal(tree.root.findByProps({ id: 'host-voice-input-token' }).props.value, 'sk-test-secret-1234567890', 'Remote Access failure must NEVER wipe Voice Token');

  // Case 08: Folder Picker handoff keeps ALL drafts (General + Debug + Voice Token + Custom Address) strictly in memory with ZERO Web Storage leaks, consumes once, and returns cleanly!
  await act(async () => {
    tree.root.findByProps({ id: 'host-debug-flag_a' }).props.onChange({ target: { checked: true } });
    await settle();
  });
  await act(async () => {
    tree.root.findByProps({ id: 'host-default-browse-path-picker' }).props.onClick();
    await settle(10);
  });
  assert.equal(router.state.location.pathname, '/app/folder-picker', 'Folder picker is exempt from Host Preferences unsaved blocker');
  assert.equal(storage.getItem('oysterun_host_preferences_react_draft_v1'), null, 'Handoff must stay purely in memory (zero sessionStorage writes)');
  assert.equal(JSON.stringify([...storage._map.entries()]).includes('sk-test-secret'), false, 'Secrets MUST NEVER be written to sessionStorage');
  assert.equal(JSON.stringify([...globalThis.localStorage._map.entries()]).includes('sk-test-secret'), false, 'Secrets MUST NEVER be written to localStorage');

  // Return from folder picker via Use this folder -> restores Display Name + Debug + Voice Token + Custom Address + picked folder AND consumes handoff!
  await act(async () => {
    tree.root.findByProps({ id: 'p875-test-use-folder-btn' }).props.onClick();
    await settle(12);
  });
  assert.equal(router.state.location.pathname, '/app/settings');
  assert.equal(storage.getItem('oysterun_host_preferences_react_draft_v1'), null, 'Zero sessionStorage key left behind');
  assert.equal(tree.root.findByProps({ id: 'host-display-name' }).props.value, 'DraftDuringRemoteFail');
  assert.equal(tree.root.findByProps({ id: 'host-default-browse-path' }).props.value, '/Users/test/Picked');
  assert.equal(tree.root.findByProps({ id: 'host-debug-flag_a' }).props.checked, true);
  assert.equal(tree.root.findByProps({ id: 'host-voice-input-token' }).props.value, 'sk-test-secret-1234567890', 'Voice Token must survive Use this folder in memory');
  assert.equal(tree.root.findByProps({ id: 'host-custom-name-input' }).props.value, 'my-custom', 'Custom Address draft must survive Use this folder in memory');

  // Case 07: Mixed Debug + General save where Debug PUT succeeds and General PUT fails -> Debug settled clean, General stays dirty!
  failNextGeneralPut = true;
  await act(async () => {
    await tree.root.findByProps({ id: 'host-preferences-save-btn' }).props.onClick();
    await settle(10);
  });
  assert.equal(debugPutCalls.at(-1).flag_a, true, 'Debug PUT executed');
  assert.equal(serverPrefs.debug_options.entries.find((e) => e.key === 'flag_a').value, true);
  // Revert general fields back to server values -> page is now CLEAN because Debug flag_a was already confirmed!
  await act(async () => {
    tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: 'RenamedHost' } });
    tree.root.findByProps({ id: 'host-default-browse-path' }).props.onChange({ target: { value: '/Users/test/Projects' } });
    await settle();
  });
  assert.equal(tree.root.findByProps({ id: 'host-preferences-save-btn' }).props.disabled, true, 'Confirmed Debug flag_a stays clean after General failure + revert');

  // Case 07 + 08: Stale pre-save GET + mid-save Grok Approval Style & Debug flag_b edit + in-flight leave protection!
  const preSaveGetGate = deferred();
  heldPreSaveGet = preSaveGetGate;
  // Trigger a resync GET that stays in flight across Save
  await act(async () => {
    for (const fn of globalThis.__p875ContractRuntime.settingsListeners) fn({ scope: 'host_preferences', sessionId: null });
    await settle();
  });
  const generalPutGate = deferred();
  heldGeneralPut = generalPutGate;
  await act(async () => {
    tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: 'HostAfterSave' } });
    await settle();
  });
  let saveP;
  await act(async () => {
    saveP = tree.root.findByProps({ id: 'host-preferences-save-btn' }).props.onClick();
    await settle();
  });
  // While Save PUT is in flight: leaving MUST be blocked, AND mid-save Grok & Debug edits MUST survive Save completion!
  await act(async () => {
    await router.navigate('/app/sessions');
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  assert.equal(router.state.location.pathname, '/app/settings', 'In-flight Save must still block leaving');

  await act(async () => {
    tree.root.findByProps({ id: 'host-xai-approval' }).props.onChange({ target: { value: 'default' } });
    tree.root.findByProps({ id: 'host-debug-flag_b' }).props.onChange({ target: { checked: true } });
    await settle();
  });
  await act(async () => {
    generalPutGate.resolve();
    await saveP;
    await settle(10);
  });
  // Now release the stale pre-save GET (carrying old display_name='RenamedHost') -> MUST BE IGNORED!
  await act(async () => {
    preSaveGetGate.resolve();
    await settle(10);
  });
  assert.equal(tree.root.findByProps({ id: 'host-display-name' }).props.value, 'HostAfterSave', 'Stale pre-save GET must NEVER roll back confirmed Save');
  assert.equal(tree.root.findByProps({ id: 'host-xai-approval' }).props.value, 'default', 'Mid-save Grok Approval Style edit must be preserved');
  assert.equal(tree.root.findByProps({ id: 'host-debug-flag_b' }).props.checked, true, 'Mid-save Debug flag_b edit must be preserved');
  assert.equal(tree.root.findByProps({ id: 'host-preferences-save-btn' }).props.disabled, false, 'Mid-save edits keep Save enabled');

  await act(async () => {
    tree.unmount();
  });
});

test('Case 09 + P878: Single OysterunNavigationBlockerHost chains draft + transition blockers cleanly, guards imperative session switch without double-prompt, and survives Desktop <-> Mobile resize without losing drafts', async () => {
  // Static architectural invariants
  const appSrc = readSrc('dev/client/web-chat/src/app/pages/App.tsx');
  const routerSrc = readSrc('dev/client/web-chat/src/app/pages/Router.tsx');
  const clientRootSrc = readSrc('dev/client/web-chat/src/app/pages/client/ClientRoot.tsx');
  const profileSrc = readSrc('dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx');
  const prefsSrc = readSrc('dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx');

  assert.match(appSrc, /useMemo\(\(\) => createRouter\(clientConfig\), \[clientConfig\]\)/, 'App.tsx must memoize router across screenSize changes');
  assert.match(routerSrc, /<OysterunNavigationBlockerHost>/, 'Router.tsx must mount single OysterunNavigationBlockerHost');
  assert.doesNotMatch(clientRootSrc, /\buseBlocker\(/, 'ClientRoot.tsx must not call useBlocker directly');
  assert.doesNotMatch(profileSrc, /\buseBlocker\(/, 'ProfileSurface.tsx must not call useBlocker directly');
  assert.doesNotMatch(prefsSrc, /\buseBlocker\(/, 'HostPreferencesSurface.tsx must not call useBlocker directly');

  installGlobals({ pathname: '/app/sessions/s1/profile' });
  let confirmCalls = 0;
  let confirmDecision = false;
  let transitionCalls = [];
  let imperativeConfirmFn = null;
  let setDraftValueFn = null;
  let readDraftValue = '';

  function DemoProfileWithTransition() {
    const [val, setVal] = React.useState('initial');
    readDraftValue = val;
    setDraftValueFn = setVal;
    const navigate = ReactRouterDom.useNavigate();
    const confirmDraftLeave = useConfirmOysterunDraftLeave();
    imperativeConfirmFn = async (target) => {
      const ok = await confirmDraftLeave(target);
      if (ok) navigate(target);
      return ok;
    };
    const dirty = val !== 'initial';
    useOysterunTransitionBlocker(
      ({ nextLocation }) => nextLocation.pathname.includes('/s2/'),
      ({ commit, location }) => {
        transitionCalls.push(location.pathname);
        commit();
      }
    );
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(OysterunDraftBlockerGuard, {
        when: dirty,
        confirmLeave: async () => {
          confirmCalls += 1;
          return confirmDecision;
        },
      }),
      React.createElement('input', { id: 'demo-draft', value: val, onChange: () => {} })
    );
  }

  // Simulate AppRouter memoized inside ScreenSizeProvider resizing Desktop <-> Mobile <-> Desktop!
  const router = ReactRouterDom.createMemoryRouter(
    [
      {
        element: React.createElement(
          OysterunNavigationBlockerHost,
          null,
          React.createElement(ReactRouterDom.Outlet)
        ),
        children: [
          { path: '/app/sessions/:sessionId/profile', element: React.createElement(DemoProfileWithTransition) },
          { path: '/app/sessions/:sessionId/chat', element: React.createElement('div', null, 'Target Chat') },
        ],
      },
    ],
    { initialEntries: ['/app/sessions/s1/profile'] }
  );

  let setSize;
  function ResponsiveHarness() {
    const [size, updateSize] = React.useState(ScreenSize.Desktop);
    setSize = updateSize;
    return React.createElement(
      ScreenSizeProvider,
      { value: size },
      React.createElement(ReactRouterDom.RouterProvider, { router })
    );
  }

  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(ResponsiveHarness));
    await settle();
  });

  // Type draft, resize Desktop -> Mobile -> Tablet -> Desktop -> draft MUST survive intact!
  await act(async () => {
    setDraftValueFn('Unsaved across resize');
    await settle();
  });
  await act(async () => {
    setSize(ScreenSize.Mobile);
    await settle();
  });
  assert.equal(readDraftValue, 'Unsaved across resize', 'Desktop -> Mobile resize must preserve draft');
  await act(async () => {
    setSize(ScreenSize.Desktop);
    await settle();
  });
  assert.equal(readDraftValue, 'Unsaved across resize', 'Mobile -> Desktop resize must preserve draft');

  // Dirty cross-session navigation with Stay -> 1 prompt, 0 transition calls!
  confirmDecision = false;
  await act(async () => {
    await router.navigate('/app/sessions/s2/chat');
    await settle();
  });
  assert.equal(confirmCalls, 1);
  assert.equal(transitionCalls.length, 0);
  assert.equal(router.state.location.pathname, '/app/sessions/s1/profile');

  // Imperative sidebar switch (confirmDraftLeave -> navigate) with Leave -> EXACTLY 1 prompt (no double prompt!), chains cleanly into transition!
  confirmDecision = true;
  await act(async () => {
    const ok = await imperativeConfirmFn('/app/sessions/s2/chat');
    assert.equal(ok, true);
    await settle();
  });
  assert.equal(confirmCalls, 2, 'Imperative leave + subsequent navigate must prompt ONCE, never twice');
  assert.deepEqual(transitionCalls, ['/app/sessions/s2/chat']);
  assert.equal(router.state.location.pathname, '/app/sessions/s2/chat');

  await act(async () => {
    tree.unmount();
  });
});

test('Case 10 (P875 fix-r2): Independent Voice Token & Custom Address drafts across Folder Picker (cancel arrow, browser Back, Use this folder), active picker/usage departure guard (Stay vs Leave -> Mail -> clean reopen), and zero abandoned resurrection', async () => {
  clearHostPreferencesDraftHandoff();
  const storage = createStorage();
  installGlobals({ pathname: '/app/settings', storage });

  const serverPrefs = {
    config_path: '/Users/test/.oysterun/config-fixr2.json',
    display_name: 'OriginalHost',
    default_browse_path: '/Users/test/Projects',
    notification_sound_web_enabled: true,
    notification_sound_app_enabled: true,
    restore_previous_sessions_after_restart: true,
    daily_telemetry_enabled: false,
    managed_tunnel_enabled: true,
    managed_tunnel_status: 'ready',
    managed_endpoint: 'https://h-fixr2.tunnel.oysterun.com',
    account: { bound: true, bound_provider: 'apple' },
    voice_input: { enabled: true, token_configured: true, can_enable: true },
    provider_permission: { debug_mode_dropdown_enable: true },
    session_defaults: {
      default_provider: 'codex',
      interface_type: 'coding',
      notifications: { enabled: true },
      claude: { permission_mode: 'acceptEdits' },
      codex: { approval_policy: 'never' },
      xai: { approval_policy: 'always-approve' },
    },
    debug_options: { enabled: false, entries: [] },
  };

  globalThis.__p875ContractRuntime = {
    chatPath: '/app/sessions',
    sessionRows: [],
    sessionDataListeners: new Set(),
    settingsListeners: new Set(),
    foregroundListeners: new Set(),
    notices: [],
    request: async (reqPath) => {
      if (reqPath === '/dev/preferences') return structuredClone(serverPrefs);
      if (reqPath === '/dev/preferences/custom-name') {
        return { state: { managed_endpoint: serverPrefs.managed_endpoint, custom_name: null, custom_endpoint: null } };
      }
      if (reqPath.startsWith('/dev/preferences/custom-name/availability')) {
        return { available: true, current: false };
      }
      if (reqPath === '/providers') return { providers: [] };
      if (reqPath === '/sessions/provider-updates') return { report: null };
      if (reqPath === '/agents/catalog') return { roots: { home: '/Users/test', default: '/Users/test/Projects' } };
      if (reqPath === '/dev/preferences/voice-input/usage') return { generated_at: '2026-12-27T00:00:00Z', windows: {} };
      return {};
    },
  };

  const router = ReactRouterDom.createMemoryRouter(
    [
      {
        element: React.createElement(
          OysterunNavigationBlockerHost,
          null,
          React.createElement(ReactRouterDom.Outlet)
        ),
        children: [
          { path: '/app/settings', element: React.createElement(HostPreferencesSurface) },
          { path: '/app/folder-picker', element: React.createElement(FolderPickerSurface) },
          { path: '/app/host-preferences/voice-input-usage', element: React.createElement(VoiceInputUsageSurface) },
          { path: '/app/mail', element: React.createElement('div', null, 'Mail') },
        ],
      },
    ],
    { initialEntries: ['/app/settings'] }
  );

  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(ReactRouterDom.RouterProvider, { router }));
    await settle(12);
  });

  const assertZeroStorageSecrets = () => {
    assert.equal(storage.getItem('oysterun_host_preferences_react_draft_v1'), null);
    assert.equal(JSON.stringify([...storage._map.entries()]).includes('sk-only-voice'), false);
    assert.equal(JSON.stringify([...globalThis.localStorage._map.entries()]).includes('sk-only-voice'), false);
  };

  const clickPickerBack = async () => {
    const backBtn = tree.root.find(
      (n) => n.type === 'button' && n.props['aria-label'] === 'Return to previous page'
    );
    await act(async () => {
      backBtn.props.onClick();
      await settle(12);
    });
  };

  // 10a: ONLY Voice Token edited -> survives return arrow, browser Back, AND Use this folder (with zero storage leak)
  await act(async () => {
    tree.root.findByProps({ id: 'host-voice-input-token' }).props.onChange({ target: { value: 'sk-only-voice-draft-9999' } });
    await settle();
  });
  for (const returnMode of ['arrow', 'back', 'use']) {
    await act(async () => {
      tree.root.findByProps({ id: 'host-default-browse-path-picker' }).props.onClick();
      await settle(10);
    });
    assert.equal(router.state.location.pathname, '/app/folder-picker');
    assertZeroStorageSecrets();
    if (returnMode === 'arrow') {
      await clickPickerBack();
    } else if (returnMode === 'back') {
      await act(async () => {
        await router.navigate(-1);
        await settle(12);
      });
    } else {
      await act(async () => {
        tree.root.findByProps({ id: 'p875-test-use-folder-btn' }).props.onClick();
        await settle(12);
      });
    }
    assert.equal(router.state.location.pathname, '/app/settings');
    assert.equal(
      tree.root.findByProps({ id: 'host-voice-input-token' }).props.value,
      'sk-only-voice-draft-9999',
      `Voice Token only must survive folder picker via ${returnMode}`
    );
    if (returnMode === 'use') {
      assert.equal(tree.root.findByProps({ id: 'host-default-browse-path' }).props.value, '/Users/test/Picked');
    }
  }
  // Reset back to clean Host state via Reset + clearing voice token
  await act(async () => {
    tree.root.findByProps({ id: 'host-voice-input-token' }).props.onChange({ target: { value: '' } });
    tree.root.findByProps({ id: 'host-preferences-clear-btn' }).props.onClick();
    await settle();
  });

  // 10b: ONLY Custom Address edited -> survives return arrow, browser Back, AND Use this folder
  await act(async () => {
    tree.root.findByProps({ id: 'host-custom-name-input' }).props.onChange({ target: { value: 'only-custom-draft' } });
    await settle();
  });
  for (const returnMode of ['arrow', 'back', 'use']) {
    await act(async () => {
      tree.root.findByProps({ id: 'host-default-browse-path-picker' }).props.onClick();
      await settle(10);
    });
    assert.equal(router.state.location.pathname, '/app/folder-picker');
    if (returnMode === 'arrow') {
      await clickPickerBack();
    } else if (returnMode === 'back') {
      await act(async () => {
        await router.navigate(-1);
        await settle(12);
      });
    } else {
      await act(async () => {
        tree.root.findByProps({ id: 'p875-test-use-folder-btn' }).props.onClick();
        await settle(12);
      });
    }
    assert.equal(router.state.location.pathname, '/app/settings');
    assert.equal(
      tree.root.findByProps({ id: 'host-custom-name-input' }).props.value,
      'only-custom-draft',
      `Custom Address only must survive folder picker via ${returnMode}`
    );
  }

  // 10c: Active unsaved-changes guard inside Folder Picker + clearing abandoned handoff on confirmed departure!
  await act(async () => {
    tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: 'AbandonedEdit' } });
    tree.root.findByProps({ id: 'host-voice-input-token' }).props.onChange({ target: { value: 'sk-only-voice-abandoned' } });
    await settle();
  });
  await act(async () => {
    tree.root.findByProps({ id: 'host-default-browse-path-picker' }).props.onClick();
    await settle(10);
  });
  assert.equal(router.state.location.pathname, '/app/folder-picker');

  // Navigating inside folder picker (subfolder) must NOT prompt
  await act(async () => {
    tree.root.findByProps({ id: 'p875-test-browse-subfolder-btn' }).props.onClick();
    await settle(10);
  });
  assert.equal(findDialog(tree), null, 'Browsing subfolders inside folder picker must not prompt');
  assert.equal(router.state.location.pathname, '/app/folder-picker');

  // Navigating away from folder picker to Mail MUST prompt ONCE -> Stay keeps picker open & drafts intact!
  await act(async () => {
    await router.navigate('/app/mail');
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  assert.equal(router.state.location.pathname, '/app/folder-picker', 'Stay on Page must keep user in folder picker');

  // Navigate to Mail again -> Leave without Saving navigates to Mail AND clears handoff!
  await act(async () => {
    await router.navigate('/app/mail');
    await settle();
  });
  await clickDialogButton(tree, 'Leave without Saving');
  assert.equal(router.state.location.pathname, '/app/mail', 'Leave without Saving must navigate to Mail');

  // Independently reopening Host Preferences MUST load clean server baseline with ZERO resurrected abandoned drafts!
  await act(async () => {
    await router.navigate('/app/settings');
    await settle(12);
  });
  assert.equal(tree.root.findByProps({ id: 'host-display-name' }).props.value, 'OriginalHost', 'Abandoned Display Name must NEVER resurrect');
  assert.equal(tree.root.findByProps({ id: 'host-voice-input-token' }).props.value, '', 'Abandoned Voice Token must NEVER resurrect');
  assert.equal(tree.root.findByProps({ id: 'host-custom-name-input' }).props.value, '', 'Abandoned Custom Address must NEVER resurrect');

  // 10d: Same guard applies to Voice Input Usage detail sub-route
  await act(async () => {
    tree.root.findByProps({ id: 'host-display-name' }).props.onChange({ target: { value: 'UsageSubRouteDraft' } });
    await settle();
  });
  await act(async () => {
    tree.root.findByProps({ id: 'host-voice-input-usage-detail-btn' }).props.onClick();
    await settle(10);
  });
  assert.equal(router.state.location.pathname, '/app/host-preferences/voice-input-usage');
  await act(async () => {
    await router.navigate('/app/mail');
    await settle();
  });
  await clickDialogButton(tree, 'Stay on Page');
  assert.equal(router.state.location.pathname, '/app/host-preferences/voice-input-usage');
  await act(async () => {
    await router.navigate('/app/mail');
    await settle();
  });
  await clickDialogButton(tree, 'Leave without Saving');
  assert.equal(router.state.location.pathname, '/app/mail');
  await act(async () => {
    await router.navigate('/app/settings');
    await settle(12);
  });
  assert.equal(tree.root.findByProps({ id: 'host-display-name' }).props.value, 'OriginalHost', 'Abandoned Usage sub-route draft must NEVER resurrect');

  await act(async () => {
    tree.unmount();
  });
});
