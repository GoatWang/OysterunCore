// R1027-OW22: a Host page reached before the document's first Chat finished loading still
// fills the workspace (the actual OysterunCleanSessionWorkspaceRoute runs with the real router).
// R1027-OW21: Host pages show only their own connection state; the Chat's SyncStatus bar is
// not rendered while a Host page is shown (source wiring; behaviour in
// host-service/test-r1027-ow21-host-page-connection.mjs and the browser recordings).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as router from 'react-router-dom';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(resolve(root, relative), 'utf8');
const routerSource = read('src/app/pages/Router.tsx');
const parsed = ts.createSourceFile('Router.tsx', routerSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const pick = (predicate) => {
  const node = parsed.statements.find(predicate);
  assert.ok(node);
  return node.getText(parsed);
};
const containerStyle = pick(
  (n) => ts.isVariableStatement(n) && n.getText(parsed).includes('OYSTERUN_HOST_PAGE_CONTAINER_STYLE')
);
const workspace = pick(
  (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'OysterunCleanSessionWorkspaceRoute'
);
const code = ts.transpileModule(`${containerStyle}\nexport ${workspace}`, {
  compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
}).outputText;

const chatVisitModule = { exports: {} };
vm.runInNewContext(
  ts.transpileModule(read('src/oysterun/OysterunChatVisitEpoch.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText,
  {
    module: chatVisitModule,
    exports: chatVisitModule.exports,
    URLSearchParams,
    require: (id) => {
      if (id === 'react') return React;
      throw Error(`Unexpected dependency ${id}`);
    },
  }
);

function loadWorkspace() {
  const module = { exports: {} };
  const room = { roomId: '!room-a' };
  const context = {
    module,
    exports: module.exports,
    React,
    ...chatVisitModule.exports,
    // A fresh document: no Chat has rendered yet.
    oysterunChatWorkspaceMounted: false,
    useLocation: router.useLocation,
    Outlet: router.Outlet,
    useMatrixClient: () => ({ getRoom: (id) => (id === room.roomId ? room : undefined) }),
    isOysterunCleanSessionAppPath: (path) =>
      /^\/app\/sessions\/[^/]+\/(chat|profile|explorer|loop|file-preview)\/?$/.test(path),
    getOysterunRouteCRoomEntryBindingProof: () => ({ matrix_room_id: room.roomId, host_session_id: 'session-a' }),
    RoomProvider: ({ children }) => children,
    IsDirectRoomProvider: ({ children }) => children,
    OysterunRecoveryPage: () => React.createElement('div', null, 'recovery'),
    Room: () => React.createElement('div', { 'data-room': 'chat' }),
  };
  vm.runInNewContext(code, context);
  return { Workspace: module.exports.OysterunCleanSessionWorkspaceRoute, context };
}

async function render(initialEntries, routes) {
  const { Workspace, context } = loadWorkspace();
  const memory = router.createMemoryRouter(
    [{ element: React.createElement(Workspace), children: routes }],
    { initialEntries }
  );
  let tree;
  await act(async () => {
    tree = TestRenderer.create(React.createElement(router.RouterProvider, { router: memory }));
  });
  return { tree, memory, context };
}
const hostPageContainers = (tree) =>
  tree.root.findAll((n) => n.props?.['data-oysterun-session-workspace-host-page'] === 'true' && typeof n.type === 'string');

// OW22: the first Chat never rendered (still loading) and the user is on All Sessions.
{
  const { tree, memory, context } = await render(['/app/sessions'], [
    { path: '/app/sessions', element: React.createElement('div', { id: 'sessions-page' }, 'Sessions') },
    { path: '/app/scheduler', element: React.createElement('div', { id: 'scheduler-page' }, 'Scheduler') },
    { path: '/app/sessions/:sessionId/chat', element: null },
    { path: '/home/search', element: React.createElement('div', { id: 'search-page' }, 'Search') },
  ]);
  assert.equal(context.oysterunChatWorkspaceMounted, false);
  let [container] = hostPageContainers(tree);
  assert.ok(container, 'the Sessions page is inside the full-width Host-page container');
  assert.equal(container.props.style.display, 'flex');
  assert.equal(container.props.style.flex, '1 1 auto');
  assert.equal(container.props.style.minWidth, 0);
  assert.ok(container.findByProps({ id: 'sessions-page' }));
  assert.equal(tree.root.findAll((n) => n.props?.['data-room'] === 'chat').length, 0, 'no hidden Chat is mounted for it');

  await act(async () => memory.navigate('/app/scheduler'));
  [container] = hostPageContainers(tree);
  assert.ok(container.findByProps({ id: 'scheduler-page' }), 'every Host page, not only Sessions');

  // A Cinny route keeps its own layout (no Host-page container).
  await act(async () => memory.navigate('/home/search?session_id=session-a'));
  assert.equal(hostPageContainers(tree).length, 0);
  assert.ok(tree.root.findByProps({ id: 'search-page' }));

  // Once the Chat renders, Host pages use the retained workspace as before (OW1/OW12).
  await act(async () => memory.navigate('/app/sessions/session-a/chat'));
  assert.equal(context.oysterunChatWorkspaceMounted, true);
  await act(async () => memory.navigate('/app/sessions'));
  [container] = hostPageContainers(tree);
  assert.ok(container.findByProps({ id: 'sessions-page' }));
  assert.equal(container.props.style.display, 'flex');
  assert.equal(tree.root.findAll((n) => n.props?.['data-room'] === 'chat').length, 1, 'the Chat stays mounted, hidden');
  act(() => tree.unmount());
  memory.dispose();
}

// OW21 wiring.
const clientRoot = read('src/app/pages/client/ClientRoot.tsx');
assert.match(clientRoot, /originalStatusBar=\{oysterunHostPageShown \? null : <SyncStatus mx=\{mx\} \/>\}/);
assert.match(
  clientRoot,
  /const oysterunHostPageShown =\s*location\.pathname\.startsWith\('\/app\/'\) && !\/\\\/chat\\\/\?\$\/\.test\(location\.pathname\);/
);
const surfaceStatus = read('src/oysterun/surfaces/SessionSurfaceStatus.tsx');
assert.match(surfaceStatus, /normalizeHostConnectionStatus\(hostPageConnectionStatus\(getManagedHostConnectionStatus\(\)\)\)/);
assert.match(surfaceStatus, /controller\.handleStatus\(hostPageConnectionStatus\(status\)\)/);
const transport = read('../connectivity/managed-host-browser.mjs');
assert.equal((transport.match(/this\.markRequestResult\((?:false|true), path\)/g) || []).length, 4, 'both connections pass the request path');

console.log('PASS R1027-OW21/OW22 Host pages');
