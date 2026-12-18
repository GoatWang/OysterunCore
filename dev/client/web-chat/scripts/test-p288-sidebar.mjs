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
import { formatHostActionError, translateHostErrorToUserMessage } from '../../../../host-service/user-error-translation.mjs';
const bellEvents = [];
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
const documentListeners = new Map();
const storage = { getItem: () => null, setItem() {}, removeItem() {} };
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
  requestAnimationFrame(fn) {
    fn();
    return 1;
  },
  addEventListener() {},
  removeEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  innerWidth: 1280,
  innerHeight: 900,
};
let bodySidebarExpanded = false;
const doc = {
  body: {
    classList: {
      toggle(name, force) {
        if (name === 'oysterun-session-sidebar-expanded') bodySidebarExpanded = Boolean(force);
      },
      contains: () => true,
      add() {},
    },
  },
  documentElement: node,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener(type, fn) {
    const listeners = documentListeners.get(type) ?? [];
    listeners.push(fn);
    documentListeners.set(type, listeners);
  },
  removeEventListener(type, fn) {
    documentListeners.set(type, (documentListeners.get(type) ?? []).filter((entry) => entry !== fn));
  },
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
    navigator: { platform: 'MacIntel' },
    console,
    URL,
    Set,
    Symbol,
    Error,
    CSS: { escape: (x) => x },
    Element: class {},
    HTMLElement: class {},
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
      if (id === './OysterunNotificationHistoryModal') return { OysterunNotificationHistoryModal: () => null };
      if (id === './OysterunBugReportModal') return { OysterunBugReportModal: () => null };
      if (id === './OysterunControls') return { OysterunChevron: () => null, OysterunRefreshIcon: () => null };
      throw Error('Unexpected dependency ' + id + ' in ' + file);
    },
  });
  return module.exports;
}
const notice = compile('OysterunNotice.tsx', { '../../../icons/refresh-icon.mjs': refreshIcon });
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
  fetchOysterunBugReportDraft: async () => ({ draft: null }),
  subscribeOysterunBugReportDraftEvent: () => () => {},
  subscribeOysterunSessionData: (fn) => {
    subscriber = fn;
    return () => {};
  },
  markOysterunSessionUnread: async () => markResult,
  getOysterunHostSessionBrowserPath: () => null,
  getOysterunHostSessionChatPathForSession: (id) => `/app/sessions/${id}/chat`,
  getOysterunRouteCHostCurrentWebsiteTarget: async () => null,
  // P682: the shared per-Session Website target store.
  getKnownOysterunRouteCWebsiteTarget: () => ({ known: false }),
  refreshOysterunRouteCWebsiteTarget: async () => undefined,
  subscribeOysterunRouteCWebsiteTarget: () => () => {},
  isOysterunCurrentChatReadOnly: () => false,
  oysterunHostPageErrorText: (err) => (err instanceof Error ? err.message : String(err)),
};
const router = {
  useLocation: () => ({ pathname: '/app/sessions/a/chat', search: '' }),
  useNavigate: () => () => {},
};
const shortcutKeyboard = compile('OysterunShortcutKeyboard.ts', {});
const shortcutPaletteData = compile('shortcutPalette.ts', {
  '../../../session-data/session-tag-groups.mjs': groups,
});
const shortcutController = compile('OysterunShortcutController.tsx', {
  'react-router-dom': router,
  './surfaces/standalone/openWebsiteBrowser': { openWebsiteBrowser() {} },
  './OysterunHostClient': hostClient,
  './device/OysterunDevice': { isOysterunNativeApp: () => false },
  './OysterunHostAuthBoundary': { logoutOysterunHost: async () => {} },
  './OysterunShortcutPalette': { OysterunShortcutPalette: () => null },
  './sessionRowActions': { runSessionLifecycleAction: async () => ({}) },
  './shortcutPalette': shortcutPaletteData,
  './messageSearchPaths': compile('messageSearchPaths.ts', {}),
  './shortcutReference': { isOysterunShortcutReferenceKey: () => false },
  './OysterunTimelineKeyboard': {
    OYSTERUN_FOCUS_MESSAGES_EVENT: 'oysterun-focus-messages',
    OYSTERUN_JUMP_TO_LATEST_EVENT: 'oysterun-jump-latest',
  },
  './OysterunShortcutKeyboard': shortcutKeyboard,
});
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
  './oysterunUserError': {
    oysterunHostActionErrorText: formatHostActionError,
    oysterunTranslateUserError: translateHostErrorToUserMessage,
  },
  './OysterunNotificationHistory': {
    recordOysterunNotificationHistory: (event) => bellEvents.push(event),
  },
  './sessionSwitcherError.mjs': sessionSwitcherError,
  // P429: the shared Sessions page row actions.
  './sessionRowActions': compile('sessionRowActions.tsx', { './OysterunHostClient': hostClient }),
  // P398: the Search all Sessions magnifier.
  './messageSearchPaths': compile('messageSearchPaths.ts', {}),
  './OysterunShellNotice': { OysterunShellNoticeRegion: () => null },
  './OysterunNotice': notice,
  './OysterunTransitionNotice': transition,
  './useOysterunActionNotice': action,
  // P317 additions, outside this suite's scope: the Chat-only Telegram reminder.
  'react-router-dom': router,
  './OysterunTelegramListenerReminder': { OysterunTelegramListenerReminder: () => null },
  // P361 restore rows in the sidebar (P421 Q-D "B").
  '../../../session-data/desired-open-running.mjs': desiredOpen,
  './OysterunShortcutController': shortcutController,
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
const makeRow = (id) => ({
  session_id: id,
  session_name: 'Session ' + id,
  kind: 'running',
  running: true,
  runtime: 'codex',
  model: 'gpt-6.1-sol',
  agent_folder: '/task/' + id,
  provider_lifecycle_active: id === 'b',
  has_unread_completed_message: false,
  latest_completed_event_id: 'event-' + id,
  matrix_room_id: 'room-' + id,
  tags: [],
});
const projection = {
  core_status: 'ready',
  decoration_status: 'ready',
  session_rows: [makeRow('a'), makeRow('b')],
  previews: [],
};
function deferred() {
  let resolve, reject;
  const promise = new Promise((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}
const base = {
  currentSessionId: 'a',
  onSelectSession: (id) => selected.push(id),
  transitionPending: false,
  transitionError: null,
  transitionOperationId: 4,
  onRetryTransition: () => retries++,
};
const element = (p) =>
  React.createElement(
    shell.OysterunSessionShellProvider,
    { ...base, ...p },
    React.createElement(shell.OysterunSessionSwitcher, { currentSessionId: 'a' }),
    React.createElement(shell.OysterunSessionOpeningStatus),
    React.createElement(shell.OysterunSessionOpeningRetry)
  );
const match = (t, p) =>
  t.root.findAll(
    (n) => typeof n.type === 'string' && Object.entries(p).every(([k, v]) => n.props[k] === v)
  );
const button = (t, label) => match(t, { 'aria-label': label }).find((n) => n.type === 'button');
const text = (n) => n.children.map((x) => (typeof x === 'string' ? x : text(x))).join('');
async function mount(p = {}) {
  let t;
  const sidebarNodes = new Map();
  const sidebarNode = (key) => {
    if (sidebarNodes.has(key)) return sidebarNodes.get(key);
    const attributes = new Map([['data-oysterun-sidebar-item', key]]);
    const mock = {
      ...node,
      getAttribute: (name) => attributes.get(name) ?? null,
      hasAttribute: (name) => attributes.has(name),
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: (name) => attributes.delete(name),
      focus() {
        doc.activeElement = mock;
      },
      scrollIntoView() {},
    };
    sidebarNodes.set(key, mock);
    return mock;
  };
  await act(async () => {
    t = TestRenderer.create(element(p), {
      createNodeMock: (element) => {
        const key = element.props['data-oysterun-sidebar-item'];
        if (!key && element.props['data-testid'] !== 'oysterun-session-switcher-drawer') return node;
        const mock = key ? sidebarNode(key) : {
          ...node,
          querySelector(selector) {
            const found = /data-oysterun-sidebar-item="([^"]+)"/.exec(selector)?.[1];
            return found ? sidebarNode(found) : null;
          },
        };
        return mock;
      },
    });
    t.sidebarNodes = sidebarNodes;
    t.sidebarNode = sidebarNode;
  });
  return t;
}
async function settle(fn) {
  await act(async () => {
    fn();
    await Promise.resolve();
  });
}
function close(t) {
  act(() => t.unmount());
}

