// P366: one linear-time stdout line reader for the Codex, Claude and xAI
// adapters; Codex resume asks only for the data its callback-acceptance check
// uses, and that check decides as before.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const root = mkdtempSync(join(tmpdir(), "oysterun-p366-lines-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
test.after(() => rmSync(root, { recursive: true, force: true }));

const { ProviderStdoutLines } = await import("./adapters/provider-stdout-lines.mjs");
const { CodexAppServerSession } = await import("./adapters/codex-app-server-adapter.mjs");
const grokModule = await import("./adapters/grok-acp-adapter.mjs");
const claudeModule = await import("./adapters/claude-code-adapter.mjs");

function collect() {
  const lines = [];
  return { lines, reader: new ProviderStdoutLines((line) => lines.push(line)) };
}

test("lines split at any chunk boundary come out whole and unchanged", () => {
  const { lines, reader } = collect();
  for (const chunk of ['{"a"', ':1}\n\n  \n{"b":2}\r', "\n", "x", "y\nz"]) reader.push(chunk);
  assert.deepEqual(lines, ['{"a":1}', "", "  ", '{"b":2}\r', "xy"]);
  assert.equal(reader.pending(), "z");
  reader.push("\n");
  assert.equal(lines.at(-1), "z");
  assert.equal(reader.pending(), "");
});

function timeOneLine(totalBytes, chunkBytes, pushChunk) {
  const piece = "x".repeat(chunkBytes);
  const started = performance.now();
  for (let sent = 0; sent < totalBytes; sent += chunkBytes) pushChunk(piece);
  pushChunk("\n");
  return performance.now() - started;
}

test("a single 64 MB line is read in linear time", () => {
  const chunk = 64 * 1024;
  const run = (bytes) => {
    let seen = 0;
    const reader = new ProviderStdoutLines((line) => { seen = line.length; });
    const ms = timeOneLine(bytes, chunk, (text) => reader.push(text));
    assert.equal(seen, bytes);
    return ms;
  };
  run(4 * 1024 * 1024); // warm up
  const ms16 = run(16 * 1024 * 1024);
  const ms64 = run(64 * 1024 * 1024);
  // Linear: 4x the data takes about 4x the time. The old buffer += split
  // reader grows with the square (about 16x).
  assert.ok(ms64 < Math.max(ms16 * 8, 200), `16 MB ${ms16.toFixed(1)} ms, 64 MB ${ms64.toFixed(1)} ms`);
  assert.ok(ms64 < 3_000, `64 MB took ${ms64.toFixed(1)} ms`);

  // The replaced reader, for comparison on the same 16 MB line.
  let buffer = "";
  let oldSeen = 0;
  const oldMs = timeOneLine(16 * 1024 * 1024, chunk, (text) => {
    buffer += text;
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) oldSeen = part.length;
  });
  assert.equal(oldSeen, 16 * 1024 * 1024);
  console.log(`# P366 one-line read: shared 16 MB ${ms16.toFixed(1)} ms, 64 MB ${ms64.toFixed(1)} ms; old 16 MB ${oldMs.toFixed(1)} ms`);
});

function codexSession(options = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  const writes = [];
  proc.stdin = { writable: true, write: (line) => { writes.push(JSON.parse(line)); return true; } };
  const session = new CodexAppServerSession("p366-codex", proc, { cwd: root, agentId: "p366-agent", ...options });
  const events = [];
  session.on("event", (event) => events.push(event));
  session.on("error", () => {});
  return { session, proc, writes, events };
}

test("Codex: chunked, blank and unparseable stdout lines are handled as before", async () => {
  const { session, proc, writes, events } = codexSession();
  const initialize = writes.find((entry) => entry.method === "initialize");
  const response = JSON.stringify({ id: initialize.id, result: {} });
  proc.stdout.emit("data", Buffer.from(`\n   \nnot json\n${response.slice(0, 7)}`));
  proc.stdout.emit("data", Buffer.from(`${response.slice(7)}\n`));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    events.filter((event) => event.subtype === "raw_stdout").map((event) => event.text),
    ["not json"]
  );
  assert.equal(session._ready, true);
});

