// P644: OpenCode 2.x token usage. 2.x replaced `opencode export` with `opencode session export`
// and a new record format, and runs subagents in the background, so their calls and the main
// agent's answer to their result come after the turn. Fixtures: real OpenCode 2.3.2 records of
// 2026-11-22 with every text removed (a one-call reply, and a subagent turn's main and child).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";

const {
  checkOpencode2ExportShape,
  checkOpencodeExportShape,
  opencode2ExportCalls,
  opencode2ExportChildSessionIds,
  opencodeExportFormat,
  readOpencodeTurnCalls,
  runOpencodeExport,
} = await import("./opencode-usage-export.mjs");
const { OpencodeAcpSession } = await import("./adapters/opencode-acp-adapter.mjs");

const fixture = (name) => JSON.parse(readFileSync(new URL(`./test-fixtures/p644/${name}`, import.meta.url), "utf8"));
const REPLY = fixture("reply-2x.json");
const MAIN = fixture("subagent-main-2x.json");
const CHILD = fixture("subagent-child-2x.json");
const total = (calls) => calls.reduce((sum, call) => sum + call.usage.totalTokens, 0);
const TURN_START_MS = MAIN.messages.find((message) => message.type === "user").time.created;

// The records as they were when the turn ended: main up to its first idle, the child still running.
function atTurnEnd() {
  const firstIdle = MAIN.messages.findIndex((message) => message.type === "idle");
  const main = { ...MAIN, messages: MAIN.messages.slice(0, firstIdle + 1).map((message) => structuredClone(message)) };
  const child = { ...CHILD, messages: CHILD.messages.slice(0, 1) };
  return { main, child };
}

test("the export format follows the OpenCode version", () => {
  assert.equal(opencodeExportFormat("2.3.2"), "v2");
  assert.equal(opencodeExportFormat("2.0.0"), "v2");
  assert.equal(opencodeExportFormat("1.19.5"), "v1");
  assert.equal(opencodeExportFormat(null), "v1", "unknown keeps the 1.x path (it fails closed to the ACP numbers)");
});

test("2.x uses `opencode session export`, 1.x `opencode export`", async () => {
  const seen = [];
  const spawnFn = (command, args) => {
    seen.push(args);
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stdout.setEncoding = () => {};
    proc.kill = () => {};
    setImmediate(() => {
      proc.stdout.emit("data", JSON.stringify(REPLY));
      proc.emit("exit", 0);
    });
    return proc;
  };
  await runOpencodeExport("/fake/opencode", "ses_a", { spawnFn, format: "v2" });
  await runOpencodeExport("/fake/opencode", "ses_a", { spawnFn });
  assert.deepEqual(seen, [["session", "export", "ses_a"], ["export", "ses_a"]]);
});

test("the 2.x field check passes the real 2.3.2 records and names a changed field", () => {
  for (const exported of [REPLY, MAIN, CHILD]) assert.deepEqual(checkOpencode2ExportShape(exported), []);
  const changed = structuredClone(REPLY);
  delete changed.messages[1].tokens.cache;
  changed.messages[1].model = { name: "x" };
  assert.deepEqual(checkOpencode2ExportShape(changed), [
    "messages[1].model.id",
    "messages[1].model.providerID",
    "messages[1].tokens.cache.read",
    "messages[1].tokens.cache.write",
  ]);
  assert.ok(checkOpencodeExportShape(REPLY).length > 0, "the 1.x check rejects 2.x records, as before");
});

test("2.x calls: one row per assistant message, same token rules as 1.x", () => {
  const [call] = opencode2ExportCalls(REPLY);
  assert.deepEqual(call, {
    id: "msg_203d6f9a4001KQufwzMazN1PTR",
    session_id: REPLY.info.id,
    created_ms: 1795360749992,
    completed: true,
    model: "opencode/tidepool-alpha-free",
    usage: {
      inputTokens: 8103,
      cachedReadTokens: 6936,
      cachedWriteTokens: 0,
      outputTokens: 108,
      thoughtTokens: 105,
      totalTokens: 15147,
    },
  });
  assert.deepEqual(opencode2ExportChildSessionIds(MAIN), [CHILD.info.id]);
});

test("a subagent turn: the main calls at turn end are what ACP reports; the full records are double", () => {
  const { main } = atTurnEnd();
  assert.equal(total(opencode2ExportCalls(main, { sinceMs: TURN_START_MS })), 15_570, "what ACP reports at the turn end");
  const all = [...opencode2ExportCalls(MAIN, { sinceMs: TURN_START_MS }), ...opencode2ExportCalls(CHILD)];
  assert.equal(all.length, 4);
  assert.equal(total(all), 30_456, "main 2 calls + subagent 1 call + the main agent's answer");
});