// P546 B14: the shortcut changes an already pointer-focused current row into
// keyboard mode. This mounts the production sidebar and shortcut controller;
// no source-text assertion stands in for the interaction.
screen = 'desktop';
metadata = async () => projection;
decoration = async () => projection;
let shortcutTree = await mount();
const shortcutDrawer = match(shortcutTree, {
  'data-testid': 'oysterun-session-switcher-drawer',
})[0];
const currentRowNode = shortcutTree.sidebarNode('session:a');
assert.ok(currentRowNode, 'the mounted current Session row owns a DOM node');
await settle(() => {
  doc.activeElement = currentRowNode;
  shortcutDrawer.props.onPointerDownCapture();
  shortcutDrawer.props.onFocusCapture({ target: currentRowNode });
});
assert.equal(doc.activeElement, currentRowNode, 'the pointer click leaves focus on the current row');
const shortcutEvent = {
  altKey: false,
  code: 'KeyE',
  ctrlKey: false,
  defaultPrevented: false,
  isComposing: false,
  key: 'e',
  keyCode: 69,
  metaKey: true,
  repeat: false,
  shiftKey: true,
  target: currentRowNode,
  preventDefault() { this.defaultPrevented = true; },
  stopPropagation() {},
};
await settle(() => {
  for (const listener of documentListeners.get('keydown') ?? []) listener(shortcutEvent);
});
assert.equal(shortcutEvent.defaultPrevented, true, 'the real Cmd+Shift+E handler accepted the shortcut');
assert.equal(doc.activeElement, currentRowNode, 'focus remains in the list when the current row was already focused');
await settle(() => subscriber({ ...projection, session_rows: [makeRow('b'), makeRow('a')] }));
assert.deepEqual(
  match(shortcutTree, { 'data-oysterun-session-row-main': 'true' }).map(
    (entry) => entry.props['data-oysterun-sidebar-item']
  ),
  ['session:a', 'session:b'],
  'P459 holds the visible order after Cmd+Shift+E even without a second focus event'
);
close(shortcutTree);
doc.activeElement = null;
console.log('PASS P546 pointer click then Cmd+Shift+E starts the P459 hold on an already-focused row');

