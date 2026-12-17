#!/usr/bin/env node
import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// P361 E4: Host modules fix their storage folder when first loaded, so this
// file selects its own temporary config folder before loading any of them and
// never falls back to the default ~/.oysterun.
const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const fileConfigRoot = mkdtempSync(join(tmpdir(), "oysterun-p204-config-"));
// A new Host folder that does not exist yet, as on a first start.
process.env.OYSTERUN_CONFIG_DIR = join(fileConfigRoot, "host");
test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  rmSync(fileConfigRoot, { recursive: true, force: true });
});

// P262: the shared Matrix store already exists, so a subtest's own config folder
// must name its Host port; the port is never served here.
function writeHostPortConfig(configDir) {
  writeFileSync(join(configDir, "config.json"), `${JSON.stringify({ port: 19204 })}\n`);
}

const { spawnDiscoveryProcess } = await import("./model-discovery-process.mjs");
const {
  ACP_SDK_ZOD_SCHEMA_PATH,
  GrokAcpAdapter,
  buildGrokAcpCommandArgs,
  normalizeGrokSessionUpdate,
} = await import("./adapters/grok-acp-adapter.mjs");
const { discoverGrokProviderModels } = await import(
  "./grok-acp-model-discovery.mjs"
);
const {
  getRouteCHost2IntakeProof,
  recordRouteCSendResponse,
  registerRouteCOutboxCorrelation,
} = await import("./matrix-event-correlator.mjs");
const { SessionManager } = await import("./session-manager.mjs");

const hostDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(
  hostDir,
  "fixtures",
  "p204-grok-acp-1.0.25-fixture.mjs"
);
const supportedVersion = Object.freeze({
  status: "supported",
  supported: true,
  update_required: false,
  version: "1.0.25",
  minimum_version: "1.0.25",
  notice: null,
});

function waitForEvent(session, predicate, timeoutMs = 3_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      session.off("event", listener);
      rejectPromise(new Error("fixture event timeout"));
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

function waitForExit(session, timeoutMs = 3_000) {
  if (!session.alive) return Promise.resolve();
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(
      () => rejectPromise(new Error("fixture process cleanup timeout")),
      timeoutMs
    );
    session.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
}

function waitForRuntimeEvent(manager, predicate, timeoutMs = 3_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      manager.off("runtimeEvent", listener);
      rejectPromise(new Error("manager runtime event timeout"));
    }, timeoutMs);
    const listener = (_agentId, event) => {
      if (!predicate(event)) return;
      clearTimeout(timer);
      manager.off("runtimeEvent", listener);
      resolvePromise(event);
    };
    manager.on("runtimeEvent", listener);
  });
}

function commitSyntheticMatrixUserEvent({
  sessionId,
  matrixRoomId,
  matrixUserId,
  txnId,
  serverEventId,
  text,
}) {
  registerRouteCOutboxCorrelation({
    hostSessionId: sessionId,
    matrixUserId,
    matrixRoomId,
    txnId,
    eventType: "m.room.message",
    clientContent: { msgtype: "m.text", body: text },
  });
  recordRouteCSendResponse({
    matrixRoomId,
    txnId,
    responseBody: { event_id: serverEventId },
    forwardedContent: { msgtype: "m.text", body: text },
  });
}

function fixtureAdapter(scenario, captures = []) {
  return new GrokAcpAdapter({
    command: "/fixture/official-grok",
    leaderSocket: join(tmpdir(), `p204-grok-${process.pid}-${scenario}.sock`),
    versionProbe: () => supportedVersion,
    spawnFn(command, args, options) {
      captures.push({ command, args: [...args], cwd: options.cwd });
      return spawn(process.execPath, [fixturePath, scenario], options);
    },
    readinessTimeoutMs: 3_000,
    promptTimeoutMs: 3_000,
  });
}

async function startFixture(scenario, options = {}, captures = []) {
  const adapter = fixtureAdapter(scenario, captures);
  const root =
    options.cwd || mkdtempSync(join(tmpdir(), "oysterun-p204-grok-"));
  const session = adapter.startSession({
    sessionId: options.sessionId || `host-${scenario}`,
    agentId: "fixture-agent",
    cwd: root,
    approvalPolicy: options.approvalPolicy || "always-approve",
    resumeSessionId: options.resumeSessionId,
    model: "grok-fixture",
    reasoningEffort: "high",
    workspacePolicy: options.workspacePolicy,
    assetReadablePaths: options.assetReadablePaths,
  });
  return { adapter, session, root, captures };
}

