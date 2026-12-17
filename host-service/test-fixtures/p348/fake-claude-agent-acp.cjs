// P348 test runner standing in for claude-agent-acp 0.93.0. A prompt tagged "[p348 <label>]" replays the recorded
// fixture <label> from its first prompt up to (not including) the fixture's next prompt, at P348_SCALE of the
// recorded time: session/update frames, the background task list, and the prompt response (on this request),
// including the frames that arrive after the response (Claude's own turns). A prompt without a tag gets "P348-OK".
// On session/load it replays P348_REPLAY_LABEL's history before answering and, when P348_STATE_DIR holds
// "after-load.json", emits that turn after answering. Every received method and emitted text is appended to
// P348_STATE_DIR/runner-log.jsonl with a timestamp.
const { appendFileSync, existsSync, readFileSync } = require("fs");
const { join } = require("path");

const fixtureDir = process.env.P348_FIXTURE_DIR;
const stateDir = process.env.P348_STATE_DIR;
const scale = Number(process.env.P348_SCALE || "0.01");
let providerSessionId = "p348-provider-session";
// "[p348 subagent-hold]": a background subagent (child session) holds the prompt; the next prompt settles it.
let heldPromptId = null;
let buffer = "";

const log = (entry) => appendFileSync(join(stateDir, "runner-log.jsonl"), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
const write = (payload) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
const respond = (id, result) => write({ id, result });
const fixture = (label) => JSON.parse(readFileSync(join(fixtureDir, `${label}.json`), "utf8"));

function frame(record) {
  if (record.in === "session/update") {
    const text = record.update?.content?.text;
    if (record.update.sessionUpdate === "agent_message_chunk" && text) log({ emitted_text: text });
    return { method: "session/update", params: { sessionId: providerSessionId, update: record.update } };
  }
  if (record.in === "_claude/sdkMessage") {
    if (Array.isArray(record.message.tasks)) log({ emitted_tasks: record.message.tasks.map((task) => task.task_type) });
    return { method: "_claude/sdkMessage", params: { sessionId: providerSessionId, message: record.message } };
  }
  if (record.in === "session/request_permission") {
    return { id: `p348-perm-${record.id}-${Date.now()}`, method: "session/request_permission",
      params: { ...record.params, sessionId: providerSessionId } };
  }
  return null;
}

function play(records, { promptId = null, hostId = null, afterPromptResponseGate = null } = {}) {
  let index = 0;
  let last = records[0]?.t ?? 0;
  const next = () => {
    if (index >= records.length) return;
    const record = records[index++];
    const delay = Math.max(0, (record.t - last) * 1000 * scale);
    last = record.t;
    setTimeout(() => {
      if (record.in === "prompt_response" && record.id === promptId) {
        log({ responded: promptId });
        respond(hostId, record.result || { stopReason: "end_turn" });
        // The recorded trace starts its later provider-initiated cycle only
        // after the preceding prompt has ended. At 1/100 scale, wait for the
        // test to confirm that Host boundary instead of racing Matrix commit
        // latency on a busy machine.
        if (afterPromptResponseGate) {
          const resumeAtBoundary = () => {
            if (existsSync(join(stateDir, afterPromptResponseGate))) next();
            else setTimeout(resumeAtBoundary, 10);
          };
          resumeAtBoundary();
          return;
        }
      } else {
        const payload = frame(record);
        if (payload) write(payload);
      }
      next();
    }, delay);
  };
  next();
}

const update = (sessionUpdate, extra = {}, sessionId = providerSessionId) =>
  write({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...extra } } });
const cost = (kind) => update("usage_update", { used: 1, size: 2, cost: { amount: 0.001, currency: "USD" }, _meta: { "_claude/origin": { kind } } });
const tasks = (list) => write({ method: "_claude/sdkMessage", params: { sessionId: providerSessionId,
  message: { type: "system", subtype: "background_tasks_changed", tasks: list } } });

function subagentHold(hostId) {
  heldPromptId = hostId;
  update("tool_call", { toolCallId: "toolu_p348_agent", status: "pending", title: "Task", kind: "think",
    rawInput: { subagent_type: "general-purpose", description: "Hold loop", prompt: "Run a long loop, then reply DONE." },
    _meta: { claudeCode: { toolName: "Agent" } } });
  update("subagent_update", { sessionId: "a-p348-hold", title: "general-purpose", capabilities: { cancel: {} }, state: { state: "running" } });
  tasks([{ task_id: "a-p348-hold", task_type: "local_agent", description: "Hold loop" }]);
  update("agent_message_chunk", { messageId: "msg_p348_hold", content: { type: "text", text: "HOLD-STARTED" } });
  log({ emitted_text: "HOLD-STARTED" });
  cost("human");
  setTimeout(() => update("tool_call", { toolCallId: "toolu_p348_child", status: "pending", title: "Bash", kind: "execute",
    rawInput: { command: "for i in 1 2 3; do sleep 1; done" }, _meta: { claudeCode: { toolName: "Bash" } } }, "a-p348-hold"), 20);
}

