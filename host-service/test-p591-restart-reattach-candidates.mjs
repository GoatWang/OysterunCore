import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P591 (Owner 2026-11-17, Q1 A / Q2 A): the one automatic re-attach after a
// restart starts again only the snapshot Sessions that never came back. A
// Session that was ready in this restart and exited later stays stopped with
// its stop reason, and a Session that is no longer desired-open is never
// started again. The rule does not depend on the provider.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "p591-reattach-")));
const configDir = join(root, "config");
const agentFolder = join(root, "agent");
mkdirSync(configDir, { recursive: true });
mkdirSync(agentFolder, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
test.after(() => rmSync(root, { recursive: true, force: true }));

const { reattachConsumedRestartSessions, restartReattachSettledState, selectRestartReattachCandidates } = await import(
  "./restart-reattach-candidates.mjs"
);
const { DesiredOpenSessionStateOwner } = await import("./desired-open-session-state.mjs");
const { SessionManager } = await import("./session-manager.mjs");

const OOM = "provider_runtime_exited_suspected_out_of_memory";
const PROVIDERS = ["codex", "claude", "xai"];
const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Pure selection -------------------------------------------------------

function select({ rows, sessions = {}, outcomes = {}, desiredOpen, saved = {} }) {
  return selectRestartReattachCandidates({
    rows,
    settledState: (id) => restartReattachSettledState(sessions[id] || null, outcomes[id] || null),
    restoreOutcome: (id) => outcomes[id] || null,
    desiredOpenIds: desiredOpen === null ? null : new Set(desiredOpen ?? rows.map((row) => row.session_id)),
    savedResumeIds: new Map(Object.entries(saved)),
  });
}
const reasons = ({ skipped }) => Object.fromEntries(skipped.map((row) => [row.session_id, row.reason]));
const candidateIds = ({ candidates }) => candidates.map((row) => row.session_id);

for (const provider of PROVIDERS) {
  const row = (id, extra = {}) => ({ session_id: id, session_name: `${provider} ${id}`, provider,
    alive_before_restart: true, ready_before_restart: true, provider_resume_id: `resume-${id}`, ...extra });

  test(`${provider}: ready in this restart and exited later is skipped (exited_after_restore)`, () => {
    const result = select({ rows: [row("a")], outcomes: { a: { session_id: "a", state: "ready", reason: null } } });
    assert.deepEqual(candidateIds(result), []);
    assert.deepEqual(result.skipped, [{ session_id: "a", session_name: `${provider} a`, provider, reason: "exited_after_restore" }]);
  });

  test(`${provider}: a Session no longer desired-open is skipped (not_desired_open)`, () => {
    const result = select({ rows: [row("stopped"), row("never")], desiredOpen: ["never"],
      outcomes: { never: { session_id: "never", state: "failed", reason: OOM } } });
    assert.deepEqual(reasons(result), { stopped: "not_desired_open" });
    assert.deepEqual(candidateIds(result), ["never"]);
  });

  test(`${provider}: a restore that failed and never became ready keeps the P450 retry`, () => {
    for (const outcome of [{ state: "failed", reason: OOM }, { state: "failed", reason: "restore_timeout" }, null]) {
      const result = select({ rows: [row("f")], outcomes: outcome ? { f: { session_id: "f", ...outcome } } : {} });
      assert.deepEqual(candidateIds(result), ["f"], JSON.stringify(outcome));
      assert.deepEqual(result.skipped, []);
    }
  });

  test(`${provider}: running, starting, sign-in and changed resume keep their P450 reasons`, () => {
    const result = select({
      rows: [row("run"), row("start"), row("auth"), row("changed")],
      sessions: {
        run: { alive: true, _ready: true },
        start: { alive: true, _ready: false },
        auth: { alive: true, _ready: false, providerAuthRequired: { provider } },
      },
      outcomes: { run: { state: "ready" }, start: { state: "restoring" } },
      saved: { changed: "resume-newer" },
    });
    assert.deepEqual(reasons(result), { run: "already_running", start: "still_starting",
      auth: "provider_sign_in_required", changed: "changed_since_snapshot" });
    assert.deepEqual(candidateIds(result), []);
  });
}

test("an unreadable desired-open list starts nothing", () => {
  const rows = [{ session_id: "x", provider: "codex", alive_before_restart: true }];
  const result = select({ rows, desiredOpen: null });
  assert.deepEqual(candidateIds(result), []);
  assert.deepEqual(reasons(result), { x: "desired_open_unavailable" });
});

// --- SessionManager state feeding the selection -----------------------------

class FakeSession extends EventEmitter {
  constructor({ sessionId, provider, cwd, agentId }) {
    super();
    Object.assign(this, { id: sessionId, provider, cwd, agentId, alive: true, _ready: false });
    this.capabilities = { interactiveSession: true, resume: true };
    this.model = "test-model";
    this.toolsCount = 0;
  }
  endBySignal(signal) {
    if (!this.alive) return;
    this.alive = false;
    queueMicrotask(() => this.emit("exit", null, signal));
  }
}

class SignalAdapter {
  constructor(providerId) {
    this.providerId = providerId;
    this.capabilities = { interactiveSession: true, resume: true };
  }
  startSession(options) { return new FakeSession({ ...options, provider: this.providerId }); }
  stopSession(session) { session.endBySignal("SIGTERM"); }
  killSession(session) { session.endBySignal("SIGKILL"); }
  interruptSession() {}
  supportsResume() { return true; }
  getResumeIdentityKind() { return "provider_metadata"; }
}

function harness(t) {
  const stackDir = join(configDir, `stack-${Math.random().toString(36).slice(2)}`);
  mkdirSync(stackDir, { recursive: true });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: new SignalAdapter("claude"),
    codexAdapter: new SignalAdapter("codex"),
    xaiAdapter: new SignalAdapter("xai"),
    agyAdapter: new SignalAdapter("agy"),
    opencodeAdapter: new SignalAdapter("opencode"),
    desiredOpenStateOwner: new DesiredOpenSessionStateOwner({ configDir: stackDir, stackName: "p591-scratch-stack" }),
    getCurrentConfig: () => ({
      claude_command: process.execPath,
      codex_command: process.execPath,
      grok_command: process.execPath,
      agy_command: process.execPath,
      opencode_command: process.execPath,
    }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true, wrote: false }) },
  });
  t.after(() => manager.stopAll());
  const start = (provider, sessionId, { ready = true } = {}) => {
    const session = manager.start({ agentId: `p591-${sessionId}`, cwd: agentFolder, provider, sessionId,
      sessionName: `P591 ${sessionId}` });
    if (ready) {
      session.emit("event", { type: "session.ready", provider, session_id: sessionId, model: "test-model",
        cwd: agentFolder, toolsCount: 0 });
    }
    return session;
  };
  // The same inputs the Host's re-attach passes (server.mjs reattachRestartSnapshotSessionsOnce).
  const selectFromManager = (sessions) => selectRestartReattachCandidates({
    rows: sessions.map((session) => ({ session_id: session.id, provider: session.provider, alive_before_restart: true })),
    settledState: (id) => restartReattachSettledState(manager.getSession(id), manager.getDesiredOpenRestoreOutcome(id)),
    restoreOutcome: (id) => manager.getDesiredOpenRestoreOutcome(id),
    desiredOpenIds: manager.listDesiredOpenSessionIds(),
    savedResumeIds: new Map(),
  });
  return { manager, start, selectFromManager };
}

