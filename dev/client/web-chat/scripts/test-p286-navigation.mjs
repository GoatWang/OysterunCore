import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as router from 'react-router-dom';
import ts from 'typescript';
import { oysterunSharedModules } from './p732-shared-modules.mjs';
const P732 = oysterunSharedModules(React);
// Mount actual production owners with the real router. Inject only peripheral
// data/connection dependencies; document navigation is an observed separate sink.
const root = process.env.P286_WEB_ROOT
  ? resolve(process.env.P286_WEB_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assigned = [];
const browser = {
  location: { origin: 'https://host.example', assign: (p) => assigned.push(p) },
  localStorage: { removeItem() {} },
};
function compile(path, deps = {}) {
  const filename = resolve(root, 'src', path);
  const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(output, {
    module,
    exports: module.exports,
    window: browser,
    document: {},
    navigator: { clipboard: {} },
    URL,
    URLSearchParams,
    console,
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-router-dom') return router;
      if (id === './device/OysterunDevice' || id === '../../device/OysterunDevice') return {
        isOysterunNativeApp: () => browser.Capacitor?.isNativePlatform?.() === true,
        isOysterunIOSApp: () => browser.Capacitor?.isNativePlatform?.() === true && browser.Capacitor?.getPlatform?.() === 'ios',
      };
      if (id.endsWith('.css')) return {};
      if (id in deps) return deps[id];
      if (id === '../../oysterunUserError' || id === '../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
      throw Error(`Unexpected ${id} in ${path}`);
    },
  });
  return module.exports;
}
async function mount(component, path, persistent = false) {
  assigned.length = 0;
  const history = router.createMemoryRouter(
    persistent
      ? [{ path: '*', element: component }]
      : [
          { path: path.split('?')[0], element: component },
          { path: '*', element: React.createElement('div') },
        ],
    { initialEntries: [path] }
  );
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(router.RouterProvider, { router: history }));
  });
  return {
    tree,
    history,
    close() {
      act(() => tree.unmount());
      history.dispose();
    },
  };
}
const box = ({ children }) => React.createElement('div', null, children);
const folds = {
  Box: box,
  Icon: () => null,
  Icons: {},
  Text: box,
  Scroll: React.forwardRef((props, ref) => box(props)),
  IconButton: (p) => React.createElement('button', p),
};
const chat = '/app/sessions/session-a/chat';
let target = chat;
const searchDeps = {
  folds,
  '../../../components/page': {
    Page: box,
    PageContent: box,
    PageContentCenter: box,
    PageHeader: box,
  },
  '../../../features/message-search': { MessageSearch: () => null },
  './useHomeRooms': { useHomeRooms: () => [] },
  '../../../hooks/useScreenSize': {
    ScreenSize: { Mobile: 'mobile' },
    useScreenSizeContext: () => 'desktop',
  },
  '../../../components/BackRouteHandler': { BackRouteHandler: () => null },
  '../../../../oysterun/OysterunHostClient': { getOysterunHostSessionChatPath: () => target },
  jotai: { useAtomValue: () => ({}) },
  '../../../hooks/useSpace': { useSpace: () => ({ roomId: '!space', name: 'Space' }) },
  '../../../state/hooks/roomList': {
    useSpaceChildren: () => [],
    useRecursiveChildRoomScopeFactory: () => () => [],
  },
  '../../../state/room-list/roomList': { allRoomsAtom: {} },
  '../../../state/mDirectList': { mDirectAtom: {} },
  '../../../state/room/roomToParents': { roomToParentsAtom: {} },
  '../../../hooks/useMatrixClient': { useMatrixClient: () => ({}) },
};
for (const [directory, name] of [
  ['home', 'HomeSearch'],
  ['space', 'SpaceSearch'],
]) {
  const Search = compile(`app/pages/client/${directory}/Search.tsx`, searchDeps)[name];
  const view = await mount(
    React.createElement(Search),
    `/${directory}/search?session_id=session-a`
  );
  await act(async () =>
    view.tree.root
      .findByProps({ 'data-testid': 'oysterun-routec-search-previous-page' })
      .props.onClick()
  );
  assert.equal(view.history.state.location.pathname, chat);
  assert.deepEqual(assigned, []);
  await act(async () => view.history.navigate(-1));
  assert.equal(view.history.state.location.pathname, `/${directory}/search`);
  view.close();
  target = null;
  const absent = await mount(React.createElement(Search), `/${directory}/search`);
  assert.equal(
    absent.tree.root.findAllByProps({ 'data-testid': 'oysterun-routec-search-previous-page' })
      .length,
    0
  );
  absent.close();
  target = chat;
  console.log(`PASS mounted ${name}: return/history, no document load, absent Host target`);
}
const feedback = {
  createHostConnectionFeedbackController: () => ({ handleStatus() {}, close() {} }),
  createPageRefreshController: () => ({ request() {}, close() {} }),
};
const feed = { subscribeMailChanges: () => () => {} };
const host = {
  requestOysterunSessionSurface: async () => ({ unread_count: 0 }),
  // P587: Mail reads the Session list for provider avatars.
  getOysterunSessionDataSnapshot: () => ({ core_status: 'ready', session_rows: [] }),
  subscribeOysterunSessionData: () => () => {},
  refreshOysterunSessionMetadata: async () => undefined,
};
// P421: Mail, Web and Explorer start with the shared sidebar toggle; their
// bottom tabs and ☰ menus are gone (the sidebar block opens every page).
const sidebarToggle = {
  OysterunPageSidebarToggle: () =>
    React.createElement('button', { 'aria-label': 'Open sidebar', 'data-oysterun-sidebar-toggle': 'true' }),
};
const common = {
  '../../../../../connectivity/host-connection-feedback.mjs': feedback,
  '../../../../../connectivity/managed-host-browser.mjs': {
    subscribeManagedHostConnectionStatus: () => () => {},
  },
  '../../OysterunHostClient': host,
  '../../OysterunSessionSwitcher': sidebarToggle,
  '../../OysterunPageTitle': { OYSTERUN_CHAT_TITLE_STYLE: {} }, // P526: the Chat title style
};
const { MailSurface } = compile('oysterun/surfaces/mail/MailSurface.tsx', {
  ...common,
  '../../OysterunNotificationRuntime': {},
  '../../OysterunShellNotice': {},
  '../standalone/openWebsiteBrowser': {},
  './MailNotificationAdapter': feed,
  './OriginalMailConsumer': {},
  // P587: Mail looks up Session providers for its avatars.
  '../../OysterunStoppedSessions': { cachedOysterunStoppedSessions: () => [], readOysterunStoppedSessions: async () => [] },
  // P793: Mail asks the sign-in boundary how to treat a refused request; no request is refused here.
  '../../OysterunHostAuthBoundary': { classifyOysterunHostRequestAuthRejection: async () => 'other' },
  './mailAvatar': { resolveMailAvatar: () => ({ kind: 'oysterun', src: '', label: 'Oysterun', background: null, fit: null }), scheduleProvider: () => '' },
});
const { OriginalStandaloneChrome } = compile(
  'oysterun/surfaces/standalone/OriginalStandaloneChrome.tsx',
  common
);
for (const [component, path] of [
  [React.createElement(MailSurface), '/app/mail'],
  [React.createElement(OriginalStandaloneChrome, { screen: 'web' }), '/app/web'],
]) {
  const view = await mount(component, path);
  assert.equal(view.tree.root.findAllByProps({ 'data-oysterun-sidebar-toggle': 'true' }).length, 1);
  assert.equal(view.tree.root.findAllByProps({ 'aria-label': 'Open menu' }).length, 0);
  assert.equal(
    view.tree.root.findAll(
      (n) => typeof n.props.className === 'string' && /\b(bottom-nav|menu-drawer)\b/.test(n.props.className)
    ).length,
    0
  );
  view.close();
  console.log(`PASS P421 ${path}: sidebar toggle, no bottom tabs or ☰ menu`);
}
let explorerProps;
const explorer = compile('oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx', {
  '../../explorer': {
    ExplorerView: React.forwardRef((p, ref) => {
      explorerProps = p;
      return null;
    }),
  },
  '../../OysterunHostClient': {
    ...host,
    requestOysterunSessionSurface: async () => ({ roots: { default: '/task/agents' } }),
    getOysterunRouteCPathMemory: () => ({}),
    rememberOysterunRouteCExplorerPath() {},
  },
  '../SessionSurfaceStatus': { SessionSurfaceStatus: () => null },
  './ExplorerHostAdapter': { createExplorerHostAdapter: () => ({}) },
  './FolderSessionsEntry': { folderHasRetainedHistory: async () => false },
  '../../OysterunSessionSwitcher': sidebarToggle,
  '../../OysterunShellNotice': { showOysterunShellNotice() {} },
});
const view = await mount(
  React.createElement(explorer.StandaloneExplorerSurface),
  '/app/explorer?path=%2Ftask%2Fagents&q=needle'
);
await act(async () => explorerProps.callbacks.openFilePreview('/task/agents/a #?.md'));
assert.equal(view.history.state.location.pathname, '/app/file-preview');
const params = new URLSearchParams(view.history.state.location.search);
assert.equal(params.get('path'), '/task/agents/a #?.md');
assert.equal(params.get('mode'), 'rendered');
assert.equal(params.get('return_path'), '/app/explorer?path=%2Ftask%2Fagents&q=needle');
assert.deepEqual(assigned, []);
act(() => explorerProps.callbacks.openSessionSetup('/task/agents'));
assert.equal(view.history.state.location.pathname, '/app/session-setup');
assert.equal(new URLSearchParams(view.history.state.location.search).get('folder'), '/task/agents');
assert.deepEqual(assigned, []);
view.close();
console.log('PASS actual Explorer preview path/return encoding and one-document Setup handoff');
console.log('PASS P286 mounted navigation regression suite');

