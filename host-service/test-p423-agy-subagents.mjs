#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// P423 stage 2c (proposal 20261027_5 "第二階段需求" items 8 and 9) with a fake agy
// that keeps agy's transcript format and runs the hooks found in hooks.json.
const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const fileRoot = mkdtempSync(join(tmpdir(), "oysterun-p423c-"));
process.env.OYSTERUN_CONFIG_DIR = join(fileRoot, "host");
test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  rmSync(fileRoot, { recursive: true, force: true });
});

const {
  AGY_BACKGROUND_DETECTION_UNAVAILABLE,
  AGY_WAKE_ANSWER_UNREADABLE,
  AgyAcpAdapter,
} = await import("./adapters/agy-acp-adapter.mjs");
const {
  AGY_HOOK_SCRIPT_PATH,
  OYSTERUN_AGY_HOOK_EVENTS,
  agyHooksPath,
  agyWakeAnswer,
  buildOysterunAgyHookGroup,
  installOysterunAgyHooks,
  removeOysterunAgyHooks,
} = await import("./agy-background-work.mjs");

const hostDir = dirname(fileURLToPath(import.meta.url));
const fakePath = join(hostDir, "fixtures", "p423-fake-agy-subagents.mjs");
const SUB1 = "00000001-0000-4000-8000-000000000001";

// A failed assertion must not leave a fake agy running and hold the file open.
const liveFakes = [];
test.after(() => {
  for (const value of liveFakes) if (value.session.alive) value.session.kill();
});

function startFake(name, extra = {}) {
  const root = mkdtempSync(join(fileRoot, `${name}-`));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  if (extra.hooksJson !== undefined) {
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    writeFileSync(agyHooksPath(home), extra.hooksJson);
  }
  const control = join(root, "control.jsonl");
  writeFileSync(control, "");
  const logPath = join(root, "fake.log");
  const events = [];
  const adapter = new AgyAcpAdapter({
    command: "/fake/agy",
    spawnFn: (command, args, options) => spawn(process.execPath, [fakePath], options),
    readinessTimeoutMs: 4_000,
    promptTimeoutMs: 4_000,
    hooksHomeDir: home,
    hookSpoolDir: join(root, "spool"),
    hookPollMs: 25,
    stoppedRowLingerMs: extra.lingerMs ?? 6_000,
  });
  const session = adapter.startSession({
    sessionId: `host-${name}`,
    cwd: root,
    runtimeEnv: { FAKE_AGY_HOOKS_HOME: home, FAKE_AGY_BRAIN: join(root, "brain"), FAKE_AGY_CONTROL: control,
      FAKE_AGY_LOG: logPath, ...(extra.env || {}) },
  });
  session.on("event", (event) => events.push(event));
  const sendControl = (value) => appendFileSync(control, `${JSON.stringify(value)}\n`);
  const value = { adapter, session, events, root, home, sendControl, logPath };
  liveFakes.push(value);
  return value;
}

function until(predicate, timeoutMs = 5_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolvePromise();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        rejectPromise(new Error("condition timeout"));
      }
    }, 20);
  });
}

async function turn(value, text) {
  const before = value.events.filter((event) => event.type === "turn.completed" && !event.claude_initiated).length;
  value.adapter.sendMessage(value.session, { text, messageId: `m-${Math.random()}` });
  await until(() => value.events.filter((event) => event.type === "turn.completed" && !event.claude_initiated).length > before);
}

async function stopFake(value) {
  value.session.stop();
  if (value.session.alive) await new Promise((resolvePromise) => value.session.once("exit", resolvePromise));
}

const ownMessages = (value) => value.events.filter((event) => event.claude_initiated === true && event.type === "message.assistant");
const fakeLog = (value) => existsSync(value.logPath)
  ? readFileSync(value.logPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];

