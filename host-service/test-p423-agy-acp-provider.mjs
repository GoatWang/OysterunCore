#!/usr/bin/env node
import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// P423 stage 2a (proposal 20261027_5, "第二階段需求" items 1–7): agy as the
// fourth provider, driven by a fake `agy acp`. This file selects its own
// temporary Host folder before loading any Host module.
const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const fileConfigRoot = mkdtempSync(join(tmpdir(), "oysterun-p423-config-"));
process.env.OYSTERUN_CONFIG_DIR = join(fileConfigRoot, "host");
test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  rmSync(fileConfigRoot, { recursive: true, force: true });
});

const {
  AgyAcpAdapter,
  buildAgyAcpCommandArgs,
  isAgyAuthenticationRequiredError,
  normalizeAgySessionUpdate,
} = await import("./adapters/agy-acp-adapter.mjs");
const { normalizeAgyAcpModelState } = await import("./agy-acp-model-discovery.mjs");
const { listDescendantPids, terminateProcesses } = await import("./provider-process-tree.mjs");
const { normalizeUsage } = await import("./usage-normalization.mjs");
const { listProviders, getProviderCommandConfigKey } = await import("./provider-registry.mjs");
const { resolveProviderCommand, PROVIDER_COMMAND_IDS } = await import("./provider-command-detection.mjs");
const {
  normalizeProviderReasoningEffort,
  normalizeSessionDefaults,
  getDefaultProviderPermissionPolicy,
} = await import("./config.mjs");
const { normalizeProviderModelParams } = await import("./provider-model-params.mjs");
const { oysterunProductSkillRoot } = await import("./provider-skill-roots.mjs");
const { SessionManager, buildProviderAuthRequiredPresentation } = await import("./session-manager.mjs");

const hostDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(hostDir, "fixtures", "p423-fake-agy-acp.mjs");

function waitFor(session, predicate, timeoutMs = 4_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      session.off("event", listener);
      rejectPromise(new Error("fake agy event timeout"));
    }, timeoutMs);
    const listener = (event) => {
      if (!predicate(event)) return;
      clearTimeout(timer);
      session.off("event", listener);
      resolvePromise(event);
    };
    session.on("event", listener);
  });
}

function waitForExit(session, timeoutMs = 4_000) {
  if (!session.alive) return Promise.resolve();
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error("fake agy exit timeout")), timeoutMs);
    session.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

async function waitUntilGone(pid, timeoutMs = 5_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!isAlive(pid)) return true;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  return !isAlive(pid);
}