for (const list of ['ready', 'busy', 'failed'])
  for (const opening of ['idle', 'busy', 'failed']) {
    screen = 'desktop';
    const d = deferred();
    metadata =
      list === 'busy'
        ? () => d.promise
        : list === 'failed'
        ? async () => {
            throw Error('Failed to fetch');
          }
        : async () => projection;
    decoration = async () => projection;
    const p = {
      transitionPending: opening === 'busy',
      transitionError: opening === 'failed' ? 'Real bootstrap cause' : null,
    };
    const t = await mount(p);
    assert.equal(match(t, { 'aria-label': 'Refresh Sessions list' }).length, 1);
    assert.equal(
      match(t, { 'data-oysterun-collection-error-owner': 'collection' }).length,
      list === 'failed' ? 1 : 0
    );
    assert.equal(match(t, { 'aria-label': 'Opening Session failed' }).length, 0,
      'Owner correction removes only the Chat title failure pill');
    assert.equal(match(t, { 'aria-label': 'Opening Session' }).length,
      opening === 'busy' ? 1 : 0, 'pending title spinner remains');
    const notices = match(t, {
      'data-oysterun-session-transition-state': opening === 'failed' ? 'failed' : 'pending',
    });
    assert.equal(
      notices.length,
      opening === 'idle' ? 0 : 1,
      'exactly one Opening notice for ' + list + '/' + opening
    );
    assert.equal(
      match(t, { 'data-testid': 'oysterun-session-switcher-row-a' }).length,
      list === 'ready' ? 1 : 0,
      'initial failure/busy has no invented rows'
    );
    assert.equal(
      match(t, { 'aria-label': 'Retry opening Session' }).length,
      opening === 'failed' ? 1 : 0
    );
    if (opening === 'failed') {
      const a = readCalls;
      act(() => button(t, 'Retry opening Session').props.onClick());
      assert.equal(readCalls, a, 'opening Retry cannot refresh collection');
    }
    if (list === 'busy') await settle(() => d.resolve(projection));
    close(t);
  }
