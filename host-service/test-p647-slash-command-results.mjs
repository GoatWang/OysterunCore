// P647 (Owner 2026-11-23: a provider's own slash command must not behave differently per provider), Part 1:
// item 1, a slash command the provider completes without any output gets one status row naming the command and the
// provider; item 2, Claude ending a slash command's turn successfully with only a tool card (`/compact`) completes it
// instead of failing under the no-output guard.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { SessionManager, providerDeclaredCommandNames } from "./session-manager.mjs";
import { isDuplicateClaudeLocalCommandOutput } from "./adapters/claude-code-adapter.mjs";
import { OpencodeAcpSession, opencodeMajorVersion } from "./adapters/opencode-acp-adapter.mjs";
import { EventEmitter } from "node:events";
import { runSchedulerAcpProviderCommand } from "./scheduler-acp-provider-runner.mjs";

function harness({ provider, message, visible = false, tool = false, claimedClaude = false }) {
  const m = Object.create(SessionManager.prototype);
  const emitted = [];
  const states = [];
  const diagnostics = [];
  m.emit = (name, agentId, event) => emitted.push({ name, event });
  m.decorateEvent = (_session, event) => event;
  m.getActiveOutboxMessage = () => message;
  m.noteOutboxProgress = () => {};
  m.markProviderTerminalNoOutputFailure = () => null;
  m.setActiveOutboxMessageState = (_session, state) => {
    states.push(state);
    message.state = state;
  };
  m.findClaimedClaudeOutboxMessageForCompletionEvent = () => (claimedClaude ? message : null);
  m.emitClaimedClaudeNoOutputDiagnostic = (_session, _message, details) => diagnostics.push(details.reason);
  const session = {
    id: "s",
    agentId: "a",
    provider,
    _activeOutboxProviderVisibleEventSeen: visible,
    _activeOutboxToolProgressSeen: tool,
  };
  return { m, session, emitted, states, diagnostics };
}
const DELIVERY = { provider_delivery_claim_id: "claim", source_user_event_id: "$user" };
const slash = (name) => ({ id: "m", state: "running", isSlashCommand: true, slashCommandName: name, routeCMatrixDelivery: DELIVERY });
const notices = (emitted) =>
  emitted.filter((entry) => entry.event.subtype === "slash_command.no_output").map((entry) => entry.event.semantic_body);

test("P647 item 1: a slash command completed without output shows one status row, then completes", () => {
  for (const [provider, name, label] of [["codex", "compact", "Codex"], ["xai", "context", "Grok"], ["opencode", "review", "OpenCode"],
    ["agy", "goal", "Antigravity"]]) {
    const { m, session, emitted, states } = harness({ provider, message: slash(name) });
    m.handleOutboxRuntimeEvent(session, { type: "turn.completed", status: "completed" });
    assert.deepEqual(notices(emitted), [`/${name} finished. ${label} returned no output for this command.`], provider);
    assert.equal(emitted[0].event.type, "session.lifecycle");
    assert.equal(emitted[0].event.target_turn_id, "m");
    // Written to the Chat with the turn's delivery, like the provider's own rows.
    assert.deepEqual(emitted[0].event.routec_matrix_delivery, { ...DELIVERY, outbox_message_id: "m", provider_id: provider });
    assert.deepEqual(states, ["completed"], provider);
  }
});

test("P647 item 1: output, an ordinary message or a failure gets no status row", () => {
  for (const [label, options, event] of [
    ["assistant text", { visible: true }, { type: "turn.completed", status: "completed" }],
    ["tool card", { tool: true }, { type: "turn.completed", status: "completed" }],
    ["failure", {}, { type: "turn.completed", status: "error", error: { message: "boom" } }],
  ]) {
    const { m, session, emitted } = harness({ provider: "codex", message: slash("compact"), ...options });
    m.handleOutboxRuntimeEvent(session, event);
    assert.deepEqual(notices(emitted), [], label);
  }
  const ordinary = harness({ provider: "codex", message: { id: "m", state: "running", isSlashCommand: false } });
  ordinary.m.handleOutboxRuntimeEvent(ordinary.session, { type: "turn.completed", status: "completed" });
  assert.deepEqual(notices(ordinary.emitted), [], "ordinary message");
});

