// P317 Chat-only, once-per-outage Telegram listener reminder (harness copied from test-p288-sidebar.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ts from 'typescript';
import classNames from 'classnames';
import * as groups from '../../session-data/session-tag-groups.mjs';
import * as sidebarNavigation from '../../session-data/session-sidebar-navigation.mjs';
import * as desiredOpen from '../../session-data/desired-open-running.mjs';
import * as state from '../../connectivity/session-switcher-state.mjs';
import * as navigation from '../../connectivity/session-navigation-intent.mjs';
import * as menu from '../../session-data/session-action-menu-interaction.mjs';
import * as lifetime from '../../session-data/session-notice-lifetime.mjs';
import * as postStop from '../../session-data/post-stop-navigation.mjs';
import * as refreshIcon from '../../icons/refresh-icon.mjs';
import * as sessionSwitcherError from '../src/oysterun/sessionSwitcherError.mjs';
// P781: the Relay traffic-limit helpers (oysterunTrafficLimit.ts); a refused request is not part of this test.
const P781_TRAFFIC_LIMIT_STUB = { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached', OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.', OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached', OYSTERUN_TRAFFIC_LIMIT_TEXT: '', isOysterunTrafficLimitError: () => false, throwIfOysterunTrafficLimit: () => undefined };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/oysterun');
let screen = 'desktop',
  metadata,
  decoration,
  subscriber,
  retries = 0,
  selected = [],
  readCalls = 0,
  activityCalls = 0,
  markResult = { changed: true };
