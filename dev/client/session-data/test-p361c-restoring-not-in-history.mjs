// P361 follow-up (Owner 2026-10-23 A), moved to the sidebar by P421 (Owner
// Q-D "B", 2026-11-13): while a Host restart restores Sessions, each one still
// restoring shows once as "Restoring…" at the bottom of Running Sessions (after
// the running rows and tag groups, before Stopped) and stays out of
// Stopped; a Session the Host could not restore shows "Restore failed" in Stopped.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const requireWebChat = createRequire(new URL('../web-chat/package.json', import.meta.url));
const React = requireWebChat('react');
const TestRenderer = requireWebChat('react-test-renderer');
const { act } = TestRenderer;
const ts = requireWebChat('typescript');
const classNames = requireWebChat('classnames');
import * as groups from './session-tag-groups.mjs';
import * as sidebarNavigation from './session-sidebar-navigation.mjs';
import * as desiredOpen from './desired-open-running.mjs';
import * as state from '../connectivity/session-switcher-state.mjs';
import * as navigation from '../connectivity/session-navigation-intent.mjs';
import * as menu from './session-action-menu-interaction.mjs';
import * as lifetime from './session-notice-lifetime.mjs';
import * as postStop from './post-stop-navigation.mjs';
import * as refreshIcon from '../icons/refresh-icon.mjs';
import * as sessionSwitcherError from '../web-chat/src/oysterun/sessionSwitcherError.mjs';
// P781: the Relay traffic-limit helpers (oysterunTrafficLimit.ts); a refused request is not part of this test.
const P781_TRAFFIC_LIMIT_STUB = { OYSTERUN_TRAFFIC_LIMIT_EVENT: 'oysterun-traffic-limit-reached', OYSTERUN_TRAFFIC_LIMIT_MESSAGE: 'Oysterun traffic limit reached.', OYSTERUN_TRAFFIC_LIMIT_TITLE: 'Oysterun traffic limit reached', OYSTERUN_TRAFFIC_LIMIT_TEXT: '', isOysterunTrafficLimitError: () => false, throwIfOysterunTrafficLimit: () => undefined };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web-chat/src/oysterun');
let fixture;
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
// P459: Stopped starts closed; these cases read its rows.
const stored = new Map([
  ['oysterun.session_tag_expansion.v1:' + encodeURIComponent('https://host.example'), JSON.stringify({ '\u0000stopped': true })],
]);
const storage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: (k) => stored.delete(k) };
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
      if (id === './OysterunInAppNavigation') return { reopenOysterunSessionChat: () => {}, openOysterunAppPath: () => {} };
      // P591: the readable restore-failure tag (same rule as OysterunRestoreFailureText.ts).
      if (id === './OysterunRestoreFailureText') return { oysterunRestoreFailureTag: (reason, confirmed) =>
        reason === 'provider_runtime_exited_suspected_out_of_memory' ? (confirmed === true ? 'Out of memory' : 'Suspected out of memory') : 'Restore failed' };
      if (id === './OysterunStoppedSessions') return { readOysterunStoppedSessions: async () => [], readOysterunStoppedSessionPreviews: async () => new Map(), whenOysterunConnectionSettled: async () => {}, withOysterunStoppedSessionPreview: (row) => row };
      if (id === './OysterunNotificationHistory') return { recordOysterunNotificationHistory: () => {} };
      if (id === './oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (id === './OysterunNotificationHistoryModal') return { OysterunNotificationHistoryModal: () => null };
      if (id === './OysterunBugReportModal') return { OysterunBugReportModal: () => null };
      if (id === './OysterunControls') return { OysterunChevron: () => null, OysterunRefreshIcon: () => null };
      if (id === './oysterunTrafficLimit' || id === '../../oysterunTrafficLimit') return P781_TRAFFIC_LIMIT_STUB;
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
  '../../../provider-avatars/provider-avatar.mjs': providerAvatars,
  '../../../icons/refresh-icon.mjs': refreshIcon,
  // P343: the shell shares its Session switch with Session surfaces.
  './OysterunSessionSelect': compile('OysterunSessionSelect.tsx', {}),
  // P489: the keyboard focus ring marker.
  './OysterunSidebarKeyboardFocus': compile('OysterunSidebarKeyboardFocus.ts', {}),
  // P770 (640fc4223): the real layout rule decides when the sidebar is pinned beside Chat.
  './device/OysterunDevicePolicy': compile('device/OysterunDevicePolicy.ts', {}),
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
    ScreenSize: { Desktop: 'desktop' },
    useScreenSizeContext: () => screen,
  },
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
  // P317 additions, outside this suite's scope: the Chat-only Telegram reminder.
  'react-router-dom': {
    useLocation: () => ({ pathname: '/app/sessions/a/chat' }),
    useNavigate: () => () => {},
  },
  './OysterunTelegramListenerReminder': { OysterunTelegramListenerReminder: () => null },
  '../../../session-data/desired-open-running.mjs': desiredOpen,
  // P361 fixtures: the Host's restore and its stopped list.
  './OysterunStoppedSessions': {
    readOysterunDesiredOpenRestore: async () => fixture.restore,
    readOysterunStoppedSessions: async () => fixture.history,
    readOysterunStoppedSessionPreviews: async () => new Map(),
    whenOysterunConnectionSettled: async () => {},
    withOysterunStoppedSessionPreview: (row) => row,
  },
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