test("readOpencodeTurnCalls reads 2.x records, main and subagent Sessions", async () => {
  const { main, child } = atTurnEnd();
  const early = await readOpencodeTurnCalls({
    sessionId: MAIN.info.id,
    sinceMs: TURN_START_MS,
    format: "v2",
    exportFn: async (id) => (id === MAIN.info.id ? main : child),
  });
  assert.deepEqual(early.child_session_ids, [CHILD.info.id]);
  assert.equal(total(early.calls), 15_570, "at turn end: the main calls, the subagent has no call yet");
  const late = await readOpencodeTurnCalls({
    sessionId: MAIN.info.id,
    sinceMs: TURN_START_MS,
    format: "v2",
    exportFn: async (id) => (id === MAIN.info.id ? MAIN : CHILD),
  });
  assert.equal(total(late.calls), 30_456);
  await assert.rejects(
    readOpencodeTurnCalls({ sessionId: MAIN.info.id, sinceMs: 0, format: "v1", exportFn: async () => MAIN }),
    (error) => error.code === "opencode_export_format_mismatch",
    "1.x reading is unchanged"
  );
});

function session({ records, version = "2.3.2", warnings = [] }) {
  const s = new OpencodeAcpSession({
    command: "/fake/opencode",
    cwd: "/tmp",
    exportFn: async (id) => records()[id],
    logWarn: (line) => warnings.push(line),
  });
  s.providerSessionId = MAIN.info.id;
  s.agentVersion = version;
  const usage = [];
  s.on("event", (event) => {
    if (event.type === "usage.record") usage.push(event);
  });
  return { s, usage };
}
const turnState = (overrides = {}) => ({
  messageId: "m1",
  usageKey: `${MAIN.info.id}:m1`,
  startedAtMs: TURN_START_MS,
  childSessionIds: new Set(),
  sawToolCall: false,
  sawSubagent: false,
  ...overrides,
});

test("a 2.x subagent turn: the main calls at turn end, and the turn is marked partial", async () => {
  const { main, child } = atTurnEnd();
  const { s, usage } = session({ records: () => ({ [MAIN.info.id]: main, [CHILD.info.id]: child }) });
  await s.recordTurnUsage(turnState(), { inputTokens: 5256, outputTokens: 74, totalTokens: 15570, cachedReadTokens: 10240 });
  assert.equal(usage.reduce((sum, row) => sum + row.usage.totalTokens, 0), 15_570);
  assert.equal(usage[0].usage.usageIsIncomplete, true, "the subagent's calls are not in it");
  assert.ok(usage.slice(1).every((row) => !row.usage.usageIsIncomplete && row.turn_count === 0));
});

test("a 2.x turn without a subagent: the numbers at turn end, not partial, no later reading", async () => {
  let reads = 0;
  const { s, usage } = session({
    records: () => {
      reads += 1;
      return { [MAIN.info.id]: { ...REPLY, info: { ...REPLY.info, id: MAIN.info.id } } };
    },
  });
  await s.recordTurnUsage(turnState({ startedAtMs: 0, sawToolCall: true }), { inputTokens: 1, outputTokens: 1 });
  assert.equal(usage.length, 1);
  assert.equal(usage[0].usage.totalTokens, 15_147);
  assert.equal(usage[0].usage.usageIsIncomplete, undefined);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(reads, 1);
});

test("a 2.x record that fails the check: the ACP numbers with a diagnostic, partial only when a subagent ran", async () => {
  const warnings = [];
  const broken = { info: { id: MAIN.info.id }, messages: [{ type: "assistant", id: "x" }] };
  const tool = session({ records: () => ({ [MAIN.info.id]: broken }), warnings });
  await tool.s.recordTurnUsage(turnState({ sawToolCall: true }), { inputTokens: 7703, outputTokens: 19 });
  assert.equal(tool.usage[0].usage.inputTokens, 7703);
  assert.equal(tool.usage[0].usage.usageIsIncomplete, false, "2.x ACP covers every main call: a tool turn is complete");
  assert.match(warnings[0], /^\[opencode-usage\] export_format_mismatch opencode_version=2\.3\.2 code=opencode_export_format_mismatch fields=messages\[0\]\.model\.id,/);
  const sub = session({ records: () => ({ [MAIN.info.id]: broken }) });
  await sub.s.recordTurnUsage(turnState({ sawToolCall: true, sawSubagent: true }), { inputTokens: 5256, outputTokens: 74 });
  assert.equal(sub.usage[0].usage.usageIsIncomplete, true, "a subagent's calls are not in the ACP numbers");
});

test("1.x fallback marking is unchanged: a tool turn is partial", async () => {
  const { s, usage } = session({ version: "1.19.5", records: () => ({ [MAIN.info.id]: MAIN }) });
  await s.recordTurnUsage(turnState({ sawToolCall: true }), { inputTokens: 10, outputTokens: 2 });
  assert.equal(usage[0].usage.usageIsIncomplete, true);
});