test("P647 item 2: Claude /compact (tool card + successful end) completes, not the no-output guard", () => {
  const message = { ...slash("compact"), claimedClaudeToolProgressSeen: true };
  const { m, session, emitted, states, diagnostics } = harness({ provider: "claude", message, tool: true, claimedClaude: true });
  m.handleOutboxRuntimeEvent(session, { type: "turn.completed", status: "completed" });
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(states, ["completed"]);
  assert.equal(message.claimedClaudeFinalEventSeen, true);
  assert.deepEqual(notices(emitted), [], "the tool card is the output");
});

test("P647 item 2: the guard still applies to an ordinary Claude message and to a failed slash command", () => {
  const ordinary = { id: "m", state: "running", isSlashCommand: false, claimedClaudeToolProgressSeen: true };
  const a = harness({ provider: "claude", message: ordinary, tool: true, claimedClaude: true });
  a.m.handleOutboxRuntimeEvent(a.session, { type: "turn.completed", status: "completed" });
  assert.deepEqual(a.diagnostics, ["claude_claimed_provider_turn_tool_result_no_assistant_completion"]);
  const failed = { ...slash("compact"), claimedClaudeToolProgressSeen: true };
  const b = harness({ provider: "claude", message: failed, tool: true, claimedClaude: true });
  b.m.handleOutboxRuntimeEvent(b.session, { type: "turn.completed", status: "error", error: { message: "boom" } });
  assert.equal(failed.claimedClaudeFinalEventSeen, undefined);
  assert.deepEqual(b.states, ["failed"]);
});

test("P647 item 3: Claude /context local output shown twice -> once; model output and ordinary turns untouched", () => {
  const turn = (slashCommand) => ({ slashCommand, localCommandOutputs: new Set() });
  const output = (text, id) => ({ type: "message.assistant", text, delta: true, provider_message_id: id });
  // The two SDK message shapes of one /context (UUID fallback ids), differing only in trailing whitespace.
  const context = turn(true);
  assert.equal(isDuplicateClaudeLocalCommandOutput(context, output("## Context Usage\n\n| a | b |\n", "8c0b2c1e-0000-4000-8000-000000000001")), false);
  assert.equal(isDuplicateClaudeLocalCommandOutput(context, output("## Context Usage\n\n| a | b |\n\n\n\n", "8c0b2c1e-0000-4000-8000-000000000002")), true);
  assert.equal(isDuplicateClaudeLocalCommandOutput(context, output("Different output", "8c0b2c1e-0000-4000-8000-000000000003")), false);
  // Model output (msg_ ids) is never dropped, even when identical.
  const review = turn(true);
  assert.equal(isDuplicateClaudeLocalCommandOutput(review, output("Same", "msg_01ABC")), false);
  assert.equal(isDuplicateClaudeLocalCommandOutput(review, output("Same", "msg_01DEF")), false);
  // An ordinary message's turn is never touched.
  const ordinary = turn(false);
  assert.equal(isDuplicateClaudeLocalCommandOutput(ordinary, output("Same", "uuid-1")), false);
  assert.equal(isDuplicateClaudeLocalCommandOutput(ordinary, output("Same", "uuid-2")), false);
  const adapter = readFileSync(new URL("./adapters/claude-code-adapter.mjs", import.meta.url), "utf8");
  assert.equal((adapter.match(/if \(isDuplicateClaudeLocalCommandOutput\(promptState, event\)\) continue;/g) || []).length, 2,
    "held and direct assistant output both use it");
  assert.ok(adapter.includes("localCommandOutputs: new Set(),"), "each prompt tracks its local output");
});

