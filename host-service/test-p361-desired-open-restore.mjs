import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P361: desired-open restore waits on provider-independent signals. The
// per-Session interval only paces the queue; only the total limit fails a
// Session that is still starting. A missing AgentFolder leaves the restore
// list once.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "oysterun-p361-restore-"));
const configDir = join(root, "config");
const presentFolder = join(root, "agents", "present");
mkdirSync(presentFolder, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
// The restore timers are unref'd like the Host's; the Host's own server keeps
// its event loop alive, so this test file keeps one alive as well.
const keepAlive = setInterval(() => {}, 1_000);
test.after(() => {
  clearInterval(keepAlive);
  rmSync(root, { recursive: true, force: true });
});

const {
  DESIRED_OPEN_RESTORE_TOTAL_TIMEOUT_MS,
  waitForDesiredOpenRestorePacing,
  waitForDesiredOpenRestoreTerminal,
} = await import("./desired-open-restore-wait.mjs");
const { ClaudeCodeSession } = await import("./adapters/claude-code-adapter.mjs");
const { CodexAppServerSession } = await import("./adapters/codex-app-server-adapter.mjs");
const { GrokAcpSession } = await import("./adapters/grok-acp-adapter.mjs");
const { DebugFixtureProviderSession } = await import(
  "./adapters/debug-fixture-provider-adapter.mjs"
);
const { DesiredOpenSessionStateOwner } = await import(
  "./desired-open-session-state.mjs"
);
const { SessionManager } = await import("./session-manager.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Real provider session types, created without starting a provider, plus a
// future provider that only has the common runtime surface.
class FutureProviderSession extends EventEmitter {
  constructor() {
    super();
    this._ready = false;
  }
}
const providerSessions = {
  claude: () => bare(ClaudeCodeSession),
  codex: () => bare(CodexAppServerSession),
  xai: () => bare(GrokAcpSession),
  "debug-fixture": () => bare(DebugFixtureProviderSession),
  "future-provider": () => new FutureProviderSession(),
};
function bare(SessionClass) {
  const session = Object.create(SessionClass.prototype);
  EventEmitter.call(session);
  session._ready = false;
  return session;
}

async function restoreTiming(session, { pacingMs, totalTimeoutMs, act }) {
  const startedAt = Date.now();
  const terminal = waitForDesiredOpenRestoreTerminal(session, {
    totalTimeoutMs,
    readFailureReason: () => null,
  });
  act?.(session);
  await waitForDesiredOpenRestorePacing(terminal, pacingMs);
  const pacedAfterMs = Date.now() - startedAt;
  const outcome = await terminal;
  return { outcome, pacedAfterMs, settledAfterMs: Date.now() - startedAt };
}

test("the total limit is 10 minutes, the same as P339", () => {
  assert.equal(DESIRED_OPEN_RESTORE_TOTAL_TIMEOUT_MS, 600_000);
});

for (const [provider, create] of Object.entries(providerSessions)) {
  test(`${provider}: ready after the pacing interval restores successfully`, async () => {
    const { outcome, pacedAfterMs, settledAfterMs } = await restoreTiming(create(), {
      pacingMs: 30,
      totalTimeoutMs: 2_000,
      act: (session) =>
        setTimeout(() => {
          session._ready = true;
          session.emit("event", { type: "session.ready" });
        }, 120),
    });
    assert.deepEqual(outcome, { state: "ready" });
    assert.ok(pacedAfterMs < 100, `queue slot released at ${pacedAfterMs} ms`);
    assert.ok(settledAfterMs >= 110, `settled at ${settledAfterMs} ms`);
  });

  test(`${provider}: never ready fails only at the total limit`, async () => {
    const { outcome, pacedAfterMs, settledAfterMs } = await restoreTiming(create(), {
      pacingMs: 20,
      totalTimeoutMs: 150,
    });
    assert.deepEqual(outcome, { state: "failed", reason: "restore_timeout" });
    assert.ok(pacedAfterMs < 100);
    assert.ok(settledAfterMs >= 140, `failed at ${settledAfterMs} ms`);
  });

  test(`${provider}: provider exit or error fails at once`, async () => {
    const exited = await restoreTiming(create(), {
      pacingMs: 1_000,
      totalTimeoutMs: 5_000,
      act: (session) => setTimeout(() => session.emit("exit", 1), 10),
    });
    assert.deepEqual(exited.outcome, {
      state: "failed",
      reason: "provider_runtime_exited",
    });
    assert.ok(exited.settledAfterMs < 500);
    const errored = create();
    const terminal = waitForDesiredOpenRestoreTerminal(errored, {
      totalTimeoutMs: 5_000,
      readFailureReason: () => "provider_login_required",
    });
    errored.emit("error", new Error("login required"));
    assert.deepEqual(await terminal, {
      state: "failed",
      reason: "provider_login_required",
    });
  });
}

test("a ready or missing runtime settles immediately", async () => {
  const ready = new FutureProviderSession();
  ready._ready = true;
  assert.deepEqual(
    await waitForDesiredOpenRestoreTerminal(ready, { totalTimeoutMs: 1_000 }),
    { state: "ready" }
  );
  assert.deepEqual(
    await waitForDesiredOpenRestoreTerminal(null, { totalTimeoutMs: 1_000 }),
    { state: "failed", reason: "provider_runtime_exited" }
  );
  const errored = new FutureProviderSession();
  const terminal = waitForDesiredOpenRestoreTerminal(errored, {
    totalTimeoutMs: 1_000,
  });
  errored.emit("error", new Error("boom"));
  assert.deepEqual(await terminal, {
    state: "failed",
    reason: "provider_runtime_restore_failed",
  });
});

test("the waiter removes its listeners after it settles", async () => {
  const session = new FutureProviderSession();
  const terminal = waitForDesiredOpenRestoreTerminal(session, {
    totalTimeoutMs: 1_000,
  });
  session.emit("event", { type: "session.ready" });
  await terminal;
  for (const name of ["event", "error", "exit"]) {
    assert.equal(session.listenerCount(name), 0);
  }
});

function manager(stackName) {
  const store = new DesiredOpenSessionStateOwner({
    configDir: join(root, stackName),
    stackName,
  });
  return { store, manager: new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), desiredOpenStateOwner: store }) };
}
function record(overrides) {
  return {
    session_name: overrides.session_id,
    agent_id: `${overrides.session_id}-agent`,
    provider: "debug-fixture",
    fixture_resume_generation: 0,
    runtime_capabilities: {},
    ...overrides,
  };
}