const timers = [];
const stored = new Map();
const storage = { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) };
const node = {
  isConnected: true,
  focus() {},
  matches: () => false,
  querySelector: () => null,
  querySelectorAll: () => [],
  getBoundingClientRect: () => ({ height: 0 }),
  style: {},
};
const browser = {
  location: {
    origin: 'https://host.example',
    pathname: '/app/sessions/a/chat',
    search: '',
    assign() {},
  },
  localStorage: storage,
  setTimeout(fn, ms) {
    timers.push({ fn, ms });
    return timers.length;
  },
  clearTimeout() {},
  addEventListener() {},
  removeEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  innerWidth: 1280,
  innerHeight: 900,
};
const doc = {
  body: { classList: { toggle() {}, contains: () => true, add() {} } },
  documentElement: node,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  activeElement: null,
};
function compile(file, deps) {
  const output = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module,
    exports: module.exports,
    window: browser,
    document: doc,
    console,
    URL,
    Set,
    Symbol,
    Error,
    CSS: { escape: (x) => x },
    Element: class {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    require(id) {
      if (id === 'react') return React;
      if (id === 'classnames') return classNames;
      if (id.endsWith('.css')) return new Proxy({}, { get: (_, k) => String(k) });
      if (id in deps) return deps[id];
      if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') return P781_TRAFFIC_LIMIT_STUB;
      if (id === './OysterunInAppNavigation') return { reopenOysterunSessionChat: () => {}, openOysterunAppPath: () => {} };
      if (id === './OysterunStoppedSessions') return { readOysterunDesiredOpenRestore: async () => null, readOysterunStoppedSessions: async () => [], readOysterunStoppedSessionPreviews: async () => new Map(), whenOysterunConnectionSettled: async () => {}, withOysterunStoppedSessionPreview: (row) => row };
      if (id === './OysterunNotificationHistory') return { recordOysterunNotificationHistory: () => {} };
      if (id === './oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === './OysterunNotificationHistoryModal') return { OysterunNotificationHistoryModal: () => null };
      if (id === './OysterunBugReportModal') return { OysterunBugReportModal: () => null };
      if (id === './OysterunControls') return { OysterunChevron: () => null, OysterunRefreshIcon: () => null };
      throw Error('Unexpected dependency ' + id + ' in ' + file);
    },
  });
  return module.exports;
}
const notice = compile('OysterunNotice.tsx', { '../../../icons/refresh-icon.mjs': refreshIcon });
const runtimeText = await import('../src/oysterun/surfaces/profile/originalTelegramRuntimeText.mjs');
const reminder = compile('OysterunTelegramListenerReminder.tsx', {
  './OysterunNotice': notice,
  './surfaces/profile/originalTelegramRuntimeText.mjs': runtimeText,
});
let currentPath = '/app/sessions/a/chat';
const transition = compile('OysterunTransitionNotice.tsx', { './OysterunNotice': notice });
const action = compile('useOysterunActionNotice.ts', {
  '../../../session-data/session-notice-lifetime.mjs': lifetime,
});
// P386 adds the shared avatar module; execute it with SVG asset URLs as the bundler does.
const providerAvatars = compile('../../../provider-avatars/provider-avatar.mjs', {
  './claude-icon-rounded.svg': 'claude-icon-rounded.svg', './chatgpt-appicon.png': 'chatgpt-appicon.png', './grok-appicon.png': 'grok-appicon.png',
  './opencode-avatar-dark-1024.png': 'opencode-avatar-dark-1024.png', './antigravity-icon__full-color.svg': 'antigravity-icon__full-color.svg',
});
const hostClient = {
  getOysterunHostSessionsPath: () => '/app/sessions',
  getOysterunHostSessionIdFromPathname: (path) => /^\/app\/sessions\/([^/]+)\//.exec(path)?.[1],
  getOysterunCleanSessionSurfaceFromPathname: (path) => /^\/app\/sessions\/[^/]+\/([^/]+)/.exec(path)?.[1],
  isOysterunCleanSessionAppPath: (path) => /^\/app\/sessions\/[^/]+\//.test(path),
  isOysterunCleanSessionChatPath: (path) => /^\/app\/sessions\/[^/]+\/chat\/?$/.test(path),
  refreshOysterunSessionMetadata: () => {
    readCalls++;
    return metadata();
  },
  refreshOysterunSessionDecoration: () => {
    activityCalls++;
    return decoration();
  },
  subscribeOysterunSessionData: (fn) => {
    subscriber = fn;
    return () => {};
  },
  fetchOysterunBugReportDraft: async () => null,
  subscribeOysterunBugReportDraftEvent: () => () => {},
  markOysterunSessionUnread: async () => markResult,
};
const shell = compile('OysterunSessionSwitcher.tsx', {
  './OysterunControls': compile('OysterunControls.tsx', { '../../../icons/refresh-icon.mjs': refreshIcon }),
  // P591: restore-failure wording helper.
  './OysterunRestoreFailureText': compile('OysterunRestoreFailureText.ts', {}),
  '../../../provider-avatars/provider-avatar.mjs': providerAvatars,
  '../../../icons/refresh-icon.mjs': refreshIcon,
  // P343: the shell shares its Session switch with Session surfaces.
  './OysterunSessionSelect': compile('OysterunSessionSelect.tsx', {}),
  // P489: the keyboard focus ring marker.
  './OysterunSidebarKeyboardFocus': compile('OysterunSidebarKeyboardFocus.ts', {}),
  // P485: the composer focus after a Cmd+P switch.
  './OysterunShortcutKeyboard': compile('OysterunShortcutKeyboard.ts', {}),
  'react-dom': { createPortal: (x) => x },
  folds: {
    Icon: () => null,
    Icons: {},
    Text: ({ as = 'span', children, ...p }) => React.createElement(as, p, children),
    IconButton: React.forwardRef((p, ref) =>
      React.createElement('button', { ...p, ref }, p.children)
    ),
  },
  '../../../session-data/session-reference-dispatch.mjs': { dispatchSessionReference: () => false },
  '../../../connectivity/session-switcher-state.mjs': state,
  '../../../session-data/session-tag-groups.mjs': groups,
  '../../../session-data/session-sidebar-navigation.mjs': sidebarNavigation,
  // P400: the shared post-stop jump.
  '../../../session-data/post-stop-navigation.mjs': postStop,
  '../../../connectivity/session-navigation-intent.mjs': navigation,
  '../../../session-data/session-action-menu-interaction.mjs': menu,
  '../../../connectivity/desktop-chat-sidebar-preference.mjs': {
    readDesktopChatSidebarPreference: () => true,
    subscribeDesktopChatSidebarPreference: () => () => {},
    writeDesktopChatSidebarPreference() {},
  },
  '../app/hooks/useScreenSize': {
    ScreenSize: { Desktop: 'desktop', Tablet: 'tablet', Mobile: 'mobile' },
    useScreenSizeContext: () => screen,
  },
  './device/OysterunDevicePolicy': compile('device/OysterunDevicePolicy.ts', {}),
  './OysterunHostClient': hostClient,
  './sessionSwitcherError.mjs': sessionSwitcherError,
  // P429: the shared Sessions page row actions.
  './sessionRowActions': compile('sessionRowActions.tsx', { './OysterunHostClient': hostClient }),
  // P398: the Search all Sessions magnifier.
  './messageSearchPaths': compile('messageSearchPaths.ts', {}),
  './OysterunShellNotice': { OysterunShellNoticeRegion: () => null },
  './OysterunNotice': notice,
  './OysterunTransitionNotice': transition,
  './useOysterunActionNotice': action,
  'react-router-dom': {
    useLocation: () => ({ pathname: currentPath }),
    useNavigate: () => () => {},
  },
  './OysterunTelegramListenerReminder': reminder,
  // P361 restore rows in the sidebar (P421 Q-D "B").
  '../../../session-data/desired-open-running.mjs': desiredOpen,
  './OysterunShortcutController': { OysterunShortcutController: () => null },
  // P421: the OYSTERUN block, the header ☰ menu, the shortcut reference,
  // the entry memory and the swipes moved into the shell.
  './OysterunSidebarFunctionBlock': {
    OysterunSidebarFunctionBlock: () => null,
    OysterunSidebarAccountMenu: () => null,
    OYSTERUN_FUNCTION_TILES: [],
    OYSTERUN_FUNCTION_BLOCK_COLUMNS: 3,
    OYSTERUN_FUNCTION_BLOCK_HEADER_KEY: 'block:header',
    oysterunFunctionTileKey: (id) => `block:${id}`,
    getOysterunActiveFunctionTile: () => null,
    useOysterunFunctionBlockExpanded: () => [true, () => {}],
  },
  './OysterunShortcutReference': { OysterunShortcutReference: () => null },
  './OysterunEntryDestination': {
    OYSTERUN_POST_STOP_STATE: 'oysterunPostStopSessionId',
    OYSTERUN_SESSIONS_ENTRY_PATH: '/app/sessions',
    rememberOysterunLastChat() {},
  },
  './useOysterunCapacitorSwipeBack': { useOysterunCapacitorSwipeBack() {} },
});

