import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as router from 'react-router-dom';
import ts from 'typescript';

// P311: a Search result opened from the retained (P286) Chat must load its target in that Chat.
// Mounts the production focus-navigation hook on React Router's browser router over a browser-like
// window/history (replaceState is invisible to the router, popstate re-reads the URL, as in a browser),
// and exercises the production RoomTimeline handleOpenEvent decision for far / near / visible targets.
const root = process.env.P286_WEB_ROOT
  ? resolve(process.env.P286_WEB_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(resolve(root, 'src', path), 'utf8');
const transpile = (source, fileName) =>
  ts.transpileModule(source, {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;

const origin = 'https://host.example';
const chat = '/app/sessions/session-a/chat';
function createBrowserWindow(initialPath) {
  const entries = [{ url: initialPath, state: null }];
  let index = 0;
  const listeners = new Map();
  const replaced = [];
  const parse = () => new URL(entries[index].url, origin);
  // Like a browser: pushState/replaceState without a URL keep the current URL.
  const resolveUrl = (url) => { if (url === undefined || url === null) return entries[index].url; const u = new URL(String(url), parse()); return `${u.pathname}${u.search}${u.hash}`; };
  const win = {
    get location() {
      const u = parse();
      return { origin, protocol: u.protocol, host: u.host, hostname: u.hostname, port: u.port, href: u.href, pathname: u.pathname, search: u.search, hash: u.hash };
    },
    history: {
      get state() { return entries[index].state; },
      get length() { return entries.length; },
      scrollRestoration: 'auto',
      pushState(state, _title, url) { entries.splice(index + 1); entries.push({ url: resolveUrl(url), state }); index = entries.length - 1; },
      replaceState(state, _title, url) { entries[index] = { url: resolveUrl(url), state }; replaced.push(entries[index].url); },
      go(delta) {
        index = Math.max(0, Math.min(entries.length - 1, index + delta));
        for (const listener of listeners.get('popstate') ?? []) listener({ state: entries[index].state });
      },
      back() { this.go(-1); },
      forward() { this.go(1); },
    },
    addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    scrollTo() {},
    document: { defaultView: null },
  };
  win.document.defaultView = win;
  return { win, replaced, url: () => entries[index].url };
}

// Production hook, with the Host client helpers implemented over the same window (no other stub).
function loadHook(win) {
  const module = { exports: {} };
  const isSessionRoute = () => win.location.pathname.startsWith('/app/sessions/session-a/');
  const hostClient = {
    getOysterunHostSessionChatPath: () => (isSessionRoute() ? chat : undefined),
    getOysterunHostSessionChatFocusEventId: () =>
      isSessionRoute() ? new URLSearchParams(win.location.search).get('focus_event_id')?.trim() || undefined : undefined,
  };
  vm.runInNewContext(transpile(read('oysterun/useOysterunRouteCChatFocusNavigation.ts'), 'hook.ts'), {
    module, exports: module.exports, window: win, URLSearchParams, console,
    require(id) {
      if (id === 'react') return React;
      if (id === 'react-router-dom') return router;
      if (id === './OysterunHostClient') return { ...hostClient, getOysterunHostSessionId: () => 'session-a' };
      // P398: the read-only Chat's Resume remembers the opened message.
      if (id === './oysterunReadOnlyResume') return { rememberOysterunChatOpenedFocus: () => {} };
      throw Error(`Unexpected ${id}`);
    },
  });
  return module.exports.useOysterunRouteCChatFocusNavigation;
}

async function mountRetainedChat(initialPath) {
  const browser = createBrowserWindow(initialPath);
  const useFocusNavigation = loadHook(browser.win);
  const focused = [];
  // One element for every path: the Chat stays mounted across Search, as P286's retained workspace.
  function RetainedChat() {
    useFocusNavigation(true, (eventId) => focused.push(eventId));
    return null;
  }
  const appRouter = router.createBrowserRouter([{ path: '*', element: React.createElement(RetainedChat) }], { window: browser.win, hydrationData: {} });
  let tree;
  await act(async () => { tree = TestRenderer.create(React.createElement(router.RouterProvider, { router: appRouter })); });
  const navigate = async (to) => act(async () => { await appRouter.navigate(to); });
  const pop = async (delta) => act(async () => { browser.win.history.go(delta); await new Promise((r) => setTimeout(r, 0)); });
  return { browser, focused, navigate, pop, close: () => { act(() => tree.unmount()); appRouter.dispose(); } };
}

let count = 0;
async function check(label, test) { await test(); count++; console.log(`PASS ${label}`); }
const searchPath = '/home/search/?session_id=session-a&rooms=%21room';
const focusPath = (eventId) => `${chat}?focus_event_id=${encodeURIComponent(eventId)}`;

await check('retained Chat consumes a Search Open navigation once and cleans the URL', async () => {
  const view = await mountRetainedChat(chat);
  assert.deepEqual(view.focused, [], 'mount alone loads nothing');
  await view.navigate(searchPath);
  assert.deepEqual(view.focused, [], 'Search route (Chat hidden) is not a focus');
  await view.navigate(focusPath('$far'));
  assert.deepEqual(view.focused, ['$far']);
  assert.equal(view.browser.url(), chat, 'focus_event_id removed from the URL');
  view.close();
});

await check('same target twice, then A then B: every Open focuses (URL-equal no-op avoided)', async () => {
  const view = await mountRetainedChat(chat);
  for (const eventId of ['$same', '$same', '$a', '$b']) {
    await view.navigate(searchPath);
    await view.navigate(focusPath(eventId));
  }
  assert.deepEqual(view.focused, ['$same', '$same', '$a', '$b']);
  // URL-equal trap: navigating to the exact focus URL again while the router location already equals it.
  await view.navigate(focusPath('$b'));
  assert.deepEqual(view.focused.slice(-1), ['$b']); assert.equal(view.focused.length, 5);
  assert.equal(view.browser.url(), chat);
  view.close();
});

await check('Back / Forward never replay a consumed focus and leave no stale focus_event_id', async () => {
  const view = await mountRetainedChat(chat);
  await view.navigate(searchPath);
  await view.navigate(focusPath('$far'));
  assert.deepEqual(view.focused, ['$far']);
  await view.pop(-1); // back to Search
  await view.pop(1); // forward to the (cleaned) Chat entry
  await view.pop(-1); await view.pop(1);
  assert.deepEqual(view.focused, ['$far'], 'no replay');
  assert.equal(view.browser.url(), chat);
  view.close();
});

await check('cold entry with a focus URL is left to Room (no second load); other Session routes ignored', async () => {
  const view = await mountRetainedChat(focusPath('$cold'));
  assert.deepEqual(view.focused, [], 'mount-time focus is owned by Room eventId');
  await view.navigate('/app/sessions/session-a/explorer?path=%2Ftmp&focus_event_id=%24x');
  assert.deepEqual(view.focused, [], 'only the Chat path consumes focus');
  view.close();
});

await check('disabled outside the Route C Chat shell', async () => {
  const browser = createBrowserWindow(chat);
  const useFocusNavigation = loadHook(browser.win);
  const focused = [];
  function Plain() { useFocusNavigation(false, (id) => focused.push(id)); return null; }
  const appRouter = router.createBrowserRouter([{ path: '*', element: React.createElement(Plain) }], { window: browser.win, hydrationData: {} });
  let tree; await act(async () => { tree = TestRenderer.create(React.createElement(router.RouterProvider, { router: appRouter })); });
  await act(async () => { await appRouter.navigate(focusPath('$x')); });
  assert.deepEqual(focused, []);
  act(() => tree.unmount()); appRouter.dispose();
});

// Production handleOpenEvent (unchanged by P311): far → reload around the target; near / visible → scroll + highlight.
const timelineSource = read('app/features/room/RoomTimeline.tsx');
const timelineAst = ts.createSourceFile('RoomTimeline.tsx', timelineSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let openEventSource;
(function find(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(timelineAst) === 'handleOpenEvent') openEventSource = node.initializer.arguments[0].getText(timelineAst);
  ts.forEachChild(node, find);
})(timelineAst);
assert.ok(openEventSource, 'handleOpenEvent found');
function runOpenEvent({ absoluteIndex, scrolled = true }) {
  const calls = [];
  const scope = {
    room: {}, timeline: { linkedTimelines: [] },
    getEventTimeline: () => (absoluteIndex === undefined ? undefined : {}),
    getEventIdAbsoluteIndex: () => absoluteIndex,
    scrollToItem: (index, options) => { calls.push(['scroll', index, options.align]); return scrolled; },
    setFocusItem: (item) => calls.push(['focus', item.index, item.highlight]),
    setTimeline: () => calls.push(['empty-timeline']),
    getEmptyTimeline: () => ({}),
    loadEventTimeline: (id) => calls.push(['load', id]),
    // P398: a jump to a loaded message leaves the bottom and schedules the P428 reconciliation.
    atBottomRef: { current: true },
    setAtBottom: (value) => calls.push(['at-bottom', value]),
    reconcileAtBottom: () => calls.push(['reconcile']),
  };
  vm.runInNewContext(transpile('globalThis.open = ' + openEventSource, 'open.ts'), scope);
  return scope.open('$target').then(() => calls);
}
await check('handleOpenEvent: far target outside the loaded window loads it (one /context load)', async () => {
  assert.deepEqual(await runOpenEvent({ absoluteIndex: undefined }), [['empty-timeline'], ['load', '$target']]);
});
await check('handleOpenEvent: near / off-screen target scrolls to it and highlights; on-screen target highlights without reload', async () => {
  const leaveBottom = [['at-bottom', false], ['reconcile']];
  assert.deepEqual(await runOpenEvent({ absoluteIndex: 42 }), [...leaveBottom, ['scroll', 42, 'center'], ['focus', 42, true]]);
  assert.deepEqual(await runOpenEvent({ absoluteIndex: 7, scrolled: false }), [...leaveBottom, ['scroll', 7, 'center'], ['focus', 7, true]]);
});

await check('RoomTimeline wires the hook to the same guard + handleOpenEvent path as the focus command', async () => {
  const block = timelineSource.slice(timelineSource.indexOf('useOysterunRouteCChatFocusNavigation(routeCChatShell'));
  const wiring = block.slice(0, block.indexOf('});') + 3);
  assert.match(wiring, /beginRouteCHostOwnerUserFocus\(evtId\)/);
  assert.match(wiring, /void handleOpenEvent\(evtId\)/);
  assert.doesNotMatch(wiring, /requestOysterunActiveRoomTimelineFocus/, 'navigation focus must not go through the URL-equal no-op');
});

await check('Search handler stays a plain navigation to the focus URL (no new Search behaviour)', async () => {
  const search = read('app/features/message-search/MessageSearch.tsx');
  assert.match(search, /navigate\(routeCChatFocusPath\);\s*return;/);
});

console.log(`P311 search focus navigation checks passed (${count})`);
