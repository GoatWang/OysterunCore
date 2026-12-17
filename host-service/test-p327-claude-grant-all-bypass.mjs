import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P327: a Claude Session whose mode is "grant all" (bypassPermissions) runs with Claude itself in
// bypassPermissions (session/set_mode, same as --dangerously-skip-permissions) on every runtime
// lifecycle, and the Host's agent-file hold does not apply in that mode. Other modes are unchanged.

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p327-"));
const configDir = join(testRoot, "config");
const workspace = join(testRoot, "workspace");
mkdirSync(configDir, { recursive: true });
mkdirSync(workspace, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;

const { ClaudeCodeAdapter } = await import("./adapters/claude-code-adapter.mjs");
const { SessionManager } = await import("./session-manager.mjs");
const { runSchedulerAcpProviderCommand } = await import("./scheduler-acp-provider-runner.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ALL_MODES = ["auto", "default", "acceptEdits", "plan", "dontAsk", "bypassPermissions"];

// Fake claude-agent-acp: answers session/new and session/load with `modes`, and session/set_mode
// like setSessionMode (rejects a mode not offered; reports the new mode through config_option_update).
function fakeAcp({ log, conversations }) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  let modes = null;
  const emit = (message) => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  proc.stdin = {
    writable: true,
    write(chunk) {
      const request = JSON.parse(String(chunk));
      if (!Object.prototype.hasOwnProperty.call(request, "id")) return;
      if (!("method" in request)) return; // Host response to an agent request
      log.push({ method: request.method, params: request.params });
      setTimeout(() => {
        const sessionResult = (sessionId) => {
          modes = { currentModeId: "default", availableModes: ALL_MODES.map((id) => ({ id, name: id })) };
          return { sessionId, modes, configOptions: [
            { id: "mode", type: "select", currentValue: "default", options: ALL_MODES.map((value) => ({ value })) },
            { id: "model", type: "select", currentValue: "default", options: [{ value: "default" }, { value: "sonnet" }] },
            { id: "effort", label: "Effort", options: ["low", "medium", "high"] },
          ], commands: [] };
        };
        if (request.method === "initialize") {
          emit({ id: request.id, result: { capabilities: { loadSession: true } } });
        } else if (request.method === "session/new") {
          const sessionId = `claude-conv-${Math.random().toString(16).slice(2, 10)}`;
          conversations.add(sessionId);
          emit({ id: request.id, result: sessionResult(sessionId) });
        } else if (request.method === "session/load") {
          emit({ id: request.id, result: sessionResult(request.params.sessionId) });
        } else if (request.method === "session/set_mode") {
          if (!modes.availableModes.some((mode) => mode.id === request.params.modeId)) {
            return emit({ id: request.id, error: { code: -32603, message: `Mode ${request.params.modeId} is not available in this session` } });
          }
          modes = { ...modes, currentModeId: request.params.modeId };
          emit({ method: "session/update", params: { sessionId: request.params.sessionId, update: {
            sessionUpdate: "config_option_update",
            configOptions: [{ id: "mode", type: "select", currentValue: request.params.modeId, options: [] }],
          } } });
          emit({ id: request.id, result: {} });
        } else if (request.method === "session/prompt") {
          emit({ method: "session/update", params: { sessionId: request.params.sessionId, update: {
            sessionUpdate: "agent_message_chunk", messageId: "msg_p327", content: { type: "text", text: "done" },
          } } });
          emit({ id: request.id, result: { stopReason: "end_turn" } });
        } else {
          emit({ id: request.id, result: {} });
        }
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

function harness() {
  const log = [];
  const conversations = new Set();
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p327-fake-claude-agent-acp", runner_source: "p327_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p327_fixture" },
    initializeTimeoutMs: 500, sessionTimeoutMs: 500, readinessTimeoutMs: 2000,
    spawnFn: () => fakeAcp({ log, conversations }),
  });
  const makeManager = () => new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  return { adapter, log, conversations, makeManager };
}

const methods = (log) => log.map((entry) => entry.method);
const setModeCalls = (log) => log.filter((entry) => entry.method === "session/set_mode");

function assertBypassApplied(session, log, label) {
  const calls = setModeCalls(log);
  assert.equal(calls.length, 1, `${label}: exactly one set_mode`);
  assert.deepEqual(calls[0].params, { sessionId: session.providerSessionId, modeId: "bypassPermissions" }, label);
  const order = methods(log);
  // Set last: a model change makes claude-agent-acp recompute (and possibly clamp) its modes.
  assert.ok(order.lastIndexOf("session/set_config_option") < order.indexOf("session/set_mode"), `${label}: set_mode after model/effort`);
  assert.deepEqual(session.providerAppliedConfig.permission_mode, {
    current_mode_id: "bypassPermissions",
  }, `${label}: Claude-reported mode recorded`);
}

async function startClaude(manager, sessionId, extra = {}) {
  const session = manager.start({ agentId: `agent-${sessionId}`, cwd: workspace, provider: "claude",
    sessionId, sessionName: `P327 ${sessionId}`, model: "sonnet", permissionMode: "bypassPermissions", ...extra });
  await session.waitUntilReady();
  return session;
}

test.after(() => rmSync(testRoot, { recursive: true, force: true }));

test("P327 new grant-all Claude Session: Claude is put in bypassPermissions after model/effort", async () => {
  const h = harness();
  const manager = h.makeManager();
  const session = await startClaude(manager, "new", { reasoningEffort: "high", reasoningEffortSource: "request" });
  assertBypassApplied(session, h.log, "new");
  assert.equal(session.permissionMode, "bypassPermissions");
  await manager.killSession(session.id);
});

test("P327 resume (session/load) puts Claude in bypassPermissions", async () => {
  const h = harness();
  const manager = h.makeManager();
  for (const [sessionId, resumeSessionId] of [["resumed", "claude-conv-old"]]) {
    h.log.length = 0;
    const session = await startClaude(manager, sessionId, { resume: true, resumeSessionId });
    assert.ok(methods(h.log).includes("session/load"), sessionId);
    assertBypassApplied(session, h.log, sessionId);
    await manager.killSession(session.id);
  }
});

test("P327 restore / Restart Host (restoreHostRestartState) puts every restored Claude Session in bypass", async () => {
  const h = harness();
  const manager = h.makeManager();
  await startClaude(manager, "r1");
  await startClaude(manager, "r2");
  const rows = manager.snapshotHostRestartState();
  for (const session of [...manager.sessions.values()]) session.stop?.();
  await sleep(20);
  h.log.length = 0;
  const next = h.makeManager();
  // Recorded permission is old data; ordinary mode restores Claude with the fixed default (P300).
  const result = next.restoreHostRestartState(rows.map((row) => ({ ...row, permission_mode: "default" })), {
    restartId: "p327-restart", providerConversationEvidence: () => "present",
  });
  assert.deepEqual(result.restored.map((row) => row.session_id).sort(), ["r1", "r2"]);
  for (const row of result.restored) await next.getSession(row.session_id).waitUntilReady();
  assert.equal(setModeCalls(h.log).length, 2);
  for (const row of result.restored) {
    const session = next.getSession(row.session_id);
    assert.equal(session.permissionMode, "bypassPermissions");
    assert.equal(session.providerAppliedConfig.permission_mode.current_mode_id, "bypassPermissions");
    assert.ok(setModeCalls(h.log).some((call) => call.params.sessionId === session.providerSessionId));
  }
  for (const session of [...next.sessions.values()]) await next.killSession(session.id);
});

test("P327 per-Session restart and Setup change to or from grant-all apply to Claude", async () => {
  const h = harness();
  const manager = h.makeManager();
  await startClaude(manager, "restart");
  h.log.length = 0;
  const restarted = await manager.restartSession("restart", { permissionMode: "bypassPermissions" },
    { providerConversationEvidence: () => "present" });
  await restarted.waitUntilReady?.();
  assertBypassApplied(restarted, h.log, "restart");

  // Setup change away from grant-all: no set_mode, Claude stays in its default, Host mode follows.
  h.log.length = 0;
  const toDefault = await manager.restartSession("restart", { permissionMode: "default" },
    { providerConversationEvidence: () => "present" });
  assert.equal(setModeCalls(h.log).length, 0);
  assert.equal(toDefault.permissionMode, "default");
  assert.equal(toDefault.providerAppliedConfig.permission_mode, undefined);

  // And back to grant-all.
  h.log.length = 0;
  const back = await manager.restartSession("restart", { permissionMode: "bypassPermissions" },
    { providerConversationEvidence: () => "present" });
  assertBypassApplied(back, h.log, "setup change back to grant-all");
  await manager.killSession(back.id);
});

test("P327 Scheduler Claude run puts Claude in bypassPermissions before the prompt", async () => {
  const h = harness();
  const result = await runSchedulerAcpProviderCommand({
    runtime: { provider: "claude", model: "sonnet", permissionMode: "bypassPermissions" },
    cwd: workspace, prompt: "p327 scheduler", messageId: "p327-scheduler",
    adapterFactory: () => h.adapter, timeoutMs: 5000,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const order = methods(h.log);
  assert.equal(setModeCalls(h.log).length, 1);
  assert.equal(setModeCalls(h.log)[0].params.modeId, "bypassPermissions");
  assert.ok(order.indexOf("session/set_mode") < order.indexOf("session/prompt"));
});

test("P327 grant-all: agent-file and outside-folder requests are not held by the Host", async () => {
  const h = harness();
  const manager = h.makeManager();
  const session = await startClaude(manager, "files");
  const outside = join(testRoot, "outside");
  for (const [toolName, input] of [
    ["Read", { file_path: join(outside, "AGENTS.md") }],
    ["Read", { file_path: join(outside, "other", ".claude", "settings.json") }],
    ["Edit", { file_path: join(outside, "CLAUDE.md"), old_string: "a", new_string: "b" }],
    ["Read", { file_path: join(outside, "notes.txt") }],
    ["Edit", { file_path: join(workspace, "CLAUDE.md"), old_string: "a", new_string: "b" }],
  ]) {
    assert.equal(session.shouldAutoApproveControlRequest({ subtype: "can_use_tool", tool_name: toolName, input })?.allow,
      true, `${toolName} ${input.file_path}`);
  }
  // End to end: a request Claude still sends is answered without a Host control request.
  const events = [];
  session.on("event", (event) => events.push(event));
  const responses = [];
  const write = session.proc.stdin.write.bind(session.proc.stdin);
  session.proc.stdin.write = (chunk) => { responses.push(JSON.parse(String(chunk))); return write(chunk); };
  session.handleAgentRequest({ jsonrpc: "2.0", id: 9001, method: "session/request_permission", params: {
    sessionId: session.providerSessionId,
    options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }, { kind: "reject_once", name: "Reject", optionId: "reject" }],
    toolCall: { toolCallId: "tool-agents", title: "Read AGENTS.md", kind: "read",
      rawInput: { file_path: join(outside, "AGENTS.md") }, locations: [{ path: join(outside, "AGENTS.md") }] },
  } });
  assert.equal(events.filter((event) => event.type === "control.request").length, 0, JSON.stringify(events));
  assert.equal(events.filter((event) => event.type === "control.auto_response").length, 1);
  assert.deepEqual(responses.find((message) => message.id === 9001)?.result, { outcome: { outcome: "selected", optionId: "allow" } });
  await manager.killSession(session.id);
});

test("P327 other modes are unchanged: no set_mode and the agent-file hold remains", async () => {
  const h = harness();
  const manager = h.makeManager();
  for (const mode of ["default", "acceptEdits", "plan"]) {
    h.log.length = 0;
    const session = await startClaude(manager, `mode-${mode}`, { permissionMode: mode });
    assert.equal(setModeCalls(h.log).length, 0, mode);
    assert.equal(session.providerAppliedConfig.permission_mode, undefined, mode);
    assert.equal(session.shouldAutoApproveControlRequest({ subtype: "can_use_tool", tool_name: "Read",
      input: { file_path: join(testRoot, "outside", "AGENTS.md") } }), null, `${mode} AGENTS.md`);
    assert.equal(session.shouldAutoApproveControlRequest({ subtype: "can_use_tool", tool_name: "Edit",
      input: { file_path: join(workspace, "CLAUDE.md") } }), null, `${mode} CLAUDE.md`);
    await manager.killSession(session.id);
  }
});

test("P327 every Claude start path hands the Session's mode to the adapter", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const manager = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  const scheduler = readFileSync(new URL("./scheduler-acp-provider-runner.mjs", import.meta.url), "utf8");
  // New and resume routes.
  assert.equal(server.match(/session = sessionManager\.start\(\{[\s\S]{0,1200}?permissionMode: resolved\.runtime\.permissionMode,/g)?.length, 2);
  // Restart route (per-Session restart and Setup change).
  assert.match(server, /if \(!overrides\.permissionMode\)\s*overrides\.permissionMode = resolved\.runtime\.permissionMode;/);
  assert.match(manager, /restartedSession = this\.start\(\{[\s\S]{0,1200}?permissionMode: overrides\.permissionMode,/);
  // Restore / Restart Host.
  assert.match(manager, /\.\.\.resolveRestoredProviderPermission\(/);
  // Scheduler.
  assert.match(scheduler, /adapter\.startSession\(\{[\s\S]{0,400}?permissionMode: runtime\.permissionMode,/);
});
