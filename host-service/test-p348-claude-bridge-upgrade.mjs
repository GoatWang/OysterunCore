import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// P348 R1: bridge @agentclientprotocol/claude-agent-acp 0.93.0. Permission options are chosen by ACP
// `kind` (an allow is always allow_once) for both the 0.44.0 and 0.93.0 option formats, and
// `_auth/status_update` (account email, organization, plan) never becomes an event, a notice or a log line.

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p348-"));
const configDir = join(testRoot, "config");
const workspace = join(testRoot, "workspace");
const tracePath = join(testRoot, "trace", "claude-acp-jsonrpc-trace.jsonl");
const rawTracePath = join(testRoot, "trace", "claude-acp-raw-events.jsonl");
mkdirSync(configDir, { recursive: true });
mkdirSync(workspace, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_CLAUDE_ACP_TRACE_PATH = tracePath;
process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE = "1";
process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE_PATH = rawTracePath;

const { ClaudeCodeAdapter, selectPermissionOption, CLAUDE_ACP_AUTH_STATUS_UPDATE_METHOD } = await import(
  "./adapters/claude-code-adapter.mjs"
);
const { CLAUDE_ACP_RUNNER_VERSION } = await import("./claude-acp-model-discovery.mjs");
const { SessionManager } = await import("./session-manager.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Option lists as the bridges send them: 0.44.0 dist/acp-agent.js canUseTool and ExitPlanMode;
// 0.93.0 dist/permissions/options/shared.js withGeneratedUpdate (recorded in the option-B spike probe)
// and tools.js ExitPlanMode.
const FORMATS = {
  "0.44.0": [
    { kind: "allow_always", name: "Always Allow", optionId: "allow_always" },
    { kind: "allow_once", name: "Allow", optionId: "allow" },
    { kind: "reject_once", name: "Reject", optionId: "reject" },
  ],
  "0.93.0": [
    { optionId: "allow-once", name: "Yes", kind: "allow_once" },
    { optionId: "allow-with-updates", name: "Yes, and allow access to work/ and sleep commands", kind: "allow_always" },
    { optionId: "reject", name: "No", kind: "reject_once" },
  ],
};
const EXPECTED = { "0.44.0": { allow: "allow", deny: "reject" }, "0.93.0": { allow: "allow-once", deny: "reject" } };
const EXIT_PLAN = {
  "0.44.0": [
    { kind: "allow_always", name: 'Yes, and use "auto" mode', optionId: "auto" },
    { kind: "allow_always", name: "Yes, and auto-accept edits", optionId: "acceptEdits" },
    { kind: "allow_once", name: "Yes, and manually approve edits", optionId: "default" },
    { kind: "reject_once", name: "No, keep planning", optionId: "plan" },
  ],
  "0.93.0": [
    { optionId: "exit-plan-auto", name: "Yes, and use auto mode", kind: "allow_always" },
    { optionId: "exit-plan-accept-edits", name: "Yes, auto-accept edits", kind: "allow_always" },
    { optionId: "exit-plan-default", name: "Yes, manually approve edits", kind: "allow_once" },
    { optionId: "reject", name: "No, keep planning", kind: "reject_once" },
  ],
};

const AUTH_EMAIL = "p348-fixture-account@example.invalid";
const AUTH_ORG = "P348 Fixture Organization";
const authStatusFrame = () => ({
  method: CLAUDE_ACP_AUTH_STATUS_UPDATE_METHOD,
  params: { authStatus: { kind: "subscription", label: "Claude Max", email: AUTH_EMAIL, organization: AUTH_ORG, plan: "max" } },
});

// Fake claude-agent-acp speaking the 0.93.0 wire: pushes _auth/status_update after initialize, after
// session/new and at the start of every prompt (auth-status.js); "[perm <format>]" asks one permission.
function fakeAcp({ responses }) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  const emit = (message) => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let prompt = null;
  proc.stdin = {
    writable: true,
    write(chunk) {
      const request = JSON.parse(String(chunk));
      if (!("method" in request)) {
        responses.push(request);
        if (prompt) {
          const { id, sessionId } = prompt;
          prompt = null;
          setTimeout(() => {
            emit({ method: "session/update", params: { sessionId, update: {
              sessionUpdate: "agent_message_chunk", messageId: "msg_p348_after", content: { type: "text", text: "after permission" },
            } } });
            emit({ id, result: { stopReason: "end_turn" } });
          }, 2);
        }
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(request, "id")) return;
      setTimeout(() => {
        if (request.method === "initialize") {
          emit({ id: request.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, _meta: { authStatus: {} } } } });
          emit(authStatusFrame());
        } else if (request.method === "session/new") {
          const sessionId = `claude-conv-${Math.random().toString(16).slice(2, 10)}`;
          emit({ id: request.id, result: { sessionId, configOptions: [
            { id: "model", type: "select", currentValue: "default", options: [{ value: "default" }, { value: "sonnet" }] },
          ] } });
          emit(authStatusFrame());
        } else if (request.method === "session/prompt") {
          emit(authStatusFrame());
          const text = request.params.prompt.map((block) => block.text || "").join("");
          const format = /\[perm ([0-9.]+) ([a-z-]+)\]/.exec(text);
          if (format) {
            prompt = { id: request.id, sessionId: request.params.sessionId };
            emit({ id: `perm-${format[1]}-${format[2]}`, method: "session/request_permission", params: {
              sessionId: request.params.sessionId,
              options: FORMATS[format[1]],
              toolCall: format[2] === "auto"
                ? { toolCallId: `tool-${format[1]}`, title: "Read notes", kind: "read", name: "WebSearch", rawInput: { query: "p348" } }
                : { toolCallId: `tool-${format[1]}`, title: "Write", kind: "edit", name: "Write",
                    rawInput: { file_path: join(testRoot, "outside", "notes.txt"), content: "x" },
                    locations: [{ path: join(testRoot, "outside", "notes.txt") }] },
            } });
            return;
          }
          emit({ method: "session/update", params: { sessionId: request.params.sessionId, update: {
            sessionUpdate: "agent_message_chunk", messageId: "msg_p348", content: { type: "text", text: "done" },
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
  const responses = [];
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p348-fake-claude-agent-acp", runner_source: "p348_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: CLAUDE_ACP_RUNNER_VERSION },
    claudeCliResolution: { resolved_command: process.execPath, source: "p348_fixture" },
    initializeTimeoutMs: 500, sessionTimeoutMs: 500, readinessTimeoutMs: 2000,
    spawnFn: () => fakeAcp({ responses }),
  });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
  });
  return { responses, manager };
}

async function startClaude(manager, sessionId) {
  const session = manager.start({ agentId: `agent-${sessionId}`, cwd: workspace, provider: "claude",
    sessionId, sessionName: `P348 ${sessionId}`, model: "sonnet", permissionMode: "default" });
  const events = [];
  session.on("event", (event) => events.push(event));
  await session.waitUntilReady();
  return { session, events };
}

async function waitFor(predicate, label) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail(`timed out: ${label}`);
}

test.after(() => rmSync(testRoot, { recursive: true, force: true }));

test("permission options are chosen by kind in both bridge formats; an allow is always allow_once", () => {
  for (const [version, options] of Object.entries(FORMATS)) {
    assert.equal(selectPermissionOption(options, true), EXPECTED[version].allow, `${version} allow`);
    assert.equal(selectPermissionOption(options, false), EXPECTED[version].deny, `${version} deny`);
    // Order does not matter.
    assert.equal(selectPermissionOption([...options].reverse(), true), EXPECTED[version].allow, `${version} reversed`);
  }
  assert.equal(selectPermissionOption(EXIT_PLAN["0.44.0"], true), "default");
  assert.equal(selectPermissionOption(EXIT_PLAN["0.93.0"], true), "exit-plan-default");
  assert.equal(selectPermissionOption(EXIT_PLAN["0.93.0"], false), "reject");
  // Id or label text never selects: no allow_once kind means no allow.
  assert.equal(selectPermissionOption([
    { optionId: "allow", name: "Allow", kind: "allow_always" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ], true), null);
  assert.equal(selectPermissionOption([{ optionId: "allow-once", name: "Allow once" }], true), null);
  assert.equal(selectPermissionOption([{ optionId: "deny", name: "No", kind: "reject_always" }], false), "deny");
});

for (const version of Object.keys(FORMATS)) {
  test(`bridge ${version} format: Host auto-approval answers allow once`, async () => {
    const h = harness();
    const { session, events } = await startClaude(h.manager, `auto-${version}`);
    session.send(`[perm ${version} auto]`);
    await waitFor(() => h.responses.some((message) => message.id === `perm-${version}-auto`), "auto response");
    assert.deepEqual(h.responses.find((message) => message.id === `perm-${version}-auto`).result,
      { outcome: { outcome: "selected", optionId: EXPECTED[version].allow } });
    const auto = events.find((event) => event.type === "control.auto_response");
    assert.equal(auto?.option_id, EXPECTED[version].allow);
    assert.equal(events.filter((event) => event.type === "control.request").length, 0);
    await h.manager.killSession(session.id);
  });

  test(`bridge ${version} format: a user Allow answers allow once, a Deny answers reject`, async () => {
    for (const allow of [true, false]) {
      const h = harness();
      const { session, events } = await startClaude(h.manager, `user-${version}-${allow}`);
      session.send(`[perm ${version} user]`);
      await waitFor(() => events.some((event) => event.type === "control.request"), "control.request");
      const request = events.find((event) => event.type === "control.request");
      assert.equal(session.respondToControl({ request_id: request.request_id, response: { allow } }), true);
      await waitFor(() => h.responses.some((message) => message.id === `perm-${version}-user`), "user response");
      assert.deepEqual(h.responses.find((message) => message.id === `perm-${version}-user`).result,
        { outcome: { outcome: "selected", optionId: EXPECTED[version][allow ? "allow" : "deny"] } });
      await h.manager.killSession(session.id);
    }
  });
}

test("_auth/status_update is not broadcast, emitted or written to any trace", async () => {
  const h = harness();
  const { session, events } = await startClaude(h.manager, "auth");
  session.send("p348 plain prompt");
  await waitFor(() => events.some((event) => event.type === "message.assistant"), "assistant reply");
  await sleep(20);
  const serialized = JSON.stringify(events);
  assert.ok(events.length > 0);
  for (const secret of [AUTH_EMAIL, AUTH_ORG, "authStatus", CLAUDE_ACP_AUTH_STATUS_UPDATE_METHOD]) {
    assert.equal(serialized.includes(secret), false, `event stream must not carry ${secret}`);
  }
  assert.equal(events.filter((event) => event.subtype === "acp_update").length, 0);
  // Both traces are on in this test and record the other inbound frames, but never the auth frame.
  for (const path of [tracePath, rawTracePath]) {
    assert.ok(existsSync(path), path);
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes("session/prompt") || text.includes("agent_message_chunk"), `${path} records other frames`);
    for (const secret of [AUTH_EMAIL, AUTH_ORG, CLAUDE_ACP_AUTH_STATUS_UPDATE_METHOD]) {
      assert.equal(text.includes(secret), false, `${path} must not carry ${secret}`);
    }
  }
  await h.manager.killSession(session.id);
});

test("bridge pin: runner version, package.json, lock and installed bridge agree; Agent SDK follows the bridge pin", () => {
  const hostPackage = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("./package-lock.json", import.meta.url), "utf8"));
  const modules = new URL("./node_modules/", import.meta.url);
  const installed = (name) => JSON.parse(readFileSync(new URL(`${name}/package.json`, modules), "utf8"));
  const bridge = installed("@agentclientprotocol/claude-agent-acp");
  assert.equal(CLAUDE_ACP_RUNNER_VERSION, "0.93.0");
  assert.equal(hostPackage.dependencies["@agentclientprotocol/claude-agent-acp"], CLAUDE_ACP_RUNNER_VERSION);
  assert.equal(lock.packages["node_modules/@agentclientprotocol/claude-agent-acp"].version, CLAUDE_ACP_RUNNER_VERSION);
  assert.equal(bridge.version, CLAUDE_ACP_RUNNER_VERSION);
  const agentSdk = "@anthropic-ai/claude-agent-sdk";
  assert.equal(installed(agentSdk).version, bridge.dependencies[agentSdk]);
  assert.equal(lock.packages[`node_modules/${agentSdk}`].version, bridge.dependencies[agentSdk]);
});
