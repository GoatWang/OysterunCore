import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P773: after Codex Sessions fail to restore (logged out, or the provider thread is gone), the
// AI tool update must not stay "busy" forever. Codex ends its failed app-server like the other
// adapters, and the idle check does not wait for a restore that already failed or a
// sign-in-required shell. A Session that is really working still holds the update (P755 C7).

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p773-"));
const workspace = join(testRoot, "workspace");
mkdirSync(join(testRoot, "config"), { recursive: true });
mkdirSync(workspace, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = join(testRoot, "config");

const { CodexAppServerAdapter, CodexAppServerSession } = await import("./adapters/codex-app-server-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { WeeklyProviderUpdates } = await import("./weekly-provider-updates.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
test.after(() => rmSync(testRoot, { recursive: true, force: true }));

const AUTH_ERROR = "401 Unauthorized: Codex provider is not logged in. Run codex login";

// Fake `codex app-server` that, like the real one, keeps running after a JSON-RPC error.
// thread/resume of a thread in `auth` answers an authentication error, an unknown thread
// answers "thread not found"; only kill() ends the process.
function fakeCodex({ threads, auth, log }) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.pid = 7730;
  proc.kills = 0;
  const emit = (message) => proc.stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`));
  proc.stdin = {
    writable: true,
    write(chunk) {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const request = JSON.parse(line);
        if (!("id" in request) || !request.method) continue;
        log.push({ method: request.method, params: request.params });
        setTimeout(() => {
          if (proc.exited) return;
          if (request.method === "thread/start") {
            const id = `thread-${threads.size + auth.size + 1}`;
            threads.add(id);
            emit({ id: request.id, result: { thread: { id } } });
          } else if (request.method === "thread/resume") {
            const id = request.params?.threadId;
            if (auth.has(id)) emit({ id: request.id, error: { code: -32000, message: AUTH_ERROR } });
            else if (threads.has(id)) emit({ id: request.id, result: { thread: { id }, initialTurnsPage: { data: [] } } });
            else emit({ id: request.id, error: { code: -32600, message: `no rollout found for thread id ${id}` } });
          } else {
            emit({ id: request.id, result: {} });
          }
        }, 2);
      }
      return true;
    },
    end() { this.writable = false; },
  };
  proc.kill = () => {
    proc.kills++;
    if (proc.exited) return;
    proc.exited = true;
    queueMicrotask(() => proc.emit("exit", null, "SIGTERM"));
  };
  return proc;
}

function harness() {
  const threads = new Set();
  const auth = new Set();
  const log = [];
  const procs = [];
  const codexAdapter = new CodexAppServerAdapter({
    command: process.execPath,
    spawnFn: () => { const proc = fakeCodex({ threads, auth, log }); procs.push(proc); return proc; },
  });
  const makeManager = () => new SessionManager({
    userLoginShellPath: readyUserLoginShellPath(),
    codexAdapter,
    getCurrentConfig: () => ({ claude_command: process.execPath, codex_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  return { threads, auth, log, procs, makeManager };
}

async function until(read, label, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (read()) return;
    await sleep(5);
  }
  assert.fail(`timed out: ${label}`);
}

// One AI tool row whose update installs only when the Session gate admits it.
function providerUpdates(t, withIdleSessions) {
  const directory = mkdtempSync(join(testRoot, "weekly-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const local = { codex: "1.0.0" };
  const installs = [];
  const channel = {
    inspect: async id => ({ id, name: id, status: "available", installed: local[id], latest: "1.0.1",
      binding: { command: id }, target: { version: "1.0.1" }, previous: { version: "1.0.0" } }),
    readInstalled: async row => local[row.id],
    download: async (spec, out) => writeFileSync(out, spec.version),
    install: async (row, tar) => { local[row.id] = readFileSync(tar, "utf8"); installs.push([row.id, local[row.id]]); },
  };
  const options = { directory, channel, withIdleSessions, ids: ["codex"], now: () => new Date(2026, 11, 7, 9) };
  const service = new WeeklyProviderUpdates(options);
  const update = async () => {
    service.decide({ batch: service.view().batch, action: "update", id: "codex" });
    await service.tail;
    return service.view().rows[0].status;
  };
  return { service, options, installs, update };
}

async function startedCodex(manager, id) {
  const session = manager.start({ agentId: `agent-${id}`, cwd: workspace, provider: "codex", sessionId: id, sessionName: id });
  await until(() => session._ready === true, `${id} ready`);
  session.send("hello");
  await until(() => session.threadId, `${id} thread`);
  return session;
}

test("Codex ends its app-server when thread/resume fails, for a sign-in error and a lost thread", async () => {
  for (const kind of ["auth", "missing"]) {
    const threads = new Set();
    const auth = new Set(kind === "auth" ? ["thread-x"] : []);
    const proc = fakeCodex({ threads, auth, log: [] });
    const session = new CodexAppServerSession(`p773-${kind}`, proc, { cwd: workspace, resumeSessionId: "thread-x" });
    const errors = [];
    const exits = [];
    session.on("error", (error) => errors.push(error));
    session.on("exit", (code, signal) => exits.push(signal));
    await until(() => exits.length === 1, `${kind} exit`);
    assert.equal(errors.length, 1, kind);
    assert.equal(errors[0].readiness_stage, "thread/resume", kind);
    assert.equal(session.alive, false, kind);
    assert.equal(session._ready, false, kind);
    assert.ok(proc.kills >= 1, kind);
    assert.equal(proc.stdin.writable, false, kind);
  }
});

test("planned restart restore: failed Codex restores leave no live runtime and the update runs", async (t) => {
  const h = harness();
  const first = h.makeManager();
  const lost = await startedCodex(first, "lost");
  const loggedOut = await startedCodex(first, "logged-out");
  const kept = await startedCodex(first, "kept");
  const rows = first.snapshotHostRestartState();
  for (const session of [lost, loggedOut, kept]) session.stop();
  await sleep(20);
  // The provider lost one thread and is logged out for another; "kept" resumes normally.
  h.threads.delete(lost.threadId);
  h.threads.delete(loggedOut.threadId);
  h.auth.add(loggedOut.threadId);

  const next = h.makeManager();
  const settled = [];
  const result = next.restoreHostRestartState(rows, {
    restartId: "p773-restart",
    providerConversationEvidence: () => "present",
    onSessionSettled: (outcome) => settled.push(outcome),
  });
  assert.equal(result.restored.length, 3, JSON.stringify(result.failed));
  await until(() => settled.length === 3, "three settled");
  const byId = Object.fromEntries(settled.map((entry) => [entry.session_id, entry.outcome]));
  assert.deepEqual(byId, { lost: "failed", "logged-out": "failed", kept: "ready" });
  await until(() => !next.getSession("lost") && next.getSession("logged-out")?.alive === false, "failed runtimes ended");
  // The sign-in-required shell is kept, as before, but its process has ended.
  assert.ok(next.getSession("logged-out").providerAuthRequired);
  assert.equal(next.getSession("kept")._ready, true);

  const { service, update, installs } = providerUpdates(t, (operation) => next.withIdleProviderSessions(operation));
  await service.tick();
  assert.equal(await update(), "updated");
  assert.deepEqual(installs, [["codex", "1.0.1"]]);
  for (const id of [...next.sessions.keys()]) await next.killSession(id).catch(() => {});
});

test("planned restart restore stops a failed runtime even when the provider process stays up", async (t) => {
  const h = harness();
  const first = h.makeManager();
  const lost = await startedCodex(first, "lost-2");
  const rows = first.snapshotHostRestartState();
  lost.stop();
  await sleep(20);
  h.threads.delete(lost.threadId);
  // Simulate an adapter that does not end its own failed startup (the Codex behaviour before P773).
  const stop = CodexAppServerSession.prototype.stop;
  CodexAppServerSession.prototype.stop = function () {};
  t.after(() => { CodexAppServerSession.prototype.stop = stop; });
  const next = h.makeManager();
  const settled = [];
  next.restoreHostRestartState(rows, {
    restartId: "p773-restart-2",
    providerConversationEvidence: () => "present",
    onSessionSettled: (outcome) => settled.push(outcome),
  });
  await until(() => settled.length === 1, "settled");
  assert.equal(settled[0].outcome, "failed");
  await until(() => !next.getSession("lost-2"), "manager stopped the failed runtime");
  assert.equal(h.procs.at(-1).exited, true);
  assert.equal(await next.withIdleProviderSessions(() => {}), true);
});

function liveSession(id, extra = {}) {
  return { id, provider: "codex", alive: true, _ready: false, _deliveryState: "starting",
    getPendingControlRequests: () => [], ...extra };
}

test("the idle check skips failed restores and sign-in shells but waits for real work", async (t) => {
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath() });
  const failedOpen = liveSession("failed-open");
  const failedRestart = liveSession("failed-restart", {
    hostRestartRestore: { restore_status: "provider_runtime_restore_failed", provider_transport_restored: false },
  });
  const authShell = liveSession("auth-shell", {
    _deliveryState: "auth_required", chatShellReady: true,
    providerAuthRequired: { provider: "codex", failureClassification: "provider_authentication_failed" },
  });
  manager.desiredOpenRestoreOutcomes.set("failed-open", { session_id: "failed-open", state: "failed", reason: "provider_runtime_restore_failed" });
  for (const session of [failedOpen, failedRestart, authShell]) manager.sessions.set(session.id, session);

  const { service, update, installs, options } = providerUpdates(t, (operation) => manager.withIdleProviderSessions(operation));
  await service.tick();
  // Only failed or sign-in-required Sessions: the update runs.
  assert.equal(await manager.withIdleProviderSessions(() => {}), true);

  // A working Session holds the update; when its turn finishes, the update runs (P755 C7).
  const working = liveSession("working", { _ready: true, _deliveryState: "ready", activeTurnId: "turn-1" });
  manager.sessions.set("working", working);
  assert.equal(await update(), "busy");
  assert.deepEqual(installs, []);
  working.activeTurnId = null;

  // A Session still starting (no failure yet) also holds it, and so does a failed Session
  // that Restart is replacing.
  const starting = liveSession("starting");
  manager.sessions.set("starting", starting);
  assert.equal(await manager.withIdleProviderSessions(() => assert.fail("starting Session")), false);
  manager.sessions.delete("starting");
  failedOpen._hostReplacingRuntime = true;
  assert.equal(await manager.withIdleProviderSessions(() => assert.fail("replacing runtime")), false);
  failedOpen._hostReplacingRuntime = false;

  assert.equal(await update(), "updated");
  assert.deepEqual(installs, [["codex", "1.0.1"]]);

  // recover() after a restart in "updating" completes instead of waiting forever.
  for (const row of service.current().rows) row.status = "updating";
  service.save();
  const rebooted = new WeeklyProviderUpdates(options);
  await rebooted.tick();
  assert.equal(rebooted.recovered, true);
  assert.equal(rebooted.view().rows[0].status, "updated");
});

test("boot restore stops any failed runtime that is still running, not only a timed-out one", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const pass = server.slice(server.indexOf("const failedCount = aggregate.failed.length;"));
  assert.match(pass, /const failedRuntime = sessionManager\.getSession\(failure\.session_id\);\s*if \(\s*failedRuntime &&\s*\(failure\.reason === "restore_timeout" \|\|\s*\(failedRuntime\.alive === true && failedRuntime\._ready !== true\)\)\s*\) \{\s*try \{\s*await sessionManager\.killSession\(failure\.session_id\);/);
});