const utility = compile('oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx', {
  '../../OysterunHostClient': host,
  '../../OysterunShellNotice': { showOysterunShellNotice() {} },
  // R1027-OW18: the real App sign-in helpers (no Capacitor in this browser window: no-ops).
  '../../OysterunCapacitorDashboardAuth': compile('oysterun/OysterunCapacitorDashboardAuth.ts'),
  '../../OysterunHostAuthBoundary': { isOysterunHostRequestSignInRejected: async () => false },
  '../SessionSurfaceStatus': { SessionSurfaceStatus: () => null },
  '../../OysterunSessionSwitcher': sidebarToggle,
  '../../OysterunPageTitle': { OYSTERUN_CHAT_TITLE_STYLE: {} }, // P526: the Chat title style
  './ToolDetailLiveAdapter': {},
});
for (const index of [1, 0]) {
  assigned.length = 0;
  browser.history = { state: { idx: index }, length: 1 };
  const history = router.createMemoryRouter(
    [
      { path: '/app/mail', element: React.createElement('div') },
      { path: '/app/sessions', element: React.createElement('div') },
      { path: '/app/change-password', element: React.createElement(utility.ChangePasswordSurface) },
    ],
    { initialEntries: ['/app/mail', '/app/change-password'], initialIndex: 1 }
  );
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(router.RouterProvider, { router: history }));
  });
  await act(async () => tree.root.findByProps({ 'aria-label': 'Back' }).props.onClick());
  if (index > 0) {
    assert.equal(history.state.location.pathname, '/app/mail');
    assert.deepEqual(assigned, []);
  } else {
    // P463: the cold fallback changes page inside the app; no new document.
    assert.equal(history.state.location.pathname, '/app/sessions');
    assert.deepEqual(assigned, []);
  }
  act(() => tree.unmount());
  history.dispose();
}
console.log('PASS mounted Utility Back: router history and cold in-app fallback');