console.log(
  'PASS9 independent actual Shell combinations: single notice, exact owners, initial no rows'
);
metadata = async () => projection;
decoration = async () => projection;
screen = 'desktop';
let t = await mount();
const oldRows = match(t, { 'data-testid': 'oysterun-session-switcher-row-a' }).length;
metadata = async () => {
  throw Error('Failed to fetch');
};
await settle(() => button(t, 'Refresh Sessions list').props.onClick());
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-row-a' }).length, oldRows);
assert.equal(
  match(t, { 'data-oysterun-notice-owner': 'collection' }).length,
  0,
  'short cause belongs only to title'
);
assert.equal(
  text(match(t, { 'data-oysterun-collection-error-owner': 'collection' })[0]),
  'Failed to fetch'
);
metadata = async () => projection;
decoration = async () => {
  throw Error('Failed to fetch');
};
const bellCountBeforeActivityFail = bellEvents.length;
await settle(() => button(t, 'Refresh Sessions list').props.onClick());
assert.equal(
  text(match(t, { 'data-oysterun-collection-error-owner': 'activity' })[0]),
  'Activity failed'
);
assert.equal(
  text(match(t, { className: 'oysterun-notice-message' })[0]),
  "Couldn't update Session status (Failed to fetch). Check your connection and try again."
);
// P821 H5 (Owner Q4 = A): new Activity failure syncs once to P816 bell with error:<message> dedupeKey.
assert.equal(bellEvents.length, bellCountBeforeActivityFail + 1);
assert.equal(
  bellEvents[bellEvents.length - 1].message,
  "Couldn't update Session status (Failed to fetch). Check your connection and try again."
);
assert.equal(bellEvents[bellEvents.length - 1].error, true);
assert.equal(
  bellEvents[bellEvents.length - 1].dedupeKey,
  "error:Couldn't update Session status (Failed to fetch). Check your connection and try again."
);
// Dismiss survives drawer close + reopen and same-cause background auto-retry without flooding P816 bell.
await settle(() => button(t, 'Dismiss Sessions collection error').props.onClick());
assert.equal(match(t, { className: 'oysterun-notice-message' }).length, 0);
await settle(() => button(t, 'Close Session switcher').props.onClick());
await settle(() => button(t, 'Open sidebar').props.onClick());
assert.equal(
  match(t, { className: 'oysterun-notice-message' }).length,
  0,
  'dismissed same-cause activity notice must not re-pop after drawer close/reopen'
);
assert.equal(
  bellEvents.length,
  bellCountBeforeActivityFail + 1,
  'same-cause background retry must not flood P816 bell'
);
await settle(() =>
  subscriber({ ...projection, core_status: 'ready', decoration_status: 'failed' })
);
assert.equal(
  match(t, { 'data-oysterun-collection-error-owner': 'activity' }).length,
  1,
  'activity failure stays visible while background activity reads still fail'
);
await settle(() => subscriber(projection));
assert.equal(
  match(t, { 'data-oysterun-collection-error-owner': 'activity' }).length,
  0,
  'successful background activity refresh clears the activity failure without a click'
);
metadata = async () => {
  throw Error('Long actual collection failure');
};
await settle(() => button(t, 'Refresh Sessions list').props.onClick());
assert.equal(
  text(match(t, { 'data-oysterun-collection-error-owner': 'collection' })[0]),
  'Load failed'
);
assert.equal(
  text(match(t, { className: 'oysterun-notice-message' })[0]),
  'Long actual collection failure'
);
await settle(() =>
  subscriber({ ...projection, core_status: 'failed', decoration_status: 'ready' })
);
assert.equal(
  match(t, { 'data-oysterun-collection-error-owner': 'collection' }).length,
  1,
  'activity recovery does not clear a Session-list failure'
);
await settle(() =>
  subscriber({ ...projection, core_status: 'ready', decoration_status: 'failed' })
);
assert.equal(
  match(t, { 'data-oysterun-collection-error-owner': 'collection' }).length,
  0,
  'core recovery clears a Session-list failure even while activity reads fail'
);
console.log(
  'PASS retained rows, error provenance, background recovery ownership, list Retry owner'
);
close(t);
// Shared dismissal survives moving the same operation through phone drawer.
screen = 'phone';
metadata = async () => projection;
decoration = async () => projection;
t = await mount({ transitionPending: true });
assert.equal(match(t, { 'data-testid': 'oysterun-session-transition-notice' }).length, 1);
act(() => button(t, 'Dismiss Session transition notice').props.onClick());
act(() => button(t, 'Open sidebar').props.onClick());
assert.equal(
  match(t, { 'data-oysterun-session-transition-state': 'pending' }).length,
  0,
  'dismissal survives relocation'
);
await settle(() =>
  t.update(element({ transitionPending: false, transitionError: 'Actual later failure' }))
);
assert.equal(match(t, { 'data-testid': 'oysterun-drawer-transition-notice' }).length, 1);
assert.equal(match(t, { 'data-testid': 'oysterun-session-transition-notice' }).length, 0);
act(() => button(t, 'Dismiss drawer transition notice').props.onClick());
act(() => button(t, 'Close Session switcher').props.onClick());
assert.equal(
  match(t, { 'data-oysterun-session-transition-state': 'failed' }).length,
  0,
  'failure dismissal survives drawer close'
);
await settle(() => t.update(element({ transitionPending: true, transitionOperationId: 5 })));
assert.equal(
  match(t, { 'data-testid': 'oysterun-session-transition-notice' }).length,
  1,
  'new intent resurfaces'
);
console.log('PASS same-operation pending dismiss/later cause resurfacing and relocation identity');
close(t);
// P293 supersedes only equivalent current-row close: production handler must preserve presentation.
screen = 'desktop';
metadata = async () => projection;
t = await mount();
selected = [];
act(() => match(t, { 'aria-current': 'page' })[0].props.onClick());
assert.equal(selected.length, 0);
assert.equal(
  match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length,
  1,
  'P293 equivalent current row retains the open sidebar'
);
// Repeat with an event-focused URL and an existing pending transaction. The row
// never reaches onSelectSession, so it does not cancel/retry the transaction owner.
const timerCount = timers.length;
browser.location.search = '?focus_event_id=actual-message';
for (let i = 0; i < 3; i++) {
  act(() => match(t, { 'aria-current': 'page' })[0].props.onClick());
  assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 1);
}
assert.equal(timers.length, timerCount, 'current row must not schedule trigger focus');
await settle(() => t.update(element({ transitionPending: true, transitionOperationId: 99 })));
act(() => match(t, { 'aria-current': 'page' })[0].props.onClick());
assert.equal(selected.length, 0, 'committed current row does not change the pending transaction');
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 1);
assert.equal(match(t, { 'data-oysterun-session-transition-state': 'pending' }).length, 1);
browser.location.search = '';
act(() =>
  match(t, { 'data-testid': 'oysterun-session-switcher-row-b' })[0]
    .find((n) => n.type === 'button' && n.props['aria-disabled'] === 'false')
    .props.onClick()
);
assert.deepEqual(selected, ['b']);
assert.ok(
  t.root
    .findAll((n) => n.type === 'span' && n.props.role === 'status')
    .some((n) => text(n) === 'Typing')
);
console.log('PASS P293 current-row preservation/pending owner, different Session intent and distinct Typing/Current owners');
close(t);
// Stale collection response remains generation guarded.
const stale = deferred();
metadata = () => stale.promise;
t = await mount();
metadata = async () => projection;
await settle(() => button(t, 'Refresh Sessions list').props.onClick());
await settle(() => stale.reject(Error('stale error')));
assert.equal(match(t, { 'data-oysterun-collection-error-owner': 'collection' }).length, 0);
close(t);
console.log('PASS stale generation cannot replace newer list result');