const base = {
  agent_id: 'a', tags: [], agent_folder: '/synthetic/a', runtime: 'codex', model: 'synthetic',
  started_at: null, last_active_at: null, resume_supported: true, resume_unavailable_reason: null,
  restore_failed: false, restore_failed_reason: null, manual_start_supported: false,
  manual_start_setup_reason: null, has_unread_completed_message: false, latest_completed_event_id: null,
  matrix_room_id: null, provider_lifecycle_active: false,
};
const running = (id) => ({ ...base, kind: 'running', session_id: id, session_name: `Session ${id}`, running: true });
const history = (id, failedReason = null) => ({
  ...base, kind: 'history', session_id: id, session_name: `Session ${id}`, running: false,
  restore_failed: Boolean(failedReason), restore_failed_reason: failedReason,
});
const ids = ['timeout', 'exited', 'folder', 'slow'];
const restoring = (states) => ({
  status: 'restoring', running: true, completed_at: null,
  sessions: ids.map((id) => ({
    session_id: id, session_name: `Session ${id}`, agent_id: 'a', agent_folder: '/synthetic/a',
    provider: 'codex', model: 'synthetic', state: states[id] || 'restoring',
  })),
});
const projection = (rows) => ({
  core_status: 'ready', decoration_status: 'ready', session_rows: rows, previews: [], stopped_count: rows.filter((r) => r.kind === 'history').length,
});
async function mountShell(next) {
  fixture = next;
  metadata = async () => fixture.view;
  decoration = async () => fixture.view;
  let t;
  await act(async () => {
    t = TestRenderer.create(
      React.createElement(shell.OysterunSessionShellProvider, {
        currentSessionId: '', onSelectSession() {}, transitionPending: false,
      }, null),
      { createNodeMock: () => node }
    );
  });
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); });
  return t;
}
const restoringRows = (t, id) => t.root.findAll((n) => typeof n.type === 'string' && n.props['data-desired-open-session-id'] === id);
const stoppedRow = (t, id) => t.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === `oysterun-session-switcher-row-${id}` && n.props['data-oysterun-session-kind'] === 'history');
const runningRow = (t, id) => t.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === `oysterun-session-switcher-row-${id}` && n.props['data-oysterun-session-kind'] === 'running');
const text = (n) => n.children.map((x) => (typeof x === 'string' ? x : text(x))).join('');

{
  const t = await mountShell({
    restore: restoring({ timeout: 'pending', folder: 'pending' }),
    history: ids.map((id) => history(id)),
    view: projection(ids.map((id) => history(id))),
  });
  for (const id of ids) {
    assert.equal(restoringRows(t, id).length, 1, `${id} keeps one Restoring… row`);
    assert.match(text(restoringRows(t, id)[0]), /Restoring…/);
    assert.equal(stoppedRow(t, id).length, 0, `${id} is absent from Stopped while restoring`);
  }
  act(() => t.unmount());
  console.log('PASS P361 sidebar shows each restoring Session once and keeps it out of Stopped');
}

{
  // Position: running rows, then tag groups, then Restoring…, then Stopped.
  const tagged = { ...running('tagged'), tags: ['Work'] };
  const rows = [running('live'), tagged, history('old')];
  const t = await mountShell({
    restore: restoring({}), history: [history('old')], view: projection(rows),
  });
  const order = t.root
    .findAll((n) => typeof n.type === 'string' && (
      n.props['data-desired-open-session-id'] ||
      n.props['data-oysterun-session-tag-group-toggle'] ||
      n.props['data-oysterun-session-stopped-group'] ||
      (typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('oysterun-session-switcher-row-') && n.props['data-oysterun-session-kind'] === 'running')
    ))
    .map((n) => n.props['data-desired-open-session-id'] ? 'restoring'
      : n.props['data-oysterun-session-tag-group-toggle'] ? 'group'
      : n.props['data-oysterun-session-stopped-group'] ? 'stopped' : 'running');
  const lastRunningAt = Math.max(order.lastIndexOf('running'), order.lastIndexOf('group'));
  assert.ok(lastRunningAt >= 0 && order.indexOf('restoring') > lastRunningAt, `Restoring… after the running rows and groups: ${order}`);
  assert.ok(order.lastIndexOf('restoring') < order.indexOf('stopped'), `Restoring… before Stopped: ${order}`);
  act(() => t.unmount());
  console.log('PASS P361 Restoring… rows sit at the bottom of Running Sessions, before Stopped');
}

{
  const t = await mountShell({
    restore: restoring({}), history: ids.map((id) => history(id)), view: projection(ids.map((id) => history(id))),
  });
  const states = { timeout: 'failed', exited: 'failed', folder: 'failed', slow: 'ready' };
  const rows = [running('slow'), history('timeout', 'restore_timeout'), history('exited', 'provider_runtime_exited'), history('folder', 'agent_folder_missing')];
  fixture = { restore: restoring(states), history: rows.slice(1), view: projection(rows) };
  await act(async () => { subscriber(fixture.view); });
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); });
  for (const id of ['timeout', 'exited', 'folder']) {
    assert.equal(restoringRows(t, id).length, 0);
    assert.equal(stoppedRow(t, id).length, 1, `${id} is in Stopped after failing`);
    assert.match(text(stoppedRow(t, id)[0]), /Restore failed/);
  }
  assert.equal(restoringRows(t, 'slow').length, 0);
  assert.equal(stoppedRow(t, 'slow').length, 0);
  assert.equal(runningRow(t, 'slow').length, 1);
  act(() => t.unmount());
  console.log('PASS P361 sidebar moves failures to Stopped with Restore failed and ready ones to Running');
}

{
  const t = await mountShell({
    restore: { ...restoring({}), status: 'completed', running: false, completed_at: '2026-10-22T00:10:00.000Z' },
    history: [history('timeout')], view: projection([history('timeout')]),
  });
  assert.equal(t.root.findAll((n) => typeof n.type === 'string' && n.props['data-desired-open-session-id']).length, 0, 'no Restoring… row once the restore completed');
  act(() => t.unmount());
  console.log('PASS P361 no Restoring… rows outside a running restore');
}