// Compile the actual private workspace owner, then exercise its lifecycle in
// the shared route layout. This catches remounts that final-URL tests miss.
const routerSource = readFileSync(resolve(root, 'src/app/pages/Router.tsx'), 'utf8');
const parsedRouter = ts.createSourceFile(
  'Router.tsx',
  routerSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
const workspaceDeclaration = parsedRouter.statements.find(
  (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'OysterunCleanSessionWorkspaceRoute'
);
assert.ok(workspaceDeclaration);
let mounts = 0,
  unmounts = 0;
const RoomContext = React.createContext(null);
const roomA = { roomId: '!room-a' },
  roomB = { roomId: '!room-b' };
let boundRoom = roomA;
const workspaceModule = { exports: {} };
// R1027-OW22: the shared full-width Host-page container style the route uses.
const hostPageContainerStyle = parsedRouter.statements.find(
  (n) => ts.isVariableStatement(n) && n.getText(parsedRouter).includes('OYSTERUN_HOST_PAGE_CONTAINER_STYLE')
);
assert.ok(hostPageContainerStyle);
const workspaceCode = ts.transpileModule(hostPageContainerStyle.getText(parsedRouter) + '\nexport ' + workspaceDeclaration.getText(parsedRouter), {
  compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
}).outputText;
// R1027-OW20: the real Chat-visit module the workspace route reads.
const chatVisitModule = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(readFileSync(resolve(root, 'src/oysterun/OysterunChatVisitEpoch.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText,
  {
    module: chatVisitModule,
    exports: chatVisitModule.exports,
    URLSearchParams,
    require: (id) => {
      if (id === 'react') return React;
      if (id === '../../oysterunUserError' || id === '../oysterunUserError') return { oysterunTranslateUserError: (e, opts) => (e instanceof Error ? e.message : opts?.fallback || String(e || '')), oysterunHostActionErrorText: (a, e) => `${a}: ${e instanceof Error ? e.message : String(e || '')}` };
      if (/\/(OysterunControls|useOysterunConfirmation)$/.test(id)) return id.endsWith('/OysterunControls') ? P732.controls : P732.confirmation; // P732 shared modules
      throw Error(`Unexpected dependency ${id}`);
    },
  }
);
vm.runInNewContext(workspaceCode, {
  module: workspaceModule,
  exports: workspaceModule.exports,
  React,
  ...chatVisitModule.exports,
  oysterunChatWorkspaceMounted: false,
  useState: React.useState,
  useLocation: router.useLocation,
  Outlet: router.Outlet,
  URLSearchParams,
  isRetainedChatBrowser: (location, id) => location.pathname === '/app/browser' && new URLSearchParams(location.search).get('session_id') === id && new URLSearchParams(location.search).get('source') === 'chat',
  useMatrixClient: () => ({ getRoom: (id) => (id === boundRoom.roomId ? boundRoom : undefined) }),
  isOysterunCleanSessionAppPath: (path) =>
    /^\/app\/sessions\/[^/]+\/(chat|profile|explorer|loop|file-preview)\/?$/.test(path),
  getOysterunHostSessionRouteSearch: () => '?session_id=session-a',
  getOysterunRouteCRoomEntryBindingProof: () => ({ matrix_room_id: boundRoom.roomId, host_session_id: 'session-a' }),
  RoomProvider: RoomContext.Provider,
  IsDirectRoomProvider: ({ children }) => children,
  OysterunRecoveryPage: () => React.createElement('div', null, 'recovery'),
  Room: function Room() {
    const room = React.useContext(RoomContext);
    React.useEffect(() => {
      mounts++;
      return () => unmounts++;
    }, []);
    return React.createElement('div', { 'data-room': room.roomId });
  },
});
const Workspace = workspaceModule.exports.OysterunCleanSessionWorkspaceRoute;
const history = router.createMemoryRouter(
  [
    {
      element: React.createElement(Workspace),
      children: [
        { path: '/app/sessions/:sessionId/chat', element: null },
        {
          path: '/app/sessions/:sessionId/profile',
          element: React.createElement('div', null, 'Profile'),
        },
        { path: '/home/search', element: React.createElement('div', null, 'Search') },
        { path: '/space/search', element: React.createElement('div', null, 'Space Search') },
        { path: '/app/browser', element: React.createElement('div', null, 'Browser') },
        { path: '/home/other', element: React.createElement('div', null, 'Other') },
      ],
    },
  ],
  { initialEntries: ['/home/search?session_id=session-a'] }
);
let workspaceTree;
await act(async () => {
  workspaceTree = TestRenderer.create(
    React.createElement(router.RouterProvider, { router: history })
  );
});
assert.equal(mounts, 0, 'cold Search never mounts a hidden Chat');
await act(async () => history.navigate('/app/sessions/session-a/chat'));
assert.equal(mounts, 1);
for (const path of [
  '/app/sessions/session-a/profile',
  '/app/browser?source=chat&session_id=session-a&return_path=%2Fapp%2Fsessions%2Fsession-a%2Fchat',
  '/app/sessions/session-a/chat',
]) {
  await act(async () => history.navigate(path));
  assert.equal(mounts, 1);
  assert.equal(unmounts, 0);
  const chatPane = workspaceTree.root.findByProps({
    'data-oysterun-session-workspace-chat-mounted': 'true',
  });
  assert.equal(
    chatPane.props['data-oysterun-session-workspace-chat-visible'],
    String(path.endsWith('/chat'))
  );
}
boundRoom = roomB;
await act(async () => history.navigate('/app/sessions/session-b/chat'));
assert.equal(mounts, 2, 'different Session uses its own Room consumer');
assert.equal(unmounts, 1);
await act(async () => history.navigate('/home/other'));
assert.equal(unmounts, 2, 'unrelated route does not retain a hidden Chat');
act(() => workspaceTree.unmount());
history.dispose();
assert.match(routerSource, /<OysterunCleanSessionWorkspaceRoute \/>/);
assert.doesNotMatch(
  routerSource,
  /path=\{OYSTERUN_CLEAN_SESSION_WORKSPACE_PATH\}\s+element=\{<OysterunCleanSessionWorkspaceRoute/
);
console.log(
  'PASS actual shared workspace: Search/Profile keep one Room; cold/unrelated/different-Session boundaries preserved'
);

const messageSearchSource = readFileSync(
  resolve(root, 'src/app/features/message-search/MessageSearch.tsx'),
  'utf8'
);
const messageSearchAst = ts.createSourceFile(
  'MessageSearch.tsx',
  messageSearchSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let resultCallback;
function findResultCallback(node) {
  if (
    ts.isVariableDeclaration(node) &&
    node.name.getText(messageSearchAst) === 'handleOpenSearchResult'
  )
    resultCallback = node.initializer.arguments[0].getText(messageSearchAst);
  ts.forEachChild(node, findResultCallback);
}
findResultCallback(messageSearchAst);
assert.ok(resultCallback);
for (const [pathname, focusPath, handled, expected] of [
  ['/home/search/', chat + '?focus_event_id=%24event', true, 'router'],
  ['/space/search/', chat + '?focus_event_id=%24event', true, 'router'],
  [chat, chat + '?focus_event_id=%24event', true, 'same-page'],
  [chat + '/', chat + '?focus_event_id=%24event', true, 'same-page'],
  [chat, chat + '?focus_event_id=%24event', false, 'router'],
  ['/home/search/', undefined, false, 'room'],
]) {
  const calls = [];
  let active = 0;
  const scope = {
    pathname,
    getOysterunHostSessionChatFocusPath: () => focusPath,
    requestOysterunActiveRoomTimelineFocus: () => {
      active++;
      return handled;
    },
    navigate: (path) => calls.push(['router', path]),
    navigateRoom: (...args) => calls.push(['room', ...args]),
  };
  vm.runInNewContext(ts.transpileModule('globalThis.callback = ' + resultCallback, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, scope);
  scope.callback('!room', '$event');
  if (expected === 'same-page') {
    assert.equal(active, 1);
    assert.deepEqual(calls, []);
  } else {
    assert.equal(calls[0][0], expected);
    // P311: whether the shown, retained Chat then loads the target is proved by the mounted
    // test scripts/test-p311-search-focus-navigation.mjs (this handler only navigates).
  }
}
console.log(
  'PASS actual result handler: owned Search reveals Chat; visible modal/generic room focus preserved'
);