test("Codex: a 64 MB resume reply in 64 KB chunks resolves its request", async () => {
  const { session, writes } = codexSession({ resumeSessionId: "thread-big" });
  session.handleMessage({ id: writes.find((entry) => entry.method === "initialize").id, result: {} });
  await new Promise((resolve) => setImmediate(resolve));
  const resume = writes.find((entry) => entry.method === "thread/resume");
  const text = "y".repeat(64 * 1024 * 1024);
  const line = `${JSON.stringify({ id: resume.id, result: { thread: { id: "thread-big" }, initialTurnsPage: { data: [{ id: "turn-1", status: "completed", items: [{ type: "agentMessage", text }] }] } } })}\n`;
  const started = performance.now();
  for (let at = 0; at < line.length; at += 64 * 1024) session.consumeStdout(line.slice(at, at + 64 * 1024));
  const ms = performance.now() - started;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session._ready, true);
  assert.equal(session._restoredProviderTurns.length, 1);
  assert.ok(ms < 5_000, `64 MB reply took ${ms.toFixed(1)} ms`);
  console.log(`# P366 Codex 64 MB resume reply through consumeStdout: ${ms.toFixed(1)} ms`);
});

test("Codex resume asks for the summary turn page only", () => {
  const { session } = codexSession();
  assert.deepEqual(session.buildThreadResumeParams("thread-1").initialTurnsPage, {
    limit: 20,
    sortDirection: "desc",
    itemsView: "summary",
  });
});

test("Codex callback acceptance decides the same on a summary page with a long previous turn", () => {
  const { session } = codexSession();
  const longPrevious = `previous ${"z".repeat(200_000)}`;
  const callback = `[Owner]: callback ${"w".repeat(30_000)}`;
  // Summary view: user and agent messages only; tool items are left out.
  session.captureRestoredProviderTurns({
    initialTurnsPage: {
      data: [
        { id: "turn-3", status: "inProgress", itemsView: "summary", items: [{ type: "userMessage", content: [{ type: "text", text: callback }] }] },
        { id: "turn-2", status: "completed", itemsView: "summary", items: [{ type: "userMessage", content: [{ type: "text", text: longPrevious }] }, { type: "agentMessage", text: "x".repeat(100_000) }] },
      ],
    },
  });
  assert.deepEqual(
    session.claimRestoredProviderTurn({ reconcileProviderAcceptance: true, text: callback }),
    { turnId: "turn-3", status: "inProgress" }
  );
  assert.equal(session.claimRestoredProviderTurn({ reconcileProviderAcceptance: true, text: "never sent" }), null);
  assert.equal(session.claimRestoredProviderTurn({ reconcileProviderAcceptance: false, text: callback }), null);
  // A page that was not returned is not proof either way, as before.
  session.captureRestoredProviderTurns({ thread: { id: "t" } });
  assert.throws(
    () => session.claimRestoredProviderTurn({ reconcileProviderAcceptance: true, text: callback }),
    /authoritative restored turn page/
  );
});

function fakeProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr = new EventEmitter();
  proc.stderr.setEncoding = () => {};
  proc.stdin = { writable: true, write() { return true; }, end() {} };
  proc.kill = () => {};
  return proc;
}

test("xAI: chunked, blank and unparseable lines are handled as before", () => {
  const proc = fakeProcess();
  const adapter = new grokModule.GrokAcpAdapter({
    command: "/fixture/grok",
    leaderSocket: join(root, "p366-grok.sock"),
    versionProbe: () => ({ status: "supported", supported: true, update_required: false, version: "1.0.25", minimum_version: "1.0.25", notice: null }),
    spawnFn: () => proc,
    readinessTimeoutMs: 60_000,
  });
  const session = adapter.startSession({ sessionId: "p366-grok", agentId: "a", cwd: root, approvalPolicy: "always-approve", model: "grok-fixture" });
  const errors = [];
  session.on("event", (event) => { if (event.type === "runtime.error") errors.push(event.error?.code); });
  session.on("error", () => {});
  const resolved = [];
  session.rpc.pending.set("99", { method: "p366-probe", resolve: (value) => resolved.push(value), reject() {} });
  proc.stdout.emit("data", '\n  \n{bad\n{"id":99,"res');
  proc.stdout.emit("data", 'ult":{"ok":true}}\n');
  assert.deepEqual(errors, ["grok_acp_json_invalid"]);
  assert.deepEqual(resolved, [{ ok: true }]);
  session.stop?.();
});

test("Claude: chunked lines are trimmed and blank lines skipped as before", () => {
  const proc = fakeProcess();
  const session = new claudeModule.ClaudeCodeSession({
    sessionId: "p366-claude",
    cwd: root,
    runnerResolution: { runner_path: "/fixture/claude-acp", runner_source: "p366_test" },
    claudeCliResolution: { resolved_command: "/fixture/claude", source: "p366_test" },
    spawnFn: () => proc,
    readinessTimeoutMs: 60_000,
  });
  session.on("event", () => {});
  session.on("error", () => {});
  const lines = [];
  session.rpc.handleLine = (line) => lines.push(line);
  proc.stdout.emit("data", '  {"a":1}  \n\n   \n{"b"');
  proc.stdout.emit("data", ':2}\r\n');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
  session.stop?.();
});