async function cleanupFixture(value) {
  value.session.stop();
  await waitForExit(value.session);
  if (value.root.startsWith(tmpdir())) {
    rmSync(value.root, { recursive: true, force: true });
  }
}

test("official command construction preserves Grok ACP and permission boundaries", () => {
  assert.deepEqual(
    buildGrokAcpCommandArgs({
      model: "grok-fixture",
      reasoningEffort: "high",
      approvalPolicy: "always-approve",
      leaderSocket: "/task/grok.sock",
    }),
    [
      "--no-auto-update",
      "agent",
      "--model",
      "grok-fixture",
      "--reasoning-effort",
      "high",
      "--always-approve",
      "--leader-socket",
      "/task/grok.sock",
      "stdio",
    ]
  );
  assert.deepEqual(
    buildGrokAcpCommandArgs({
      approvalPolicy: "default",
      leaderSocket: "/task/grok.sock",
    }),
    [
      "--no-auto-update",
      "--permission-mode",
      "default",
      "agent",
      "--leader-socket",
      "/task/grok.sock",
      "stdio",
    ]
  );
});

test("Grok new Session selects the requested model after creation and omits additionalDirectories", async () => {
  const value = await startFixture("normal", {
    workspacePolicy: { allowedPaths: ["/tmp/p432-workspace-extra"] },
    assetReadablePaths: ["/tmp/p432-asset-extra"],
  });
  const ready = await value.session.waitUntilReady();
  assert.equal(
    ready.runtime.readiness_stage_timings["session/set_config_option"]?.success,
    true
  );
  await cleanupFixture(value);
});

for (const scenario of ["unknown_model", "model_mismatch", "model_missing_ack"]) {
  test(`Grok ${scenario} fails readiness with the selected-model message`, async () => {
    const value = await startFixture(scenario);
    await assert.rejects(
      value.session.waitUntilReady(),
      (error) =>
        error.code === "grok_model_unavailable" &&
        error.message === "Grok does not currently provide model grok-fixture"
    );
    await waitForExit(value.session);
    rmSync(value.root, { recursive: true, force: true });
  });
}