test("hooks.json: only the Oysterun group is added, updated and removed; PreToolUse is never registered", () => {
  const home = mkdtempSync(join(fileRoot, "hooks-"));
  const userGroup = { "my-own": { Stop: [{ type: "command", command: "/usr/bin/true", timeout: 5 }] } };
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(agyHooksPath(home), JSON.stringify(userGroup));
  const group = buildOysterunAgyHookGroup();
  assert.deepEqual(Object.keys(group), [...OYSTERUN_AGY_HOOK_EVENTS]);
  assert.equal("PreToolUse" in group, false);
  // P720: the command names no Host; the agy environment selects the Host's hook.
  assert.equal(group.Stop[0].command,
    `[ -n "$OYSTERUN_AGY_HOOK_SCRIPT" ] && exec "$OYSTERUN_AGY_HOOK_NODE" "$OYSTERUN_AGY_HOOK_SCRIPT" Stop; echo '{}'`);
  assert.equal(group.Stop[0].command.includes(process.execPath), false);
  assert.equal(group.PostToolUse[0].matcher, ".*");
  const first = installOysterunAgyHooks({ homeDir: home });
  assert.deepEqual([first.installed, first.changed], [true, true]);
  const written = JSON.parse(readFileSync(agyHooksPath(home), "utf8"));
  assert.deepEqual(written["my-own"], userGroup["my-own"]);
  assert.deepEqual(written.oysterun, group);
  assert.equal(installOysterunAgyHooks({ homeDir: home }).changed, false, "an unchanged group is not rewritten");
  const removed = removeOysterunAgyHooks({ homeDir: home });
  assert.equal(removed.removed, true);
  assert.deepEqual(JSON.parse(readFileSync(agyHooksPath(home), "utf8")), userGroup);
  // Oysterun alone: removal deletes the file it created.
  const solo = mkdtempSync(join(fileRoot, "hooks-solo-"));
  installOysterunAgyHooks({ homeDir: solo });
  assert.equal(removeOysterunAgyHooks({ homeDir: solo }).deleted_file, true);
  assert.equal(existsSync(agyHooksPath(solo)), false);
});

test("an unparsable hooks.json is never rewritten", () => {
  const home = mkdtempSync(join(fileRoot, "hooks-bad-"));
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(agyHooksPath(home), "{ not json");
  assert.deepEqual(installOysterunAgyHooks({ homeDir: home }).installed, false);
  assert.equal(readFileSync(agyHooksPath(home), "utf8"), "{ not json");
  assert.equal(removeOysterunAgyHooks({ homeDir: home }).removed, false);
  assert.equal(readFileSync(agyHooksPath(home), "utf8"), "{ not json");
});

test("the hook answers {} at once and records nothing without the Oysterun env", () => {
  const spool = join(fileRoot, "never.jsonl");
  const env = { ...process.env };
  delete env.OYSTERUN_AGY_HOOK_SPOOL;
  const run = spawnSync(process.execPath, [AGY_HOOK_SCRIPT_PATH, "Stop"], { input: JSON.stringify({ conversationId: "x" }), env, encoding: "utf8", timeout: 5_000 });
  assert.equal(run.status, 0);
  assert.equal(run.stdout.trim(), "{}");
  assert.equal(existsSync(spool), false);
  const withEnv = spawnSync(process.execPath, [AGY_HOOK_SCRIPT_PATH, "Stop"], {
    input: JSON.stringify({ conversationId: "x", fullyIdle: false }), env: { ...env, OYSTERUN_AGY_HOOK_SPOOL: spool }, encoding: "utf8", timeout: 5_000 });
  assert.equal(withEnv.stdout.trim(), "{}");
  assert.equal(JSON.parse(readFileSync(spool, "utf8")).fully_idle, false);
});