for (const provider of PROVIDERS) {
  test(`${provider}: killed by a signal after it was ready -> stays stopped, out-of-memory reason kept`, async (t) => {
    const h = harness(t);
    const session = h.start(provider, `${provider}-oom-after-ready`);
    assert.ok(h.manager.listDesiredOpenSessionIds().has(session.id));
    session.endBySignal("SIGKILL");
    await settle();
    assert.equal(h.manager.getSession(session.id), null, "the runtime is gone");
    assert.equal(session.restoreFailedReason, OOM, "the stop reason is kept");
    const result = h.selectFromManager([session]);
    assert.deepEqual(candidateIds(result), []);
    assert.deepEqual(reasons(result), { [session.id]: "exited_after_restore" });
  });

  test(`${provider}: stopped by the user -> not desired-open, never started again`, async (t) => {
    const h = harness(t);
    const session = h.start(provider, `${provider}-user-stop`);
    await h.manager.stopSession(session.id);
    await settle();
    const result = h.selectFromManager([session]);
    assert.deepEqual(candidateIds(result), []);
    assert.deepEqual(reasons(result), { [session.id]: "not_desired_open" });
  });

  test(`${provider}: killed while still restoring (never ready) -> keeps the P450 retry`, async (t) => {
    const h = harness(t);
    const session = h.start(provider, `${provider}-restore-failed`, { ready: false });
    h.manager.syncDesiredOpenSession(session);
    assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "restoring");
    session.endBySignal("SIGKILL");
    await settle();
    assert.equal(h.manager.getDesiredOpenRestoreOutcome(session.id)?.state, "failed");
    const result = h.selectFromManager([session]);
    assert.deepEqual(candidateIds(result), [session.id]);
  });
}