let alertA = null;
const row = (id, alert) => ({
  session_id: id, session_name: 'Session ' + id, kind: 'running', running: true, runtime: 'codex',
  model: 'gpt-6.1-sol', agent_folder: '/task/' + id, provider_lifecycle_active: false,
  has_unread_completed_message: false, latest_completed_event_id: 'event-' + id,
  matrix_room_id: 'room-' + id, tags: [], telegram_listener_alert: alert,
});
const projection = () => ({ core_status: 'ready', decoration_status: 'ready', session_rows: [row('a', alertA), row('b', null)], previews: [] });
metadata = async () => projection();
decoration = async () => projection();
const element = () =>
  React.createElement(
    shell.OysterunSessionShellProvider,
    { currentSessionId: 'a', onSelectSession: () => {}, transitionPending: false, transitionError: null, transitionOperationId: 1, onRetryTransition: () => {} },
    React.createElement(shell.OysterunSessionSwitcher, { currentSessionId: 'a' })
  );
const text = (n) => n.children.map((x) => (typeof x === 'string' ? x : text(x))).join('');
const reminders = (t) => t.root.findAll((n) => typeof n.type === 'string' && n.props['data-oysterun-notice-owner'] === 'telegram-listener');
async function render() {
  let t;
  await act(async () => { t = TestRenderer.create(element(), { createNodeMock: () => node }); await Promise.resolve(); await Promise.resolve(); });
  return t;
}
const outage = (id, reason_class = 'telegram_unreachable', retryable = true) => ({ outage_id: id, reason_class, retryable, outage_started_at: '2026-10-17T03:01:00.000Z' });

// No reminder before the Host marks it due (alert null), and no recovery notice.
let t = await render();
assert.equal(reminders(t).length, 0);
act(() => t.unmount());

// A due transient outage shows exactly one error notice with only the × control.
alertA = outage('outage-1');
t = await render();
let shown = reminders(t);
assert.equal(shown.length, 1);
assert.match(text(shown[0]), /^Telegram is not receiving messages for this Session\. Cannot reach Telegram since .+; retrying automatically\. Details: Session Profile → Telegram\.$/);
assert.ok(String(shown[0].props.className).includes('oysterun-notice-error'));
const buttons = shown[0].findAll((n) => n.type === 'button');
assert.deepEqual(buttons.map((b) => b.props['aria-label']), ['Dismiss Telegram reminder']);

// Only this Session's Chat: the same Session's Profile route shows nothing.
act(() => t.unmount());
currentPath = '/app/sessions/a/profile';
t = await render();
assert.equal(reminders(t).length, 0);
act(() => t.unmount());
currentPath = '/app/sessions/a/chat';

// × hides it; the same outage never shows again, even after a reload.
t = await render();
await act(async () => { reminders(t)[0].findAll((n) => n.type === 'button')[0].props.onClick(); });
assert.equal(reminders(t).length, 0);
act(() => t.unmount());
t = await render();
assert.equal(reminders(t).length, 0, 'same outage stays dismissed');
act(() => t.unmount());

// A new outage after recovery may remind again.
alertA = outage('outage-2');
t = await render();
assert.equal(reminders(t).length, 1);
act(() => t.unmount());

// A setting error names its fix.
alertA = outage('outage-3', 'bot_token_rejected', false);
t = await render();
assert.equal(text(reminders(t)[0]), 'Telegram is not receiving messages for this Session: the Bot Token was rejected. It will not retry until you fix it in Session Profile → Telegram.');
act(() => t.unmount());
console.log('P317 Telegram listener reminder: ok');
