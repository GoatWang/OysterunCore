import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// P493: a Session that was stopped when this page opened it (P398 read-only
// bootstrap cached) and was then resumed elsewhere (CLI, Host API, another
// page or device) opens live; a read-only Chat on screen becomes live in place.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { isReusableMatrixBootstrap, createReadOnlyResumeWatch, retireStoppedSessionTarget } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/stopped-session-token.mjs")).href
);

let cases = 0;
const check = (name, fn) => {
  cases += 1;
  fn();
  console.log(`PASS ${name}`);
};

const live = (id) => ({ binding: { host_session_id: id }, read_only: false, token: `live-${id}` });
const readOnly = (id) => ({ binding: { host_session_id: id }, read_only: true, stopped_session: true, token: `ro-${id}` });
const running = (id) => ({ session_id: id, kind: "running", running: true });
const history = (id) => ({ session_id: id, kind: "history", running: false });

// A page model with the same cache rule as acquireOysterunMatrixBootstrapForSession and the same
// stopped-target rule as ClientRoot (P491). `host` is the Host's answer: live when running.
function page(hostRunning) {
  const cache = new Map();
  const bootstraps = [];
  const acquire = (id) => {
    const reusable = cache.get(id);
    if (isReusableMatrixBootstrap(reusable)) return reusable;
    cache.delete(id);
    const fresh = hostRunning.has(id) ? live(id) : readOnly(id);
    bootstraps.push(id);
    cache.set(id, fresh);
    return fresh;
  };
  const open = (id, rows) => {
    retireStoppedSessionTarget({
      rows,
      sessionId: id,
      forgetToken: (sid) => cache.delete(sid),
      forgetCommitted: () => {},
      dropWarmClient: () => {},
    });
    return acquire(id);
  };
  return { cache, bootstraps, open };
}

check("bootstrap reuse: live reused, read-only and missing not", () => {
  assert.equal(isReusableMatrixBootstrap(live("a")), true);
  assert.equal(isReusableMatrixBootstrap(readOnly("a")), false);
  assert.equal(isReusableMatrixBootstrap(undefined), false);
  assert.equal(isReusableMatrixBootstrap({ binding: {} }), true, "a bootstrap without the flag is live (as before)");
});

for (const via of ["CLI", "Host API", "another page", "another device"]) {
  check(`HP 1: A opened read-only, switched to B, A resumed via ${via}, A opened again: live`, () => {
    const hostRunning = new Set(["b"]);
    const p = page(hostRunning);
    assert.equal(p.open("a", [running("b"), history("a")]).read_only, true, "stopped A opens read-only (P398)");
    p.open("b", [running("b"), history("a")]);
    hostRunning.add("a"); // resumed elsewhere; every path makes A a running row
    const opened = p.open("a", [running("a"), running("b")]);
    assert.equal(opened.read_only, false, "live Chat with composer");
    assert.equal(p.bootstraps.filter((id) => id === "a").length, 2, "a new bootstrap, the cached read-only one is not reused");
  });
}

check("the list still shows A stopped (push not yet seen) but the Host already runs it: the Host decides", () => {
  const hostRunning = new Set();
  const p = page(hostRunning);
  p.open("a", [history("a")]);
  hostRunning.add("a");
  assert.equal(p.open("a", [history("a")]).read_only, false);
});

check("cached read-only token, page reloaded: the new page has no cache and bootstraps (live)", () => {
  const hostRunning = new Set();
  const before = page(hostRunning);
  before.open("a", [history("a")]);
  hostRunning.add("a");
  const after = page(hostRunning);
  assert.equal(after.open("a", [running("a")]).read_only, false);
});

check("unaffected: a stopped Session still opens read-only every time (P491)", () => {
  const p = page(new Set());
  assert.equal(p.open("a", [history("a")]).read_only, true);
  assert.equal(p.open("a", [history("a")]).read_only, true);
});

check("unaffected: a running Session's live token is still reused (P408)", () => {
  const p = page(new Set(["a"]));
  p.open("a", [running("a")]);
  p.open("a", [running("a")]);
  assert.equal(p.bootstraps.length, 1);
});

check("HP 2: the shown read-only Chat: A's row becomes running -> one rebuild", () => {
  const watch = createReadOnlyResumeWatch();
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("b")] }), false, "still stopped");
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("a"), running("b")] }), true);
  assert.equal(
    watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("a"), running("b")] }),
    false,
    "later pushes during the rebuild do not start another"
  );
});