// P647 item 5 (Owner Q1 A): OpenCode 2.x answers a slash command at once and never streams its result over ACP.
async function opencodeTurn({ version, text, updates = [] }) {
  const s = new OpencodeAcpSession({ command: "/fake/opencode", cwd: "/tmp", exportFn: async () => ({}), logWarn: () => {} });
  s.providerSessionId = "ses_main";
  s.agentVersion = version;
  s.ready = true;
  s.recordTurnUsage = async () => {};
  s.armInactivityTimer = () => {};
  s.clearInactivityTimer = () => {};
  let answer;
  s.rpc = { request: () => new Promise((resolve) => { answer = resolve; }) };
  const events = [];
  s.on("event", (event) => events.push(event));
  s.queue.push({ text, messageId: "m" });
  s.drainPromptQueue();
  for (const update of updates) s.handleNotification({ method: "session/update", params: { sessionId: "ses_main", update } });
  answer({ stopReason: "end_turn" });
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  return events.find((event) => event.type === "turn.completed");
}

test("P647 item 5: an OpenCode 2.x slash command with no update is marked; output, 1.x and ordinary messages are not", async () => {
  assert.equal((await opencodeTurn({ version: "2.3.2", text: "/review" })).opencode_command_result_not_streamed, true);
  const withOutput = await opencodeTurn({ version: "2.3.2", text: "/review",
    updates: [{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "reviewing" } }] });
  assert.equal(withOutput.opencode_command_result_not_streamed, undefined);
  const commandsOnly = await opencodeTurn({ version: "2.3.2", text: "/review",
    updates: [{ sessionUpdate: "available_commands_update", availableCommands: [] }] });
  assert.equal(commandsOnly.opencode_command_result_not_streamed, true, "a command list is not the command's output");
  assert.equal((await opencodeTurn({ version: "1.19.6", text: "/review" })).opencode_command_result_not_streamed, undefined);
  assert.equal((await opencodeTurn({ version: "2.3.2", text: "hello" })).opencode_command_result_not_streamed, undefined);
  assert.deepEqual([opencodeMajorVersion("2.3.2"), opencodeMajorVersion("v1.19.6"), opencodeMajorVersion(null)], [2, 1, 0]);
});

test("P647 item 5: the Host row explains the OpenCode 2.x known issue for a marked turn", () => {
  const { m, session, emitted } = harness({ provider: "opencode", message: slash("review") });
  m.handleOutboxRuntimeEvent(session, { type: "turn.completed", status: "completed", opencode_command_result_not_streamed: true });
  assert.deepEqual(notices(emitted), [
    "/review is running in OpenCode in the background, but OpenCode 2.x does not send a command's result back to " +
      "Oysterun (a known OpenCode issue). Its result may appear under your next message.",
  ]);
});

// P647 Q2 C: Codex's terminal-only commands are not sent to Codex; the Chat says Codex in Oysterun does not support them.
test("P647 Q2 C: Codex /status is answered by the Host, not sent; the Session stays usable", () => {
  const m = Object.create(SessionManager.prototype);
  const emitted = [];
  m.emit = (name, agentId, event) => emitted.push(event);
  m.decorateEvent = (_session, event) => event;
  m.emitOutboxMessageEvent = () => {};
  m.emitDeliveryStateNotice = () => {};
  const session = { id: "s", agentId: "a", provider: "codex", _outbox: [], _nextOutboxSequence: 1 };
  const message = m.handleCodexTerminalOnlySlashCommand(session, "@owner", "Owner", "/status", "status", {
    messageId: "m1",
    routeCMatrixDelivery: { host_session_id: "s", matrix_room_id: "!room:test", source_user_event_id: "$user" },
  });
  assert.equal(message.state, "completed");
  assert.equal(message.providerDeliverySuppressed, true);
  assert.equal(message.providerText, null);
  assert.deepEqual(session._outbox, [message]);
  const outcome = emitted.find((event) => event.subtype === "codex_terminal_only_slash_command");
  assert.equal(outcome.semantic_body,
    "Codex in Oysterun does not support /status: it works only in Codex's own terminal app. It was not sent to Codex.");
  assert.equal(outcome.routec_matrix_delivery.provider_delivery_attempted, false);
  const source = readFileSync(new URL("./session-manager.mjs", import.meta.url), "utf8");
  // Only Codex, only listed names; /compact keeps its thread/compact/start mapping.
  assert.match(source, /\(session\.provider \|\| session\.adapterId\) === "codex" &&\s*CODEX_TERMINAL_ONLY_SLASH_COMMANDS\.has\(/);
  const list = source.slice(source.indexOf("const CODEX_TERMINAL_ONLY_SLASH_COMMANDS"), source.indexOf("]));", source.indexOf("const CODEX_TERMINAL_ONLY_SLASH_COMMANDS")));
  for (const name of ["init", "review", "status", "diff", "model"]) assert.match(list, new RegExp(`"${name}"`), name);
  assert.doesNotMatch(list, /"compact"/);
});

test("P647 Q3 B: the provider's declared command names, without the slash, for the composer's Enter", () => {
  assert.deepEqual(
    providerDeclaredCommandNames({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "loop" }, { name: "/schedule" }, { name: "loop" }, { name: " " }, {}],
    }),
    ["loop", "schedule"]
  );
  assert.deepEqual(providerDeclaredCommandNames({ availableCommands: [] }), []);
  assert.deepEqual(providerDeclaredCommandNames(undefined), []);
});