// Closing invalidates busy presentation while the existing request keeps its lifecycle.
metadata = async () => projection;
const pendingActivity = deferred();
decoration = () => pendingActivity.promise;
t = await mount();
assert.equal(match(t, { 'aria-label': 'Updating Session activity' }).length, 1);
act(() => button(t, 'Close Session switcher').props.onClick());
act(() => button(t, 'Open sidebar').props.onClick());
assert.equal(match(t, { 'aria-label': 'Updating Session activity' }).length, 0);
await settle(() => pendingActivity.reject(Error('obsolete activity failure')));
assert.equal(match(t, { 'data-oysterun-collection-error-owner': 'activity' }).length, 0);
close(t);
console.log(
  'PASS close/reopen clears obsolete busy display without accepting late activity failure'
);

// Phone uses the same production button handler; explicit close stays separate.
screen = 'phone';
metadata = async () => projection;
decoration = async () => projection;
t = await mount();
act(() => button(t, 'Open sidebar').props.onClick());
selected = [];
const phoneTimers = timers.length;
act(() => match(t, { 'aria-current': 'page' })[0].props.onClick());
// R1109 walk fix (P488 B1/A1): the open Session's row closes the phone overlay
// like any other row; it does not navigate and schedules no focus return.
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 0);
assert.equal(timers.length, phoneTimers);
assert.deepEqual(selected, []);
act(() => button(t, 'Open sidebar').props.onClick());
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 1);
act(() => button(t, 'Close Session switcher').props.onClick());
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 0);
close(t);
console.log('PASS P293 phone current-row no-op and explicit close preserved');

