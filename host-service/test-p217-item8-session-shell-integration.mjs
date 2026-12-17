// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import esbuild from "../dev/client/web-chat/node_modules/esbuild/lib/main.js";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const webRoot = join(repoRoot, "dev/client/web-chat");
const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p217-item8-"));
const bundlePath = join(tempRoot, "integration.js");

const virtualModules = {
  folds: `
    import React, { forwardRef } from 'react';
    const element = (tag) => forwardRef(({ children, as, fill, variant, radii, size, truncate, direction, gap, src, ...props }, ref) =>
      React.createElement(as || tag, { ...props, ref }, children));
    export const Box = element('div');
    export const IconButton = element('button');
    export const Menu = element('div');
    export const MenuItem = element('button');
    export const Text = element('span');
    export const Icon = element('span');
    export const PopOut = () => null;
    export const Icons = { Cross: 'cross', ArrowLeft: 'left', VerticalDots: 'dots', Link: 'link', MessageUnread: 'unread' };
    export const config = { space: { S100: 4 } };
  `,
  "focus-trap": `export default function FocusTrap({ children }) { return children; }`,
  matrix: `
    export const HttpApiEvent = { SessionLoggedOut: 'SessionLoggedOut' };
    export const RoomEvent = { TimelineReset: 'TimelineReset', TimelineRefresh: 'TimelineRefresh' };
    export class MatrixClient {}
    export class Room {}
    export const THREAD_RELATION_TYPE = { name: 'm.thread' };
    export const Direction = { Backward: 'b', Forward: 'f' };
  `,
  "init-matrix": `
    class Emitter {
      constructor() { this.listeners = new Map(); }
      on(name, fn) { const set = this.listeners.get(name) || new Set(); set.add(fn); this.listeners.set(name, set); }
      removeListener(name, fn) { this.listeners.get(name)?.delete(fn); }
      listenerCount(name) { return this.listeners.get(name)?.size || 0; }
      emit(name, ...args) { for (const fn of this.listeners.get(name) || []) fn(...args); }
      totalListeners() { return [...this.listeners.values()].reduce((n, set) => n + set.size, 0); }
    }
    class FakeRoom extends Emitter {
      constructor(roomId) { super(); this.roomId = roomId; this.timeline = {}; }
      getUnfilteredTimelineSet() { return { getLiveTimeline: () => this.timeline }; }
    }
    class FakeClient extends Emitter {
      constructor(session, scope) {
        super();
        this.sessionId = scope;
        this.clientId = 'mx-' + scope + '-' + (++window.__p217.clientSerial);
        this.roomId = '!room-' + scope + ':oysterun.local';
        this.room = new FakeRoom(this.roomId);
        this.clientRunning = false;
        this.syncState = null;
        this.startDelayMs = Number(session.startDelayMs || 0);
        this.stopCount = 0;
        window.__p217.clients.push(this);
      }
      async start() {
        this.clientRunning = true;
        if (this.sessionId === 'B' && window.__p217.holdBPreparation) {
          await new Promise((resolve) => window.__p217.bPreparationReleases.push(resolve));
        }
        if (this.startDelayMs) await new Promise((resolve) => setTimeout(resolve, this.startDelayMs));
        this.syncState = 'PREPARED';
        this.emit('sync', 'PREPARED');
      }
      stopClient() { this.clientRunning = false; this.stopCount += 1; }
      getSyncState() { return this.syncState; }
      getRoom(roomId) { return roomId === this.roomId ? this.room : undefined; }
    }
    export async function initClient(session, scope) { return new FakeClient(session, scope); }
    export function clearCacheAndReload() {}
    export function clearLoginData() {}
    export function logoutClient() {}
    export function redirectToOysterunCapacitorBootstrapAfterWebChatAuthLoss() { return false; }
    // P408 warm-client pool helpers (the real ones save the store and stop the client).
    export function retireClient(mx) { mx.stopClient(); }
    export function saveClientCopy() {}
    export function setClientBackground(mx, background) { mx.background = background; }
    export function isClientSyncBehind() { return false; }
  `,
  "matrix-session": `
    const requestBootstrap = async (sessionId, signal) => {
      const response = await fetch('/bootstrap/' + encodeURIComponent(sessionId), { signal });
      const body = await response.json();
      if (!response.ok) {
        const error = new Error(body.error || ('Session bootstrap failed (' + response.status + '). Retry.'));
        error.status = response.status;
        error.data = body;
        throw error;
      }
      return body;
    };
    export const loadOysterunMatrixBootstrap = () => requestBootstrap('A');
    export const acquireOysterunMatrixBootstrap = (sessionId, signal) => requestBootstrap(sessionId, signal);
    export const getOysterunRouteCMatrixCacheScope = (bootstrap) => bootstrap.binding.host_session_id;
    export const startOysterunMatrixClient = (mx) => mx.start();
    export function commitOysterunMatrixSessionBootstrap(bootstrap) {
      window.__p217.binding = { ...bootstrap.binding };
      window.__p217.commits.push(bootstrap.binding.host_session_id);
    }
    export function resetOysterunMatrixBootstrap() {}
    export function forgetOysterunMatrixSessionToken() {}
    export const getOysterunCurrentMatrixBootstrap = () => null;
  `,
  "host-client": `
    const decodeSession = (pathname) => {
      const match = pathname.match(/^\\/app\\/sessions\\/([^/]+)\\/chat$/);
      return match ? decodeURIComponent(match[1]) : null;
    };
    export const getOysterunRouteCRoomEntryBindingProof = () => ({ ...window.__p217.binding });
    export const getOysterunHostSessionIdFromPathname = decodeSession;
    export const getOysterunHostSessionChatPathForSession = (id) => '/app/sessions/' + encodeURIComponent(id) + '/chat';
    export const isOysterunCleanSessionChatPath = (pathname) => Boolean(decodeSession(pathname));
    // This fixture routes only the supported clean Chat surface.
    export const isOysterunCleanSessionAppPath = (pathname) => Boolean(decodeSession(pathname));
    export const getOysterunHostSessionRouteSearch = () => '';
    // Exports the shell imports since P217; plain stand-ins (no Host requests in this fixture).
    export const getOysterunCleanSessionSurfaceFromPathname = (pathname = location.pathname) => (decodeSession(pathname) ? 'chat' : undefined);
    export const hasOysterunHostSessionRoute = (pathname = location.pathname) => Boolean(decodeSession(pathname));
    export const getOysterunHostSessionBrowserPath = () => undefined;
    export const isOysterunCurrentChatReadOnly = () => false;
    export const requestOysterunSessionSurface = () => new Promise(() => {});
    export const getOysterunSessionDataSnapshot = () => view;
    export const oysterunSessionDataScope = () => 'p217';
    export const getOysterunRouteCHostSessionStatus = () => new Promise(() => {});
    export const markOysterunSessionStopJump = () => {};
    export const consumeOysterunSessionStopJump = () => false;
    export const recordOysterunRouteCNavigationDiagnostic = () => {};
    export const oysterunHostPageErrorText = (error) => String(error?.message || error || '');
    export const OYSTERUN_HOST_REQUEST_REJECTED_EVENT = 'oysterun-host-request-rejected';
    export function setOysterunHostSignedIn() {}
    export const getKnownOysterunRouteCWebsiteTarget = () => ({ known: false });
    export const refreshOysterunRouteCWebsiteTarget = () => Promise.resolve(undefined);
    export const subscribeOysterunRouteCWebsiteTarget = () => () => {};
    export const readOysterunPushRegistrationStatus = () => Promise.resolve(null);
    export const registerOysterunPushToken = () => Promise.resolve(null);
    export const resolveOysterunIOSPushRegistrationIdentity = () => null;
    export const sendOysterunPushTestNotification = () => Promise.resolve(null);
    export const recordOysterunProof = (_kind, value) => window.__p217.proofs.push(value);
    export const recordOysterunRouteCClientAuthLossDiagnostic = async () => {};
    export const recordOysterunRouteCMatrixRecoveryTriggerProof = () => {};
    export const isOysterunRouteCMatrixRecoveryDebugTriggerEnabled = () => false;
    export const isOysterunRouteCMatrixRecoveryDebugDetail = () => false;
    export const buildOysterunRouteCMatrixRecoveryDebugDetail = () => ({});
    export const ROUTEC_MATRIX_RECOVERY_DEBUG_QUERY_PARAM = 'unused';
    export const OYSTERUN_ROUTEC_ROOM_ENTRY_CONTRACT = 'host_scoped';
    export const getOysterunHostSessionsPath = () => '/app/sessions';
    const rows = ['A', 'B', 'C'].map((id) => ({
        session_id: id, session_name: 'Session ' + id, runtime: 'codex', model: 'test',
        agent_folder: '/task/' + id, kind: 'running', running: true, resume_supported: true,
        has_unread_completed_message: false, last_active_at: null, started_at: null,
        last_message_preview: id === 'B' ? 'Cached as running before selection' : null,
      }));
    const categoryMode = new URLSearchParams(location.search).get('p269');
    if (categoryMode === 'categories') { rows[0].tags = ['Alpha']; rows[1].tags = ['Beta']; }
    let view = {
      session_rows: rows,
      previews: rows,
      unread_session_count: 0,
      core_status: 'ready',
      decoration_status: 'ready',
      error: null,
      generation: 1,
    };
    export const cancelOysterunSessionSwitcherProjectionRequest = () => {};
    export const subscribeOysterunCompletedSessionUnreadSummary = (listener) => {
      listener({ previews: [] });
      return () => {};
    };
    const dataListeners = new Set();
    window.__p269SetRows = (nextRows) => {
      view = { ...view, session_rows: nextRows, previews: nextRows };
      for (const listener of dataListeners) listener(view);
    };
    export const subscribeOysterunSessionData = (listener) => {
      dataListeners.add(listener);
      if (!['loading', 'error'].includes(categoryMode)) listener(view);
      return () => dataListeners.delete(listener);
    };
    const runDataRequest = async (kind) => {
      window.__p217.dataRequestsInFlight += 1;
      window.__p217[kind] += 1;
      try {
        if (categoryMode === 'loading') await new Promise(() => {});
        if (categoryMode === 'error') throw new Error('Category fixture unavailable. Retry.');
        return view;
      }
      finally { window.__p217.dataRequestsInFlight -= 1; }
    };
    export const refreshOysterunSessionMetadata = async () => runDataRequest('projectionRequests');
    export const refreshOysterunSessionDecoration = async () => runDataRequest('decorationRequests');
    export const markOysterunSessionUnread = async () => ({ changed: true });
    export const getOysterunSessionSwitcherProjection = async () => view;
  `,
  "async-hook": `
    import { useCallback, useState } from 'react';
    export const AsyncStatus = { Idle: 'idle', Loading: 'loading', Success: 'success', Error: 'error' };
    export function useAsyncCallback(fn) {
      const [state, setState] = useState({ status: 'idle' });
      const callback = useCallback(async (...args) => {
        setState({ status: 'loading' });
        try { const data = await fn(...args); setState({ status: 'success', data }); return data; }
        catch (error) { setState({ status: 'error', error }); throw error; }
      }, [fn]);
      return [state, callback];
    }
  `,
  "sync-hook": `
    import { useEffect } from 'react';
    export function useSyncState(mx, onChange) {
      useEffect(() => {
        if (!mx) return undefined;
        mx.on('sync', onChange);
        if (mx.getSyncState()) onChange(mx.getSyncState());
        return () => mx.removeListener('sync', onChange);
      }, [mx, onChange]);
    }
  `,
  providers: `
    import React, { createContext, useContext } from 'react';
    const MatrixContext = createContext(null);
    export function MatrixClientProvider({ value, children }) { return React.createElement(MatrixContext.Provider, { value }, children); }
    export const useTestMatrixClient = () => useContext(MatrixContext);
    export function CapabilitiesProvider({ children }) { return children; }
    export function MediaConfigProvider({ children }) { return children; }
    export function AuthMetadataProvider({ children }) { return children; }
  `,
  wrappers: `
    export function SplashScreen({ proofAttributes }) { return <div data-testid="splash" {...proofAttributes} />; }
    export function ServerConfigsLoader({ children }) { return children({ capabilities: {}, mediaConfig: {}, authMetadata: null }); }
    export function SpecVersions({ children }) { return children; }
    export function AutoDiscovery({ children }) { return children; }
    export function SyncStatus() { return null; }
    export function OysterunRecoveryPage({ title, message }) { return <div role="alert">{title}: {message}</div>; }
    export function OysterunInternalConnectivityStatusBar() { return null; }
    export const isOysterunInternalConnectivityStatusBarVisible = () => false;
  `,
  "screen-size": `
    import { useEffect, useState } from 'react';
    export const ScreenSize = { Desktop: 'desktop', Mobile: 'mobile' };
    export function useScreenSizeContext() {
      const read = () => window.innerWidth >= 768 ? ScreenSize.Desktop : ScreenSize.Mobile;
      const [screen, setScreen] = useState(read);
      useEffect(() => { const update = () => setScreen(read()); addEventListener('resize', update); return () => removeEventListener('resize', update); }, []);
      return screen;
    }
  `,
  "route-entry": `export const isRouteCRoomEntryTimelineUsable = (room, roomId) => Boolean(room && room.roomId === roomId);`,
  paths: `export const getHomeRoomPath = (roomId) => '/room/' + encodeURIComponent(roomId); export const getHomeSearchPath = () => '/search';`,
  keyboard: `export const stopPropagation = (event) => event.stopPropagation();`,
};

