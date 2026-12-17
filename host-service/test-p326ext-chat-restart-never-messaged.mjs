import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P326 extension (Owner A1): Chat "…" Restart (POST /session/restart → restartSession) on a Claude
// Session that never received a message completes with the same identity and a fresh conversation.
const root = mkdtempSync(join(tmpdir(), "p326ext-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
const workspace = join(root, "workspace");
mkdirSync(workspace, { recursive: true });
test.after(() => rmSync(root, { recursive: true, force: true }));

const { ClaudeCodeAdapter } = await import("./adapters/claude-code-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { DesiredOpenSessionStateOwner } = await import("./desired-open-session-state.mjs");
const sessionHistory = await import("./session-history.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Fake Claude ACP runner (as in test-p326): session/load of an id Claude never wrote answers -32002.
function fakeAcp({ conversations, loadError, created }) {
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

let configCounter = 0;
function harness({ loadError = null } = {}) {
  const conversations = new Set();
  const created = [];
  const processes = [];
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p326ext-fake-claude-agent-acp", runner_source: "p326ext_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p326ext_fixture" },
    initializeTimeoutMs: 500, sessionTimeoutMs: 500, readinessTimeoutMs: 2000,
    spawnFn: () => {
      const proc = fakeAcp({ conversations, loadError, created });
      processes.push(proc);
      return proc;
    },
  });
  const configDir = join(root, `owner-${configCounter += 1}`);
  mkdirSync(configDir, { recursive: true });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    desiredOpenStateOwner: new DesiredOpenSessionStateOwner({ configDir, stackName: "p326ext-scratch-stack" }),
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  const failures = [];
  const mark = manager.markDesiredOpenRestoreFailure.bind(manager);
  manager.markDesiredOpenRestoreFailure = (sessionId, details) => {
    failures.push({ sessionId, reason: details?.reason });
    return mark(sessionId, details);
  };
  return { conversations, created, processes, manager, failures };
}

async function startClaude(manager, sessionId) {
  const session = manager.start({ agentId: `agent-${sessionId}`, cwd: workspace, provider: "claude",
    sessionId, sessionName: `P326ext ${sessionId}`, tags: ["p326ext"] });
  await session.waitUntilReady();
  await sleep(10);
  return session;
}

// The Host's own transcript evidence (server readSessionProviderConversationEvidence).
const noUserMessage = new Set(["never"]);
const evidence = { providerConversationEvidence: ({ session_id }) => (noUserMessage.has(session_id) ? "none" : "present") };
const view = (h, id) => ({
  outcome: h.manager.getDesiredOpenRestoreOutcome(id)?.state ?? null,
  live: h.manager.list().some((row) => (row.id || row.sessionId) === id),
  ready: h.manager.getSession(id)?._ready === true,
});

for (const [label, overrides] of [
  ["Chat Restart (no overrides: Chat menu, dashboard, CLI, runtime session:control)", {}],
  ["Setup-change Restart (model override through the API)", { model: "sonnet" }],
]) {
  test(`P326ext ${label} on a never-messaged Claude Session completes with the same identity`, async () => {
    const h = harness();
    const before = await startClaude(h.manager, "never");
    const previousConversation = before.providerSessionId;
    const restarted = await h.manager.restartSession("never", overrides, evidence);
    await sleep(20);
    assert.equal(restarted.id, "never");
    assert.notEqual(restarted, before);
    assert.deepEqual(view(h, "never"), { outcome: "ready", live: true, ready: true });
    assert.deepEqual(h.failures, [], "no Restore failed was recorded");
    assert.equal(restarted.sessionName, "P326ext never");
    assert.deepEqual(restarted.tags, ["p326ext"]);
    assert.notEqual(restarted.providerSessionId, previousConversation);
    assert.deepEqual(restarted.providerConversationStartedFresh,
      { reason: "no_provider_conversation", previous_provider_resume_id: previousConversation });
    if (overrides.model) assert.equal(restarted.model, overrides.model);
    // First message starts the fresh conversation; the history record holds its id for later restarts.
    h.manager.getAdapter("claude").sendMessage(restarted, { text: "hello", messageId: "m1" });
    await sleep(30);
    assert.equal(h.conversations.has(restarted.providerSessionId), true);
    const record = sessionHistory.getSessionHistory().find((row) => row.session_id === "never");
    assert.equal(record.provider_resume_id, restarted.providerSessionId);
    noUserMessage.delete("never");
    try {
      const again = await h.manager.restartSession("never", {}, evidence);
      assert.equal(again.providerSessionId, restarted.providerSessionId, "a later restart resumes the saved conversation");
      assert.equal(again.providerConversationStartedFresh ?? null, null);
    } finally {
      noUserMessage.add("never");
    }
    h.manager.stopAll();
    await sleep(20);
  });
}

test("P326ext a messaged Claude Session restarts by resuming its own conversation (unchanged)", async () => {
  const h = harness();
  const before = await startClaude(h.manager, "messaged");
  h.conversations.add(before.providerSessionId);
  const restarted = await h.manager.restartSession("messaged", {}, evidence);
  await sleep(20);
  assert.equal(restarted.providerSessionId, before.providerSessionId);
  assert.equal(restarted.providerConversationStartedFresh ?? null, null);
  assert.deepEqual(view(h, "messaged"), { outcome: "ready", live: true, ready: true });
  assert.ok(!h.processes.at(-1).methods.includes("session/new"));
  h.manager.stopAll();
  await sleep(20);
});

test("P326ext genuine failures keep P319's Restore failed behaviour", async () => {
  // (a) the transcript has a user message but Claude has no conversation: no fresh start, Restore failed.
  const a = harness();
  await startClaude(a.manager, "messaged");
  await assert.rejects(a.manager.restartSession("messaged", {}, evidence));
  assert.equal(a.manager.getDesiredOpenRestoreOutcome("messaged")?.state, "failed");
  assert.ok(!a.processes.at(-1).methods.includes("session/new"));
  // (b) evidence "none" but Claude fails for another reason: Restore failed.
  const b = harness({ loadError: () => ({ code: -32603, message: "Internal error" }) });
  await startClaude(b.manager, "never");
  await assert.rejects(b.manager.restartSession("never", {}, evidence));
  assert.equal(b.manager.getDesiredOpenRestoreOutcome("never")?.state, "failed");
  assert.ok(!b.processes.at(-1).methods.includes("session/new"));
  // (c) no evidence callback (unknown): unchanged failure.
  const c = harness();
  await startClaude(c.manager, "never");
  await assert.rejects(c.manager.restartSession("never", {}));
  assert.equal(c.manager.getDesiredOpenRestoreOutcome("never")?.state, "failed");
  // (d) a replacement that cannot start at all: P319's provider_runtime_restore_failed.
  const d = harness();
  await startClaude(d.manager, "never");
  const original = d.manager.start.bind(d.manager);
  d.manager.start = () => { throw new Error("replacement provider unavailable"); };
  await assert.rejects(d.manager.restartSession("never", {}, evidence), /replacement provider unavailable/);
  d.manager.start = original;
  assert.equal(d.manager.getDesiredOpenRestoreOutcome("never")?.reason, "provider_runtime_restore_failed");
  for (const h of [a, b, c, d]) h.manager.stopAll();
  await sleep(20);
});

test("P326ext the restart route passes the Host transcript evidence; restartAgent forwards it", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /sessionManager\.restartSession\(\s*currentSession\.id,\s*overrides,\s*\{ providerConversationEvidence: readSessionProviderConversationEvidence \}\s*\)/);
  const manager = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  assert.ok(manager.includes("return this.restartSession(session.id, overrides, options);"));
  assert.ok(manager.includes('startFreshIfProviderConversationMissing: providerConversation === "none",'));
});