// P770: below 660px (tablet 659px) stays overlay drawer; >= 660px (660px, 669px Duo portrait, 924px)
// pins beside Chat without backdrop, sets body.oysterun-session-sidebar-expanded, and collapses cleanly.
screen = 'tablet';
browser.innerWidth = 659;
browser.innerHeight = 900;
t = await mount();
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 0);
assert.equal(bodySidebarExpanded, false);
act(() => button(t, 'Open sidebar').props.onClick());
let drawer = match(t, { 'data-testid': 'oysterun-session-switcher-drawer' })[0];
assert.equal(drawer.props['data-oysterun-session-switcher-presentation'], 'phone-overlay');
assert.equal(drawer.props['data-oysterun-session-switcher-backdrop'], 'true');
assert.equal(bodySidebarExpanded, false);
close(t);

browser.innerWidth = 660;
browser.innerHeight = 900;
t = await mount();
drawer = match(t, { 'data-testid': 'oysterun-session-switcher-drawer' })[0];
assert.equal(drawer.props['data-oysterun-session-switcher-presentation'], 'desktop-sidebar');
assert.equal(drawer.props['data-oysterun-session-switcher-backdrop'], 'false');
assert.equal(bodySidebarExpanded, true);
// Collapsing pinned sidebar removes expanded class and lets Chat occupy full width; reopening restores it.
act(() => button(t, 'Collapse sidebar').props.onClick());
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 0);
assert.equal(bodySidebarExpanded, false);
act(() => button(t, 'Open sidebar').props.onClick());
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 1);
assert.equal(bodySidebarExpanded, true);
close(t);

// Height <= 479px keeps overlay drawer even when width >= 660px.
browser.innerWidth = 844;
browser.innerHeight = 479;
t = await mount();
assert.equal(match(t, { 'data-testid': 'oysterun-session-switcher-drawer' }).length, 0);
act(() => button(t, 'Open sidebar').props.onClick());
drawer = match(t, { 'data-testid': 'oysterun-session-switcher-drawer' })[0];
assert.equal(drawer.props['data-oysterun-session-switcher-presentation'], 'phone-overlay');
assert.equal(bodySidebarExpanded, false);
close(t);
browser.innerWidth = 1280;
browser.innerHeight = 900;
console.log('PASS P770 pinned sidebar threshold (659 vs 660, height <= 479, collapse/expand)');