// P647 (proposal, Scheduler): a Scheduler run does not go through the Chat outbox, so its run log says the same.
async function schedulerRun({ provider = "claude", prompt, events }) {
  const adapter = {
    startSession() {
      const session = new EventEmitter();
      session.alive = true;
      queueMicrotask(() => session.emit("event", { type: "session.ready" }));
      return session;
    },
    sendMessage(session) {
      queueMicrotask(() => { for (const event of events) session.emit("event", event); });
    },
    interruptSession: () => ({ accepted: true }),
    stopSession(session) {
      queueMicrotask(() => { session.alive = false; session.emit("exit", 0, "SIGTERM"); });
    },
    killSession(session) { session.alive = false; session.emit("exit", null, "SIGKILL"); },
  };
  const runtime = provider === "opencode"
    ? { provider, model: "openai/gpt-6-luna-fast", workspacePolicy: { allowedPaths: [] } }
    : { provider, model: "sonnet", permissionMode: "bypassPermissions", workspacePolicy: { allowedPaths: [] } };
  return runSchedulerAcpProviderCommand({
    runtime, cwd: process.cwd(), prompt, messageId: "p647-scheduler", adapterFactory: () => adapter,
    timeoutMs: 1_000, gracefulExitMs: 50, forcedExitMs: 50,
  });
}

test("P647 Scheduler: a slash command with no output says so in the run log; output and ordinary prompts unchanged", async () => {
  const done = { type: "turn.completed", status: "completed" };
  const empty = await schedulerRun({ prompt: "/compact", events: [done] });
  assert.equal(empty.ok, true);
  assert.equal(empty.stdout, "/compact finished. Claude returned no output for this command.\n");
  assert.match(empty.log_summary, /completed; \/compact finished\. Claude returned no output for this command\./);
  const oc = await schedulerRun({ provider: "opencode", prompt: "/review",
    events: [{ ...done, opencode_command_result_not_streamed: true }] });
  assert.equal(oc.stdout, "/review is running in OpenCode in the background, but OpenCode 2.x does not send a " +
    "command's result back to Oysterun (a known OpenCode issue).\n", "no 'next message' in a Scheduler run");
  const withOutput = await schedulerRun({ prompt: "/context",
    events: [{ type: "message.assistant", text: "## Context Usage" }, done] });
  assert.equal(withOutput.stdout, "## Context Usage\n");
  const ordinary = await schedulerRun({ prompt: "check the build", events: [done] });
  assert.equal(ordinary.stdout, "");
  const failed = await schedulerRun({ prompt: "/compact", events: [{ type: "turn.completed", status: "error" }] });
  assert.equal(failed.ok, false);
  assert.equal(failed.stdout, "");
});