// P360 scenarios (bridge 0.93 frames, probe 20261021): a prompt starts a background task (its Bash tool call row,
// then task_started with run_id) and completes; the task's notification names the starting tool call, and its
// report cycle's result origin names the task's run.
const p360Sdk = (message) => write({ method: "_claude/sdkMessage", params: { sessionId: providerSessionId, message } });
const p360Text = (id, text) => {
  update("agent_message_chunk", { messageId: `msg_p360_${id}`, content: { type: "text", text } });
  log({ emitted_text: text });
};
function p360StartJob(job) {
  update("tool_call", { toolCallId: `toolu_p360_${job}`, status: "pending", title: "Bash", kind: "execute",
    rawInput: { command: `sleep 1; echo ${job}`, run_in_background: true }, _meta: { claudeCode: { toolName: "Bash" } } });
  p360Sdk({ type: "system", subtype: "task_started", task_id: `b-p360-${job}`, run_id: `run-p360-${job}`,
    tool_use_id: `toolu_p360_${job}`, task_type: "local_bash", description: `P360 ${job}` });
  // Listed as the Session's own background task, then unlisted so the turn is not held (own-turn report).
  tasks([{ task_id: `b-p360-${job}`, task_type: "local_bash", description: `P360 ${job}` }]);
  tasks([]);
}
function p360Report(job, text) {
  p360Sdk({ type: "system", subtype: "task_notification", task_id: `b-p360-${job}`, run_id: `run-p360-${job}`,
    tool_use_id: `toolu_p360_${job}`, status: "completed", summary: `P360 ${job} done` });
  p360Text(`${job}_report`, text);
}
const p360Origin = (job) => update("usage_update", { used: 1, size: 2, cost: { amount: 0.001, currency: "USD" },
  _meta: { "_claude/origin": { kind: "task-notification", producer: "session-task", runId: `run-p360-${job}` } } });
function p360Prompt(hostId, job, text, after) {
  p360StartJob(job);
  p360Text(`${job}_started`, text);
  cost("human");
  setTimeout(() => respond(hostId, { stopReason: "end_turn" }), 5);
  if (after) setTimeout(after, 600);
}
// "[p360 task-source]": the job's report is Claude's own turn.
const taskSource = (hostId) => p360Prompt(hostId, "job", "P360-STARTED", () => { p360Report("job", "P360-REPORT"); p360Origin("job"); });
// "[p360 inherit]": job A's report turn starts job B; B's later report takes A's prompt as its source.
const taskInherit = (hostId) => p360Prompt(hostId, "a", "P360-A-STARTED", () => {
  p360Report("a", "P360-A-REPORT, starting B");
  p360StartJob("b");
  p360Origin("a");
  setTimeout(() => { p360Report("b", "P360-B-REPORT"); p360Origin("b"); }, 400);
});
// "[p360 handoff]" (P348 decision (a) path): a listed background subagent holds the prompt; the next prompt
// ("[p360 handoff-question]") settles it, is answered and is held in turn; the subagent's notification and report
// then fold into that newer prompt's turn.
let p360HandoffHeld = null;
function taskHandoff(hostId) {
  p360HandoffHeld = hostId;
  update("tool_call", { toolCallId: "toolu_p360_sub", status: "pending", title: "Task", kind: "think",
    rawInput: { subagent_type: "general-purpose", description: "P360 sub", prompt: "Loop, then reply SUB-DONE." },
    _meta: { claudeCode: { toolName: "Agent" } } });
  p360Sdk({ type: "system", subtype: "task_started", task_id: "a-p360-sub", run_id: "run-p360-sub",
    tool_use_id: "toolu_p360_sub", task_type: "local_agent", description: "P360 sub" });
  update("subagent_update", { sessionId: "a-p360-sub", title: "general-purpose", capabilities: { cancel: {} }, state: { state: "running" } });
  tasks([{ task_id: "a-p360-sub", task_type: "local_agent", description: "P360 sub" }]);
  p360Text("handoff_started", "P360-HANDOFF-STARTED");
  cost("human");
  // As in real Claude: the subagent's own (child session) traffic follows.
  setTimeout(() => update("tool_call", { toolCallId: "toolu_p360_child", status: "pending", title: "Bash", kind: "execute",
    rawInput: { command: "for i in 1 2 3; do sleep 1; done" }, _meta: { claudeCode: { toolName: "Bash" } } }, "a-p360-sub"), 20);
}
function taskHandoffQuestion(hostId) {
  if (p360HandoffHeld !== null) {
    log({ responded: "p360-held" });
    respond(p360HandoffHeld, { stopReason: "end_turn" });
    p360HandoffHeld = null;
  }
  p360Text("handoff_answer", "P360-HANDOFF-ANSWER");
  cost("human");
  setTimeout(() => respond(hostId, { stopReason: "end_turn" }), 5);
  setTimeout(() => {
    // Probe order: the notification, then the emptied task list, then the report cycle.
    p360Sdk({ type: "system", subtype: "task_notification", task_id: "a-p360-sub", run_id: "run-p360-sub",
      tool_use_id: "toolu_p360_sub", status: "completed", summary: "P360 sub done" });
    tasks([]);
    p360Text("handoff_report", "P360-HANDOFF-REPORT");
    p360Origin("sub");
  }, 600);
}
// "[p360 pending]": the job is still running when the Host restarts (after-load.json reports it).
const taskPending = (hostId) => p360Prompt(hostId, "pending", "P360-PENDING-STARTED", null);