const aliasRules = [
  [/^folds$/, "folds"],
  [/^focus-trap-react$/, "focus-trap"],
  [/^matrix-js-sdk$/, "matrix"],
  [/client\/initMatrix$/, "init-matrix"],
  [/OysterunMatrixSessionProvider$/, "matrix-session"],
  [/OysterunHostClient$/, "host-client"],
  [/hooks\/useAsyncCallback$/, "async-hook"],
  [/hooks\/useSyncState$/, "sync-hook"],
  [/hooks\/useMatrixClient$/, "providers"],
  [/hooks\/useCapabilities$/, "providers"],
  [/hooks\/useMediaConfig$/, "providers"],
  [/hooks\/useAuthMetadata$/, "providers"],
  [/splash-screen$/, "wrappers"],
  [/ServerConfigsLoader$/, "wrappers"],
  [/SpecVersions$/, "wrappers"],
  [/AutoDiscovery$/, "wrappers"],
  [/SyncStatus$/, "wrappers"],
  [/OysterunRecoveryPage$/, "wrappers"],
  [/OysterunInternalConnectivityStatusBar$/, "wrappers"],
  [/hooks\/useScreenSize$/, "screen-size"],
  [/RouteCRoomEntry$/, "route-entry"],
  [/pathUtils$/, "paths"],
  [/keyboard$/, "keyboard"],
];