check("stop and resume again while shown read-only: rebuilt again", () => {
  const watch = createReadOnlyResumeWatch();
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("a")] }), true);
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [history("a")] }), false);
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("a")] }), true);
});

check("the Chat became live, later stopped (P398) and resumed with no stopped push in between: rebuilt", () => {
  const watch = createReadOnlyResumeWatch();
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("a")] }), true);
  watch.reset(); // live Chat
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("a")] }), true);
});

check("not read-only, another Session resumed, no Session: nothing", () => {
  const watch = createReadOnlyResumeWatch();
  assert.equal(watch.shouldRebuild({ readOnly: false, sessionId: "a", rows: [running("a")] }), false);
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("b"), history("a")] }), false);
  assert.equal(watch.shouldRebuild({ readOnly: true, sessionId: "", rows: [running("a")] }), false);
});

check("visible / foreground re-check: the Host says live -> rebuild once; stopped or another Session -> nothing", () => {
  const watch = createReadOnlyResumeWatch();
  assert.equal(watch.shouldRebuildFromHostStatus({ readOnly: true, sessionId: "a", status: { session_id: "a", alive: false } }), false);
  assert.equal(watch.shouldRebuildFromHostStatus({ readOnly: true, sessionId: "a", status: { session_id: "b", alive: true } }), false);
  assert.equal(watch.shouldRebuildFromHostStatus({ readOnly: false, sessionId: "a", status: { session_id: "a", alive: true } }), false);
  assert.equal(watch.shouldRebuildFromHostStatus({ readOnly: true, sessionId: "a", status: { session_id: "a", alive: true } }), true);
  assert.equal(
    watch.shouldRebuild({ readOnly: true, sessionId: "a", rows: [running("a")] }),
    false,
    "the push that follows joins the same rebuild"
  );
});

// Wiring in the page.
const clientRoot = await readFile(join(root, "dev/client/web-chat/src/app/pages/client/ClientRoot.tsx"), "utf8");
const hostClient = await readFile(join(root, "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"), "utf8");
check("wiring: the cached bootstrap is reused only when it is not read-only", () => {
  assert.match(
    hostClient,
    /const reusable = reusableMatrixBootstraps\.get\(normalizedSessionId\);\s*\/\/[^\n]*\n\s*if \(isReusableMatrixBootstrap\(reusable\)\) return reusable/
  );
});
check("wiring: the Sessions-collection subscription handles the shown read-only Chat before P398", () => {
  const sub = clientRoot.slice(clientRoot.indexOf("readOnlyResumeWatchRef.current ??="));
  const readOnlyBranch = sub.slice(sub.indexOf("if (isOysterunCurrentChatReadOnly()) {"), sub.indexOf("p398SeenRunningSessionRef.current = hostSessionId;"));
  assert.match(readOnlyBranch, /readOnlyResumeWatch\.shouldRebuild\(\{\s*readOnly: true,\s*sessionId: hostSessionId,\s*rows: view\.session_rows,/);
  assert.match(readOnlyBranch, /recoverMatrixClient\('p493_read_only_session_resumed'\)/);
  assert.match(readOnlyBranch, /return;\s*\}\s*readOnlyResumeWatch\.reset\(\);/);
  assert.match(sub, /recoverMatrixClient\('p398_open_session_stopped'\)/, "P398 stop handling kept");
});
check("wiring: visible and App foreground ask the Host once for a read-only Chat", () => {
  const effect = clientRoot.slice(clientRoot.indexOf("// P493: back in the foreground"), clientRoot.indexOf("const routeCRoomEntryPending"));
  assert.match(effect, /getOysterunRouteCHostSessionStatus\(\)/);
  assert.match(effect, /shouldRebuildFromHostStatus/);
  // Correction 1: one source, so one read per foreground (the App plugin also turns a browser's
  // visibilitychange into appStateChange).
  assert.match(effect, /return subscribeOysterunAppForeground\(recheck\);/);
  assert.doesNotMatch(effect, /visibilitychange/, "no second listener for the same foreground");
  assert.match(effect, /if \(!isOysterunCurrentChatReadOnly\(\)\) return;/, "a live Chat does not ask");
  assert.doesNotMatch(effect, /setInterval/, "no polling");
});

console.log(`${cases}/${cases} P493 checks passed`);