function replayPrompt(hostId, text) {
  if (heldPromptId !== null) {
    // Like the bridge: the next prompt's echo settles a turn held for its subagents.
    log({ responded: "held" });
    respond(heldPromptId, { stopReason: "end_turn" });
    heldPromptId = null;
    setTimeout(() => {
      tasks([]);
      update("agent_message_chunk", { messageId: "msg_p348_hold_report", content: { type: "text", text: "HOLD-REPORT" } });
      log({ emitted_text: "HOLD-REPORT" });
      cost("task-notification");
    }, 400);
  }
  if (text.includes("[p348 subagent-hold]")) return subagentHold(hostId);
  if (text.includes("[p360 task-source]")) return taskSource(hostId);
  if (text.includes("[p360 inherit]")) return taskInherit(hostId);
  if (text.includes("[p360 handoff]")) return taskHandoff(hostId);
  if (text.includes("[p360 handoff-question]")) return taskHandoffQuestion(hostId);
  if (text.includes("[p360 pending]")) return taskPending(hostId);
  const match = /\[p348 ([A-Za-z0-9_]+)\]/.exec(text);
  if (!match) {
    write({ method: "session/update", params: { sessionId: providerSessionId,
      update: { sessionUpdate: "agent_message_chunk", messageId: `msg_p348_${Date.now()}`, content: { type: "text", text: "P348-OK" } } } });
    write({ method: "session/update", params: { sessionId: providerSessionId,
      update: { sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.001, currency: "USD" }, _meta: { "_claude/origin": { kind: "human" } } } } });
    log({ emitted_text: "P348-OK" });
    setTimeout(() => respond(hostId, { stopReason: "end_turn" }), 5);
    return;
  }
  const { records } = fixture(match[1]);
  const start = records.findIndex((record) => record.out === "session/prompt");
  const promptId = records[start].id;
  const end = records.findIndex((record, index) => index > start && record.out === "session/prompt");
  play(records.slice(start + 1, end < 0 ? records.length : end), {
    promptId,
    hostId,
    afterPromptResponseGate: match[1] === "SC2_093" ? "allow-sc2-own-turns" : null,
  });
}

function handle(message) {
  log({ received: message.method, id: message.id ?? null,
    text: message.method === "session/prompt" ? (message.params?.prompt || []).map((block) => block?.text || "").join("") : undefined });
  if (message.method === "initialize") {
    return respond(message.id, { protocolVersion: 1, agentInfo: { name: "p348-fake-claude-acp", version: "0.93.0" },
      agentCapabilities: { loadSession: true, _meta: { authStatus: {} } } });
  }
  if (message.method === "session/new") {
    return respond(message.id, { sessionId: providerSessionId, commands: [],
      configOptions: [{ id: "model", label: "Model", currentValue: "sonnet", options: [{ id: "sonnet", label: "Sonnet" }] }] });
  }
  if (message.method === "session/load") {
    providerSessionId = message.params?.sessionId || providerSessionId;
    const replayLabel = process.env.P348_REPLAY_LABEL;
    if (replayLabel) {
      const { records } = fixture(replayLabel);
      const firstPrompt = records.find((record) => record.out === "session/prompt");
      for (const record of records.filter((r) => r.t < (firstPrompt ? firstPrompt.t : Infinity))) {
        const payload = frame(record);
        if (payload) write(payload);
      }
    }
    respond(message.id, { configOptions: [{ id: "model", label: "Model", currentValue: "sonnet", options: [{ id: "sonnet", label: "Sonnet" }] }] });
    const afterLoad = join(stateDir, "after-load.json");
    if (existsSync(afterLoad)) setTimeout(() => play(JSON.parse(readFileSync(afterLoad, "utf8")).records), 300);
    return;
  }
  if (message.method === "session/prompt") {
    return replayPrompt(message.id, (message.params?.prompt || []).map((block) => block?.text || "").join(""));
  }
  if (Object.prototype.hasOwnProperty.call(message, "id")) respond(message.id, {});
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.method) handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));