test("model discovery consumes the qualified additive metadata location", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-discovery-"));
  const captures = [];
  try {
    const result = await discoverGrokProviderModels({
      config: {
        grok_command: process.execPath,
        provider_command_intent: { xai: "manual" },
      },
      configDir: root,
      cwd: root,
      versionProbe: () => supportedVersion,
      spawnFn(command, args, options) {
        captures.push({ command, args: [...args] });
        return spawnDiscoveryProcess(process.execPath, [fixturePath, "normal"], options);
      },
    });
    assert.equal(result.model_state_location, "_meta.modelState");
    assert.deepEqual(result.models.map((entry) => entry.id), ["grok-fixture"]);
    assert.equal(result.grok_version, "1.0.25");
    assert.equal(result.process_cleanup.status, "unknown");
    assert.equal(result.leader_socket_scope, "none_discovery_non_leader");
    assert.deepEqual(captures[0].args, [
      "--no-auto-update",
      "agent",
      "--no-leader",
      "stdio",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("streaming assembles one exact assistant message and correlates tool lifecycle", async () => {
  const captures = [];
  const value = await startFixture("normal", {}, captures);
  const events = [];
  value.session.on("event", (event) => events.push(event));
  await value.session.waitUntilReady();
  value.session.send("synthetic fixture prompt");
  const completed = await waitForEvent(
    value.session,
    (event) => event.type === "turn.completed"
  );
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.usage, {
    inputTokens: 2,
    outputTokens: 3,
    totalTokens: 5,
    cachedReadTokens: null,
    cachedWriteTokens: null,
    thoughtTokens: null,
  });
  // P824: "first " flushes before the tool_call boundary; "second" flushes after.
  assert.deepEqual(
    events
      .filter(
        (event) =>
          event.type === "message.assistant" && event.delta !== true
      )
      .map((event) => event.text),
    ["first ", "second"]
  );
  assert.equal(
    events
      .filter(
        (event) =>
          event.type === "message.assistant" && event.delta === true
      )
      .map((event) => event.text)
      .join(""),
    "first second"
  );
  const toolCall = events.filter((event) => event.type === "tool.call");
  const toolResult = events.filter((event) => event.type === "tool.result");
  assert.equal(
    toolCall.length,
    1,
    "exact duplicate fixture event must be ignored"
  );
  assert.equal(toolResult.length, 1);
  assert.equal(toolCall[0].tool_call_id, toolResult[0].tool_call_id);
  assert.equal(captures[0].command, "/fixture/official-grok");
  assert.ok(captures[0].args.includes("--always-approve"));
  await cleanupFixture(value);
});

test("structured usage remains absent when ACP does not emit standard usage", async () => {
  const value = await startFixture("no_usage");
  await value.session.waitUntilReady();
  value.session.send("synthetic fixture prompt");
  const completed = await waitForEvent(
    value.session,
    (event) => event.type === "turn.completed"
  );
  assert.equal(Object.hasOwn(completed, "usage"), false);
  await cleanupFixture(value);
});

for (const behavior of ["allow", "deny"]) {
  test(`restricted permission ${behavior} uses exact provider option ID`, async () => {
    const value = await startFixture("permission", {
      approvalPolicy: "default",
    });
    await value.session.waitUntilReady();
    value.session.send("synthetic fixture prompt");
    const request = await waitForEvent(
      value.session,
      (event) => event.type === "control.request"
    );
    assert.deepEqual(
      request.payload.options.map((entry) => entry.id),
      ["allow-edits-session", "allow-once", "reject-once"]
    );
    assert.equal(
      value.session.respondToControl({
        request_id: request.request_id,
        behavior,
      }),
      true
    );
    const completed = await waitForEvent(
      value.session,
      (event) => event.type === "turn.completed"
    );
    assert.equal(
      completed.status,
      behavior === "deny" ? "interrupted" : "completed"
    );
    await cleanupFixture(value);
  });
}

test("prompt-time auth failure is structured and names no raw provider data", async () => {
  const value = await startFixture("prompt_auth_error");
  await value.session.waitUntilReady();
  const runtimeError = waitForEvent(
    value.session,
    (event) => event.type === "runtime.error"
  );
  const turnCompleted = waitForEvent(
    value.session,
    (event) => event.type === "turn.completed"
  );
  value.session.send("synthetic fixture prompt");
  const event = await runtimeError;
  assert.equal(event.error_scope, "provider_authentication");
  assert.equal(event.authentication_failed, true);
  assert.equal(event.error.data.status, 401);
  assert.equal(JSON.stringify(event).includes("not-forwarded"), false);
  assert.equal((await turnCompleted).status, "error");
  await cleanupFixture(value);
});

test("startup cached-token failure is visible and leaves no provider process", async () => {
  const value = await startFixture("auth_error");
  const runtimeError = waitForEvent(
    value.session,
    (event) => event.type === "runtime.error"
  );
  await assert.rejects(value.session.waitUntilReady(), /login required/);
  assert.equal((await runtimeError).error_scope, "provider_authentication");
  await waitForExit(value.session);
  rmSync(value.root, { recursive: true, force: true });
});

test("provider rate limit is bounded and structured", async () => {
  const value = await startFixture("rate_limit");
  await value.session.waitUntilReady();
  const runtimeError = waitForEvent(
    value.session,
    (entry) => entry.type === "runtime.error"
  );
  const turnCompleted = waitForEvent(
    value.session,
    (entry) => entry.type === "turn.completed"
  );
  value.session.send("synthetic fixture prompt");
  const event = await runtimeError;
  assert.equal(event.error_scope, "provider_rate_limit");
  assert.equal(event.rate_limited, true);
  assert.deepEqual(event.error.data, { status: 429, retry_after_ms: 250 });
  await turnCompleted;
  await cleanupFixture(value);
});

test("provider error maps to a bounded runtime error", async () => {
  const value = await startFixture("provider_error");
  await value.session.waitUntilReady();
  const runtimeError = waitForEvent(
    value.session,
    (entry) => entry.type === "runtime.error"
  );
  const turnCompleted = waitForEvent(
    value.session,
    (entry) => entry.type === "turn.completed"
  );
  value.session.send("synthetic fixture prompt");
  const event = await runtimeError;
  assert.equal(event.error_scope, "provider_runtime");
  assert.equal(event.error.code, -32000);
  assert.deepEqual(event.error.data, { type: "provider_error" });
  assert.equal((await turnCompleted).status, "error");
  await cleanupFixture(value);
});

test("partial-stream interrupt sends session/cancel and completes interrupted", async () => {
  const value = await startFixture("partial");
  const completions = [];
  const runtimeErrors = [];
  const exits = [];
  value.session.on("event", (event) => {
    if (event.type === "turn.completed") completions.push(event);
    if (event.type === "runtime.error") runtimeErrors.push(event);
    if (event.type === "session.exit") exits.push(event);
  });
  await value.session.waitUntilReady();
  value.session.send("synthetic fixture prompt");
  await waitForEvent(
    value.session,
    (event) => event.type === "message.user.echo"
  );
  const interrupt = value.session.interrupt();
  assert.equal(interrupt.accepted, true);
  assert.equal(interrupt.provider_interrupt_method, "session/cancel");
  const completed = await waitForEvent(
    value.session,
    (event) => event.type === "turn.completed"
  );
  assert.equal(completed.status, "interrupted");
  await cleanupFixture(value);
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert.deepEqual(
    completions.map((event) => event.status),
    ["interrupted"]
  );
  assert.equal(runtimeErrors.length, 0);
  assert.equal(exits.length, 1);
});

test("repeated partial-stream Stop finalizes once and cleans the exact provider process", async () => {
  const value = await startFixture("partial");
  const completions = [];
  const runtimeErrors = [];
  const exits = [];
  value.session.on("event", (event) => {
    if (event.type === "turn.completed") completions.push(event);
    if (event.type === "runtime.error") runtimeErrors.push(event);
    if (event.type === "session.exit") exits.push(event);
  });
  await value.session.waitUntilReady();
  value.session.send("synthetic fixture prompt");
  await waitForEvent(
    value.session,
    (event) => event.type === "message.user.echo"
  );
  const exited = waitForExit(value.session);
  value.session.stop();
  value.session.stop();
  value.session.stop();
  await exited;
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert.equal(value.session.alive, false);
  assert.deepEqual(
    completions.map((event) => event.status),
    ["interrupted"]
  );
  assert.equal(runtimeErrors.length, 0);
  assert.equal(exits.length, 1);
  rmSync(value.root, { recursive: true, force: true });
});

test("completed turn owns terminal state before immediate Stop and finally cleanup", async () => {
  const value = await startFixture("normal");
  const completions = [];
  const runtimeErrors = [];
  const exits = [];
  let stoppedFromCompletion = false;
  value.session.on("event", (event) => {
    if (event.type === "runtime.error") runtimeErrors.push(event);
    if (event.type === "session.exit") exits.push(event);
    if (event.type !== "turn.completed") return;
    completions.push(event);
    if (stoppedFromCompletion) return;
    stoppedFromCompletion = true;
    value.session.stop();
    value.session.stop();
  });
  await value.session.waitUntilReady();
  const exited = waitForExit(value.session);
  value.session.send("synthetic fixture prompt");
  await exited;
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert.deepEqual(
    completions.map((event) => event.status),
    ["completed"]
  );
  assert.equal(runtimeErrors.length, 0);
  assert.equal(exits.length, 1);
  assert.equal(value.session.activePromptState, null);
  assert.equal(value.session.alive, false);
  rmSync(value.root, { recursive: true, force: true });
});

for (const [scenario, code] of [
  ["bad_tool_correlation", "grok_acp_tool_call_id_unknown"],
  ["missing_permission_option", "grok_acp_permission_option_missing"],
  ["wrong_session", "grok_acp_session_identity_mismatch"],
]) {
  test(`${scenario} fails only the named structural invariant`, async () => {
    const value = await startFixture(scenario, {
      approvalPolicy: scenario.includes("permission")
        ? "default"
        : "always-approve",
    });
    await value.session.waitUntilReady();
    value.session.send("synthetic fixture prompt");
    const event = await waitForEvent(
      value.session,
      (entry) => entry.type === "runtime.error" && entry.error?.code === code
    );
    assert.equal(event.error.code, code);
    await cleanupFixture(value);
  });
}

// P647 item 4: a subagent Grok announced for this prompt, and Grok's response to its own request, are not errors;
// an unannounced session (wrong_session above) still is.
test("P647 a Grok subagent session and an internal response id are not runtime errors", async () => {
  const value = await startFixture("subagent_and_internal_response", { approvalPolicy: "always-approve" });
  await value.session.waitUntilReady();
  const events = [];
  value.session.on("event", (event) => events.push(event));
  value.session.send("synthetic fixture prompt");
  await waitForEvent(value.session, (entry) => entry.type === "turn.completed");
  assert.deepEqual(events.filter((event) => event.type === "runtime.error").map((event) => event.error?.code), []);
  const text = events.filter((event) => event.type === "message.assistant").map((event) => event.text).join("");
  assert.match(text, /main reply/);
  assert.doesNotMatch(text, /child text/, "the subagent's own output is not shown in the main Chat");
  await cleanupFixture(value);
});

test("missing provider session identity fails pinned ACP schema validation", async () => {
  const value = await startFixture("malformed_identity");
  await assert.rejects(
    value.session.waitUntilReady(),
    (error) => error.code === "grok_acp_schema_invalid"
  );
  await waitForExit(value.session);
  rmSync(value.root, { recursive: true, force: true });
});

test("native Resume loads the same conversation and enforces one live owner", async () => {
  const first = await startFixture("normal", {
    sessionId: "host-resume-a",
    resumeSessionId: "fixture-grok-session",
  });
  const ready = await first.session.waitUntilReady();
  assert.equal(ready.provider_resume_id, "fixture-grok-session");
  assert.equal(
    ready.runtime.readiness_stage_timings["session/set_config_option"]?.success,
    true
  );
  assert.throws(
    () =>
      first.adapter.startSession({
        sessionId: "host-resume-b",
        cwd: first.root,
        resumeSessionId: "fixture-grok-session",
      }),
    (error) => error.code === "grok_resume_owner_conflict"
  );
  await cleanupFixture(first);
});

test("unsupported Grok versions fail before provider process creation", () => {
  let spawned = false;
  const adapter = new GrokAcpAdapter({
    command: "/fixture/official-grok",
    versionProbe: () => ({
      status: "update_required",
      supported: false,
      update_required: true,
      version: "1.0.24",
      minimum_version: "1.0.25",
      notice: "Grok 1.0.24 is unsupported. Update to 1.0.25 or newer.",
    }),
    spawnFn() {
      spawned = true;
    },
  });
  assert.throws(
    () => adapter.startSession({ sessionId: "old", cwd: tmpdir() }),
    (error) =>
      error.code === "grok_update_required" && /1\.0\.25/.test(error.message)
  );
  assert.equal(spawned, false);
});

test("Host shutdown cleans only its custom leader socket and forbids the user default", async () => {
  const value = await startFixture("normal");
  await value.session.waitUntilReady();
  const ownedSocket = value.session.options.leaderSocket;
  writeFileSync(ownedSocket, "fixture socket placeholder");
  assert.equal(await value.adapter.shutdown(), true);
  assert.equal(existsSync(ownedSocket), false);
  rmSync(value.root, { recursive: true, force: true });

  const adapter = fixtureAdapter("normal");
  let spawned = false;
  adapter.options.spawnFn = () => {
    spawned = true;
  };
  assert.throws(
    () =>
      adapter.startSession({
        sessionId: "default-socket",
        cwd: tmpdir(),
        leaderSocket: join(homedir(), ".grok", "leader.sock"),
      }),
    (error) => error.code === "grok_default_leader_socket_forbidden"
  );
  assert.equal(spawned, false);
});

test("SessionManager registers xAI and produces Grok-specific auth recovery truth", async () => {
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-manager-"));
  process.env.OYSTERUN_CONFIG_DIR = root;
  writeHostPortConfig(root);
  try {
    const xaiAdapter = fixtureAdapter("normal");
    xaiAdapter.options.command = process.execPath;
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      xaiAdapter,
      getCurrentConfig: () => ({
        grok_command: process.execPath,
        provider_command_intent: { xai: "manual" },
      }),
      providerTrust: {
        getStatus: () => ({ trusted: true }),
        ensure: () => ({ trusted: true }),
      },
    });
    assert.equal(manager.getAdapter("xai"), xaiAdapter);
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const managedSession = manager.start({
      agentId: "fixture-agent",
      cwd: root,
      provider: "xai",
      sessionId: "managed-grok-session",
      sessionName: "Managed Grok fixture",
      model: "grok-fixture",
      reasoningEffort: "high",
      reasoningEffortSource: "override",
      approvalPolicy: "always-approve",
    });
    await managedSession.waitUntilReady();
    assert.equal(managedSession.provider, "xai");
    assert.equal(managedSession.transport, "acp");
    assert.equal(managedSession.providerResumeId, "fixture-grok-session");
    assert.ok(runtimeEvents.some((event) => event.type === "session.ready"));
    const classification = manager.classifyProviderAuthFailure(
      { provider: "xai" },
      null,
      { type: "runtime.error", error_scope: "provider_authentication" }
    );
    assert.match(classification.message, /Open Terminal/);
    assert.match(classification.message, /grok login/);
    assert.doesNotMatch(classification.message, /codex \/login/);
    await manager.stopAll();
    assert.equal(managedSession.alive, false);
  } finally {
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("committed xAI Matrix event dispatches exactly once and completes visibly", async () => {
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-xai-dispatch-"));
  process.env.OYSTERUN_CONFIG_DIR = root;
  writeHostPortConfig(root);
  const xaiAdapter = fixtureAdapter("normal");
  xaiAdapter.options.command = process.execPath;
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    xaiAdapter,
    getCurrentConfig: () => ({
      grok_command: process.execPath,
      provider_command_intent: { xai: "manual" },
    }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true }),
    },
  });
  const runtimeEvents = [];
  manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
  const sessionId = "p204-xai-routec-session";
  const matrixRoomId = "!p204-xai-routec:oysterun.local";
  const matrixUserId = "@p204-xai-routec:oysterun.local";
  const txnId = "p204-xai-routec-txn";
  const serverEventId = "$p204-xai-routec-event";
  const text = "synthetic xAI Route C fixture prompt";
  try {
    const session = manager.start({
      agentId: "p204-xai-routec-agent",
      cwd: root,
      provider: "xai",
      sessionId,
      model: "grok-fixture",
      reasoningEffort: "high",
      approvalPolicy: "always-approve",
    });
    await session.waitUntilReady();
    commitSyntheticMatrixUserEvent({
      sessionId,
      matrixRoomId,
      matrixUserId,
      txnId,
      serverEventId,
      text,
    });
    const terminalEvent = waitForRuntimeEvent(
      manager,
      (event) => event.type === "turn.completed"
    );
    const first = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId,
      txnId,
      text,
    });
    const duplicate = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId,
      txnId,
      text,
    });
    assert.equal(first.status, "real_xai_provider_delivery_queued");
    assert.equal(first.delivered, true);
    assert.equal(first.provider_delivery_claimed, true);
    assert.equal(duplicate.provider_delivery_duplicate_prevented, true);
    assert.equal(duplicate.message_id, first.message_id);
    await terminalEvent;
    assert.equal(
      runtimeEvents.filter((event) => event.type === "turn.completed").length,
      1
    );
    assert.equal(
      runtimeEvents.filter(
        (event) =>
          event.type === "session.notice" && event.subtype === "turn.started"
      ).length,
      1
    );
    // P824: fixture emits "first " → tool_call/update → "second", producing 2 confirmed bubbles.
    assert.equal(
      runtimeEvents.filter(
        (event) => event.type === "message.assistant" && event.delta !== true
      ).length,
      2
    );
    assert.equal(
      runtimeEvents.filter((event) => event.type === "runtime.error").length,
      0
    );
    const outbox = manager.getOutboxSnapshot(sessionId);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].state, "completed");
    assert.equal(outbox[0].routec_matrix_delivery.provider_id, "xai");
    assert.equal(outbox[0].routec_matrix_delivery.real_xai_host_delivery, true);
    assert.equal(
      outbox[0].routec_matrix_delivery.real_provider_host_delivery,
      true
    );
    const proof = getRouteCHost2IntakeProof({
      hostSessionId: sessionId,
      matrixRoomId,
      serverEventId,
    });
    assert.equal(proof.provider_id, "xai");
    assert.equal(proof.provider_delivery_claimed, true);
    assert.equal(proof.agent_turn_started, true);
    assert.equal(proof.agent_turn_started_duplicate_count, 0);
  } finally {
    await manager.stopAll();
    assert.equal(manager.list().length, 0);
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("xAI Matrix dispatch failure is bounded, visible, and duplicate-safe", async () => {
  const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
  const root = mkdtempSync(join(tmpdir(), "oysterun-p204-xai-dispatch-error-"));
  process.env.OYSTERUN_CONFIG_DIR = root;
  writeHostPortConfig(root);
  const xaiAdapter = fixtureAdapter("normal");
  xaiAdapter.options.command = process.execPath;
  let dispatchCount = 0;
  xaiAdapter.sendMessage = () => {
    dispatchCount += 1;
    throw new Error("bounded synthetic xAI dispatch failure");
  };
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    xaiAdapter,
    getCurrentConfig: () => ({
      grok_command: process.execPath,
      provider_command_intent: { xai: "manual" },
    }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true }),
    },
  });
  const runtimeEvents = [];
  manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
  const sessionId = "p204-xai-routec-error-session";
  const matrixRoomId = "!p204-xai-routec-error:oysterun.local";
  const matrixUserId = "@p204-xai-routec-error:oysterun.local";
  const txnId = "p204-xai-routec-error-txn";
  const serverEventId = "$p204-xai-routec-error-event";
  const text = "synthetic xAI Route C error fixture prompt";
  try {
    const session = manager.start({
      agentId: "p204-xai-routec-error-agent",
      cwd: root,
      provider: "xai",
      sessionId,
      model: "grok-fixture",
      reasoningEffort: "high",
      approvalPolicy: "always-approve",
    });
    await session.waitUntilReady();
    commitSyntheticMatrixUserEvent({
      sessionId,
      matrixRoomId,
      matrixUserId,
      txnId,
      serverEventId,
      text,
    });
    const first = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId,
      txnId,
      text,
    });
    const duplicate = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId,
      txnId,
      text,
    });
    assert.equal(first.status, "provider_delivery_failed_before_start");
    assert.equal(first.delivered, false);
    assert.equal(duplicate.provider_delivery_duplicate_prevented, true);
    assert.equal(dispatchCount, 1);
    assert.equal(manager.getOutboxSnapshot(sessionId).length, 1);
    assert.equal(manager.getOutboxSnapshot(sessionId)[0].state, "failed");
    assert.equal(
      runtimeEvents.filter(
        (event) =>
          event.type === "runtime.error" &&
          event.error === "bounded synthetic xAI dispatch failure"
      ).length,
      1
    );
    assert.equal(
      runtimeEvents.filter((event) => event.type === "turn.completed").length,
      0
    );
  } finally {
    await manager.stopAll();
    assert.equal(manager.list().length, 0);
    if (previousConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("Grok validates with the single ACP SDK copy the Claude bridge uses", () => {
  const modules = join(hostDir, "node_modules", "@agentclientprotocol");
  const readVersion = (path) =>
    JSON.parse(readFileSync(join(path, "package.json"), "utf8")).version;
  const bridge = JSON.parse(
    readFileSync(join(modules, "claude-agent-acp", "package.json"), "utf8")
  );
  const hostPin = JSON.parse(
    readFileSync(join(hostDir, "package.json"), "utf8")
  ).dependencies["@agentclientprotocol/sdk"];
  assert.equal(hostPin, bridge.dependencies["@agentclientprotocol/sdk"]);
  assert.equal(readVersion(join(modules, "sdk")), hostPin);
  assert.equal(
    existsSync(
      join(modules, "claude-agent-acp", "node_modules", "@agentclientprotocol")
    ),
    false
  );
  assert.equal(
    ACP_SDK_ZOD_SCHEMA_PATH,
    join(modules, "sdk", "dist", "schema", "zod.gen.js")
  );
});

test("unknown Grok tool status still fails ACP schema validation", () => {
  for (const sessionUpdate of ["tool_call", "tool_call_update"]) {
    assert.throws(
      () =>
        normalizeGrokSessionUpdate({
          sessionId: "fixture-grok-session",
          update: {
            sessionUpdate,
            toolCallId: "fixture-tool-call",
            title: "fixture tool",
            status: "exploded",
          },
        }),
      (error) => error.code === "grok_acp_schema_invalid"
    );
  }
});

test("P391 actual Grok session/load marks buffered history and subsequent live output is unmarked", async () => {
  const fixture = await startFixture("p391-replay", { resumeSessionId: "fixture-grok-session" });
  const events = [];
  fixture.session.on("event", event => events.push(event));
  try {
    await fixture.session.waitUntilReady();
    const replay = events.filter(event => ["message.user", "message.assistant"].includes(event.type));
    assert.equal(replay.length, 1); // Grok normalization does not emit replayed user chunks.
    assert.ok(replay.every(event => event.history_replay === true));
    fixture.session.handleNotification({ method: "session/update", params: { sessionId: "fixture-grok-session",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "new answer" } } } });
    assert.notEqual(events.at(-1).history_replay, true);
  } finally { await cleanupFixture(fixture); }
});