test("background wake: turn ends at once, row while the subagent runs, answer read from the transcript (fullyIdle=false)", async () => {
  const value = startFake("wake");
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await until(() => value.session.getClaudeBackgroundWork().tasks.some((task) => task.status === "running"));
  const work = value.session.getClaudeBackgroundWork();
  assert.equal(work.replying, false);
  assert.equal(work.still_working, true);
  assert.equal(work.stop_mode, "none");
  assert.deepEqual([work.tasks[0].kind, work.tasks[0].description, work.tasks[0].detail.task], ["agent", "Sub A", "work for Sub A"]);
  assert.ok(work.tasks[0].started_at);
  value.sendControl({ action: "report", role: "Sub A", fullyIdle: false, answer: "Sub A finished: Sub A_DONE" });
  await until(() => value.events.some((event) => event.claude_initiated && event.type === "turn.completed"));
  assert.deepEqual(ownMessages(value).map((event) => event.text), ["Sub A finished: Sub A_DONE"]);
  const completion = value.events.find((event) => event.claude_initiated && event.type === "turn.completed");
  assert.deepEqual(completion.claude_task_tool_use_ids, ["call_Sub A"]);
  assert.equal(completion.claude_initiated_turn_id, ownMessages(value)[0].claude_initiated_turn_id);
  assert.equal(value.session.getClaudeBackgroundWork().tasks.length, 0, "the reported subagent's row is gone");
  // Item 9.5: the next turn does not repeat the background answer that ACP sends before the user echo.
  const before = value.events.length;
  await turn(value, "next question");
  const replies = value.events.slice(before).filter((event) => event.type === "message.assistant" && event.delta !== true);
  assert.deepEqual(replies.map((event) => event.text), ["Reply to next question"]);
  // The fake ran only the Oysterun group's hooks and each answered {}.
  const hookRuns = fakeLog(value).filter((entry) => entry.hook);
  assert.ok(hookRuns.length > 0 && hookRuns.every((entry) => entry.group === "oysterun" && entry.stdout === "{}"));
  assert.equal(hookRuns.some((entry) => entry.hook === "PreToolUse"), false);
  await stopFake(value);
});

test("a wake with several PreInvocations and a tool is one background message, tools included", async () => {
  const value = startFake("multi");
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await until(() => value.session.getClaudeBackgroundWork().tasks.length === 1);
  value.sendControl({ action: "report", role: "Sub A", fullyIdle: true, preInvocations: 2, answer: "All done." });
  await until(() => value.events.some((event) => event.claude_initiated && event.type === "turn.completed"));
  assert.deepEqual(ownMessages(value).map((event) => event.text), ["All done."]);
  const ownTools = value.events.filter((event) => event.claude_initiated && event.type === "tool.call");
  assert.deepEqual(ownTools.map((event) => event.tool_name), ["manage_subagents"]);
  assert.equal(value.events.filter((event) => event.claude_initiated && event.type === "turn.completed").length, 1);
  // De-duplication covers the replayed tool card too.
  const before = value.events.length;
  await turn(value, "after");
  assert.equal(value.events.slice(before).some((event) => event.type === "tool.call" && event.call_id === "call_replay"), false);
  await stopFake(value);
});

test("a report during an open turn is that turn's reply, not a background message", async () => {
  const value = startFake("inturn");
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await until(() => value.session.getClaudeBackgroundWork().tasks.length === 1);
  value.sendControl({ action: "report", role: "Sub A", inTurn: true, answer: "IN_TURN_RESULT" });
  await turn(value, "hello");
  assert.equal(ownMessages(value).length, 0);
  assert.equal(value.events.some((event) => event.claude_initiated && event.type === "turn.completed"), false);
  await stopFake(value);
});

test("an unreadable transcript shows the plain notice and the next message is not de-duplicated", async () => {
  const value = startFake("unreadable");
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await until(() => value.session.getClaudeBackgroundWork().tasks.length === 1);
  value.sendControl({ action: "report", role: "Sub A", answer: "HIDDEN_ANSWER", corruptTranscript: true });
  await until(() => value.events.some((event) => event.claude_initiated && event.type === "turn.completed"));
  assert.equal(ownMessages(value).length, 0, "no guessed content");
  // The notice is the plain Oysterun Host line ending agy's own turn, not a tool card.
  const ended = value.events.find((event) => event.claude_initiated && event.type === "turn.completed");
  assert.equal(ended.semantic_body, AGY_WAKE_ANSWER_UNREADABLE);
  assert.equal(value.events.some((event) => event.claude_initiated && /^tool\./.test(event.type)), false);
  const before = value.events.length;
  await turn(value, "next");
  const replies = value.events.slice(before).filter((event) => event.type === "message.assistant" && event.delta !== true);
  assert.deepEqual(replies.map((event) => event.text), ["HIDDEN_ANSWERReply to next"], "the answer comes with the next message");
  await stopFake(value);
});

