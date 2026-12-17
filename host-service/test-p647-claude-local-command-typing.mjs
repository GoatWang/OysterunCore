// P647 (Verifier finding): after Claude /context the chat kept "Claude is typing…" and the Session list "Typing"
// until the next message. A local command shows its output (agent_message_chunk) without the model's end marker
// (the usage_update with cost), so the model cycle it opened never ended. The cycle now ends with the slash
// command's turn; an ordinary prompt still waits for the end marker, as before.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p647-typing-"));
mkdirSync(join(testRoot, "config"), { recursive: true });
mkdirSync(join(testRoot, "workspace"), { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = join(testRoot, "config");
process.env.OYSTERUN_CLAUDE_ACP_TRACE = "0";

const { ClaudeCodeAdapter } = await import("./adapters/claude-code-adapter.mjs");

const PROVIDER_SESSION = "p647-provider-session";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeProc() {
  const proc = new EventEmitter();
  proc.pid = 42000;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  proc.requests = [];
  proc.emitLine = (message) => proc.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  proc.stdin = {
    writable: true,
    write(chunk) {
      const message = JSON.parse(String(chunk));
      if (!("method" in message)) return;
      proc.requests.push(message);
      if (!Object.prototype.hasOwnProperty.call(message, "id") || message.method === "session/prompt") return;
      setTimeout(() => {
        if (message.method === "initialize") {
          proc.emitLine({ id: message.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (message.method === "session/new") {
          proc.emitLine({ id: message.id, result: { sessionId: PROVIDER_SESSION, configOptions: [] } });
        } else {
          proc.emitLine({ id: message.id, result: {} });
        }
      }, 1);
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

async function startSession() {
  const proc = fakeProc();
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: { runner_path: "/tmp/p647-fake-claude-agent-acp", runner_source: "p647_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp", package_version: "0.93.0" },
    claudeCliResolution: { resolved_command: process.execPath, source: "p647_fixture" },
    initializeTimeoutMs: 1000, sessionTimeoutMs: 5000, readinessTimeoutMs: 8000,
    claudeQuietEndMs: 100, claudeStopReactionMs: 40,
    processTableFn: () => "",
    killFn: () => {},
    spawnFn: () => proc,
  });
  const session = adapter.startSession({ sessionId: `p647-typing-${Math.random().toString(16).slice(2, 8)}`,
    cwd: join(testRoot, "workspace"), agentId: "p647-agent" });
  const events = [];
  session.on("event", (event) => events.push(event));
  await session.waitUntilReady();
  return { session, proc, events };
}

const updateFrame = (update) => ({ method: "session/update", params: { sessionId: PROVIDER_SESSION, update } });
const chunk = (messageId, text) =>
  updateFrame({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });

// One prompt: its output (no end marker), then the prompt's successful response.
async function runPrompt(h, text, messageId) {
  h.session.send(text, { messageId: `outbox-${messageId}` });
  await sleep(10);
  const prompt = h.proc.requests.filter((r) => r.method === "session/prompt").at(-1);
  assert.ok(prompt, "the prompt was sent");
  h.proc.emitLine(chunk(messageId, "## Context Usage\n**Tokens:** 55.4k / 1m (6%)"));
  await sleep(10);
  assert.equal(h.session.getClaudeBackgroundWork().replying, true, "replying while the output streams");
  h.proc.emitLine({ id: prompt.id, result: { stopReason: "end_turn" } });
  await waitFor(() => h.events.some((e) => e.type === "turn.completed"), "turn completed");
  await sleep(250); // longer than the quiet window
}

async function waitFor(predicate, label, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail(`timed out: ${label}`);
}

test.after(() => rmSync(testRoot, { recursive: true, force: true }));

test("P647 Claude /context: the local output's cycle ends with the turn, so Claude is no longer replying", async (t) => {
  const h = await startSession();
  t.after(() => h.session.stop()); // also when an assertion fails, so the test process ends
  await runPrompt(h, "/context", "8a4b3c2d-0000-4000-8000-000000000001");
  const completed = h.events.find((e) => e.type === "turn.completed");
  assert.equal(completed.status, "completed");
  assert.equal(h.session.getClaudeBackgroundWork().replying, false, "no 'Claude is typing…' after /context");
});

test("P647 an ordinary Claude prompt still waits for the model's end marker (unchanged)", async (t) => {
  const h = await startSession();
  t.after(() => h.session.stop());
  await runPrompt(h, "Reply with exactly: OK", "msg_01P647Ordinary");
  assert.equal(h.session.getClaudeBackgroundWork().replying, true, "the cycle stays open until its end marker");
  h.proc.emitLine(updateFrame({ sessionUpdate: "usage_update", used: 1, size: 1000, cost: { amount: 0.01, currency: "USD" } }));
  await sleep(20);
  assert.equal(h.session.getClaudeBackgroundWork().replying, false, "the end marker ends it");
});