const entry = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { createBrowserRouter, RouterProvider } from 'react-router-dom';
  import { ClientRoot } from './src/app/pages/client/ClientRoot.tsx';
  import { OysterunSessionSwitcher } from './src/oysterun/OysterunSessionSwitcher.tsx';
  import { useTestMatrixClient } from 'p217:providers';

  window.__p217 = {
    binding: { host_session_id: 'A', host_agent_id: 'agent-A', matrix_room_id: '!room-A:oysterun.local', matrix_room_ready: true, matrix_user_id: '@A:oysterun.local' },
    clients: [], clientSerial: 0, proofs: [], commits: [], navigationLog: [location.pathname],
    holdBPreparation: true, bPreparationReleases: [],
    projectionRequests: 0, decorationRequests: 0, dataRequestsInFlight: 0,
    mounts: { chat: 0, composer: 0, timeline: 0, nonUi: 0 },
    unmounts: { chat: 0, composer: 0, timeline: 0, nonUi: 0 },
    sessionState: {
      A: { draft: 'draft-a', responding: true, lifecycle: 'responding', sendTarget: 'A' },
      B: { draft: 'draft-b', responding: false, lifecycle: 'idle', sendTarget: 'B' },
      C: { draft: 'draft-c', responding: false, lifecycle: 'idle', sendTarget: 'C' },
    },
  };
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method].bind(history);
    history[method] = (...args) => { const result = original(...args); window.__p217.navigationLog.push(location.pathname); return result; };
  }
  addEventListener('popstate', () => window.__p217.navigationLog.push(location.pathname));

  function MountedBoundary({ name, children }) {
    React.useEffect(() => {
      window.__p217.mounts[name] += 1;
      return () => { window.__p217.unmounts[name] += 1; };
    }, [name]);
    return children;
  }

  function Chat() {
    const mx = useTestMatrixClient();
    const id = mx?.sessionId || 'none';
    const state = window.__p217.sessionState[id] || {};
    const binding = window.__p217.binding;
    React.useEffect(() => {
      window.__p217.mounts.chat += 1;
      return () => { window.__p217.unmounts.chat += 1; };
    }, []);
    return <main data-testid="source-chat" data-session={id} data-room={binding.matrix_room_id || ''} data-client={mx?.clientId || ''} data-draft={state.draft || ''} data-lifecycle={state.lifecycle || ''} data-responding={String(state.responding === true)} data-send-target={state.sendTarget || ''} data-typing="true" data-unread-cursor="event-a-final" data-attachment="attachment-a">
      <OysterunSessionSwitcher currentSessionId={id} />
      <MountedBoundary name="timeline"><div data-testid="timeline" style={{ height: 200, overflow: 'auto' }}><div style={{ height: 1200 }}>Historical timeline</div></div></MountedBoundary>
      <MountedBoundary name="composer"><textarea aria-label="Composer" value={state.draft || ''} readOnly /></MountedBoundary>
      <MountedBoundary name="nonUi"><span data-testid="non-ui-feature" /></MountedBoundary>
      <button type="button" data-testid="send-target" disabled={!mx?.clientRunning}>Send to {state.sendTarget}</button>
    </main>;
  }
  const router = createBrowserRouter([{ path: '*', element: <ClientRoot><Chat /></ClientRoot> }]);
  createRoot(document.getElementById('root')).render(<RouterProvider router={router} />);
