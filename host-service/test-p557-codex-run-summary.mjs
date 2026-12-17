// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P557 (B34): a Codex Scheduler run summary shows Codex's reply or error as text, not its
// raw --json events, and that text is still masked for every redaction value (the Mail
// capability token, ids and the prompt), also when Codex echoes them (guard from Engineer
// D's review). Imports only what Beta already exports, so on Beta these fail by behaviour.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import test from "node:test";
import { runSchedulerDirectProviderCommand } from "./scheduler-direct-provider-runner.mjs";

function codexRun(stdoutLines, { exitCode = 0, stderr = "", prompt = "fixture", redactionValues = [] } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  return runSchedulerDirectProviderCommand({
    runtime: { provider: "codex", model: "fixture" },
    cwd: tmpdir(),
    prompt,
    messageId: "p557-run",
    redactionValues,
    spawnFn: () => {
      queueMicrotask(() => {
        for (const line of stdoutLines) proc.stdout.emit("data", `${line}\n`);
        if (stderr) proc.stderr.emit("data", stderr);
        proc.emit("close", exitCode, null);
      });
      return proc;
    },
  });
}

test("P557 a Codex run summary shows Codex's reply as text, not its JSON events", async () => {
  const result = await codexRun([
    JSON.stringify({ type: "thread.started", thread_id: "t-1" }),
    JSON.stringify({ type: "item.completed", item: { id: "i-0", type: "reasoning", text: "thinking" } }),
    JSON.stringify({ type: "item.completed", item: { id: "i-1", type: "agent_message", text: "All 3 checks passed." } }),
    JSON.stringify({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } }),
  ]);
  assert.equal(result.log_summary, "codex exec completed; All 3 checks passed.");
  assert.doesNotMatch(result.log_summary, /[{}"]|thread\.started|turn\.completed/);
});

test("P557 a failed Codex run summary shows the error text; a run with neither shows only the status", async () => {
  const failed = await codexRun(
    [JSON.stringify({ type: "turn.failed", error: { message: "model is not available" } })],
    { exitCode: 1 }
  );
  assert.equal(failed.log_summary, "codex exec failed exit=1; model is not available");
  const quiet = await codexRun([JSON.stringify({ type: "turn.completed", usage: {} })]);
  assert.equal(quiet.log_summary, "codex exec completed");
});

// Guard for the new readable-output path (Engineer D's P557 review): Codex's reply,
// failure and error text, and stderr, are still masked for every redaction value, also
// when Codex echoes them.
const TOKEN = ["ocap", "p557", "guard", "a1b2c3d4e5f6"].join("_");
const AGENT_ID = "agent-p557-guard";
const PROMPT = "Summarize the secret plan";
const hidden = { prompt: PROMPT, redactionValues: [TOKEN, AGENT_ID, PROMPT] };
const assertNoSecret = (result, label) => {
  const all = JSON.stringify(result);
  for (const secret of [TOKEN, AGENT_ID, PROMPT]) {
    assert.equal(all.includes(secret), false, `${label}: ${secret} leaked`);
  }
};

test("P557 a Codex reply that echoes the token, the agent id and the prompt is masked", async () => {
  const result = await codexRun([
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: `Token ${TOKEN} for ${AGENT_ID}: ${PROMPT}.` } }),
    JSON.stringify({ type: "turn.completed", usage: {} }),
  ], hidden);
  assertNoSecret(result, "reply");
  assert.equal(result.log_summary, "codex exec completed; Token [redacted] for [redacted]: [redacted].");
});

test("P557 a failed turn and an error event that echo the token are masked", async () => {
  const failed = await codexRun(
    [JSON.stringify({ type: "turn.failed", error: { message: `bad token ${TOKEN}` } })],
    { ...hidden, exitCode: 1 }
  );
  assertNoSecret(failed, "turn.failed");
  assert.equal(failed.log_summary, "codex exec failed exit=1; bad token [redacted]");
  const errored = await codexRun(
    [JSON.stringify({ type: "error", message: `stream error ${TOKEN}` })],
    { ...hidden, exitCode: 1 }
  );
  assertNoSecret(errored, "error event");
  assert.equal(errored.log_summary, "codex exec failed exit=1; stream error [redacted]");
});

test("P557 stderr text that echoes the token is masked", async () => {
  const result = await codexRun(
    [JSON.stringify({ type: "turn.completed", usage: {} })],
    { ...hidden, exitCode: 1, stderr: `warn: token ${TOKEN}\n` }
  );
  assertNoSecret(result, "stderr");
  assert.equal(result.log_summary, "codex exec failed exit=1; warn: token [redacted]");
});
