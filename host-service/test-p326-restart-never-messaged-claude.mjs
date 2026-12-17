import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P326: Restart Host (and every lifecycle action that restores Sessions through the same
// restore/continuity path) must complete when a Claude Session was never messaged.
const root = mkdtempSync(join(tmpdir(), "p326-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
const workspace = join(root, "workspace");
mkdirSync(workspace, { recursive: true });
test.after(() => rmSync(root, { recursive: true, force: true }));

const { ClaudeCodeAdapter, isClaudeAcpConversationMissing } = await import("./adapters/claude-code-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const sessionHistory = await import("./session-history.mjs");
const { compareContinuityIdentities, qualifyContinuitySessions } = await import("./lifecycle-continuity.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Fake Claude ACP runner. `conversations` holds the provider session ids Claude has written;
// session/load of any other id answers like claude-agent-acp: -32002 "Resource not found: <id>".
function fakeAcp({ conversations, loadError = null, created }) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  proc.methods = [];
  proc.stdin = {
    writable: true,
    write(chunk) {
      const request = JSON.parse(String(chunk));
      if (!Object.prototype.hasOwnProperty.call(request, "id")) return;
      proc.methods.push(request.method);
      setTimeout(() => {
        let message;
        if (request.method === "session/load" && loadError) {
          message = { error: loadError(request.params.sessionId) };
        } else if (request.method === "session/load" && !conversations.has(request.params.sessionId)) {
          message = { error: { code: -32002, message: `Resource not found: ${request.params.sessionId}` } };
        } else if (request.method === "session/load") {
          message = { result: { sessionId: request.params.sessionId, configOptions: [], commands: [] } };
        } else if (request.method === "session/new") {
          const sessionId = `claude-conv-${created.length + 1}-${Math.random().toString(16).slice(2, 8)}`;
          created.push(sessionId);
          message = { result: { sessionId, configOptions: [], commands: [] } };
        } else if (request.method === "session/prompt") {
          conversations.add(request.params.sessionId);
          message = { result: { stopReason: "end_turn" } };
        } else {
          message = { result: request.method === "initialize" ? { capabilities: { loadSession: true } } : {} };
        }
        proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", id: request.id, ...message })}\n`);
      }, 2);
    },
    end() { this.writable = false; },
  };
  proc.kill = (signal = "SIGTERM") => {
    if (proc.exited) return;
    proc.exited = true;
    queueMicrotask(() => proc.emit("exit", null, signal));
  };
  return proc;
}

function harness({ loadError = null } = {}) {
  const conversations = new Set();
  const created = [];
  const processes = [];
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p326-fake-claude-agent-acp", runner_source: "p326_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p326_fixture" },
    initializeTimeoutMs: 500, sessionTimeoutMs: 500, readinessTimeoutMs: 2000,
    spawnFn: () => {
      const proc = fakeAcp({ conversations, loadError, created });
      processes.push(proc);
      return proc;
    },
  });
  const makeManager = () => new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  return { adapter, conversations, created, processes, makeManager };
}

async function startClaude(manager, sessionId) {
  const session = manager.start({ agentId: `agent-${sessionId}`, cwd: workspace, provider: "claude",
    sessionId, sessionName: `P326 ${sessionId}`, tags: ["p326"] });
  await session.waitUntilReady();
  return session;
}

// Restart: the running Host's snapshot rows are restored by a fresh SessionManager (new process).
async function restart(h, manager, evidence) {
  const rows = manager.snapshotHostRestartState();
  for (const session of [...manager.sessions.values()]) session.stop?.();
  await sleep(20);
  const next = h.makeManager();
  const result = next.restoreHostRestartState(rows, {
    restartId: "p326-restart", providerConversationEvidence: evidence,
  });
  for (const row of result.restored) {
    try { await next.getSession(row.session_id).waitUntilReady(); } catch { /* asserted by caller */ }
  }
  await sleep(20);
  return { rows, next, result };
}

// Same observation shape the Host builds for continuity (server buildHostContinuityObservation).
function observe(manager, anchorsById) {
  return manager.snapshotHostRestartState().map((row) => ({
    session_id: row.session_id, agent_id: row.agent_id, agent_folder: row.agent_folder,
    provider: row.provider, provider_resume_id: row.provider_resume_id,
    resume_identity_kind: row.resume_identity_kind || null,
    provider_thread_id: row.provider_thread_id || row.provider_resume_id,
    matrix_binding_host_session_id: row.session_id, matrix_room_id: `!room-${row.session_id}:oysterun.local`,
    adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
    alive: row.alive_before_restart, ready: row.ready_before_restart,
    history_anchors: anchorsById[row.session_id] || [],
    provider_conversation_started_fresh: row.provider_conversation_started_fresh || null,
  }));
}

const noUserMessage = new Set(["never-1", "never-2"]);
const evidenceFromTranscript = ({ session_id }) => (noUserMessage.has(session_id) ? "none" : "present");
const anchors = { messaged: [{ event_id: "$messaged-1", sha256: "a".repeat(64) }] };

test("P326 adapter: only Claude's resource-not-found for the exact id is a missing conversation", () => {
  const error = (code, message, rpc_method = "session/load") => Object.assign(new Error(message), { code, rpc_method });
  assert.equal(isClaudeAcpConversationMissing(error(-32002, "Resource not found: abc"), "abc"), true);
  assert.equal(isClaudeAcpConversationMissing(error(-32002, "Resource not found: other"), "abc"), false);
  assert.equal(isClaudeAcpConversationMissing(error(-32603, "Resource not found: abc"), "abc"), false);
  assert.equal(isClaudeAcpConversationMissing(error(-32002, "Resource not found: abc", "session/new"), "abc"), false);
  assert.equal(isClaudeAcpConversationMissing(error(-32002, "Resource not found: "), ""), false);
});

test("P326 Restart with a messaged and two never-messaged Claude Sessions completes; all come back live", async () => {
  const h = harness();
  const manager = h.makeManager();
  const messaged = await startClaude(manager, "messaged");
  await startClaude(manager, "never-1");
  await startClaude(manager, "never-2");
  h.conversations.add(messaged.providerSessionId); // the messaged Session has a Claude conversation
  const before = observe(manager, anchors);
  const { next, result } = await restart(h, manager, evidenceFromTranscript);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.restored.map((row) => row.session_id).sort(), ["messaged", "never-1", "never-2"]);
  const after = observe(next, anchors);
  for (const row of after) assert.equal(row.alive && row.ready, true, `${row.session_id} live`);
  // The messaged Session resumed its own conversation; never-messaged ones started fresh conversations.
  assert.equal(after.find((row) => row.session_id === "messaged").provider_resume_id,
    before.find((row) => row.session_id === "messaged").provider_resume_id);
  assert.equal(after.find((row) => row.session_id === "messaged").provider_conversation_started_fresh, null);
  for (const id of ["never-1", "never-2"]) {
    const was = before.find((row) => row.session_id === id);
    const now = after.find((row) => row.session_id === id);
    assert.notEqual(now.provider_resume_id, was.provider_resume_id);
    assert.deepEqual(now.provider_conversation_started_fresh,
      { reason: "no_provider_conversation", previous_provider_resume_id: was.provider_resume_id });
    const session = next.getSession(id);
    assert.equal(session.sessionName, `P326 ${id}`);
    assert.deepEqual(session.tags, ["p326"]);
  }
  // Continuity qualification of the restart passes (identity, roster, restore result, history).
  const verdict = qualifyContinuitySessions(before, after, result);
  assert.equal(verdict.passed, true);
  // The first message to a never-messaged Session starts its conversation normally.
  const fresh = next.getSession("never-1");
  next.getAdapter("claude").sendMessage(fresh, { text: "hello", messageId: "m1" });
  await sleep(30);
  assert.equal(h.conversations.has(fresh.providerSessionId), true);
  // The new provider id is what the history record now holds, so a later restart resumes it.
  await sleep(20);
  const record = sessionHistory.getSessionHistory().find((row) => row.session_id === "never-1");
  assert.equal(record.provider_resume_id, fresh.providerSessionId);
  const second = await restart(h, next, evidenceFromTranscript);
  assert.deepEqual(second.result.failed, []);
  assert.equal(second.next.getSession("never-1").providerSessionId, fresh.providerSessionId);
  assert.equal(second.next.getSession("never-1").providerConversationStartedFresh ?? null, null);
});

test("P326 a never-messaged Session that stays unmessaged survives repeated restarts", async () => {
  const h = harness();
  const manager = h.makeManager();
  await startClaude(manager, "never-1");
  const first = await restart(h, manager, evidenceFromTranscript);
  assert.deepEqual(first.result.failed, []);
  const second = await restart(h, first.next, evidenceFromTranscript);
  assert.deepEqual(second.result.failed, []);
  assert.equal(second.next.getSession("never-1")._ready, true);
});

test("P326 saved-Session restore (boot / Restore previous Sessions) uses the same rule", async () => {
  const h = harness();
  const manager = h.makeManager();
  await startClaude(manager, "never-1");
  const rows = manager.snapshotHostRestartState();
  manager.getSession("never-1").stop();
  await sleep(20);
  const next = h.makeManager();
  const result = next.restoreHostRestartState(rows.map((row) => ({ ...row, alive_before_restart: true })), {
    restartId: "desired-open-p326", providerConversationEvidence: evidenceFromTranscript,
  });
  await next.getSession("never-1").waitUntilReady();
  assert.deepEqual(result.failed, []);
  assert.equal(next.getSession("never-1").providerConversationStartedFresh.reason, "no_provider_conversation");
  // restoreDesiredOpenSessions forwards the evidence callback to the same restore.
  const source = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  assert.match(source, /restoreHostRestartState\(eligible, \{[\s\S]{0,200}providerConversationEvidence,/);
});

test("P326 genuine restore failures keep their behaviour", async () => {
  // (a) a Session with a user message whose Claude conversation cannot be loaded: no fresh start.
  const h = harness();
  const manager = h.makeManager();
  await startClaude(manager, "messaged");
  const { next } = await restart(h, manager, () => "present");
  const session = next.getSession("messaged");
  assert.notEqual(session?._ready, true);
  assert.equal(session?.providerConversationStartedFresh ?? null, null);
  assert.ok(h.processes.at(-1).methods.includes("session/load"));
  assert.ok(!h.processes.at(-1).methods.includes("session/new"));
  // (b) evidence "none" but Claude fails for another reason: still a failure.
  const h2 = harness({ loadError: () => ({ code: -32603, message: "Internal error" }) });
  const manager2 = h2.makeManager();
  await startClaude(manager2, "never-1");
  const second = await restart(h2, manager2, evidenceFromTranscript);
  assert.notEqual(second.next.getSession("never-1")?._ready, true);
  assert.ok(!h2.processes.at(-1).methods.includes("session/new"));
  // (c) no evidence callback (unknown): no fresh start.
  const h3 = harness();
  const manager3 = h3.makeManager();
  await startClaude(manager3, "never-1");
  const third = await restart(h3, manager3, null);
  assert.notEqual(third.next.getSession("never-1")?._ready, true);
});

function re1Row(id, provider, resumeId, anchorCount, extra = {}) {
  return {
    session_id: id, agent_id: `agent-${id}`, agent_folder: `/tmp/p326/${id}`, provider,
    provider_resume_id: provider === "claude" ? resumeId : null,
    resume_identity_kind: provider === "claude" ? null : "host_session",
    provider_thread_id: provider === "claude" ? resumeId : null,
    matrix_binding_host_session_id: id, matrix_room_id: `!oysterun-routec-${id}:oysterun.local`,
    adapter_resume_identity_kind: provider === "claude" ? "provider_metadata" : "host_session",
    adapter_registered: true, alive: true, ready: true,
    history_anchors: Array.from({ length: anchorCount }, (_, i) => ({ event_id: `$${id}-${i}`, sha256: "b".repeat(64) })),
    ...extra,
  };
}

// RE1 shape: 3 fixture Sessions (2 with history) and 3 never-messaged Claude Sessions (0 anchors).
const re1Baseline = [
  re1Row("d53ff7ee", "debug-fixture", null, 2), re1Row("6930d062", "debug-fixture", null, 0),
  re1Row("0518485f", "claude", "8c857e68-9d81-43f8-ad8d-f4e7166d190e", 0),
  re1Row("5396ec67", "claude", "a1b2c3d4-0000-4000-8000-000000000002", 0),
  re1Row("fbad1aca", "debug-fixture", null, 2),
  re1Row("c956a590", "claude", "a1b2c3d4-0000-4000-8000-000000000003", 0),
];
const restoredAll = { restored: re1Baseline.map((row) => ({ session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })), failed: [], skipped: [] };

test("P326 continuation of an RE1-shaped stuck restart completes once the fresh conversations are observed", () => {
  const observed = re1Baseline.map((row) => row.provider !== "claude" ? row : {
    ...row, provider_resume_id: `fresh-${row.session_id}`, provider_thread_id: `fresh-${row.session_id}`,
    provider_conversation_started_fresh: { reason: "no_provider_conversation", previous_provider_resume_id: row.provider_resume_id },
  });
  assert.equal(qualifyContinuitySessions(re1Baseline, observed, restoredAll).passed, true);
  // Before P326 the three Claude Sessions never became observable: the same check fails (RE1).
  assert.throws(() => qualifyContinuitySessions(re1Baseline, observed.filter((row) => row.provider !== "claude"), restoredAll),
    (error) => error.lifecycle_diagnostic?.check === "roster_changed" || /roster_changed|differ/.test(error.message));
});

// P659 (C25): a changed provider id no longer fails continuity in any case;
// the P326 never-messaged exception survives as the evidence label.
test("P326 the never-messaged fresh-conversation label is limited to evidence-proven Claude Sessions", () => {
  const before = [re1Row("c1", "claude", "old-conv-0001", 0)];
  const fresh = (previous) => ({ reason: "no_provider_conversation", previous_provider_resume_id: previous });
  const changed = (row, marker) => [{ ...row, provider_resume_id: "new-conv-0001", provider_thread_id: "new-conv-0001",
    provider_conversation_started_fresh: marker }];
  const label = (source, target) => {
    const result = compareContinuityIdentities(source, target);
    assert.equal(result.verdict.passed, true);
    assert.deepEqual(result.provider_evidence[0].changed_fields, ["provider_resume_id", "provider_thread_id"]);
    return result.provider_evidence[0].never_messaged_fresh_conversation;
  };
  assert.equal(label(before, changed(before[0], fresh("old-conv-0001"))), true);
  // no marker
  assert.equal(label(before, changed(before[0], null)), false);
  // marker naming another id
  assert.equal(label(before, changed(before[0], fresh("other"))), false);
  // the Session had committed history
  const withHistory = [re1Row("c1", "claude", "old-conv-0001", 1)];
  assert.equal(label(withHistory, changed(withHistory[0], fresh("old-conv-0001"))), false);
  // Oysterun-owned identity fields still have to match
  assert.throws(() => compareContinuityIdentities(before, [{ ...changed(before[0], fresh("old-conv-0001"))[0], matrix_room_id: "!other:oysterun.local" }]), /session_matrix_room_id/);
});

test("P326 the Host passes transcript evidence to both restore paths and reports the fresh start to continuity", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  // Both restore entries, (P326 extension) the per-Session restart route and
  // (P450) the one automatic re-attach after a restart.
  assert.equal((server.match(/providerConversationEvidence: readSessionProviderConversationEvidence/g) || []).length, 4);
  const start = server.indexOf("function readSessionProviderConversationEvidence({ session_id: sessionId }) {");
  assert.ok(start > 0);
  const helper = server.slice(start, server.indexOf("\nfunction ", start + 10));
  assert.ok(helper.includes('page.messages.some((message) => message.role === "user")) return "present";'));
  assert.ok(helper.includes('if (!page.page.has_more || !page.page.next_before) return "none";'));
  assert.equal((helper.match(/return "unknown";/g) || []).length, 3);
  assert.match(server, /provider_conversation_started_fresh: row\.provider_conversation_started_fresh \|\| null,/);
});

test("P326 a Host stuck in restart-only recovery may continue on a later installed Oysterun version only", async () => {
  const { resolveRestartRecoveryPackageVersion } = await import("./lifecycle-continuity.mjs");
  const source = { version: "1.6.0-beta.39001", package_tree_sha256: "c".repeat(64) };
  const manifest = (version, name = "oysterun") => ({ name, version });
  assert.equal(resolveRestartRecoveryPackageVersion({ source, activePackageTreeSha256: "c".repeat(64), activeManifest: manifest("1.6.0-beta.39001") }), "1.6.0-beta.39001");
  assert.equal(resolveRestartRecoveryPackageVersion({ source, activePackageTreeSha256: "d".repeat(64), activeManifest: manifest("1.6.0-beta.39261") }), "1.6.0-beta.39261");
  assert.equal(resolveRestartRecoveryPackageVersion({ source, activePackageTreeSha256: "d".repeat(64), activeManifest: manifest("1.6.0-beta.39001") }), null);
  assert.equal(resolveRestartRecoveryPackageVersion({ source, activePackageTreeSha256: "d".repeat(64), activeManifest: manifest("1.6.0-beta.21") }), null);
  assert.equal(resolveRestartRecoveryPackageVersion({ source, activePackageTreeSha256: "d".repeat(64), activeManifest: manifest("1.6.0-beta.39261", "other") }), null);
  const transaction = readFileSync(new URL("../tool_scripts/oysterun_continuity_transaction.mjs", import.meta.url), "utf8");
  const branch = transaction.slice(transaction.indexOf('if (restartOnly && args.recover_restart === "1"'));
  assert.ok(branch.includes("resolveRestartRecoveryPackageVersion({ source: r.source,"));
  assert.ok(branch.includes("!serviceDefinitionMatchesRetainedDigest("));
  assert.ok(branch.includes("const proof = await qualify(true, true, installedVersion);"));
  assert.ok(transaction.includes("version: installedVersion || bound.version,"));
});
