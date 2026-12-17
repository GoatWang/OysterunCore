import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P326 extension 2 (RE2): a real-provider Session that no user message ever reached has no provider
// conversation yet (Codex creates its thread on the first message). Restart Host / Update & Restart
// must accept it on the P326 transcript evidence, restore it unresumed, and keep every other rule.

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p326ext2-"));
const workspace = join(testRoot, "workspace");
mkdirSync(join(testRoot, "config"), { recursive: true });
mkdirSync(workspace, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = join(testRoot, "config");

const { CodexAppServerAdapter } = await import("./adapters/codex-app-server-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { canonicalizeContinuityIdentity, compareContinuityIdentities, qualifyContinuitySessions } =
  await import("./lifecycle-continuity.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
test.after(() => rmSync(testRoot, { recursive: true, force: true }));

// Continuity observation row shape (server buildHostContinuityObservation).
function row(sessionId, provider, extra = {}) {
  const resume = extra.provider_resume_id ?? null;
  return {
    session_id: sessionId, agent_id: `agent-${sessionId}`, agent_folder: `/tmp/agents/${sessionId}`,
    provider, provider_resume_id: resume, provider_thread_id: extra.provider_thread_id ?? resume,
    resume_identity_kind: "provider_metadata", matrix_binding_host_session_id: sessionId,
    matrix_room_id: `!oysterun-routec-${sessionId}:oysterun.local`,
    adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
    alive: true, ready: true, history_anchors: [], provider_conversation_started_fresh: null, ...extra,
  };
}
const unstarted = (id, extra = {}) => row(id, "codex", { provider_conversation: "none", ...extra });
const anchor = { event_id: "$routec_1", sha256: "a".repeat(64) };

// P659 (C25): provider ids are evidence; the P326ext2 rules now decide only
// the provider_evidence note, never a continuity failure.
test("P326ext2 identity: an unstarted Codex Session carries no provider note only on transcript evidence 'none'", () => {
  assert.equal(canonicalizeContinuityIdentity(unstarted("c1")).error, null);
  assert.equal(canonicalizeContinuityIdentity(unstarted("c1")).provider_evidence, null);
  for (const evidence of [undefined, null, "present", "unknown"]) {
    const result = canonicalizeContinuityIdentity(row("c1", "codex", { provider_conversation: evidence }));
    assert.equal(result.error, null, String(evidence));
    assert.equal(result.provider_evidence, "session_provider_resume_id", String(evidence));
  }
  // Debug/fixture providers and unregistered adapters are not covered.
  assert.equal(canonicalizeContinuityIdentity({ ...unstarted("c1"), provider: "debug-fixture" }).provider_evidence,
    "session_provider_resume_id");
  assert.equal(canonicalizeContinuityIdentity({ ...unstarted("c1"), adapter_registered: false }).provider_evidence,
    "session_provider_resume_id");
});

test("P326ext2 compare: provider id changes pass and are recorded; Oysterun-owned fields stay exact", () => {
  compareContinuityIdentities([unstarted("c1")], [unstarted("c1")], { stage: "preparation" });
  const firstThread = compareContinuityIdentities([unstarted("c1")], [row("c1", "codex", { provider_resume_id: "thread-new" })]);
  assert.equal(firstThread.provider_evidence[0].never_messaged_fresh_conversation, true);
  for (const [before, after] of [
    [unstarted("c1", { history_anchors: [anchor] }), row("c1", "codex", { provider_resume_id: "thread-new", history_anchors: [anchor] })],
    [row("c1", "codex", { provider_resume_id: "thread-a" }), row("c1", "codex", { provider_resume_id: "thread-b" })],
    [row("c1", "codex", { provider_resume_id: "thread-a" }), unstarted("c1")],
  ]) {
    const result = compareContinuityIdentities([before], [after]);
    assert.equal(result.verdict.passed, true);
    assert.ok(result.provider_evidence[0].changed_fields.includes("provider_resume_id"));
  }
  assert.throws(() => compareContinuityIdentities([unstarted("c1")], [unstarted("c1", { agent_folder: "/tmp/other" })]),
    /session_agent_folder/);
});

test("P326ext2 Host V shape: a retained row without the evidence passes; readiness and history decide", () => {
  // Host V's retained baseline (recorded by the previous build): no provider_conversation field.
  const legacy = row("ab37723c", "codex");
  const claude = row("6cb88477", "claude", { provider_resume_id: "claude-conv", history_anchors: [anchor] });
  compareContinuityIdentities([legacy, claude], [unstarted("ab37723c"), claude]);
  for (const evidence of ["unknown", "present", null]) {
    assert.equal(compareContinuityIdentities([legacy], [row("ab37723c", "codex", { provider_conversation: evidence })]).verdict.passed,
      true, String(evidence));
  }
  const restoreResult = { restored: [legacy, claude].map((entry) => ({ session_id: entry.session_id,
    restored_as_runtime: true, prompt_replay: false })), failed: [], skipped: [] };
  assert.equal(qualifyContinuitySessions([legacy, claude], [unstarted("ab37723c"), claude], restoreResult).passed, true);
  const oneRestore = { restored: [{ session_id: "ab37723c", restored_as_runtime: true, prompt_replay: false }], failed: [], skipped: [] };
  assert.equal(qualifyContinuitySessions([legacy], [row("ab37723c", "codex", { provider_conversation: "unknown" })], oneRestore).passed, true);
  // The outcome still decides: a Session that is not ready fails.
  assert.throws(() => qualifyContinuitySessions([legacy], [row("ab37723c", "codex", { ready: false })], oneRestore),
    { code: "p233_runtime_not_ready" });
});

// Fake `codex app-server`: thread/start creates a thread; thread/resume of an unknown id fails.
function fakeCodex({ threads, log }) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.pid = 4242;
  const emit = (message) => proc.stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`));
  proc.stdin = {
    writable: true,
    write(chunk) {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const request = JSON.parse(line);
        if (!("id" in request) || !request.method) continue;
        log.push({ method: request.method, params: request.params });
        setTimeout(() => {
          if (request.method === "thread/start") {
            const id = `thread-${threads.size + 1}`;
            threads.add(id);
            emit({ id: request.id, result: { thread: { id } } });
          } else if (request.method === "thread/resume") {
            const id = request.params?.threadId;
            if (threads.has(id)) emit({ id: request.id, result: { thread: { id }, initialTurnsPage: { data: [] } } });
            else emit({ id: request.id, error: { code: -32600, message: `thread not found: ${id}` } });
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
    if (proc.exited) return;
    proc.exited = true;
    queueMicrotask(() => proc.emit("exit", null, "SIGTERM"));
  };
  return proc;
}

function harness() {
  const threads = new Set();
  const log = [];
  const codexAdapter = new CodexAppServerAdapter({ command: process.execPath, spawnFn: () => fakeCodex({ threads, log }) });
  const makeManager = () => new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    codexAdapter,
    getCurrentConfig: () => ({ claude_command: process.execPath, codex_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  return { threads, log, makeManager };
}

async function ready(session) {
  for (let i = 0; i < 200 && session._ready !== true; i++) await sleep(5);
  assert.equal(session._ready, true, "Codex Session ready");
  return session;
}

const none = () => "none";
const methods = (log) => log.map((entry) => entry.method);

test("P326ext2 Restart Host restore: a never-messaged Codex Session is restored unresumed", async () => {
  const h = harness();
  const manager = h.makeManager();
  const session = await ready(manager.start({ agentId: "agent-c1", cwd: workspace, provider: "codex", sessionId: "c1",
    sessionName: "codex never messaged" }));
  assert.equal(session.threadId, null, "Codex creates no thread before the first message");
  const rows = manager.snapshotHostRestartState();
  session.stop?.();
  await sleep(20);
  h.log.length = 0;

  // Without the evidence (or with 'present'/'unknown') the old failure is unchanged.
  for (const evidence of [null, () => "present", () => "unknown"]) {
    const result = h.makeManager().restoreHostRestartState(rows, { restartId: "r", providerConversationEvidence: evidence });
    assert.deepEqual(result.failed.map((entry) => entry.reason), ["provider_resume_metadata_missing"]);
  }

  const next = h.makeManager();
  const result = next.restoreHostRestartState(rows, { restartId: "r", providerConversationEvidence: none });
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.restored.map((entry) => [entry.session_id, entry.restored_as_runtime, entry.prompt_replay]), [["c1", true, false]]);
  const restored = await ready(next.getSession("c1"));
  assert.ok(!methods(h.log).includes("thread/resume"), "no resume of a conversation that never existed");
  assert.ok(!methods(h.log).includes("thread/start"), "thread is still created only on the first message");
  assert.equal(restored.threadId, null);

  // The first message creates the thread, as today.
  restored.send("first message");
  for (let i = 0; i < 100 && !methods(h.log).includes("thread/start"); i++) await sleep(5);
  assert.ok(methods(h.log).includes("thread/start"));
  await next.killSession("c1");
});

test("P326ext2 boot restore / Restore previous Sessions forwards the same evidence", () => {
  const manager = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(manager, /restoreHostRestartState\(eligible, \{[\s\S]{0,200}providerConversationEvidence,/);
  assert.equal(server.match(/providerConversationEvidence: readSessionProviderConversationEvidence/g)?.length >= 2, true);
  // The continuity observation carries the evidence for every real-provider Session (P412: also
  // when the provider already assigned ids, as Claude does at session/new).
  assert.match(server, /provider_conversation: \["codex", "claude", "xai", "agy", "opencode"\]\.includes\(row\.provider\)\s*\? readSessionProviderConversationEvidence\(\{ session_id: row\.session_id \}\) : null,/);
});

test("P326ext2 per-Session Restart: a never-messaged Codex Session restarts unresumed", async () => {
  const h = harness();
  const manager = h.makeManager();
  await ready(manager.start({ agentId: "agent-c2", cwd: workspace, provider: "codex", sessionId: "c2", sessionName: "c2" }));
  h.log.length = 0;
  const restarted = await ready(await manager.restartSession("c2", {}, { providerConversationEvidence: none }));
  assert.ok(!methods(h.log).includes("thread/resume"), JSON.stringify(methods(h.log)));
  assert.equal(restarted.threadId, null);

  // Without 'none' evidence the previous behaviour (resume attempt) is unchanged.
  h.log.length = 0;
  await assert.rejects(async () => {
    const again = await manager.restartSession("c2", {}, { providerConversationEvidence: () => "unknown" });
    await ready(again);
  });
  assert.ok(methods(h.log).includes("thread/resume"));
  for (const id of [...manager.sessions.keys()]) await manager.killSession(id).catch(() => {});
});

test("P326ext2 a started Codex Session still resumes its exact thread", async () => {
  const h = harness();
  const manager = h.makeManager();
  const session = await ready(manager.start({ agentId: "agent-c3", cwd: workspace, provider: "codex", sessionId: "c3", sessionName: "c3" }));
  session.send("hello");
  for (let i = 0; i < 100 && !session.threadId; i++) await sleep(5);
  const threadId = session.threadId;
  assert.ok(threadId);
  const rows = manager.snapshotHostRestartState();
  session.stop?.();
  await sleep(20);
  h.log.length = 0;
  const next = h.makeManager();
  const result = next.restoreHostRestartState(rows, { restartId: "r3", providerConversationEvidence: none });
  assert.deepEqual(result.failed, []);
  await ready(next.getSession("c3"));
  assert.deepEqual(h.log.filter((entry) => entry.method === "thread/resume").map((entry) => entry.params.threadId), [threadId]);
  await next.killSession("c3");
});

test("P326ext2 mixed Sessions: started providers stay exact while the unstarted Codex Session passes", () => {
  const fixture = { ...row("f1", "debug-fixture"), resume_identity_kind: "host_session", adapter_resume_identity_kind: "host_session",
    provider_resume_id: null, provider_thread_id: null };
  const claude = row("cl1", "claude", { provider_resume_id: "claude-conv-1", history_anchors: [anchor] });
  const codexStarted = row("cx1", "codex", { provider_resume_id: "thread-9", history_anchors: [anchor] });
  const before = [fixture, claude, codexStarted, unstarted("cx2")];
  const after = [fixture, claude, codexStarted, unstarted("cx2")];
  compareContinuityIdentities(before, before, { stage: "preparation" });
  const restoreResult = { restored: before.map((entry) => ({ session_id: entry.session_id, restored_as_runtime: true, prompt_replay: false })),
    failed: [], skipped: [] };
  assert.equal(qualifyContinuitySessions(before, after, restoreResult).passed, true);
  // A restore failure for the unstarted Session is still a failure.
  assert.throws(() => qualifyContinuitySessions(before, after, { ...restoreResult,
    failed: [{ session_id: "cx2", reason: "provider_resume_metadata_missing" }] }),
  (error) => error.code === "p233_restore_incomplete");
});

test("P326ext2 Update & Restart, Restart Host and the fresh-roster recovery share the same preparation", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const update = server.slice(server.indexOf("async function scheduleOysterunPackageUpdate("), server.indexOf("function scheduleHostRestart("));
  assert.match(update, /prepareHostContinuity\(\{/);
  assert.match(server, /function scheduleHostRestartPrepared[\s\S]{0,1200}prepareHostContinuity\(\{/);
  assert.match(server, /for \(const row of baseline\.sessions\) \{\s*if \(row\.observation_error \|\| !hasCompleteContinuityResumeIdentity\(row\)/);
});