test("S2: a new missing-folder failure leaves the restore list once", () => {
  const { store, manager: sessions } = manager("p361-s2-new");
  store.upsert(record({ session_id: "s2-missing", agent_folder: join(root, "gone") }));
  store.upsert(record({ session_id: "s2-present", agent_folder: presentFolder }));
  const result = sessions.restoreDesiredOpenSessions({
    reconciliationId: "p361-s2",
    sessionIds: ["s2-missing"],
  });
  assert.deepEqual(
    result.failed.map((entry) => [entry.session_id, entry.reason]),
    [["s2-missing", "agent_folder_missing"]]
  );
  sessions.finalizeDesiredOpenRestoreFailure("s2-missing", result.failed[0]);
  assert.deepEqual(
    store.read().state.sessions.map((entry) => entry.session_id),
    ["s2-present"]
  );
  // This boot still reports the failure once.
  const reported = sessions
    .getDesiredOpenRestoreStatus()
    .sessions.find((entry) => entry.session_id === "s2-missing");
  assert.equal(reported.state, "failed");
  assert.equal(reported.reason, "agent_folder_missing");
  // The next boot starts without it.
  const { manager: nextBoot } = manager("p361-s2-new");
  assert.deepEqual(
    nextBoot.getDesiredOpenRestoreStatus().sessions.map((entry) => entry.session_id),
    ["s2-present"]
  );
});

test("S2: a retained failure whose folder is now gone is listed once; other failures stay", () => {
  const { store, manager: sessions } = manager("p361-s2-retained");
  store.upsert(record({
    session_id: "s2-old-xai",
    provider: "xai",
    agent_folder: join(root, "deleted-p204-folder"),
    restore_failed_reason: "provider_runtime_restore_failed",
    restore_failed_at: "2026-10-06T00:00:00.000Z",
  }));
  store.upsert(record({
    session_id: "s2-folder-present-failure",
    agent_folder: presentFolder,
    restore_failed_reason: "restore_timeout",
    restore_failed_at: "2026-10-06T00:00:00.000Z",
  }));
  const failures = sessions.listMissingFolderDesiredOpenFailures();
  assert.deepEqual(failures, [
    {
      session_id: "s2-old-xai",
      agent_id: "s2-old-xai-agent",
      provider: "xai",
      reason: "agent_folder_missing",
    },
  ]);
  assert.deepEqual(
    sessions.listMissingFolderDesiredOpenFailures(["s2-folder-present-failure"]),
    []
  );
  sessions.finalizeDesiredOpenRestoreFailure("s2-old-xai", failures[0]);
  assert.deepEqual(sessions.listMissingFolderDesiredOpenFailures(), []);
  const remaining = store.read().state.sessions;
  assert.deepEqual(remaining.map((entry) => entry.session_id), [
    "s2-folder-present-failure",
  ]);
  assert.equal(remaining[0].restore_failed_reason, "restore_timeout");
  // A failure with its folder present keeps the P259 retained record.
  sessions.finalizeDesiredOpenRestoreFailure("s2-folder-present-failure", {
    reason: "restore_timeout",
  });
  assert.equal(
    store.read().state.sessions[0].restore_failed_reason,
    "restore_timeout"
  );
});


test("the fifth restore starts as soon as one of the four pacing slots opens", async () => {
  const { runRestoreWorkers } = await import("./desired-open-restore-wait.mjs");
  const started = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const work = runRestoreWorkers([1, 2, 3, 4, 5], async (id) => {
    started.push(id);
    await gate;
  });
  assert.deepEqual(started, [1, 2, 3, 4]);
  release();
  await work;
  assert.deepEqual(started, [1, 2, 3, 4, 5]);
});