`;

await esbuild.build({
  stdin: { contents: entry, loader: "tsx", resolveDir: webRoot },
  bundle: true,
  platform: "browser",
  format: "iife",
  outfile: bundlePath,
  jsx: "automatic",
  nodePaths: [join(webRoot, "node_modules")],
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{
    name: "p217-item8-boundary",
    setup(build) {
      // Vanilla-extract style modules (X.css.ts) cannot run in the browser bundle; each becomes a stand-in whose
      // exported class names are read from the real file, so new styles need no edit here.
      build.onResolve({ filter: /\.css$/ }, (args) => {
        const file = join(dirname(args.importer), `${args.path}.ts`);
        return existsSync(file) ? { path: file, namespace: "p217-css" } : undefined;
      });
      build.onLoad({ filter: /.*/, namespace: "p217-css" }, (args) => {
        const names = [...readFileSync(args.path, "utf8").matchAll(/^export const (\w+)/gm)].map((match) => match[1]);
        return { contents: names.map((name) => `export const ${name} = ${JSON.stringify(name)};`).join("\n"), loader: "js" };
      });
      build.onResolve({ filter: /^p217:providers$/ }, () => ({ path: "providers", namespace: "p217" }));
      for (const [pattern, name] of aliasRules) {
        build.onResolve({ filter: pattern }, () => ({ path: name, namespace: "p217" }));
      }
      build.onLoad({ filter: /.*/, namespace: "p217" }, (args) => ({
        contents: virtualModules[args.path],
        loader: "tsx",
        resolveDir: webRoot,
      }));
    },
  }],
});

const hostModes = new Map([
  ["A", { status: 200, startDelayMs: 0 }],
  ["B", { status: 200, startDelayMs: 1500 }],
  ["C", { status: 200, startDelayMs: 0 }],
]);
const requestCounts = new Map();
const bootstrap = (sessionId, startDelayMs) => ({
  route: "oysterun_host_scoped_cinny_session_bootstrap",
  session: { baseUrl: "http://127.0.0.1", userId: `@${sessionId}:oysterun.local`, accessToken: `test-${sessionId}`, startDelayMs },
  binding: { host_session_id: sessionId, host_agent_id: `agent-${sessionId}`, matrix_room_id: `!room-${sessionId}:oysterun.local`, matrix_room_ready: true, matrix_user_id: `@${sessionId}:oysterun.local`, committed_transcript_truth: "matrix_room_timeline" },
  room: { roomId: `!room-${sessionId}:oysterun.local`, ready: true },
  artifact_root: "/isolated-test",
  raw_synapse_token_exposed: false,
});

const server = createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/" || url.pathname.startsWith("/app/")) {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end('<!doctype html><html><body><div id="root"></div><script src="/integration.js"></script></body></html>');
    return;
  }
  if (url.pathname === "/integration.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" });
    response.end(readFileSync(bundlePath));
    return;
  }
  if (url.pathname === "/favicon.ico") {
    response.writeHead(204).end();
    return;
  }
  const match = url.pathname.match(/^\/bootstrap\/([^/]+)$/);
  if (match) {
    const sessionId = decodeURIComponent(match[1]);
    requestCounts.set(sessionId, (requestCounts.get(sessionId) || 0) + 1);
    const mode = hostModes.get(sessionId) || { status: 404 };
    response.writeHead(mode.status, { "Content-Type": "application/json" });
    response.end(mode.status === 200
      ? JSON.stringify(bootstrap(sessionId, mode.startDelayMs))
      : JSON.stringify({ code: "live_session_missing", stale_clean_chat_target: true, error: `Session ${sessionId} is unavailable (404). Retry.` }));
    return;
  }
  response.writeHead(404).end();
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;

const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ headless: true, executablePath: existsSync(chromePath) ? chromePath : undefined });
const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
page.on("pageerror", (error) => console.error("[p217 pageerror]", error.message));
await page.addInitScript(({ preferenceKey }) => {
  const originalGetItem = Storage.prototype.getItem;
  const originalSetItem = Storage.prototype.setItem;
  window.__p248Storage = {
    reads: 0,
    writeAttempts: 0,
    successfulWrites: [],
    fail: false,
  };
  Storage.prototype.getItem = function getItem(key) {
    if (key === preferenceKey) {
      window.__p248Storage.reads += 1;
      if (window.__p248Storage.fail) throw new Error('blocked preference read');
    }
    return originalGetItem.call(this, key);
  };
  Storage.prototype.setItem = function setItem(key, value) {
    if (key === preferenceKey) {
      window.__p248Storage.writeAttempts += 1;
      if (window.__p248Storage.fail) throw new Error('blocked preference write');
      window.__p248Storage.successfulWrites.push(value);
    }
    return originalSetItem.call(this, key, value);
  };
}, { preferenceKey: 'oysterun.desktop_chat_sidebar_expanded.v1' });
const browserErrors = [];
page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()); });
page.on("pageerror", (error) => browserErrors.push(error.message));

const openAndSelect = async (sessionId) => {
  const trigger = page.getByRole("button", { name: /Open sidebar|Collapse sidebar/ });
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  await page.getByTestId(`oysterun-session-switcher-row-${sessionId}`).locator("button").first().click();
  if ((await page.viewportSize())?.width < 768) {
    await page.getByTestId("oysterun-session-switcher-drawer").waitFor({ state: "hidden" });
  }
};
const ensureSwitcherOpen = async () => {
  const trigger = page.getByRole("button", { name: /Open sidebar|Collapse sidebar/ });
  const drawer = page.getByTestId("oysterun-session-switcher-drawer");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await drawer.isVisible()) return;
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await page.waitForTimeout(50);
  }
  await drawer.waitFor();
};
const snapshot = () => page.getByTestId("source-chat").evaluate((node) => ({
  session: node.dataset.session,
  room: node.dataset.room,
  client: node.dataset.client,
  draft: node.dataset.draft,
  lifecycle: node.dataset.lifecycle,
  responding: node.dataset.responding,
  sendTarget: node.dataset.sendTarget,
  url: location.pathname,
  navigationEntries: performance.getEntriesByType("navigation").length,
}));
const presentationBoundarySnapshot = () => page.evaluate(() => ({
  projections: window.__p217.projectionRequests,
  decorations: window.__p217.decorationRequests,
  inFlight: window.__p217.dataRequestsInFlight,
  storageReads: window.__p248Storage.reads,
  storageWriteAttempts: window.__p248Storage.writeAttempts,
  successfulWrites: [...window.__p248Storage.successfulWrites],
}));

try {
  await page.goto(`${origin}/app/sessions/A/chat`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("send-target").waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="send-target"]')?.disabled === false);
  const initial = await snapshot();
  assert.deepEqual({ ...initial, client: "stable" }, {
    session: "A", room: "!room-A:oysterun.local", client: "stable", draft: "draft-a",
    lifecycle: "responding", responding: "true", sendTarget: "A",
    url: "/app/sessions/A/chat", navigationEntries: 1,
  });

  // P248: after the existing controller hydrates the projection, presentation
  // actions neither fetch data nor let the phone consume the desktop preference.
  await page.waitForFunction(() =>
    window.__p217.projectionRequests === 1 &&
    window.__p217.decorationRequests === 1 &&
    window.__p217.dataRequestsInFlight === 0
  );
  const phoneBaseline = await presentationBoundarySnapshot();
  assert.equal(phoneBaseline.inFlight, 0);
  assert.equal(phoneBaseline.storageReads, 0);
  assert.equal(phoneBaseline.storageWriteAttempts, 0);
  for (let action = 0; action < 3; action += 1) {
    const beforeOpen = await presentationBoundarySnapshot();
    assert.equal(beforeOpen.inFlight, 0);
    await page.getByRole("button", { name: "Open sidebar" }).click();
    await page.getByTestId("oysterun-session-switcher-drawer").waitFor();
    const afterOpen = await presentationBoundarySnapshot();
    assert.deepEqual(afterOpen, beforeOpen, "phone open must not request data or touch desktop storage");

    const beforeClose = await presentationBoundarySnapshot();
    assert.equal(beforeClose.inFlight, 0);
    await page.getByRole("button", { name: "Close Session switcher" }).last().click();
    await page.getByTestId("oysterun-session-switcher-drawer").waitFor({ state: "hidden" });
    const afterClose = await presentationBoundarySnapshot();
    assert.deepEqual(afterClose, beforeClose, "phone close must not request data or touch desktop storage");
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(() => window.innerWidth === 1440);
  await page.getByRole("button", { name: "Collapse sidebar" }).waitFor();
  for (const [buttonName, intendedValue] of [
    ["Collapse sidebar", "false"],
    ["Open sidebar", "true"],
    ["Collapse sidebar", "false"],
    ["Open sidebar", "true"],
  ]) {
    const beforeToggle = await presentationBoundarySnapshot();
    assert.equal(beforeToggle.inFlight, 0);
    await page.getByRole("button", { name: buttonName }).click();
    const afterToggle = await presentationBoundarySnapshot();
    assert.equal(afterToggle.projections, beforeToggle.projections);
    assert.equal(afterToggle.decorations, beforeToggle.decorations);
    assert.equal(afterToggle.inFlight, 0);
    assert.equal(afterToggle.storageWriteAttempts, beforeToggle.storageWriteAttempts + 1);
    assert.deepEqual(
      afterToggle.successfulWrites.slice(beforeToggle.successfulWrites.length),
      [intendedValue],
      "each explicit desktop toggle must write exactly its intended value"
    );
  }

  const beforeFailedStorage = await presentationBoundarySnapshot();
  await page.evaluate(() => { window.__p248Storage.fail = true; });
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.getByRole("button", { name: "Open sidebar" }).waitFor();
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await page.getByRole("button", { name: "Collapse sidebar" }).waitFor();
  await page.evaluate(() => { window.__p248Storage.fail = false; });
  const afterFailedStorage = await presentationBoundarySnapshot();
  assert.equal(afterFailedStorage.projections, beforeFailedStorage.projections);
  assert.equal(afterFailedStorage.decorations, beforeFailedStorage.decorations);
  assert.equal(afterFailedStorage.inFlight, 0);
  assert.equal(afterFailedStorage.storageWriteAttempts, beforeFailedStorage.storageWriteAttempts + 2);
  assert.deepEqual(afterFailedStorage.successfulWrites, beforeFailedStorage.successfulWrites);

  // P241: the actual current-row activation is presentation-only at phone and desktop sizes.
  await page.evaluate(() => {
    const timeline = document.querySelector('[data-testid="timeline"]');
    const composer = document.querySelector('textarea[aria-label="Composer"]');
    timeline.scrollTop = 317;
    composer.focus();
    composer.setSelectionRange(1, 5);
    const sentinel = document.createElement('meta');
    sentinel.id = 'p241-document-sentinel';
    document.head.append(sentinel);
    window.__p217.noopBaseline = {
      document,
      sentinel,
      chat: document.querySelector('[data-testid="source-chat"]'),
      timeline,
      composer,
      nonUi: document.querySelector('[data-testid="non-ui-feature"]'),
      mounts: JSON.stringify(window.__p217.mounts),
      unmounts: JSON.stringify(window.__p217.unmounts),
      historyLength: history.length,
      navigationEntries: performance.getEntriesByType('navigation').length,
      client: window.__p217.clients.find((candidate) => candidate.clientRunning),
      listeners: window.__p217.clients.reduce((count, candidate) => count + candidate.totalListeners() + candidate.room.totalListeners(), 0),
    };
  });
  let currentRowRequestDelta = 0;
  let currentRowClicks = 0;
  for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.waitForFunction((width) => window.innerWidth === width, viewport.width);
    await page.waitForTimeout(50);
    for (let click = 0; click < 25; click += 1) {
      await ensureSwitcherOpen();
      const currentRow = page.getByTestId("oysterun-session-switcher-row-A");
      await currentRow.waitFor();
      const currentRowButton = currentRow.locator('[aria-current="page"]');
      assert.equal(await currentRowButton.getAttribute("aria-current"), "page");
      const before = await page.evaluate(() => ({
        resources: performance.getEntriesByType('resource').length,
        projections: window.__p217.projectionRequests,
        decorations: window.__p217.decorationRequests,
        storageWriteAttempts: window.__p248Storage.writeAttempts,
        successfulWrites: JSON.stringify(window.__p248Storage.successfulWrites),
      }));
      // On a phone the current-row action closes and unmounts the switcher overlay; on desktop the sidebar stays
      // open (P421; R1109 walk fix: only the phone overlay closes). Dispatch directly so Playwright does not wait
      // for post-click stability on a node whose successful action may remove it from the DOM.
      await currentRowButton.dispatchEvent("click");
      await page.getByRole("button", { name: viewport.width < 768 ? "Open sidebar" : "Collapse sidebar" }).waitFor();
      const after = await page.evaluate(() => ({
        resources: performance.getEntriesByType('resource').length,
        projections: window.__p217.projectionRequests,
        decorations: window.__p217.decorationRequests,
        storageWriteAttempts: window.__p248Storage.writeAttempts,
        successfulWrites: JSON.stringify(window.__p248Storage.successfulWrites),
      }));
      const requestDelta = (after.resources - before.resources) +
        (after.projections - before.projections) + (after.decorations - before.decorations);
      assert.equal(requestDelta, 0, "current-row click must not issue data or resource requests");
      assert.equal(after.storageWriteAttempts, before.storageWriteAttempts, "current-row close must not write the desktop preference");
      assert.equal(after.successfulWrites, before.successfulWrites, "current-row close must leave stored values unchanged");
      currentRowRequestDelta += requestDelta;
      currentRowClicks += 1;
    }
  }
  const currentRowNoop = await page.evaluate(() => {
    const baseline = window.__p217.noopBaseline;
    const chat = document.querySelector('[data-testid="source-chat"]');
    const timeline = document.querySelector('[data-testid="timeline"]');
    const composer = document.querySelector('textarea[aria-label="Composer"]');
    const liveClient = window.__p217.clients.find((candidate) => candidate.clientRunning);
    return {
      documentStable: baseline.document === document,
      sentinelStable: baseline.sentinel === document.querySelector('#p241-document-sentinel'),
      chatStable: baseline.chat === chat,
      timelineStable: baseline.timeline === timeline,
      composerStable: baseline.composer === composer,
      nonUiStable: baseline.nonUi === document.querySelector('[data-testid="non-ui-feature"]'),
      mountsStable: baseline.mounts === JSON.stringify(window.__p217.mounts),
      unmountsStable: baseline.unmounts === JSON.stringify(window.__p217.unmounts),
      clientStable: baseline.client === liveClient,
      roomStable: liveClient?.room === baseline.client?.room,
      listenersStable: baseline.listeners === window.__p217.clients.reduce((count, candidate) => count + candidate.totalListeners() + candidate.room.totalListeners(), 0),
      historyStable: baseline.historyLength === history.length,
      navigationStable: baseline.navigationEntries === performance.getEntriesByType('navigation').length,
      draft: composer.value,
      selection: [composer.selectionStart, composer.selectionEnd],
      scrollTop: timeline.scrollTop,
      typing: chat.dataset.typing,
      unreadCursor: chat.dataset.unreadCursor,
      attachment: chat.dataset.attachment,
      session: chat.dataset.session,
      room: chat.dataset.room,
      sendTarget: chat.dataset.sendTarget,
    };
  });
  assert.deepEqual(currentRowNoop, {
    documentStable: true, sentinelStable: true, chatStable: true, timelineStable: true,
    composerStable: true, nonUiStable: true, mountsStable: true, unmountsStable: true,
    clientStable: true, roomStable: true, listenersStable: true, historyStable: true,
    navigationStable: true, draft: "draft-a", selection: [1, 5], scrollTop: 317,
    typing: "true", unreadCursor: "event-a-final", attachment: "attachment-a",
    session: "A", room: "!room-A:oysterun.local", sendTarget: "A",
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForFunction(() => window.innerWidth === 375);
  await page.waitForTimeout(50);

  // Rapid A -> B -> C: B is cached as running but its started client is superseded.
  await openAndSelect("B");
  await page.waitForFunction(() => window.__p217.clients.some((client) => client.sessionId === 'B' && client.clientRunning));
  await openAndSelect("C");
  await page.waitForURL("**/app/sessions/C/chat");
  // Keep the superseded client in flight until the newer intent commits rather
  // than assuming two physical browser clicks complete inside a 1500ms delay.
  await page.evaluate(() => window.__p217.bPreparationReleases.splice(0).forEach((release) => release()));
  await page.waitForFunction(() => window.__p217.clients
    .filter((client) => client.sessionId === 'B')
    .every((client) => !client.clientRunning && client.stopCount === 1));
  const rapid = await page.evaluate(() => ({
    commits: [...window.__p217.commits],
    bClients: window.__p217.clients.filter((client) => client.sessionId === 'B').map((client) => ({ running: client.clientRunning, stops: client.stopCount })),
    live: window.__p217.clients.filter((client) => client.clientRunning).map((client) => client.sessionId),
  }));
  assert.deepEqual(rapid.commits, ["C"]);
  assert.ok(rapid.bClients.length === 1 && rapid.bClients.every((client) => !client.running && client.stops === 1));
  assert.deepEqual(rapid.live, ["C"]);

  // Back while another B transition is in flight supersedes B and commits only A.
  await openAndSelect("B");
  await page.waitForFunction(() => window.__p217.clients.filter((client) => client.sessionId === 'B').length === 2 && window.__p217.clients.at(-1).clientRunning);
  await page.evaluate(() => history.back());
  await page.waitForURL("**/app/sessions/A/chat");
  await page.evaluate(() => window.__p217.bPreparationReleases.splice(0).forEach((release) => release()));
  await page.waitForFunction(() =>
    window.__p217.clients
      .filter((client) => client.sessionId === 'B')
      .every(
        (client) =>
          !client.clientRunning &&
          client.stopCount === 1 &&
          client.totalListeners() + client.room.totalListeners() === 0
      )
  );
  const back = await page.evaluate(() => ({
    commits: [...window.__p217.commits],
    bClients: window.__p217.clients.filter((client) => client.sessionId === 'B').map((client) => ({ running: client.clientRunning, stops: client.stopCount, listeners: client.totalListeners() + client.room.totalListeners() })),
    live: window.__p217.clients.filter((client) => client.clientRunning).map((client) => client.sessionId),
    committedProofs: window.__p217.proofs.filter((proof) => proof.stage === 'committed').map((proof) => proof.target_session_id),
  }));
  assert.deepEqual(back.commits, ["C", "A"]);
  assert.ok(back.bClients.every((client) => !client.running && client.stops === 1 && client.listeners === 0));
  assert.deepEqual(back.live, ["A"]);
  assert.deepEqual(back.committedProofs, ["C", "A"]);

  // Canonical item-8 404: destination never commits and source A remains exact and usable.
  hostModes.set("B", { status: 404, startDelayMs: 0 });
  const sourceBeforeFailure = await snapshot();
  await page.evaluate(() => { window.__p217.sourceNode = document.querySelector('[data-testid="source-chat"]'); });
  const bRequestsBefore = requestCounts.get("B") || 0;
  await openAndSelect("B");
  const notice = page.getByTestId("oysterun-session-transition-notice");
  await notice.waitFor();
  await assert.doesNotReject(() => page.getByRole("button", { name: "Retry" }).waitFor());
  assert.match(await notice.textContent(), /Session B is unavailable \(404\)\. Retry\./);
  const sourceAfterFailure = await snapshot();
  assert.deepEqual(sourceAfterFailure, sourceBeforeFailure);
  assert.equal(await page.evaluate(() => window.__p217.sourceNode === document.querySelector('[data-testid="source-chat"]')), true);
  assert.equal(await page.getByTestId("send-target").isEnabled(), true);
  assert.equal(requestCounts.get("B"), bRequestsBefore + 1);
  await page.getByRole("button", { name: "Retry" }).click();
  await page.waitForFunction((count) => window.__p217.proofs.filter((proof) => proof.target_session_id === 'B' && proof.stage === 'rolled_back').length >= count, 2);
  assert.equal(requestCounts.get("B"), bRequestsBefore + 2);

  await ensureSwitcherOpen();
  const currentRow = page.getByTestId("oysterun-session-switcher-row-A");
  assert.equal(await currentRow.locator('[aria-current="page"]').getAttribute("aria-current"), "page");
  const final = await page.evaluate(() => {
    const clients = window.__p217.clients;
    const liveClients = clients.filter((client) => client.clientRunning);
    return {
      url: location.pathname,
      navigationEntries: performance.getEntriesByType('navigation').length,
      navigationLog: [...window.__p217.navigationLog],
      commits: [...window.__p217.commits],
      liveClients: liveClients.map((client) => ({ session: client.sessionId, sync: client.listenerCount('sync'), listeners: client.totalListeners(), roomListeners: client.room.totalListeners() })),
      stoppedClientsHaveNoListeners: clients.filter((client) => !client.clientRunning).every((client) => client.totalListeners() + client.room.totalListeners() === 0),
      rolledBack404: window.__p217.proofs.filter((proof) => proof.target_session_id === 'B' && proof.stage === 'rolled_back').length,
    };
  });
  assert.equal(final.url, "/app/sessions/A/chat");
  assert.equal(final.navigationEntries, 1);
  assert.ok(!final.navigationLog.includes("/app/sessions/B/chat"), "unavailable destination URL must never commit");
  assert.deepEqual(final.commits, ["C", "A"]);
  assert.deepEqual(final.liveClients, [{ session: "A", sync: 1, listeners: 2, roomListeners: 2 }]);
  assert.equal(final.stoppedClientsHaveNoListeners, true);
  assert.equal(final.rolledBack404, 2);
  const unexpectedBrowserErrors = browserErrors.filter(
    (message) => !message.includes("Failed to load resource: the server responded with a status of 404")
  );
  assert.deepEqual(unexpectedBrowserErrors, []);

  // P269: execute the actual Chat owner with categories, then collection
  // transitions and initial loading/error. These are component fixtures, not HP.
  const categoryPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const assertNoBulk = async () => {
    assert.equal(await categoryPage.getByRole("button", { name: /all Session categories/ }).count(), 0);
    assert.equal(await categoryPage.locator('.BulkControls, .BulkControl, .SectionHeading').count(), 0);
    assert.equal(await categoryPage.locator('button').evaluateAll(nodes => nodes.some(node => /[⊞⊟]/.test(node.textContent))), false);
  };
  try {
    await categoryPage.goto(`${origin}/app/sessions/A/chat?p269=categories`);
    const alpha = categoryPage.locator('[data-oysterun-session-tag-group-toggle="alpha"]');
    const beta = categoryPage.locator('[data-oysterun-session-tag-group-toggle="beta"]');
    await alpha.waitFor(); await beta.waitFor(); await assertNoBulk();
    assert.equal(await categoryPage.locator('[data-testid^="oysterun-session-switcher-row-"]').count(), 3);
    await alpha.click(); assert.equal(await alpha.getAttribute('aria-expanded'), 'false');
    await alpha.press('Enter'); assert.equal(await alpha.getAttribute('aria-expanded'), 'true');
    await beta.focus(); await beta.press('Space'); assert.equal(await beta.getAttribute('aria-expanded'), 'false');
    await categoryPage.reload(); await beta.waitFor();
    assert.equal(await beta.getAttribute('aria-expanded'), 'false');
    assert.equal(await categoryPage.getByTestId('oysterun-session-switcher-row-C').isVisible(), true);
    await beta.click();
    assert.equal(await categoryPage.getByTestId('oysterun-session-switcher-row-A').locator('[aria-current="page"]').count(), 1);
    await categoryPage.evaluate(() => window.__p269SetRows([]));
    await categoryPage.waitForFunction(() => !document.querySelector('[data-testid^="oysterun-session-switcher-row-"]'));
    await assertNoBulk();
    await categoryPage.evaluate(() => window.__p269SetRows([{session_id:'C',session_name:'Untagged',kind:'running',running:true,tags:[],runtime:'codex'}]));
    await categoryPage.getByTestId('oysterun-session-switcher-row-C').waitFor();
    assert.equal(await categoryPage.locator('[data-oysterun-session-tag-group]').count(), 0); await assertNoBulk();
    await categoryPage.evaluate(() => window.__p269SetRows([{session_id:'C',session_name:'New category',kind:'running',running:true,tags:['Gamma'],runtime:'codex'}]));
    await categoryPage.locator('[data-oysterun-session-tag-group-toggle="gamma"]').waitFor(); await assertNoBulk();
    await categoryPage.goto(`${origin}/app/sessions/A/chat?p269=loading`);
    await categoryPage.getByLabel('Loading Sessions').waitFor(); await assertNoBulk();
    await categoryPage.goto(`${origin}/app/sessions/A/chat?p269=error`);
    await categoryPage.getByRole('alert').filter({hasText:'Category fixture unavailable'}).waitFor();
    assert.equal(await categoryPage.getByRole('button', {name:'Retry',exact:true}).count(), 1); await assertNoBulk();
  } finally { await categoryPage.close(); }

  process.stdout.write(`${JSON.stringify({
    status: "ok",
    p269_actual_chat_owner_categories_keyboard_persistence_collection_loading_error: true,
    actual_client_root_boundary_executed: true,
    actual_responsive_shell_rows_clicked: true,
    canonical_bootstrap_404_executed: true,
    source_a_mounted_and_usable: true,
    source_binding_draft_lifecycle_send_and_row_unchanged: true,
    destination_url_never_committed: true,
    navigation_entry_count: final.navigationEntries,
    bounded_error_and_retry_rendered: true,
    uncommitted_destination_clients_stopped: true,
    source_client_running: true,
    sync_listener_growth: false,
    rapid_a_b_c_last_intent_only: true,
    back_during_inflight_last_intent_only: true,
    live_client_count: final.liveClients.length,
    host_bootstrap_request_counts: Object.fromEntries(requestCounts),
    current_row_noop_clicks: currentRowClicks,
    current_row_viewports: ["375x812", "1440x900"],
    current_row_document_sentinel_stable: currentRowNoop.documentStable && currentRowNoop.sentinelStable,
    current_row_mount_counters_stable: currentRowNoop.mountsStable && currentRowNoop.unmountsStable,
    current_row_request_delta: currentRowRequestDelta,
    current_row_history_delta: 0,
    current_row_matrix_room_client_identity_stable: currentRowNoop.clientStable && currentRowNoop.roomStable,
    current_row_listener_delta: 0,
    current_row_draft_scroll_selection_typing_unread_attachment_stable: true,
    p248_loaded_projection_no_inflight_baseline: true,
    p248_repeated_open_close_data_request_delta: 0,
    p248_current_row_storage_delta: 0,
    p248_explicit_toggle_single_intended_write: true,
    p248_phone_desktop_preference_reads_and_writes: 0,
    p248_storage_failure_safe: true,
  })}\n`);
} finally {
  await browser.close();
  server.close();
  await once(server, "close");
  esbuild.stop();
  rmSync(tempRoot, { recursive: true, force: true });
}