function readLog(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function fakeAdapter(scenario, captures = [], extra = {}) {
  return new AgyAcpAdapter({
    command: "/fake/agy",
    spawnFn(command, args, options) {
      captures.push({ command, args: [...args], env: options.env, cwd: options.cwd });
      return spawn(process.execPath, [fixturePath, scenario], options);
    },
    readinessTimeoutMs: 4_000,
    promptTimeoutMs: 4_000,
    ...extra,
  });
}

function startFake(scenario, options = {}) {
  const root = mkdtempSync(join(tmpdir(), `oysterun-p423-${scenario}-`));
  const logPath = join(root, "fake-agy.log");
  const pidFile = join(root, "child.pid");
  const captures = [];
  const adapter = fakeAdapter(scenario, captures);
  const session = adapter.startSession({
    sessionId: options.sessionId || `host-${scenario}`,
    agentId: "fake-agent",
    cwd: root,
    model: options.model === undefined ? "gemini-3.8-flash" : options.model,
    reasoningEffort: options.reasoningEffort === undefined ? "high" : options.reasoningEffort,
    resumeSessionId: options.resumeSessionId,
    startFreshIfProviderConversationMissing: options.startFresh === true,
    runtimeEnv: { FAKE_AGY_LOG: logPath, FAKE_AGY_CHILD_PID_FILE: pidFile, OYSTERUN_RUNTIME_PROBE: "granted" },
  });
  return { adapter, session, root, logPath, pidFile, captures };
}

async function cleanup(value) {
  value.session.stop();
  await waitForExit(value.session);
  rmSync(value.root, { recursive: true, force: true });
}

test("agy is the fourth product provider with its command key, detection and fixed full permission", () => {
  const providers = listProviders({ config: {} });
  const agy = providers.find((entry) => entry.id === "agy");
  assert.ok(agy, "agy is listed");
  assert.equal(agy.label, "Antigravity");
  assert.equal(agy.auth.startLoginSupported, false);
  assert.equal(agy.capabilities.permissionResponses, false);
  assert.deepEqual(agy.permissionModeOptions, []);
  assert.deepEqual(agy.approvalPolicyOptions, []);
  assert.equal(getDefaultProviderPermissionPolicy("agy"), null);
  assert.equal(getProviderCommandConfigKey("agy", { config: {} }), "agy_command");
  assert.ok(PROVIDER_COMMAND_IDS.includes("agy"));
  assert.equal(oysterunProductSkillRoot("agy"), ".agents/skills/Oysterun");

  const home = mkdtempSync(join(tmpdir(), "oysterun-p423-home-"));
  try {
    const missing = resolveProviderCommand("agy", { config: {}, env: { PATH: "" }, homeDir: home, fallbackDirectories: [{ directory: join(home, ".local", "bin"), source: "home_local_bin" }] });
    assert.equal(missing.status, "not_found");
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, ".local", "bin", "agy"), "#!/bin/sh\necho 1.5.3\n");
    chmodSync(join(home, ".local", "bin", "agy"), 0o755);
    const found = resolveProviderCommand("agy", { config: {}, env: { PATH: "" }, homeDir: home, fallbackDirectories: [{ directory: join(home, ".local", "bin"), source: "home_local_bin" }] });
    assert.equal(found.status, "resolved");
    assert.equal(found.command, join(home, ".local", "bin", "agy"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("agy session defaults and effort accept only low, medium and high", () => {
  for (const level of ["low", "medium", "high"]) {
    assert.equal(normalizeProviderReasoningEffort("agy", level), level);
  }
  for (const level of ["xhigh", "max", "auto", "minimal"]) {
    assert.equal(normalizeProviderReasoningEffort("agy", level), null);
  }
  const defaults = normalizeSessionDefaults({
    default_provider: "agy",
    agy: { model: "gemini-4-argon", reasoning_effort: "max", approval_policy: "never" },
  });
  assert.equal(defaults.default_provider, "agy");
  assert.equal(defaults.agy.model, "gemini-4-argon");
  assert.equal(defaults.agy.reasoning_effort, null);
  assert.equal(Object.prototype.hasOwnProperty.call(defaults.agy, "approval_policy"), false);
  const params = normalizeProviderModelParams({
    provider_models: { agy: { models: [{ id: "gemini-4-argon", reasoningEffortOptions: ["low", "max", "high"] }] } },
  });
  assert.deepEqual(params.provider_models.agy.models[0].reasoningEffortOptions, ["low", "high"]);
});

test("model catalog uses agy base models with the thinking levels agy lists for each", () => {
  const raw = {
    sessionId: "s",
    models: {
      availableModels: [
        { modelId: "gemini-4-argon-medium" }, { modelId: "gemini-4-argon-high" }, { modelId: "gemini-4-argon-low" },
        { modelId: "claude-opus-5-5-high" }, { modelId: "gpt-oss-120b-medium" },
      ],
    },
    configOptions: [
      { id: "model", currentValue: "gemini-4-argon", options: [
        { value: "gemini-4-argon", name: "Gemini 4 Argon" },
        { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ] },
      { id: "thought_level", currentValue: "medium", options: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
    ],
  };
  const { models, current_model_id } = normalizeAgyAcpModelState(raw);
  assert.equal(current_model_id, "gemini-4-argon");
  assert.deepEqual(models.map((entry) => entry.id), ["gemini-4-argon", "claude-opus-5-5", "gpt-oss-120b-medium"]);
  assert.deepEqual(models[0].reasoningEffortOptions, ["low", "medium", "high"]);
  assert.equal(models[0].defaultReasoningEffort, "medium");
  assert.equal(models[0].isDefault, true);
  assert.deepEqual(models[1].reasoningEffortOptions, ["high"]);
  assert.equal(models[1].defaultReasoningEffort, "high");
  assert.deepEqual(models[2].reasoningEffortOptions, []);
  assert.equal(models[2].label, "GPT-OSS 120B (Medium)");
  assert.throws(() => normalizeAgyAcpModelState({ sessionId: "s", configOptions: [] }), /model option/);
});

test("command runs agy acp with full permission and no self-update, keeping the capability env", async () => {
  assert.deepEqual(buildAgyAcpCommandArgs(), ["acp", "--dangerously-skip-permissions"]);
  const value = startFake("normal");
  await value.session.waitUntilReady();
  assert.equal(value.captures.length, 1);
  assert.deepEqual(value.captures[0].args, ["acp", "--dangerously-skip-permissions"]);
  assert.equal(value.captures[0].env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
  assert.equal(value.captures[0].env.OYSTERUN_RUNTIME_PROBE, "granted");
  assert.equal(value.captures[0].cwd, value.root);
  await cleanup(value);
});

test("new Session selects agy's combined model id, sets the thinking level and never authenticates", async () => {
  const value = startFake("normal");
  const ready = await value.session.waitUntilReady();
  assert.equal(ready.provider, "agy");
  assert.equal(ready.provider_session_id, "fake-agy-session-1");
  assert.equal(ready.provider_resume_id, "fake-agy-session-1");
  assert.equal(ready.model, "gemini-3.8-flash");
  assert.equal(ready.reasoning_effort, "high");
  assert.equal(ready.runtime.agy_version, "1.5.3");
  assert.equal(ready.runtime.session_method, "session/new");
  const log = readLog(value.logPath);
  const setModel = log.find((entry) => entry.method === "session/set_model");
  assert.equal(setModel.params.modelId, "gemini-3.8-flash-high");
  const level = log.find((entry) => entry.method === "session/set_config_option");
  assert.deepEqual([level.params.configId, level.params.value], ["thought_level", "high"]);
  assert.equal(log.some((entry) => entry.method === "authenticate" || entry.method === "logout"), false);
  await cleanup(value);
});

test("a model without thinking levels is selected by its own id", async () => {
  const value = startFake("normal", { model: "gpt-oss-120b-medium", reasoningEffort: null });
  await value.session.waitUntilReady();
  const log = readLog(value.logPath);
  assert.equal(log.find((entry) => entry.method === "session/set_model").params.modelId, "gpt-oss-120b-medium");
  assert.equal(log.some((entry) => entry.method === "session/set_config_option"), false);
  await cleanup(value);
});

test("an unknown model or an unoffered thinking level fails readiness by name", async () => {
  const unknown = startFake("normal", { model: "gemini-9" });
  await assert.rejects(unknown.session.waitUntilReady(), (error) => error.code === "agy_model_unavailable");
  await waitForExit(unknown.session);
  rmSync(unknown.root, { recursive: true, force: true });
  const max = startFake("normal", { reasoningEffort: "max" });
  await assert.rejects(max.session.waitUntilReady(), (error) => error.code === "agy_reasoning_effort_unavailable");
  await waitForExit(max.session);
  rmSync(max.root, { recursive: true, force: true });
});

test("streaming text, tool cards with exit code and diff, title notice and per-turn usage", async () => {
  const value = startFake("normal");
  await value.session.waitUntilReady();
  const events = [];
  value.session.on("event", (event) => events.push(event));
  const done = waitFor(value.session, (event) => event.type === "turn.completed");
  value.adapter.sendMessage(value.session, { text: "hi", messageId: "m1" });
  const completed = await done;
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.usage, { inputTokens: 100, outputTokens: 7, cachedReadTokens: 40, cachedWriteTokens: 0, thoughtTokens: 3, totalTokens: 150 });
  const deltas = events.filter((event) => event.type === "message.assistant" && event.delta === true).map((event) => event.text);
  assert.deepEqual(deltas, ["Hello ", "from agy"]);
  const final = events.filter((event) => event.type === "message.assistant" && event.delta !== true);
  assert.deepEqual(final.map((event) => event.text), ["Hello from agy"]);
  const call = events.find((event) => event.type === "tool.call" && event.call_id === "call_1");
  assert.equal(call.tool_name, "run_command");
  assert.equal(call.kind, "execute");
  assert.equal(call.title, "echo hi");
  assert.deepEqual(call.input, { CommandLine: "echo hi", WaitMsBeforeAsync: 5000 });
  const result = events.find((event) => event.type === "tool.result" && event.call_id === "call_1");
  assert.equal(result.exit_code, 0);
  assert.equal(result.output, "hi\n");
  assert.equal(result.is_error, false);
  assert.deepEqual(result.content, { output: "hi\n", exit_code: 0, status: "completed" });
  assert.equal(result.text, "hi\n");
  const edit = events.find((event) => event.type === "tool.result" && event.call_id === "call_2");
  assert.equal(edit.kind, "edit");
  assert.deepEqual(edit.content, { output: "", diff: { path: "/tmp/x.txt", newText: "X\n" }, status: "completed" });
  assert.equal(edit.text, "Changed /tmp/x.txt");
  assert.ok(events.some((event) => event.type === "session.notice" && event.subtype === "session_info_update" && event.data.title === "Fake agy title"));
  assert.equal(events.some((event) => /thinking/.test(String(event.text || ""))), false, "thought chunks are not shown");
  const usage = events.filter((event) => event.type === "usage.record" && event.finalized === true);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].key, "fake-agy-session-1:m1");
  // Item 5: chat usage carries the Session's model as a reported model, the id the Scheduler records.
  assert.equal(usage[0].model, "gemini-3.8-flash");
  assert.equal(usage[0].model_is_real, true);
  await cleanup(value);
});

test("agy 1.5.3 usage: output already includes thought tokens; total matches, not partial", () => {
  // Recorded on the ROUND_20261109 VM (agy 1.5.3, Gemini 3.8 Flash).
  const normalized = normalizeUsage("agy", { inputTokens: 4743, cachedReadTokens: 51455, cachedWriteTokens: 0,
    outputTokens: 239, thoughtTokens: 173, totalTokens: 56437 });
  assert.equal(normalized.input_uncached, 4743);
  assert.equal(normalized.cache_read, 51455);
  assert.equal(normalized.output, 239, "thought is not added on top");
  assert.equal(normalized.reasoning, 173);
  assert.equal(normalized.complete, true);
});

test("agy 1.4.3 usage: thought tokens beside output are counted as output; total matches", () => {
  const normalized = normalizeUsage("agy", { totalTokens: 28889, inputTokens: 27921, outputTokens: 117, thoughtTokens: 851, cachedReadTokens: 0, cachedWriteTokens: 0 });
  assert.equal(normalized.input_uncached, 27921);
  assert.equal(normalized.output, 968);
  assert.equal(normalized.reasoning, 851);
  assert.equal(normalized.complete, true);
});

test("agy usage whose total matches neither shape stays partial", () => {
  const normalized = normalizeUsage("agy", { inputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0,
    outputTokens: 5, thoughtTokens: 2, totalTokens: 100 });
  assert.equal(normalized.output, 5);
  assert.equal(normalized.complete, false);
});

test("chat and Scheduler agy usage of one model show as one model entry, not partial", async (t) => {
  const { UsageStore } = await import("./usage-store.mjs");
  const { readUsageStatistics } = await import("./usage-statistics.mjs");
  const { agyPrintUsage } = await import("./scheduler-direct-provider-runner.mjs");
  const root = mkdtempSync(join(tmpdir(), "p423-usage-"));
  const store = new UsageStore({ dbPath: join(root, "oysterun.sqlite"), timezone: "UTC", clock: () => new Date() });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  store.record({ provider: "agy", key: "chat-1", model: "gemini-3.8-flash", model_is_real: true, finalized: true,
    usage: { inputTokens: 4743, cachedReadTokens: 51455, cachedWriteTokens: 0, outputTokens: 239, thoughtTokens: 173, totalTokens: 56437 } },
  { session_id: "s1", session_title: "Walk agy", model: "gemini-3.8-flash", agent_folder: "/a", source: "chat" });
  store.record({ provider: "agy", key: "scheduler:run-1", model: "gemini-3.8-flash", model_is_real: true, finalized: true,
    usage: agyPrintUsage({ input_tokens: 22872, output_tokens: 572, thinking_tokens: 483, cache_read_tokens: 0, total_tokens: 23444 }) },
  { schedule_id: "sched-1", schedule_name: "Walk schedule", run_id: "run-1", model: "gemini-3.8-flash", agent_folder: "/a", source: "scheduler" });
  const agy = readUsageStatistics(store).providers.find((provider) => provider.provider === "agy");
  assert.deepEqual(agy.models.map((model) => [model.model, model.model_is_real, model.total]),
    [["gemini-3.8-flash", true, 56437 + 23444]]);
  assert.equal(agy.incomplete, 0, "neither turn is partial usage");
  assert.equal(agy.turns, 2);
});

test("a second message during a turn waits for the turn to end (no steer)", async () => {
  const value = startFake("slow");
  try {
    await value.session.waitUntilReady();
    const completions = [];
    value.session.on("event", (event) => {
      if (event.type === "turn.completed") completions.push(event);
    });
    value.adapter.sendMessage(value.session, { text: "one", messageId: "m1" });
    value.adapter.sendMessage(value.session, { text: "two", messageId: "m2" });
    const end = Date.now() + 4_000;
    while (completions.length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.equal(completions.length, 2);
    // The fixture writes one generic line per method and one prompt line with its text and time.
    const prompts = readLog(value.logPath).filter((entry) => entry.method === "session/prompt" && entry.text !== undefined);
    assert.deepEqual(prompts.map((entry) => entry.text), ["one", "two"]);
    assert.ok(prompts[1].at - prompts[0].at >= 250, "the second prompt is sent only after the first turn ended");
  } finally {
    await cleanup(value);
  }
});

test("not signed in at session/new: readiness fails as a provider login error, no process left", async () => {
  const value = startFake("unauth");
  const runtimeError = waitFor(value.session, (event) => event.type === "runtime.error");
  await assert.rejects(value.session.waitUntilReady(), (error) =>
    error.code === "agy_authentication_required" && error.error_scope === "provider_authentication");
  const event = await runtimeError;
  assert.equal(event.authentication_failed, true);
  assert.equal(event.error.error_scope, "provider_authentication");
  await waitForExit(value.session);
  assert.equal(value.session.alive, false);
  assert.equal(readLog(value.logPath).some((entry) => entry.method === "authenticate"), false);
  rmSync(value.root, { recursive: true, force: true });
});

for (const scenario of ["prompt_unauth", "logged_out"]) {
  test(`${scenario} during a prompt reports provider login, not a generic error`, async () => {
    const value = startFake(scenario);
    await value.session.waitUntilReady();
    const runtimeError = waitFor(value.session, (event) => event.type === "runtime.error");
    const completed = waitFor(value.session, (event) => event.type === "turn.completed");
    value.adapter.sendMessage(value.session, { text: "hi", messageId: "m1" });
    const event = await runtimeError;
    assert.equal(event.authentication_failed, true);
    assert.equal(event.error.code, "agy_authentication_required");
    const turn = await completed;
    assert.equal(turn.status, "error");
    assert.equal(turn.error.authentication_failed, true);
    await cleanup(value);
  });
}

test("login error classification", () => {
  assert.equal(isAgyAuthenticationRequiredError({ code: -32000, message: "Authentication required" }), true);
  assert.equal(isAgyAuthenticationRequiredError({ code: -32000, message: "Logged out. Sign in again" }), true);
  assert.equal(isAgyAuthenticationRequiredError({ code: -32000, message: "x", data: { reason: "logged_out" } }), true);
  assert.equal(isAgyAuthenticationRequiredError({ code: -32603, message: "Authentication required" }), false);
  assert.equal(isAgyAuthenticationRequiredError({ code: -32000, message: "Onboarding failed" }), false);
});

test("Stop cancels the turn and ends the command agy moved to its own process group", async () => {
  const value = startFake("background");
  await value.session.waitUntilReady();
  const started = waitFor(value.session, (event) => event.type === "tool.call" && event.call_id === "call_bg");
  const completed = waitFor(value.session, (event) => event.type === "turn.completed");
  value.adapter.sendMessage(value.session, { text: "run sleep", messageId: "m1" });
  await started;
  const childPid = Number(readFileSync(value.pidFile, "utf8"));
  assert.ok(isAlive(childPid));
  assert.deepEqual(listDescendantPids(value.session.proc.pid), [childPid]);
  const result = value.adapter.interruptSession(value.session);
  assert.equal(result.status, "accepted");
  assert.equal(result.provider_interrupt_method, "session/cancel");
  assert.equal(result.tool_processes_terminated, 1);
  const turn = await completed;
  assert.equal(turn.status, "interrupted");
  assert.equal(await waitUntilGone(childPid), true, "the setsid child is ended");
  assert.equal(value.session.alive, true, "agy itself keeps running");
  // The same Session can continue after Stop.
  assert.ok(readLog(value.logPath).some((entry) => entry.method === "session/cancel"));
  await cleanup(value);
});

test("ending the Session ends agy and every descendant it left", async () => {
  const value = startFake("background");
  await value.session.waitUntilReady();
  const started = waitFor(value.session, (event) => event.type === "tool.call" && event.call_id === "call_bg");
  value.adapter.sendMessage(value.session, { text: "run sleep", messageId: "m1" });
  await started;
  const childPid = Number(readFileSync(value.pidFile, "utf8"));
  value.adapter.stopSession(value.session);
  await waitForExit(value.session);
  assert.equal(await waitUntilGone(childPid), true);
  rmSync(value.root, { recursive: true, force: true });
});

test("process-tree helper only follows parent links from the given root", () => {
  const table = "  10 1\n  11 10\n  12 11\n  13 1\n  14 13\n";
  assert.deepEqual(listDescendantPids(10, { processTableFn: () => table }), [11, 12]);
  assert.deepEqual(listDescendantPids(1, { processTableFn: () => table }), []);
  const signals = [];
  const timers = [];
  const killed = terminateProcesses([11, 12, 99], {
    killFn(pid, signal) {
      if (pid === 99) throw Object.assign(new Error("gone"), { code: "ESRCH" });
      signals.push([pid, signal]);
    },
    setTimeoutFn(fn) {
      timers.push(fn);
      return null;
    },
  });
  assert.deepEqual(killed, [11, 12]);
  timers[0]();
  assert.deepEqual(signals, [[11, "SIGTERM"], [12, "SIGTERM"], [11, "SIGKILL"], [12, "SIGKILL"]]);
});

test("resume uses session/resume for the same conversation; load only when Oysterun has no conversation", async () => {
  const resumed = startFake("normal", { resumeSessionId: "fake-agy-known-session" });
  const ready = await resumed.session.waitUntilReady();
  assert.equal(ready.provider_session_id, "fake-agy-known-session");
  assert.equal(ready.runtime.session_method, "session/resume");
  const methods = readLog(resumed.logPath).map((entry) => entry.method);
  assert.equal(methods.includes("session/load"), false);
  assert.equal(methods.includes("session/new"), false);
  await cleanup(resumed);

  const missing = startFake("normal", { resumeSessionId: "never-prompted" });
  await assert.rejects(missing.session.waitUntilReady(), /Failed to read session/);
  await waitForExit(missing.session);
  rmSync(missing.root, { recursive: true, force: true });

  const fresh = startFake("normal", { resumeSessionId: "never-prompted", startFresh: true });
  const freshReady = await fresh.session.waitUntilReady();
  assert.equal(freshReady.provider_session_id, "never-prompted");
  assert.equal(freshReady.runtime.session_method, "session/load");
  assert.equal(freshReady.provider_conversation_started_fresh.reason, "no_provider_conversation");
  await cleanup(fresh);
});

test("one live Oysterun Session owns one agy conversation", async () => {
  const first = startFake("normal", { resumeSessionId: "fake-agy-known-session", sessionId: "host-a" });
  await first.session.waitUntilReady();
  assert.throws(
    () => first.adapter.startSession({ sessionId: "host-b", cwd: first.root, resumeSessionId: "fake-agy-known-session" }),
    (error) => error.code === "agy_resume_owner_conflict"
  );
  await cleanup(first);
});

test("session update normalizer validates the ACP shape and drops thought chunks", () => {
  assert.deepEqual(normalizeAgySessionUpdate({ sessionId: "s", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "t" } } }), []);
  assert.throws(() => normalizeAgySessionUpdate({ sessionId: "s", update: { sessionUpdate: "tool_call", title: "x" } }));
});

test("SessionManager registers agy and shows the provider login prompt naming agy", async () => {
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const root = mkdtempSync(join(tmpdir(), "oysterun-p423-manager-"));
  process.env.OYSTERUN_CONFIG_DIR = root;
  writeFileSync(join(root, "config.json"), `${JSON.stringify({ port: 19423 })}\n`);
  try {
    const agyAdapter = fakeAdapter("normal");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      agyAdapter,
      getCurrentConfig: () => ({ agy_command: process.execPath, provider_command_intent: { agy: "manual" } }),
      providerTrust: { getStatus: () => ({ trusted: true }), ensure: () => ({ trusted: true }) },
    });
    assert.equal(manager.getAdapter("agy"), agyAdapter);
    const managed = manager.start({
      agentId: "fake-agent",
      cwd: root,
      provider: "agy",
      sessionId: "managed-agy-session",
      sessionName: "Managed agy fake",
      model: "gemini-4-argon",
      reasoningEffort: "medium",
      reasoningEffortSource: "override",
    });
    await managed.waitUntilReady();
    assert.equal(managed.provider, "agy");
    assert.equal(managed.transport, "acp");
    assert.equal(managed.providerResumeId, "fake-agy-session-1");
    const classification = manager.classifyProviderAuthFailure(
      { provider: "agy" },
      null,
      { type: "runtime.error", error_scope: "provider_authentication" }
    );
    assert.match(classification.message, /^Provider login is required before this session can continue\./);
    assert.match(classification.message, /Open Terminal/);
    assert.match(classification.message, /- agy/);
    assert.doesNotMatch(classification.message, /grok login|codex \/login/);
    assert.equal(classification.failureClassification, "provider_session_authentication_failed");
    assert.deepEqual(buildProviderAuthRequiredPresentation("agy").message, classification.message);
    const byCode = manager.classifyProviderAuthFailure(
      { provider: "agy" },
      null,
      { type: "runtime.error", error: { code: "agy_authentication_required" } }
    );
    assert.ok(byCode);
    await manager.stopAll();
    assert.equal(managed.alive, false);
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});