// The real snapshot reconciliation and result projection, with a virtual
// provider clock. A single missing folder triggers reconciliation immediately.
for (const scenario of ["slow first success", "slow retry success", "retry fails", "sign-in required"]) {
  test(`P748 an early missing folder and a Claude startup: ${scenario}`, async () => {
    const { buildLifecycleResult } = await import("./lifecycle-result.mjs");
    const rows = ["missing", "claude"].map(id => ({
      session_id: id, session_name: id, provider: "claude", alive_before_restart: true,
    }));
    let elapsed = 0;
    const retries = [];
    const records = [];
    function ready() {
      return scenario === "slow first success" ? elapsed >= 141_000
        : scenario === "slow retry success" && retries.length === 1 && elapsed >= retries[0] + 141_000;
    }
    const result = await reattachConsumedRestartSessions({
      state: { runtime_snapshot: { sessions: rows }, restore_result: { session_restore: {
        failed: [{ session_id: "missing", reason: "agent_folder_missing" }],
      } } },
      totalMs: 600_000, clock: { now: () => elapsed, sleep: async ms => { elapsed += ms; } },
      sessionManager: {
        getSession: id => id === "missing" ? null : { alive: true, _ready: ready(),
          providerAuthRequired: scenario === "sign-in required" },
        getDesiredOpenRestoreOutcome(id) {
          if (id === "missing") return { state: "failed", reason: "agent_folder_missing" };
          if (scenario === "slow first success") return ready() ? { state: "failed", reason: "stale_outcome" } : null;
          if ((!retries.length && elapsed >= 120_000) || (scenario === "retry fails" && elapsed >= retries[0] + 120_000)) {
            return { state: "failed", reason: "claude_acp_session_load_timeout" };
          }
          return null;
        },
        listDesiredOpenSessionIds: () => new Set(["claude"]),
        killSession: async id => assert.equal(id, "claude"),
        clearDesiredOpenRestoreFailure: id => assert.equal(id, "claude"),
      },
      getSessionHistory: () => [], record: receipt => records.push(receipt),
      restore: async candidates => {
        assert.deepEqual(candidates, [rows[1]]);
        assert.equal(records.at(-1).status, "running");
        retries.push(elapsed);
        return { restored: candidates, skipped: [], failed: [] };
      },
    });
    const shouldRetry = ["slow retry success", "retry fails"].includes(scenario);
    assert.deepEqual(retries, shouldRetry ? [120_000] : []);
    assert.equal(records.at(-1), result);
    const box = buildLifecycleResult({
      operation: { operation_id: "p748", status: "update_complete", transaction_kind: "update_latest_and_restart" },
      receipt: { target_retention: { failed_check: { stage: "session_qualification", check: "restore_incomplete" },
        reattach: result } },
    });
    assert.match(box.details.join(" "), /missing because its folder no longer exists/);
    assert.equal(box.details.some(line => line.includes("tried once more")), scenario === "retry fails");
    if (scenario.startsWith("slow")) {
      assert.deepEqual(result.not_running.map(row => row.session_id), ["missing"]);
      assert.ok(box.details.every(line => !line.includes("claude")));
      assert.equal(elapsed, retries.length ? 261_000 : 141_000);
    } else {
      assert.equal(result.not_running.find(row => row.session_id === "claude").retried, shouldRetry);
    }
  });
}

test("the runner reads the completed reattach receipt from the exact loopback operation", async t => {
  const { createServer } = await import("node:http");
  const { createContinuityProbeGrant, requestContinuityReattach } = await import("./lifecycle-continuity-probe.mjs");
  const operationId = "p748-request";
  createContinuityProbeGrant(configDir, operationId);
  const server = createServer((req, res) => {
    assert.equal(req.url, "/admin/lifecycle-reattach?operation_id=p748-request");
    assert.equal(req.method, "POST");
    assert.ok(req.headers.authorization?.startsWith("Bearer "));
    res.end(JSON.stringify({ operation_id: operationId, reattach: { status: "completed" } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await requestContinuityReattach({ configDir, operationId, origin }), { status: "completed" });
});

test("a live process can report a failed startup before it exits", () => {
  assert.deepEqual(restartReattachSettledState({ alive: true, _ready: false,
    hostRestartRestore: { restore_status: "provider_runtime_restore_failed", restore_error: "claude_acp_session_load_timeout" },
  }, { state: "restoring" }), { state: "failed", reason: "claude_acp_session_load_timeout" });
});
