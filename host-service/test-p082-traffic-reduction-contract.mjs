// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(hostServiceDir);
const read = (path) => readFileSync(join(rootDir, path), "utf8");

const managedBrowser = read("dev/client/connectivity/managed-host-browser.mjs");
const logicalConnection = read(
  "dev/client/connectivity/logical-host-connection.mjs"
);
const logicalTransport = read(
  "dev/client/connectivity/webrtc-logical-transport.mjs"
);
const sqliteStore = read("host-service/routec-matrix-sqlite-store.mjs");
const matrixAdapter = read("host-service/routec-matrix-storage-adapter.mjs");
const setup = read("dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx");

assert.match(
  managedBrowser,
  /const BOOTSTRAP_MATRIX_SYNC_TIMEOUT_MS = 45_000;/
);
assert.match(
  managedBrowser,
  /timeoutMs:\s*MATRIX_SYNC_PATH\.test\(path\)\s*\? this\.bootstrapMatrixSyncTimeoutMs/
);
assert.match(logicalConnection, /timeoutMs,\s*\n\s*}\);/);
assert.match(
  logicalTransport,
  /timeoutMs = this\.timeoutMs[\s\S]*withTimeout\(\s*pending\.promise,\s*timeoutMs,/
);

assert.match(
  sqliteStore,
  /export function readRouteCMatrixSQLiteCurrentStateSince/
);
assert.match(
  sqliteStore,
  /WHERE s\.room_id = \? AND e\.stream_seq >= \?/
);
assert.match(
  matrixAdapter,
  /sinceSeq === null\s*\? roomStateEvents\(binding, room\)\s*:\s*readRouteCMatrixSQLiteCurrentStateSince/
);

assert.equal(
  (setup.match(/'\/providers'/g) || []).length,
  1,
  "Setup owns one provider-catalog request per mount"
);
assert.doesNotMatch(setup, /setInterval/);

const require = createRequire(
  new URL("../dev/client/web-chat/package.json", import.meta.url)
);
const { JSDOM } = require("jsdom");
const entry = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { BrowserRouter } from 'react-router-dom';
  import { SessionsSurface } from '${rootDir}/dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx';
  createRoot(document.getElementById('root')).render(
    React.createElement(BrowserRouter, null, React.createElement(SessionsSurface))
  );
`;
const hostClient = `
  const counts = window.__p082Counts;
  const view = {
    core_status: 'ready', decoration_status: 'ready', collection_id: 'p082',
    collection_revision: 1, session_rows: [], previews: [],
  };
  export const getOysterunHostSessionChatPathForSession = (id) => '/app/sessions/' + encodeURIComponent(id) + '/chat';
  export const getOysterunSessionDataSnapshot = () => view;
  export const oysterunSessionDataScope = () => 'test';
  export const OYSTERUN_HOST_REQUEST_REJECTED_EVENT = 'oysterun-host-request-rejected'; // P539
  export function setOysterunHostSignedIn() {} // P793
  export const subscribeOysterunSessionData = () => () => undefined;
  export const refreshOysterunSessionMetadata = async () => { counts.metadata += 1; return view; };
  export const refreshOysterunSessionDecoration = async () => { counts.decoration += 1; return view; };
  export const markOysterunSessionUnread = async () => undefined;
  export const oysterunHostPageErrorText = (reason) => reason?.data?.error || (reason instanceof Error ? reason.message : String(reason));
  export const readOysterunPushRegistrationStatus = async () => ({ status: 'missing' });
  export const registerOysterunPushToken = async () => ({ status: 'registered' });
  export const resolveOysterunIOSPushRegistrationIdentity = async () => ({ topic: '', environment: '' });
  export const sendOysterunPushTestNotification = async () => ({ results: [] });
  export const recordOysterunRouteCNavigationDiagnostic = () => undefined;
  export const requestOysterunSessionSurface = async (path) => {
    counts.paths.push(path);
    if (path.startsWith('/sessions/history')) return { sessions: [] };
    if (path === '/sessions?include_previews=0') return { desired_open_restore: null };
    if (path === '/sessions/previews') return { previews: [] };
    if (path === '/admin/update-status') return {};
    throw new Error('Unexpected P082 request: ' + path);
  };
`;
const bundle = await require("esbuild").build({
  stdin: {
    contents: entry,
    resolveDir: join(rootDir, "dev/client/web-chat"),
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  write: false,
  loader: { ".css": "empty" },
  plugins: [
    {
      name: "p082-react-session-seams",
      setup(build) {
        build.onResolve({ filter: /OysterunHostClient$/ }, () => ({
          path: "host-client",
          namespace: "p082",
        }));
        build.onResolve({ filter: /SharedHostFrame$/ }, () => ({
          path: "shared-frame",
          namespace: "p082",
        }));
        build.onResolve({ filter: /OysterunStaleSessionNotice$/ }, () => ({
          path: "stale-notice",
          namespace: "p082",
        }));
        build.onResolve({ filter: /provider-avatar\.mjs$/ }, () => ({
          path: "provider-avatar",
          namespace: "p082",
        }));
        build.onLoad({ filter: /host-client/, namespace: "p082" }, () => ({
          contents: hostClient,
          loader: "js",
        }));
        build.onLoad({ filter: /shared-frame/, namespace: "p082" }, () => ({
          contents:
            "export const SharedHostFrame = ({ children, topbarActions }) => [topbarActions, children];",
          loader: "js",
        }));
        build.onLoad({ filter: /stale-notice/, namespace: "p082" }, () => ({
          // The Sessions page imports the Host auth boundary (R1027 expired-session sign-in), which reads the rest.
          contents: "export const consumeOysterunStaleSessionNotice = () => ''; export const OYSTERUN_STALE_SESSION_NOTICE_PARAM = 'stale_clean_chat'; export const queueOysterunStaleSessionNotice = () => {};",
          loader: "js",
        }));
        build.onLoad({ filter: /provider-avatar/, namespace: "p082" }, () => ({
          contents:
            "export const getProviderAvatar = () => ({ src: 'data:image/svg+xml,fixture', background: '' });",
          loader: "js",
        }));
      },
    },
  ],
});

const dom = new JSDOM('<div id="root"></div>', {
  url: "https://synthetic.invalid/app/sessions",
  runScripts: "outside-only",
  pretendToBeVisual: true,
});
dom.window.TextEncoder = TextEncoder;
dom.window.TextDecoder = TextDecoder;
dom.window.__p082Counts = {
  metadata: 0,
  decoration: 0,
  paths: [],
  managedLifecycleStarts: 0,
};
dom.window.oysterunStartManagedHostConnection = () => {
  dom.window.__p082Counts.managedLifecycleStarts += 1;
};
const intervals = [];
dom.window.setInterval = (callback, delay) => {
  intervals.push({ callback, delay });
  return intervals.length;
};
dom.window.clearInterval = () => undefined;
dom.window.eval(bundle.outputFiles[0].text);

const countPath = (path) =>
  dom.window.__p082Counts.paths.filter((entryPath) => entryPath === path).length;
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
// P421 (Owner Q3 "A"): /app/sessions no longer lists Sessions; it reads the
// Session metadata once to choose the Chat or the "No sessions yet" screen.
// The sidebar owns the list and its refresh; this entry polls nothing.
await waitFor(
  () => dom.window.__p082Counts.metadata === 1 && dom.window.document.body.textContent.includes('No sessions yet'),
  "entry resolution"
);
await new Promise((resolve) => setTimeout(resolve, 50));
assert.equal(dom.window.__p082Counts.metadata, 1);
assert.equal(dom.window.__p082Counts.decoration, 0);
assert.equal(countPath("/sessions/history?include_previews=0"), 0);
assert.equal(countPath("/sessions?include_previews=0"), 0);
assert.equal(countPath("/sessions/previews"), 0);
assert.deepEqual(intervals, [], "the entry installs no refresh cadence");
assert.equal(
  dom.window.__p082Counts.managedLifecycleStarts,
  0,
  "the entry never competes with the managed transport lifecycle owner"
);
dom.window.close();

process.stdout.write(
  `${JSON.stringify({
    status: "ok",
    matrix_sync_timeout_ms: 45_000,
    incremental_state: "current_state_since_only",
    provider_catalog_loaded_once_per_setup_mount: true,
    sessions_entry_metadata_reads: 1,
  })}\n`
);