test("a Created record written after the PostToolUse hook still maps the subagent and its report ends the row", async () => {
  const value = startFake("late-created", { env: { FAKE_AGY_LATE_CREATED: "1" } });
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await until(() => value.session.subagents[0]?.conversation_id === SUB1);
  value.sendControl({ action: "report", role: "Sub A", answer: "late mapped done" });
  await until(() => ownMessages(value).length === 1);
  assert.equal(value.session.getClaudeBackgroundWork().tasks.length, 0);
  await stopFake(value);
});

test("agy rows have no x and no Stop all: no per-row stop, nothing holds the next message", async () => {
  const value = startFake("no-x");
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await until(() => value.session.subagents[0]?.conversation_id === SUB1);
  assert.equal(typeof value.session.stopBackgroundTask, "undefined");
  const work = value.session.getClaudeBackgroundWork();
  assert.equal(work.stop_mode, "none");
  assert.equal(work.blocks_next_message, false);
  assert.deepEqual(work.tasks.map((task) => task.status), ["running"]);
  await turn(value, "hello while it runs");
  assert.equal(fakeLog(value).some((entry) => /manage_subagents/.test(entry.text || "")), false, "Oysterun never sends a kill instruction");
  await stopFake(value);
});

test("Stop with only subagents running: no cancel, rows stay (agy keeps running them)", async () => {
  const value = startFake("stop-idle");
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await until(() => value.session.getClaudeBackgroundWork().tasks.length === 1);
  const result = value.adapter.interruptSession(value.session);
  assert.equal(result.status, "no_active_prompt");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fakeLog(value).some((entry) => entry.method === "session/cancel"), false);
  assert.deepEqual(value.session.getClaudeBackgroundWork().tasks.map((task) => task.status), ["running"]);
  await stopFake(value);
});

test("HP 7: the user asks agy in the Chat to stop one subagent; its row ends, the other stays", async () => {
  const value = startFake("chat-kill");
  await value.session.waitUntilReady();
  await turn(value, "spawn Sub A");
  await turn(value, "spawn Sub B");
  await until(() => value.session.subagents.filter((row) => row.conversation_id).length === 2);
  await turn(value, "kill Sub A");
  // Like a stopped Claude row (P348), the row stays marked about 6 s.
  await until(() => value.session.getClaudeBackgroundWork().tasks.some((task) => task.status === "stopped"));
  assert.deepEqual(value.session.getClaudeBackgroundWork().tasks.map((task) => [task.description, task.status]),
    [["Sub A", "stopped"], ["Sub B", "running"]]);
  assert.deepEqual(value.session.getClaudeBackgroundWork(Date.now() + 7_000).tasks.map((task) => task.description), ["Sub B"]);
  await turn(value, "after the stop");
  assert.ok(value.events.some((event) => event.type === "message.assistant" && /Reply to after the stop/.test(event.text || "")));
  await stopFake(value);
});

test("unparsable hooks.json: the Session chats and shows the unavailable notice once", async () => {
  const value = startFake("nohooks", { hooksJson: "{ broken" });
  await value.session.waitUntilReady();
  await turn(value, "hello");
  await turn(value, "again");
  const notices = value.events.filter((event) => event.semantic_body === AGY_BACKGROUND_DETECTION_UNAVAILABLE);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].type, "turn.completed", "a plain Oysterun Host line");
  assert.equal(value.events.some((event) => event.type === "tool.call" || event.type === "tool.result"), false);
  assert.equal(readFileSync(agyHooksPath(value.home), "utf8"), "{ broken");
  assert.equal(fakeLog(value).some((entry) => entry.hook), false, "no hook runs");
  await stopFake(value);
});

test("wake answer reader follows the recorded transcript shape", () => {
  const records = [
    { step_index: 8, type: "PLANNER_RESPONSE", content: "earlier" },
    { step_index: 9, type: "SYSTEM_MESSAGE", content: "[Message] sender=40f0482f-d135-41ef-a872-e9d642cecf59 content=ALPHA_DONE" },
    { step_index: 10, type: "PLANNER_RESPONSE", content: "ALPHA reported." },
  ];
  assert.deepEqual(agyWakeAnswer(records, 9), { text: "ALPHA reported.", tools: [], reporters: ["40f0482f-d135-41ef-a872-e9d642cecf59"] });
  assert.equal(agyWakeAnswer(records, 10), null);
  assert.equal(agyWakeAnswer(null, 9), null);
});
