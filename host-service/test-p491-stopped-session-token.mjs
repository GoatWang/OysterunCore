import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const {
  isStoppedSessionForbiddenSyncError,
  reconcileStoppedSessionTokens,
} = await import(pathToFileURL(join(root, "dev/client/connectivity/stopped-session-token.mjs")).href);

const forgotten = [];
let retained = [];
reconcileStoppedSessionTokens(
  [
    { session_id: "session-a", running: false },
    { session_id: "session-b", running: true },
    { session_id: "session-c", running: false },
  ],
  {
    forget: (sessionId) => forgotten.push(sessionId),
    retainLive: (sessionIds) => {
      retained = sessionIds;
    },
  }
);
assert.deepEqual(forgotten, ["session-a", "session-c"]);
assert.deepEqual(retained, ["session-b"]);

const { isStoppedSessionTarget, retireStoppedSessionTarget } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/stopped-session-token.mjs")).href
);

// Correction 3: one page that once had A live (its bootstrap, committed client
// and warm client cached) opens A after A stopped. Each entry point sees the
// ready list differently; every one must start with a fresh bootstrap.
function page() {
  const tokens = new Map([["session-a", "old-live-a"], ["session-b", "live-b"]]);
  const warm = new Map([["session-a", "warm-a"], ["session-b", "warm-b"]]);
  let committed = "session-a";
  return {
    tokens,
    warm,
    get committed() { return committed; },
    retire(rows, sessionId) {
      return retireStoppedSessionTarget({
        rows,
        sessionId,
        forgetToken: (id) => tokens.delete(id),
        forgetCommitted: (id) => { if (committed === id) committed = undefined; },
        dropWarmClient: (id) => warm.delete(id),
      });
    },
    // What ClientRoot does next: the warm pool, then the cached bootstrap, else a new one.
    firstRequest(sessionId) {
      if (warm.has(sessionId)) return `sync with warm client ${warm.get(sessionId)}`;
      if (committed === sessionId || tokens.has(sessionId)) return `sync with ${tokens.get(sessionId)}`;
      return "bootstrap";
    },
  };
}

const entryPoints = {
  // Sessions page: the refreshed list carries A as a stopped row.
  "Sessions page Stopped row": [
    { session_id: "session-a", running: false },
    { session_id: "session-b", running: true },
  ],
  // Chat sidebar Stopped row: A is only in the Stopped history, not the live list.
  "sidebar Stopped row": [{ session_id: "session-b", running: true }],
  // Message search Open: the list never had a stopped row for A.
  "message search Open": [{ session_id: "session-b", running: true }],
};
for (const [entry, rows] of Object.entries(entryPoints)) {
  const p = page();
  assert.equal(p.retire(rows, "session-a"), true, entry);
  assert.equal(p.firstRequest("session-a"), "bootstrap", `${entry}: the first request is a fresh bootstrap`);
  assert.equal(p.committed, undefined, `${entry}: the committed live bootstrap of A is gone`);
  assert.equal(p.tokens.get("session-b"), "live-b", `${entry}: other Sessions keep their token`);
  assert.equal(p.warm.get("session-b"), "warm-b", `${entry}: other Sessions keep their warm client`);
}

// A running target keeps its token and warm client (P408 instant switch).
const running = page();
assert.equal(running.retire([{ session_id: "session-b", running: true }], "session-b"), false);
assert.equal(running.firstRequest("session-b"), "sync with warm client warm-b");
assert.equal(isStoppedSessionTarget([{ session_id: "a", running: true }], "a"), false);
assert.equal(isStoppedSessionTarget([], ""), false, "no target, nothing retired");

// ClientRoot runs the rule before any cache or warm-pool lookup on both paths.
const clientRoot = await import("node:fs/promises").then(({ readFile }) =>
  readFile(join(root, "dev/client/web-chat/src/app/pages/client/ClientRoot.tsx"), "utf8")
);
const initialLoad = clientRoot.indexOf("const [loadState, loadMatrix]");
const initialRetire = clientRoot.indexOf("retireStoppedSessionOpen(", initialLoad);
const initialBootstrap = clientRoot.indexOf("await loadOysterunMatrixBootstrap()", initialLoad);
assert.ok(initialRetire > initialLoad && initialBootstrap > initialRetire, "Chat mount retires a stopped target before bootstrap");
const transition = clientRoot.indexOf("const transitionToSession");
const transitionRetire = clientRoot.indexOf("retireStoppedSessionOpen(targetSessionId)", transition);
const firstWarmTake = clientRoot.indexOf("warmPool.take(targetSessionId)", transition);
assert.ok(transitionRetire > transition && firstWarmTake > transitionRetire, "a Session switch retires a stopped target before the warm pool");
assert.doesNotMatch(clientRoot, /consumeOysterunStoppedSessionOpen/, "no entry-point-specific intent remains");

assert.equal(
  isStoppedSessionForbiddenSyncError({ httpStatus: 403, errcode: "M_FORBIDDEN" }),
  true,
  "the stopped live token's 403 M_FORBIDDEN must trigger the one existing retry"
);
assert.equal(isStoppedSessionForbiddenSyncError({ status: 403, errcode: "M_FORBIDDEN" }), true);
assert.equal(isStoppedSessionForbiddenSyncError({ httpStatus: 403, errcode: "M_UNKNOWN_TOKEN" }), false);
assert.equal(isStoppedSessionForbiddenSyncError({ httpStatus: 401, errcode: "M_FORBIDDEN" }), false);
assert.equal(isStoppedSessionForbiddenSyncError(new Error("offline")), false);

console.log("PASS P491 every entry point opens a stopped Session with a fresh bootstrap; 403 M_FORBIDDEN /sync keeps the bounded retry");
