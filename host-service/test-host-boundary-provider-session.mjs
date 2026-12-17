import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { deepStrictEqual } from "node:assert";
import { HOST_PRODUCT_CAPABILITY_SCOPES } from "./runtime-capability-catalog.mjs";
import { spawn, spawnSync } from "child_process";
import { createHash, randomUUID } from "crypto";
import { EventEmitter } from "events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { Script } from "vm";
import { WebSocket } from "ws";
import { normalizeOysterunInternalAppRouteTarget } from "../dev/client/web-chat/src/oysterun/OysterunInternalAppRoute.js";

import {
  BOUNDARY_TEST_STRIPPED_INHERITED_ENV_KEYS,
  ClaudeCodeAdapter,
  ClaudeCodeSession,
  CodexAppServerAdapter,
  CodexAppServerSession,
  DebugFixtureProviderAdapter,
  DebugP135CodexReplayProviderAdapter,
  DebugP135CodexReplayProviderSession,
  P54_PRODUCT_SKILLS,
  ProviderModelRefreshRunner,
  SchedulerStore,
  SessionManager,
  TelegramMockAdapter,
  TerminalSessionManager,
  __dirname,
  assert,
  assertCodexAcceptedControlStuckTrapReminder,
  assertCodexFailedLifecycleCarriesControlFailureReminder,
  assertMatrixProductTranscriptContract,
  assertThrows,
  attachRuntimeTurnId,
  boundaryProductSkillRootsWithMirror,
  buildBoundaryRouteTestServerEnv,
  buildCompleteSessionSetupBody,
  buildProductSkillFixtureSource,
  buildRouteTestProductSessionSetupBody,
  captureOptionalFile,
  claudeAcpModelDiscovery,
  codexModelDiscovery,
  createDashboardSession,
  createDashboardToken,
  createFakeChildProcess,
  createFakeCodexModelDiscoverySpawn,
  createManagedSessionManager,
  createNoopProviderTrust,
  createRecordingClaudeAdapter,
  createRecordingCodexAdapter,
  createRouteCMatrixFacadeHarness,
  createTelegramBridgeManager,
  delay,
  emitClaudeInit,
  emitJsonLine,
  ensureRouteCMatrixControlBinding,
  failed,
  fakeClaudePath,
  fakeProviderBinDir,
  fakeTmuxPath,
  fetchDashboardJson,
  fetchDashboardPostJson,
  fetchDevFsAsset,
  finishBoundaryTests,
  getProvider,
  getRouteCMatrixRoomBinding,
  hasAcpCancelForSession,
  hostConfig,
  hostDebugConfigPath,
  isConfiguredCommandAvailable,
  listProviders,
  loadDebugP135CodexReplayManifest,
  openWebSocketAndCollect,
  openWebSocketAndCollectUntil,
  openWebSocketAndInteractUntil,
  p115Codex1663gzRejectTrapCommand,
  p115Codex1663hlAcceptTrapCommand,
  p115CodexStuckTrapCommand,
  prepareRouteCMatrixIntakeForProviderDelivery,
  providerModelParams,
  providerTrust,
  readJsonFile,
  readMatrixTranscriptMessagesAfter,
  readRouteCMatrixStorageEvent,
  requireProvider,
  resolveAgentRuntimeConfig,
  resolveDebugP135CodexReplayTimingContract,
  restoreBoundaryTestInheritedEnv,
  restoreOptionalFile,
  routeAgentFolderA,
  routeHtmlDir,
  routeTestNowFile,
  routeTestServer,
  routeTestToken,
  sessionHistoryManager,
  sessionNameCounterStore,
  setupThrough,
  shouldAttachRuntimeTurnId,
  snapshotBoundaryTestInheritedEnv,
  tempClaudeContextVariantModelDir,
  tempClaudeLegacyModelDir,
  tempConfigDir,
  tempHomeDir,
  tempProviderSwitchDir,
  test,
  testAsync,
  waitForCondition,
  waitForJsonRpcWrite,
  withMockedDateNowAsync,
  withRestoredProviderModelParams,
  withTempConfigDir,
  withTemporaryConfigDir,
  writeAgentSharedConfig,
} from "./host-boundary-test-support.mjs";

// P455 section 4 step 4: the provider-session part of the former test-host-boundary.mjs.

await setupThrough(0);
test("product provider registry exposes claude and codex only", () => {
  const providers = listProviders();
  assert(
    providers.some((provider) => provider.id === "claude"),
    "missing claude provider"
  );
  assert(
    providers.some((provider) => provider.id === "codex"),
    "missing codex provider"
  );
  assert(
    providers.every((provider) => provider.id !== "mock"),
    "mock must not be exposed in the product provider catalog"
  );
  assert(
    getProvider("codex")?.runtimeSupported === true,
    "codex should be runtime-supported"
  );
  assert(
    getProvider("codex")?.capabilities.resume === true,
    "codex should claim resume support"
  );
  for (const providerId of ["claude", "codex"]) {
    const provider = getProvider(providerId);
    assert(
      provider?.capabilities.nativeCommands === false &&
        provider?.controls.nativeCommands === false,
      `${providerId} must not claim provider-native command support`
    );
    assert(
      provider?.promptShortcuts?.recursive === true &&
        provider?.promptShortcuts?.extension === ".md",
      `${providerId} must expose recursive Markdown prompt shortcut metadata`
    );
  }
  assert(
    getProvider("claude")?.promptShortcuts?.directory ===
      ".claude/commands" &&
      getProvider("codex")?.promptShortcuts?.directory === ".codex/prompts",
    "product providers must expose distinct prompt shortcut roots"
  );
  assert(
    getProvider("mock") === null,
    "mock must fail closed at direct provider lookup"
  );
  assert(
    getProvider("debug-fixture") === null,
    "debug fixture provider must be hidden by default"
  );
  assert(
    getProvider("debug-p135-codex-replay") === null,
    "P135 Codex Replay provider must be hidden by default"
  );
  const debugProviders = listProviders({
    config: { debug_fixture_provider_enabled: true },
  });
  const debugProvider = debugProviders.find(
    (provider) => provider.id === "debug-fixture"
  );
  assert(
    debugProvider?.label === "Fake",
    "debug fixture provider must be visible as Fake only when enabled"
  );
  assert(
    getProvider("debug-fixture", {
      config: { debug_fixture_provider_enabled: true },
    })?.id === "debug-fixture",
    "debug fixture provider lookup should work when enabled"
  );
  const p135ReplayProviders = listProviders({
    config: { debug_p135_codex_replay_provider_enabled: true },
  });
  const p135ReplayProvider = p135ReplayProviders.find(
    (provider) => provider.id === "debug-p135-codex-replay"
  );
  assert(
    p135ReplayProvider?.label === "P135 Codex Replay",
    "P135 Codex Replay provider must be visible only when enabled"
  );
  assert(
    getProvider("debug-p135-codex-replay", {
      config: { debug_p135_codex_replay_provider_enabled: true },
    })?.id === "debug-p135-codex-replay",
    "P135 Codex Replay provider lookup should work when enabled"
  );
  let mockRequireError = null;
  try {
    requireProvider("mock");
  } catch (err) {
    mockRequireError = err;
  }
  assert(
    mockRequireError?.message === "Unknown provider: mock",
    `expected mock requireProvider fail-closed error, got ${mockRequireError?.message}`
  );
});

test("runtime turn-id helper marks committed-turn runtime events as turn-scoped", () => {
  assert(
    shouldAttachRuntimeTurnId("tool.call") === true,
    "tool.call should be turn-scoped"
  );
  assert(
    shouldAttachRuntimeTurnId("tool.result") === true,
    "tool.result should be turn-scoped"
  );
  assert(
    shouldAttachRuntimeTurnId("stderr") === true,
    "stderr should be turn-scoped"
  );
  assert(
    shouldAttachRuntimeTurnId("turn.completed") === true,
    "turn.completed should be turn-scoped"
  );
  assert(
    shouldAttachRuntimeTurnId("message.assistant") === true,
    "assistant text should be turn-scoped"
  );
  assert(
    shouldAttachRuntimeTurnId("message.thinking") === true,
    "thinking text should be turn-scoped"
  );
});

test("runtime turn-id helper attaches resolved turn_id to tool.result events", () => {
  const event = attachRuntimeTurnId(
    {
      type: "tool.result",
      sessionId: "session-1",
      agentId: "agent-1",
      content: { ok: true },
    },
    (sessionId, agentId) => `${sessionId}:${agentId}:turn-1`
  );
  assert(
    event.turn_id === "session-1:agent-1:turn-1",
    "expected resolved turn_id on tool.result"
  );
});

test("runtime turn-id helper preserves existing explicit turn_id", () => {
  const event = attachRuntimeTurnId(
    { type: "tool.call", sessionId: "session-1", turn_id: "turn-explicit" },
    () => "turn-derived"
  );
  assert(event.turn_id === "turn-explicit", "expected explicit turn_id to win");
});

test("Codex adapter rejects removed suggested approval policy", () => {
  const adapter = new CodexAppServerAdapter({
    command: "codex",
    spawnFn: () => createFakeChildProcess(),
  });

  assertThrows(
    () =>
      adapter.startSession({
        sessionId: "codex-approval-map",
        cwd: "/tmp",
        agentId: "codex-agent",
        approvalPolicy: "suggested",
      }),
    /Unsupported Codex approval policy: suggested/
  );
});

await testAsync(
  "debug fixture provider adapter emits deterministic pattern and echo events",
  async () => {
    const adapter = new DebugFixtureProviderAdapter();
    const tempAgentFolder = mkdtempSync(
      join(tmpdir(), "oysterun-debug-fixture-adapter-")
    );
    const session = adapter.startSession({
      sessionId: "debug-fixture-session-1",
      cwd: tempAgentFolder,
      agentId: "debug-fixture-agent",
      model: "1s",
    });
    session.delayMs = 1;
    const runtimeEvents = [];
    session.on("event", (event) => {
      if (event.type !== "session.ready") {
        runtimeEvents.push(event);
      }
    });

    await waitForCondition("debug fixture session ready", () =>
      session._ready ? true : null
    );
    adapter.sendMessage(session, {
      rawText: "6",
      text: "6",
    });

    await waitForCondition("debug fixture pattern complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    assert(
      runtimeEvents.some((event) => event.type === "tool.call"),
      "pattern 6 should emit a tool.call"
    );
    assert(
      runtimeEvents.some((event) => event.type === "tool.result"),
      "pattern 6 should emit a tool.result"
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "tool.call" &&
          typeof event.input?.fixture_payload === "string" &&
          event.input.fixture_payload.length > 1000
      ),
      "pattern 6 should emit a long tool input"
    );
    assert(
      runtimeEvents.every(
        (event) =>
          event.type === "session.notice" ||
          event.type === "turn.completed" ||
          event.debug_fixture_pattern_id === "p06"
      ),
      "pattern events should carry p06 fixture metadata"
    );

    runtimeEvents.length = 0;
    adapter.sendMessage(session, {
      rawText: "11",
      text: "11",
    });
    await waitForCondition("debug fixture pattern 11 complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    const pattern11Events = runtimeEvents.filter(
      (event) => event.debug_fixture_pattern_id === "p11"
    );
    const pattern11ToolCalls = pattern11Events.filter(
      (event) => event.type === "tool.call"
    );
    const pattern11ToolResults = pattern11Events.filter(
      (event) => event.type === "tool.result"
    );
    assert(
      pattern11ToolCalls.length === 200,
      `pattern 11 should emit 200 tool.call events, got ${pattern11ToolCalls.length}`
    );
    assert(
      pattern11ToolResults.length === 200,
      `pattern 11 should emit 200 tool.result events, got ${pattern11ToolResults.length}`
    );
    assert(
      pattern11Events.filter((event) => event.type === "message.thinking")
        .length === 10,
      "pattern 11 should emit one thinking row per round"
    );
    assert(
      pattern11ToolCalls.every(
        (event) =>
          typeof event.input?.fixture_payload === "string" &&
          event.input.fixture_payload.length > 1000
      ),
      "pattern 11 tool.call inputs should carry >1000 char payloads"
    );
    assert(
      pattern11ToolResults.every(
        (event) =>
          typeof event.content?.stdout === "string" &&
          event.content.stdout.length > 1000
      ),
      "pattern 11 tool.result outputs should carry >1000 char payloads"
    );
    assert(
      pattern11Events.some(
        (event) =>
          event.type === "message.assistant" &&
          event.text.includes("P33 pattern 11 complete")
      ),
      "pattern 11 should finish with a final assistant message"
    );

    runtimeEvents.length = 0;
    adapter.sendMessage(session, {
      rawText: "12",
      text: "12",
    });
    await waitForCondition("debug fixture pattern 12 complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    const pattern12Events = runtimeEvents.filter(
      (event) => event.debug_fixture_pattern_id === "p12"
    );
    assert(
      pattern12Events.filter((event) => event.type === "tool.call").length ===
        100,
      "pattern 12 should emit 100 tool.call events"
    );
    assert(
      pattern12Events.filter((event) => event.type === "tool.result").length ===
        100,
      "pattern 12 should emit 100 tool.result events"
    );
    assert(
      !pattern12Events.some((event) => event.type === "message.assistant"),
      "pattern 12 should not emit a final assistant message"
    );

    runtimeEvents.length = 0;
    adapter.sendMessage(session, {
      rawText: "13b",
      text: "13b",
    });
    await waitForCondition("debug fixture pattern 13b complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    const pattern13bToolCalls = runtimeEvents.filter(
      (event) =>
        event.debug_fixture_pattern_id === "p13b" &&
        event.type === "tool.call"
    );
    assert(
      pattern13bToolCalls.length === 30,
      "pattern 13b should emit missing-correlation tool.call events"
    );
    assert(
      pattern13bToolCalls.every((event) => !event.call_id),
      "pattern 13b tool.call events should omit call_id"
    );

    runtimeEvents.length = 0;
    adapter.sendMessage(session, {
      rawText: "16",
      text: "16",
    });
    await waitForCondition("debug fixture pattern 16 complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    const pattern16Events = runtimeEvents.filter(
      (event) => event.debug_fixture_pattern_id === "p16"
    );
    const pattern16ToolCalls = pattern16Events.filter(
      (event) => event.type === "tool.call"
    );
    const pattern16ToolResults = pattern16Events.filter(
      (event) => event.type === "tool.result"
    );
    const pattern16Assistants = pattern16Events.filter(
      (event) => event.type === "message.assistant"
    );
    assert(
      pattern16ToolCalls.length === 1000,
      `pattern 16 should emit 1000 tool.call events, got ${pattern16ToolCalls.length}`
    );
    assert(
      pattern16ToolResults.length === 1000,
      `pattern 16 should emit 1000 tool.result events, got ${pattern16ToolResults.length}`
    );
    assert(
      pattern16Assistants.length === 1 &&
        pattern16Assistants[0].text.includes("P64 pattern 16 complete"),
      "pattern 16 should finish with one final assistant completion"
    );
    assert(
      pattern16Events.length === 2001,
      `pattern 16 should emit 2001 fixture events, got ${pattern16Events.length}`
    );
    const pattern16TurnId = pattern16Events[0]?.provider_turn_id;
    assert(
      pattern16Events.every(
        (event, index) =>
          event.provider_turn_id === pattern16TurnId &&
          event.provider_turn_id_kind === "provider_reported_turn_id" &&
          event.turn_id === pattern16TurnId &&
          event.debug_fixture_step === index + 1
      ),
      "pattern 16 should carry stable provider turn metadata and monotonic steps"
    );
    assert(
      pattern16ToolCalls[0].call_id.endsWith("p64-pattern-16-tool-0001") &&
        pattern16ToolCalls[999].call_id.endsWith("p64-pattern-16-tool-1000") &&
        pattern16ToolResults[0].call_id === pattern16ToolCalls[0].call_id &&
        pattern16ToolResults[999].call_id === pattern16ToolCalls[999].call_id,
      "pattern 16 should use deterministic bounded tool call ids"
    );
    assert(
      pattern16ToolCalls.every(
        (event) =>
          event.name === "exec_command" &&
          event.input?.cwd === "/tmp/oysterun/p64/pattern-16" &&
          event.input?.p64_stress_pattern === 16 &&
          Number.isInteger(event.input?.p64_tool_index) &&
          typeof event.input?.fixture_payload === "string" &&
          event.input.fixture_payload.length <= 32 &&
          !event.input.fixture_payload.includes("/Users/") &&
          !event.input.fixture_payload.includes("token")
      ),
      "pattern 16 tool.call payloads should be deterministic, bounded, and sanitized"
    );
    assert(
      pattern16ToolResults.every(
        (event) =>
          event.name === "exec_command" &&
          event.content?.p64_stress_pattern === 16 &&
          Number.isInteger(event.content?.p64_tool_index) &&
          typeof event.content?.stdout === "string" &&
          event.content.stdout.length <= 48 &&
          event.content.stderr === "" &&
          event.content.success === true &&
          event.is_error === false
      ),
      "pattern 16 tool.result payloads should be deterministic, bounded, and sanitized"
    );

    runtimeEvents.length = 0;
    adapter.sendMessage(session, {
      rawText: "P69_HYPERLINK_REGRESSION_FIXTURE",
      text: "P69_HYPERLINK_REGRESSION_FIXTURE",
    });
    await waitForCondition("debug fixture P69 hyperlink regression complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    const p69Events = runtimeEvents.filter(
      (event) =>
        event.debug_fixture_pattern_id === "P69_HYPERLINK_REGRESSION_FIXTURE"
    );
    const p69Assistants = p69Events.filter(
      (event) => event.type === "message.assistant"
    );
    assert(
      p69Assistants.length === 1 &&
        p69Assistants[0].p69_hyperlink_scenario ===
          "P69_HYPERLINK_REGRESSION_FIXTURE" &&
        p69Assistants[0].p69_fixture_agent_id === "debug-fixture-agent",
      `P69 fixture should emit one assistant message with stable scenario metadata, got ${JSON.stringify(p69Assistants)}`
    );
    const p69Text = p69Assistants[0].text;
    assert(
      p69Text.includes("Markdown local file: [local Markdown fixture](docs/local_markdown_fixture.md)") &&
        p69Text.includes("Markdown local directory: [nested docs directory](docs/nested/)") &&
        p69Text.includes("Plain local file path: data/sample.json") &&
        p69Text.includes("Plain local directory path: docs/nested/") &&
        p69Text.includes(
          "Host site Markdown link: [site Markdown page](/sites/debug-fixture-agent/docs/site_markdown_page.md)"
        ) &&
        p69Text.includes("Local HTML filesystem path under site: .oysterun/site/reports/hyperlink_report.html") &&
        p69Text.includes(
          "Missing /sites target: [missing site target](/sites/debug-fixture-agent/missing/not-found.html)"
        ) &&
        p69Text.includes("External HTTPS URL: https://example.com/oysterun/p69-hyperlink-fixture") &&
        p69Text.includes("```text\ndocs/nested/target_note.md\n```"),
      "P69 fake provider scenario must cover local markdown/file/directory, direct /sites, missing /sites, external, and code-fence-negative hyperlink cases"
    );

    runtimeEvents.length = 0;
    session.delayMs = 1_000;
    const originalQueueTimer = session.queueTimer.bind(session);
    const p67ScheduledDelays = [];
    session.queueTimer = (fn, delayMs) => {
      p67ScheduledDelays.push(delayMs);
      return setImmediate(fn);
    };
    const p67StartedAt = Date.now();
    let p67ElapsedMs = 0;
    try {
      adapter.sendMessage(session, {
        rawText: "p67-10000-tool-output-batches",
        text: "p67-10000-tool-output-batches",
      });
      await waitForCondition(
        "debug fixture P67 tool output batch scenario complete",
        () => runtimeEvents.find((event) => event.type === "turn.completed"),
        2000
      );
      p67ElapsedMs = Date.now() - p67StartedAt;
    } finally {
      session.queueTimer = originalQueueTimer;
    }
    const p67Events = runtimeEvents.filter(
      (event) =>
        event.debug_fixture_pattern_id ===
        "p67-10000-tool-output-batches"
    );
    const p67ToolCalls = p67Events.filter(
      (event) => event.type === "tool.call"
    );
    const p67ToolOutputs = p67Events.filter(
      (event) => event.type === "tool.output"
    );
    const p67ToolResults = p67Events.filter(
      (event) => event.type === "tool.result"
    );
    const p67Assistants = p67Events.filter(
      (event) => event.type === "message.assistant"
    );
    assert(
      p67ToolCalls.length === 1,
      `P67 scenario should emit one tool.call, got ${p67ToolCalls.length}`
    );
    assert(
      p67ToolOutputs.length === 10000,
      `P67 scenario should emit 10000 tool.output events, got ${p67ToolOutputs.length}`
    );
    assert(
      p67ToolResults.length === 1,
      `P67 scenario should emit one tool.result, got ${p67ToolResults.length}`
    );
    assert(
      p67Assistants.length === 1 &&
        p67Assistants[0].text.includes("p67-10000-tool-output-batches complete"),
      "P67 scenario should finish with one final assistant completion"
    );
    assert(
      p67Events.length === 10003,
      `P67 scenario should emit 10003 fixture events, got ${p67Events.length}`
    );
    assert(
      p67ToolOutputs.every(
        (event, index) =>
          event.call_id === p67ToolCalls[0].call_id &&
          event.p67_stress_scenario ===
            "p67-10000-tool-output-batches" &&
          event.p67_tool_output_index === index + 1 &&
          event.p67_tool_output_batch_size === 200 &&
          event.p67_expected_batch_index === Math.floor(index / 200) + 1 &&
          typeof event.text === "string" &&
          event.text.length <= 48 &&
          !event.text.includes("/Users/") &&
          !event.text.includes("token")
      ),
      "P67 tool.output payloads should be deterministic, bounded, sanitized, and batch-indexed"
    );
    assert(
      p67ToolResults[0].content?.p67_expected_visible_batch_count === 50,
      "P67 scenario should advertise 50 expected visible frontend output batches"
    );
    const p67CompletedIndex = runtimeEvents.findIndex(
      (event) => event.type === "turn.completed"
    );
    const p67LastFixtureIndex = runtimeEvents.reduce(
      (lastIndex, event, index) =>
        event.debug_fixture_pattern_id === "p67-10000-tool-output-batches"
          ? index
          : lastIndex,
      -1
    );
    assert(
      p67ElapsedMs < 2000,
      `P67 test harness should complete quickly while scheduling runtime pacing, took ${p67ElapsedMs}ms`
    );
    const p67StressDelays = p67ScheduledDelays.slice(1);
    const p67ContinuationDelays = p67StressDelays.slice(1);
    assert(
      p67ScheduledDelays[0] === 10 && p67StressDelays[0] === 250,
      `P67 scenario should preserve turn notice and initial stress delays, got ${JSON.stringify(
        p67ScheduledDelays.slice(0, 4)
      )}`
    );
    assert(
      p67ContinuationDelays.length === Math.ceil(p67Events.length / 10) &&
        p67ContinuationDelays.every((delayMs) => delayMs >= 50 && delayMs <= 100),
      `P67 scenario should schedule safe paced/backpressured runtime batches, got ${JSON.stringify(
        p67ContinuationDelays.slice(0, 8)
      )}... count=${p67ContinuationDelays.length}`
    );
    const p67FullStressScheduledBudgetMs =
      p67StressDelays[0] +
      p67ContinuationDelays.reduce((sum, delayMs) => sum + delayMs, 0);
    const p67FullStressMaxBudgetMs =
      p67StressDelays[0] + p67ContinuationDelays.length * 100;
    assert(
      p67FullStressScheduledBudgetMs >= 30_000 &&
        p67FullStressScheduledBudgetMs <= 120_000 &&
        p67FullStressMaxBudgetMs <= 120_000,
      `P67 full-stress pacing budget should avoid both near-instant burst and unbounded per-event delay, got scheduled=${p67FullStressScheduledBudgetMs} max=${p67FullStressMaxBudgetMs}`
    );
    assert(
      !p67ScheduledDelays.includes(1),
      "P67 scenario must not use the prior near-instant 1ms stress burst delay"
    );
    assert(
      p67CompletedIndex > p67LastFixtureIndex,
      "P67 turn.completed should be emitted after all 10003 raw fixture events"
    );

    const pacingSession = adapter.startSession({
      sessionId: "debug-fixture-pacing-session",
      cwd: tempAgentFolder,
      agentId: "debug-fixture-agent",
      model: "5s",
    });
    pacingSession.clearTimers();
    const normalPacingDelays = [];
    pacingSession.queueTimer = (_fn, delayMs) => {
      normalPacingDelays.push(delayMs);
      return null;
    };
    adapter.sendMessage(pacingSession, {
      rawText: "hello fixture",
      text: "hello fixture",
    });
    assert(
      normalPacingDelays.includes(5_000) &&
        normalPacingDelays.includes(10_000),
      `normal Fake provider turns should preserve model pacing, got ${JSON.stringify(
        normalPacingDelays
      )}`
    );
    assert(
      Math.max(...normalPacingDelays) === 10_000,
      "normal one-event Fake provider turn should complete after the delayed event"
    );
    pacingSession.stop();
    session.delayMs = 1;

    runtimeEvents.length = 0;
    adapter.sendMessage(session, {
      rawText: "9*2, 7, 9",
      text: "9*2, 7, 9",
    });
    await waitForCondition("debug fixture combo complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    const comboEvents = runtimeEvents.filter(
      (event) => event.debug_fixture_pattern_id === "combo"
    );
    assert(
      comboEvents.filter((event) => event.debug_fixture_combo_unit === 9)
        .length === 6,
      "combo should expand three unit-9 tool blocks into six tool events"
    );
    assert(
      comboEvents.some(
        (event) =>
          event.debug_fixture_combo_unit === 7 &&
          event.type === "message.assistant" &&
          event.text.length > 1000
      ),
      "combo should include the very long assistant unit"
    );

    runtimeEvents.length = 0;
    adapter.sendMessage(session, {
      rawText: "hello fixture",
      text: "hello fixture",
    });
    await waitForCondition("debug fixture echo complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "message.assistant" &&
          event.text === "P33 Fake echo: hello fixture"
      ),
      "unrecognized input should echo as a simple assistant reply"
    );

    session.stop();
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
);

await testAsync(
  "P147 P135 Codex Replay adapter emits sanitized deterministic provider events",
  async () => {
    const manifest = loadDebugP135CodexReplayManifest();
    const fixture = manifest.fixtures.find(
      (entry) => entry.id === "p135-codex-replay-default"
    );
    assert(
      manifest.provider_id === "debug-p135-codex-replay" &&
        manifest.sanitized === true &&
        fixture?.tool_block_count === 12 &&
        fixture.lines_per_tool_result === 20,
      "P147 replay manifest must advertise the sanitized 12-block fixture"
    );

    const adapter = new DebugP135CodexReplayProviderAdapter({ manifest });
    const tempAgentFolder = mkdtempSync(
      join(tmpdir(), "oysterun-p147-p135-replay-adapter-")
    );
    const session = adapter.startSession({
      sessionId: "p147-p135-replay-session-1",
      cwd: tempAgentFolder,
      agentId: "p147-p135-replay-agent",
      model: "p135-codex-replay-default",
    });
    const runtimeEvents = [];
    session.on("event", (event) => {
      if (event.type !== "session.ready") runtimeEvents.push(event);
    });

    await waitForCondition("P147 replay session ready", () =>
      session._ready ? true : null
    );
    adapter.sendMessage(session, {
      rawText: "ignored real P135 prompt",
      text: "ignored real P135 prompt",
    });

    await waitForCondition("P147 replay fixture complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );
    const replayEvents = runtimeEvents.filter(
      (event) =>
        event.debug_p135_codex_replay_fixture_id === fixture.id &&
        Number.isInteger(event.debug_p135_codex_replay_step)
    );
    const toolEvents = replayEvents.filter((event) =>
      ["tool.call", "tool.output", "tool.result"].includes(event.type)
    );
    const toolCalls = replayEvents.filter((event) => event.type === "tool.call");
    const toolResults = replayEvents.filter(
      (event) => event.type === "tool.result"
    );
    assert(
      toolEvents.length === 36 &&
        toolCalls.length === 12 &&
        toolResults.length === 12,
      `P147 replay should emit 36 continuous tool semantic events, got ${toolEvents.length}`
    );
    assert(
      replayEvents.every(
        (event, index) =>
          event.provider === "debug-p135-codex-replay" &&
          event.provider_turn_id_kind === "provider_reported_turn_id" &&
          event.turn_id === event.provider_turn_id &&
          event.debug_p135_codex_replay_step === index + 1
      ),
      "P147 replay events must carry provider turn metadata and monotonic fixture steps"
    );
    assert(
      toolCalls.every(
        (event, index) =>
          event.name === "exec_command" &&
          event.input?.readonly === true &&
          event.input?.sanitized === true &&
          event.input?.block === String(index + 1).padStart(3, "0")
      ),
      "P147 replay tool.call payloads must be read-only and sanitized"
    );
    assert(
      toolResults.every(
        (event, index) =>
          event.name === "exec_command" &&
          event.content?.success === true &&
          event.content?.stderr === "" &&
          event.is_error === false &&
          event.content.stdout.includes(
            `P135_CODEX_REPLAY_BLOCK_${String(index + 1).padStart(3, "0")}`
          )
      ),
      "P147 replay tool.result payloads must expose deterministic sanitized blocks"
    );
    const serialized = JSON.stringify(replayEvents);
    assert(
      !serialized.includes("/Users/") &&
        !serialized.includes("/Volumes/") &&
        !serialized.includes("token") &&
        !serialized.includes("secret") &&
        !serialized.includes("codex_command"),
      "P147 replay fixture must not leak local paths, tokens, secrets, or Codex command material"
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "message.assistant" &&
          event.text.includes("P135 Codex Replay completed 12")
      ),
      "P147 replay should finish with a deterministic assistant summary"
    );

    adapter.stopSession(session);
    rmSync(tempAgentFolder, { recursive: true, force: true });
  }
);

await testAsync(
  "P151 P135 Codex Replay timing contract is explicit and deterministic",
  async () => {
    const manifest = loadDebugP135CodexReplayManifest();
    const fixture = manifest.fixtures.find(
      (entry) => entry.id === "p135-codex-replay-default"
    );
    const timing = resolveDebugP135CodexReplayTimingContract(fixture);
    assert(
      timing.ready_delay_ms === 25 &&
        timing.turn_start_delay_ms === 25 &&
        timing.semantic_event_interval_ms === 50 &&
        timing.completion_delay_ms === 75 &&
        timing.minimum_turn_active_ms === 2000,
      `P151 fixture must own the accepted timing contract, got ${JSON.stringify(
        timing
      )}`
    );

    const scheduledDelays = [];
    const runtimeEvents = [];
    const session = new DebugP135CodexReplayProviderSession({
      id: "p151-p135-replay-timing-session",
      cwd: "/tmp/oysterun/p151-replay-timing",
      agentId: "p151-p135-replay-agent",
      model: "p135-codex-replay-default",
      manifest,
      setTimer: (fn, delayMs) => {
        scheduledDelays.push(delayMs);
        return setImmediate(fn);
      },
      clearTimer: clearImmediate,
    });
    session.on("event", (event) => runtimeEvents.push(event));

    await waitForCondition("P151 replay session ready", () =>
      runtimeEvents.find((event) => event.type === "session.ready")
    );
    session.send({
      rawText: "ignored real P135 prompt",
      text: "ignored real P135 prompt",
    });
    await waitForCondition("P151 replay timing complete", () =>
      runtimeEvents.find((event) => event.type === "turn.completed")
    );

    const replayEvents = runtimeEvents.filter(
      (event) =>
        event.debug_p135_codex_replay_fixture_id === fixture.id &&
        Number.isInteger(event.debug_p135_codex_replay_step)
    );
    assert(
      replayEvents.length === fixture.tool_block_count * 3 + 2,
      `P151 replay timing test expected full replay event count, got ${replayEvents.length}`
    );
    assert(
      replayEvents.every(
        (event, index) =>
          event.debug_p135_codex_replay_step === index + 1 &&
          event.provider === "debug-p135-codex-replay" &&
          event.turn_id === event.provider_turn_id
      ),
      "P151 timing contract must preserve monotonic replay metadata"
    );
    const turnStartedIndex = runtimeEvents.findIndex(
      (event) =>
        event.type === "session.notice" && event.subtype === "turn.started"
    );
    const firstReplayIndex = runtimeEvents.findIndex((event) =>
      Number.isInteger(event.debug_p135_codex_replay_step)
    );
    const lastReplayIndex = runtimeEvents.reduce(
      (lastIndex, event, index) =>
        Number.isInteger(event.debug_p135_codex_replay_step)
          ? index
          : lastIndex,
      -1
    );
    const completedIndex = runtimeEvents.findIndex(
      (event) => event.type === "turn.completed"
    );
    assert(
      turnStartedIndex > -1 &&
        firstReplayIndex > turnStartedIndex &&
        completedIndex > lastReplayIndex,
      "P151 replay timing must emit turn.started before replay events and terminal completion after the final semantic event"
    );

    assert(
      scheduledDelays[0] === timing.ready_delay_ms,
      `P151 ready delay should be fixture-owned, got ${scheduledDelays[0]}`
    );
    const sendDelays = scheduledDelays.slice(1);
    assert(
      sendDelays[0] === timing.turn_start_delay_ms,
      `P151 turn-start delay should be fixture-owned, got ${sendDelays[0]}`
    );
    const replayDelays = sendDelays.slice(1, 1 + replayEvents.length);
    assert(
      replayDelays.every(
        (delayMs, index) =>
          delayMs === timing.semantic_event_interval_ms * (index + 1)
      ),
      `P151 replay events should be paced by semantic_event_interval_ms, got ${JSON.stringify(
        replayDelays.slice(0, 8)
      )}...`
    );
    const completionDelayMs = sendDelays[1 + replayEvents.length];
    const expectedCompletionDelayMs = Math.max(
      timing.semantic_event_interval_ms * replayEvents.length +
        timing.completion_delay_ms,
      timing.minimum_turn_active_ms
    );
    assert(
      completionDelayMs === expectedCompletionDelayMs,
      `P151 completion delay should keep the turn active through the final event and terminal settle, got ${completionDelayMs}`
    );
    assert(
      !sendDelays.includes(1) &&
        !sendDelays.includes(5) &&
        !sendDelays.includes(12),
      `P151 replay timing must not use the old implicit 1ms/5ms/12ms schedule, got ${JSON.stringify(
        sendDelays.slice(0, 8)
      )}`
    );
    session.stop();

    const pendingTimers = [];
    const cleanupSession = new DebugP135CodexReplayProviderSession({
      id: "p151-p135-replay-cleanup-session",
      cwd: "/tmp/oysterun/p151-replay-cleanup",
      agentId: "p151-p135-replay-agent",
      model: "p135-codex-replay-default",
      manifest,
      setTimer: (_fn, delayMs) => {
        const timer = { delayMs };
        pendingTimers.push(timer);
        return timer;
      },
      clearTimer: () => {},
    });
    cleanupSession.clearTimers();
    const cleanupEvents = [];
    cleanupSession.on("event", (event) => cleanupEvents.push(event));
    cleanupSession.send({
      rawText: "ignored real P135 prompt",
      text: "ignored real P135 prompt",
    });
    assert(
      cleanupSession._timers.size === replayEvents.length + 2,
      `P151 cleanup test expected turn-start, replay, and completion timers, got ${cleanupSession._timers.size}`
    );
    cleanupSession.interrupt();
    assert(
      cleanupSession._timers.size === 0 &&
        cleanupEvents.some(
          (event) =>
            event.type === "turn.completed" && event.status === "interrupted"
        ),
      "P151 interrupt must clear queued replay timers and emit interrupted completion"
    );

    const stopSession = new DebugP135CodexReplayProviderSession({
      id: "p151-p135-replay-stop-session",
      cwd: "/tmp/oysterun/p151-replay-stop",
      agentId: "p151-p135-replay-agent",
      model: "p135-codex-replay-default",
      manifest,
      setTimer: (_fn, delayMs) => ({ delayMs }),
      clearTimer: () => {},
    });
    stopSession.clearTimers();
    stopSession.send({
      rawText: "ignored real P135 prompt",
      text: "ignored real P135 prompt",
    });
    assert(
      stopSession._timers.size === replayEvents.length + 2,
      `P151 stop cleanup expected active timers before stop, got ${stopSession._timers.size}`
    );
    stopSession.stop();
    assert(
      stopSession._timers.size === 0 &&
        stopSession.alive === false &&
        stopSession._pendingTurnId === null,
      "P151 stop must clear queued replay timers, mark the session dead, and clear pending turn state"
    );
  }
);

test("provider registry rejects blank and unknown explicit provider ids", () => {
  assert(
    getProvider("") === null,
    "blank provider ids should not silently default to claude"
  );
  let blankError = null;
  try {
    requireProvider("   ");
  } catch (err) {
    blankError = err;
  }
  assert(
    blankError && /Unknown provider/.test(blankError.message),
    "expected blank provider ids to throw"
  );

  let unknownError = null;
  try {
    requireProvider("unknown-provider");
  } catch (err) {
    unknownError = err;
  }
  assert(
    unknownError && /Unknown provider/.test(unknownError.message),
    "expected unknown provider ids to throw"
  );
});

await setupThrough(2);
await testAsync(
  "Codex model discovery initializes app-server, paginates model/list, and maps native xhigh to product max",
  async () => {
    const fakeCommand = join(mkdtempSync(join(tmpdir(), "oysterun-codex-bin-")), "codex");
    writeFileSync(fakeCommand, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeCommand, 0o755);
    const fake = createFakeCodexModelDiscoverySpawn([
      {
        models: [
          {
            id: "gpt-a",
            display_name: "GPT A",
            reasoning_effort_options: ["low", "xhigh"],
            default_reasoning_effort: "xhigh",
          },
        ],
        next_cursor: "page-2",
      },
      {
        models: [
          {
            id: "gpt-hidden",
            hidden: true,
            supported_reasoning_efforts: ["high"],
          },
        ],
      },
    ]);
    const result = await codexModelDiscovery.discoverCodexProviderModels({
      command: fakeCommand,
      spawnFn: fake.spawnFn,
      timeoutMs: 1000,
    });
    assert(
      fake.spawned[0].args.includes("app-server") &&
        fake.spawned[0].args.includes("stdio://"),
      "discovery should spawn codex app-server over stdio"
    );
    assert(
      fake.requests.map((request) => request.method).join(",") ===
        "initialize,modelProvider/capabilities/read,model/list,model/list",
      `unexpected discovery request sequence: ${fake.requests
        .map((request) => request.method)
        .join(",")}`
    );
    assert(
      fake.notifications.some((entry) => entry.method === "initialized"),
      "discovery should send initialized notification"
    );
    assert(
      JSON.stringify(result.models.map((entry) => entry.id)) ===
        JSON.stringify(["gpt-a", "gpt-hidden"]),
      `unexpected discovered models: ${JSON.stringify(result.models)}`
    );
    assert(
      result.models[0].defaultReasoningEffort === "max" &&
        result.models[0].reasoningEffortOptions.includes("max") &&
        !result.models[0].reasoningEffortOptions.includes("xhigh"),
      "discovery should expose native xhigh as product max"
    );
    assert(
      result.models[1].hidden === true,
      "discovery should preserve hidden model metadata"
    );
    rmSync(dirname(fakeCommand), { recursive: true, force: true });
  }
);

await testAsync(
  "Codex model discovery fails closed on unavailable commands and malformed model pages",
  async () => {
    let unavailable = null;
    try {
      await codexModelDiscovery.discoverCodexProviderModels({
        command: "missing-route-codex",
        execFileSyncFn: () => {
          throw new Error("missing");
        },
        spawnFn: () => {
          throw new Error("spawn must not run for unavailable commands");
        },
        timeoutMs: 100,
      });
    } catch (err) {
      unavailable = err;
    }
    assert(
      unavailable?.code === "codex_command_unavailable",
      `expected codex_command_unavailable, got ${unavailable?.code}`
    );

    const fakeCommand = join(
      mkdtempSync(join(tmpdir(), "oysterun-codex-malformed-")),
      "codex"
    );
    writeFileSync(fakeCommand, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeCommand, 0o755);
    const fake = createFakeCodexModelDiscoverySpawn([{ not_models: [] }]);
    let malformed = null;
    try {
      await codexModelDiscovery.discoverCodexProviderModels({
        command: fakeCommand,
        spawnFn: fake.spawnFn,
        timeoutMs: 1000,
      });
    } catch (err) {
      malformed = err;
    }
    assert(
      malformed?.code === "codex_model_list_malformed",
      `expected malformed model-list failure, got ${malformed?.code}`
    );
    rmSync(dirname(fakeCommand), { recursive: true, force: true });
  }
);

test("Claude ACP managed runner dependency is pinned and resolver rejects global fallback", () => {
  const packageRootDir = mkdtempSync(join(tmpdir(), "oysterun-claude-acp-root-"));
  const hostServiceDir = join(packageRootDir, "host-service");
  try {
    mkdirSync(join(hostServiceDir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(
      join(hostServiceDir, "package.json"),
      JSON.stringify(
        {
          dependencies: {
            [claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE]:
              claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
          },
        },
        null,
        2
      )
    );
    writeFileSync(
      join(hostServiceDir, "package-lock.json"),
      JSON.stringify(
        {
          packages: {
            [`node_modules/${claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE}`]:
              {
                version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
                bin: {
                  [claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_BIN]:
                    "dist/index.js",
                },
              },
          },
        },
        null,
        2
      )
    );
    const missing = join(
      hostServiceDir,
      "node_modules",
      ".bin",
      claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_BIN
    );
    let missingError = null;
    try {
      claudeAcpModelDiscovery.resolveManagedClaudeAcpRunner({
        hostServiceDir,
        execFileSyncFn: () => {
          throw new Error("global fallback must not be used");
        },
      });
    } catch (err) {
      missingError = err;
    }
    assert(
      missingError?.code === "claude_acp_runner_unavailable",
      `expected managed runner unavailable, got ${missingError?.code}`
    );
    writeFileSync(missing, "#!/bin/sh\nexit 0\n");
    chmodSync(missing, 0o755);
    const resolved = claudeAcpModelDiscovery.resolveManagedClaudeAcpRunner({
      hostServiceDir,
    });
    assert(
      resolved.runner_path === missing &&
        resolved.runner_source === "managed_host_dependency" &&
        resolved.package_version ===
          claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
      `unexpected managed runner resolution ${JSON.stringify(resolved)}`
    );
  } finally {
    rmSync(packageRootDir, { recursive: true, force: true });
  }
});

await testAsync(
  "P191 provider model refresh supports single-provider manual refresh and unavailable provider skip",
  async () => {
    await withTemporaryConfigDir(
      "oysterun-provider-refresh-p191-",
      async (configDir) => {
        let claudeDiscoveryCalls = 0;
        let codexDiscoveryCalls = 0;
        const runner = new ProviderModelRefreshRunner({
          configDir,
          refreshIntervalMs: 24 * 60 * 60 * 1000,
          readConfigFn: () => ({
            claude_command: "claude",
            codex_command: "codex",
          }),
          isProviderCommandAvailableFn: (_config, providerId) =>
            providerId === "claude",
          discoverClaudeAcpProviderModelsFn: async () => {
            claudeDiscoveryCalls += 1;
            return {
              runner_available: true,
              runner_source: "managed_host_dependency",
              runner_package: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_PACKAGE,
              runner_version: claudeAcpModelDiscovery.CLAUDE_ACP_RUNNER_VERSION,
              claude_cli_available: true,
              auth_compatibility_source: "claude_cli",
              acp_config_discovery_supported: true,
              config_options_count: 1,
              model_config_id: "model",
              models: [{ id: "claude-p191-manual" }],
            };
          },
          discoverCodexProviderModelsFn: async () => {
            codexDiscoveryCalls += 1;
            return {
              command_available: true,
              app_server_discovery_supported: true,
              models: [{ id: "gpt-p191-should-not-spawn" }],
            };
          },
          nowFn: () => Date.parse("2026-07-06T00:00:00.000Z"),
          logger: { warn() {} },
        });

        const claudeResult = await runner.refreshProvider("claude");
        assert(
          claudeResult.status === "refreshed" &&
            claudeResult.provider === "claude" &&
            claudeResult.providers.length === 1 &&
            claudeResult.providers[0].provider === "claude",
          `expected single-provider Claude refresh, got ${JSON.stringify(
            claudeResult
          )}`
        );
        assert(
          claudeDiscoveryCalls === 1 && codexDiscoveryCalls === 0,
          "manual Claude refresh must not spawn Codex discovery"
        );

        const codexResult = await runner.refreshProvider("codex");
        assert(
          codexResult.status === "skipped" &&
            codexResult.providers.length === 1 &&
            codexResult.providers[0].provider === "codex" &&
            codexResult.providers[0].status === "skipped" &&
            codexResult.providers[0].reason === "provider_unavailable",
          `expected unavailable Codex to skip before discovery, got ${JSON.stringify(
            codexResult
          )}`
        );
        assert(
          codexDiscoveryCalls === 0,
          "unavailable Codex command must be skipped before child runtime spawn"
        );
        const params = providerModelParams.readProviderModelParams({
          configDir,
        }).params;
        assert(
          params.provider_models.claude.models.some(
            (entry) => entry.id === "claude-p191-manual"
          ) &&
            params.provider_runtime.codex.probe_status === "skipped" &&
            params.provider_runtime.codex.refresh_skip_reason ===
              "provider_unavailable",
          "P191 refresh should preserve successful provider params and skipped provider runtime status"
        );
      }
    );
  }
);

test("Host boot gates background provider model refresh for served-host readiness", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  assert(
    serverSource.includes("OYSTERUN_PROVIDER_MODEL_REFRESH_BACKGROUND_ENABLE") &&
      serverSource.includes("buildProviderModelRefreshRunnerOptions()") &&
      serverSource.includes("default_product_background_daily_0900") &&
      serverSource.includes("backgroundRefreshEnabled: explicitEnable !== false") &&
      serverSource.includes('path === "/providers/model-refresh"') &&
      serverSource.includes("providerModelRefreshRunner.refreshSelectedProvider") &&
      serverSource.includes("provider_model_refresh: providerModelRefreshRunner.getStatus()") &&
      serverSource.includes("explicit refresh remains available") &&
      !serverSource.includes(
        "const providerModelRefreshRunner = new ProviderModelRefreshRunner();\nproviderModelRefreshRunner.start();"
      ),
    "Host boot must default provider model background refresh on, preserve env false override, and expose manual single-provider refresh"
  );
});

await setupThrough(3);
test("P120 allowed-path debug policy gates Host-owned path policy while preserving provider controls", () => {
  withTempConfigDir(() => {
    hostConfig.writeConfig({
      allowed_path: {
        disabled: true,
        debug_ui_enabled: false,
      },
    });
    const savedConfig = readJsonFile(hostConfig.getConfigPath());
    const savedDebugConfig = readJsonFile(hostConfig.getDebugConfigPath());
    assert(
      !Object.prototype.hasOwnProperty.call(savedConfig, "allowed_path") &&
        !Object.prototype.hasOwnProperty.call(savedDebugConfig.allowed_path, "disabled") &&
        savedDebugConfig.allowed_path.debug_ui_enabled === false,
      "P120 allowed_path debug policy must persist only in config.debug.json; P300 never writes disabled"
    );

    const tempAllowedPathDir = mkdtempSync(
      join(tmpdir(), "oysterun-p120-allowed-path-policy-")
    );
    const allowedDir = join(tempAllowedPathDir, "allowed");
    mkdirSync(allowedDir, { recursive: true });
    writeAgentSharedConfig(tempAllowedPathDir, {
      interface: {
        provider: "codex",
        model: "gpt-5.4",
        approval_policy: "on-request",
      },
      permissions: {
        allowed_paths: ["allowed"],
      },
    });
    const resolvedDisabled = resolveAgentRuntimeConfig(tempAllowedPathDir, {
      provider: "codex",
    });
    assert(
      resolvedDisabled.runtime.workspacePolicy.allowedPathPolicy.disabled === true &&
        resolvedDisabled.runtime.workspacePolicy.allowed_path_policy.disabled === true &&
        resolvedDisabled.runtime.workspacePolicy.allowedPaths.some(
          (entry) => entry.path === realpathSync(allowedDir)
        ),
      "P120 disabled mode must preserve configured allowed paths while marking Host policy disabled"
    );

    assert(
      CodexAppServerSession.prototype.buildSandboxPolicy.call({
        provider: "codex",
        workspacePolicy: resolvedDisabled.runtime.workspacePolicy,
        sandboxMode: "workspace-write",
      }) === null,
      "P120 disabled mode must suppress Codex Host-owned sandboxPolicy/path policy"
    );

    hostConfig.writeConfig({
      allowed_path: {
        disabled: false,
        debug_ui_enabled: true,
      },
    });
    const resolvedEnabled = resolveAgentRuntimeConfig(tempAllowedPathDir, {
      provider: "codex",
    });
    // P300: a legacy disabled=false value cannot re-enable the restriction.
    assert(
      resolvedEnabled.runtime.workspacePolicy.allowedPathPolicy.disabled === true &&
        resolvedEnabled.runtime.workspacePolicy.allowed_path_policy.debug_ui_enabled === true,
      "P300 a legacy disabled=false value must not re-enable the Host allowed-path policy"
    );
    assert(
      CodexAppServerSession.prototype.buildSandboxPolicy.call({
        provider: "codex",
        workspacePolicy: resolvedEnabled.runtime.workspacePolicy,
        sandboxMode: "workspace-write",
      }) === null,
      "P300 Allowed Path restriction stays off: no Host-owned Codex sandboxPolicy"
    );

    const claudeSession = {
      cwd: tempAllowedPathDir,
      workspacePolicy: resolvedDisabled.runtime.workspacePolicy,
      options: {
        workspacePolicy: resolvedDisabled.runtime.workspacePolicy,
      },
      permissionMode: "default",
      _permissionSuggestionState: {
        acceptEdits: false,
        addedDirectories: [],
      },
    };
    const pathSensitiveAutoApproval =
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest.call(
        claudeSession,
        {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: {
          file_path: join(allowedDir, "demo.txt"),
        },
        }
      );
    assert(
      pathSensitiveAutoApproval === null,
      "P120 disabled mode must not auto-approve Claude path-sensitive controls from Host allowed paths"
    );
    assert(
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest.call(
        claudeSession,
        {
          subtype: "can_use_tool",
          tool_name: "Read",
        }
      )?.allow === true,
      "P120 disabled mode must preserve provider-native non-path permission control behavior"
    );
  });
});

test("setup reports missing providers without blocking Host onboarding", () => {
  const setupSource = readFileSync(resolve(__dirname, "setup.mjs"), "utf-8");
  assert(
    setupSource.includes("function hasDetectedProvider(detectedCommands)") &&
      setupSource.includes("async function confirmProviderPreflight") &&
      setupSource.includes("No agent provider was detected.") &&
      setupSource.includes("Host setup will continue") &&
      !setupSource.includes("Continue setup without an agent provider?"),
    "setup must explain optional provider availability without adding a Host-onboarding confirmation"
  );
});

await setupThrough(5);
test("P59 session stop cleanup source runs only after successful Host stop", () => {
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");
  const stopRouteStart = serverSource.indexOf(
    'if (req.method === "POST" && path === "/session/stop")'
  );
  const stopRouteEnd = serverSource.indexOf("// ── POST /session/rename", stopRouteStart);
  const stopRouteBody =
    stopRouteStart >= 0 && stopRouteEnd > stopRouteStart
      ? serverSource.slice(stopRouteStart, stopRouteEnd)
      : "";
  const killIndex = stopRouteBody.indexOf("await sessionManager.killSession(session.id)");
  const stopIndex = stopRouteBody.indexOf("await sessionManager.stopSession(session.id)");
  const cleanupIndex = stopRouteBody.indexOf(
    "schedulerService.clearSessionLoopRuntimeState"
  );
  const catchIndex = stopRouteBody.indexOf("} catch (err) {");
  assert(
    killIndex > 0 &&
      stopIndex > 0 &&
      cleanupIndex > killIndex &&
      cleanupIndex > stopIndex &&
      cleanupIndex < catchIndex,
    "P59 Loop runtime cleanup must run inside the success path after killSession/stopSession and before the failed-stop catch path"
  );
});

test("session history schema persists parent_session_id", () => {
  sessionHistoryManager.saveSessionRecord({
    session_id: "history-child-session",
    session_name: "history-child-session-name",
    parent_session_id: "history-parent-session",
    agent_id: "agent-history-parent",
    agent_folder: "/tmp/history-folder-parent",
    runtime: "claude",
    model: "sonnet",
    created_at: "2026-03-24T02:30:00.000Z",
    last_active_at: "2026-03-24T02:35:00.000Z",
  });

  const record = sessionHistoryManager
    .getSessionHistory()
    .find((entry) => entry.session_id === "history-child-session");
  assert(record, "expected child history record");
  assert(
    record.session_name === "history-child-session-name",
    "expected session_name to persist"
  );
  assert(
    record.parent_session_id === "history-parent-session",
    "expected parent_session_id to persist"
  );
});

await setupThrough(9);
test("claude preserves supported stable date-stamped model ids", () => {
  const resolved = resolveAgentRuntimeConfig(tempClaudeLegacyModelDir);
  assert(
    resolved.runtime.model === "claude-sonnet-4-20250514",
    `expected stable Sonnet model, got ${resolved.runtime.model}`
  );
});

await setupThrough(11);
test("claude resolves ACP bracketed model variants to canonical backend models", () => {
  const resolved = resolveAgentRuntimeConfig(tempClaudeContextVariantModelDir);
  assert(
    resolved.runtime.model === "sonnet",
    `expected sonnet[1m] to resolve to canonical sonnet, got ${resolved.runtime.model}`
  );
});

test("claude malformed same-prefix model values stay unsupported", () => {
  for (const malformedModel of ["sonnet bogus", "sonnet_bad", "haiku unknown"]) {
    assert(
      hostConfig.normalizeClaudeModel(malformedModel) === null,
      `expected malformed model ${malformedModel} to normalize to null`
    );
  }
});

await setupThrough(12);
test("switching provider to codex does not inherit a stale Claude model", () => {
  const resolved = resolveAgentRuntimeConfig(tempProviderSwitchDir, {
    provider: "codex",
  });
  assert(
    resolved.runtime.provider === "codex",
    "expected codex provider after override"
  );
  assert(
    resolved.runtime.model === "gpt-5.5",
    "expected codex-safe model after provider switch"
  );
});

test("explicit empty provider overrides fail fast instead of falling back to claude", () => {
  let thrown = null;
  try {
    resolveAgentRuntimeConfig(tempProviderSwitchDir, { provider: "   " });
  } catch (err) {
    thrown = err;
  }
  assert(
    thrown && /provider must be a non-empty string/i.test(thrown.message),
    `unexpected error: ${thrown?.message}`
  );
});

test("explicit unknown provider overrides fail fast instead of falling back to claude", () => {
  let thrown = null;
  try {
    resolveAgentRuntimeConfig(tempProviderSwitchDir, {
      provider: "unknown-provider",
    });
  } catch (err) {
    thrown = err;
  }
  assert(
    thrown && /Unknown provider: unknown-provider/.test(thrown.message),
    `unexpected error: ${thrown?.message}`
  );
});

await setupThrough(17);
await testAsync(
  "P57 Telegram bridge selects Mock adapter per debug-bound session and polls deterministically",
  async () => {
    const realAdapterCalls = [];
    const realAdapter = {
      kind: "real",
      async getBotIdentity() {
        realAdapterCalls.push("getBotIdentity");
        return { id: "1", username: "real_bot" };
      },
      async getUpdates() {
        realAdapterCalls.push("getUpdates");
        return [];
      },
      async sendMessage() {
        realAdapterCalls.push("sendMessage");
      },
    };
    const mockTelegram = new TelegramMockAdapter();
    const mockGetUpdatesCalls = [];
    const originalMockGetUpdates = mockTelegram.getUpdates.bind(mockTelegram);
    mockTelegram.getUpdates = async (args = {}) => {
      mockGetUpdatesCalls.push({ ...args });
      return originalMockGetUpdates(args);
    };
    const binding = {
      host_session_id: "telegram-debug-mock-session",
      host_agent_id: "telegram-debug-mock-agent",
      matrix_room_id: "!telegram-debug-mock:oysterun.local",
      matrix_user_id: "@telegram-debug-mock:oysterun.local",
    };
    const session = {
      id: "telegram-debug-mock-session",
      agentId: "telegram-debug-mock-agent",
      cwd: __dirname,
      provider: "codex",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: "debug-mock-token-not-real",
        allowedUsers: ["."],
      },
    };
    const debugBoundSessions = new Set([session.id]);
    const scheduledPolls = [];
    const deliveries = [];
    const manager = createTelegramBridgeManager({
      adapter: realAdapter,
      selectAdapter: ({ session: candidate, defaultAdapter }) =>
        debugBoundSessions.has(candidate.id) ? mockTelegram : defaultAdapter,
      autoStartPolling: true,
      setTimeoutFn: (...args) => {
        scheduledPolls.push(args);
        return { mockTimer: scheduledPolls.length };
      },
      clearTimeoutFn: () => {},
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({
        messages: [
          {
            seq: 1,
            matrix_event_id: "$telegram-debug-mock-user",
            role: "user",
            text: "hello codex through mock telegram",
            semantic_type: "message.user",
          },
          {
            seq: 2,
            matrix_event_id: "$assistant-debug-mock",
            role: "assistant",
            text: "mock outbound final",
            semantic_type: "message.assistant",
            lifecycle: "provider_response_committed",
            provider_completion_state: "pending_turn_completion",
            source_user_event_id: "$telegram-debug-mock-user",
            provider_turn_id: "telegram-debug-mock-turn",
          },
          {
            seq: 3,
            matrix_event_id: "$telegram-debug-mock-completion",
            role: "control-status",
            text: "Provider turn completed.",
            semantic_type: "session_lifecycle",
            source_user_event_id: "$telegram-debug-mock-user",
            provider_turn_id: "telegram-debug-mock-turn",
            provider_completion_turn_id: "telegram-debug-mock-turn",
            provider_completion_marker:
              "oysterun_provider_complete_message_notification_v1",
            provider_completion_state: "turn_completed",
            provider_completion_status: "completed",
            provider_completion_success: true,
          },
        ],
        sync: { next_after_seq: 3 },
      }),
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-debug-mock-user",
        txn_id: "debug-mock-txn",
        matrix_user_id: binding.matrix_user_id,
      }),
      deliverMatrixUserEvent: async ({ text }) => {
        deliveries.push(text);
        return { delivered: true };
      },
    });

    const started = await manager.ensureSession(session, "debug_mock_bind");
    assert(
      started.adapter_kind === "mock" &&
        manager.runtimeStatus(session.id).adapter_kind === "mock",
      `expected mock adapter status, got ${JSON.stringify(started)}`
    );
    assert(
      realAdapterCalls.length === 0,
      `mock-bound session must not call real Telegram adapter, got ${JSON.stringify(realAdapterCalls)}`
    );
    assert(
      scheduledPolls.length === 0,
      "mock-bound listener must not schedule background polling"
    );

    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "debug-mock-chat",
      text: "hello codex through mock telegram",
      fromId: "debug-owner",
    });
    const poll = await manager.pollSession(session.id, { timeoutSeconds: 0 });
    assert(
      poll.status === "telegram_poll_complete" &&
        poll.processed === 1 &&
        deliveries.includes("hello codex through mock telegram"),
      `expected deterministic mock poll delivery, got ${JSON.stringify({ poll, deliveries })}`
    );
    assert(
      mockGetUpdatesCalls.every((call) => call.timeoutSeconds === 0),
      `mock poll must use zero timeout for priming and explicit poll, got ${JSON.stringify(mockGetUpdatesCalls)}`
    );
    const sent = mockTelegram.getSentMessages();
    const messageOperations = sent.filter(
      (entry) => entry.operation !== "sendChatAction"
    );
    const assistantMessages = messageOperations.filter(
      (entry) => entry.kind === "assistant_message"
    );
    assert(
      assistantMessages.length === 1 &&
        assistantMessages[0].text === "mock outbound final" &&
        assistantMessages[0].operation === "sendMessage",
      `expected outbound capture from same mock adapter, got ${JSON.stringify(sent)}`
    );
  }
);

await testAsync(
  "P57 Telegram bridge disables a second eligible session instead of starting a duplicate listener",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const sessions = new Map();
    const bindings = new Map();
    const buildSession = (index) => ({
      id: `telegram-singleton-session-${index}`,
      agentId: `telegram-singleton-agent-${index}`,
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: `p57-singleton-secret-token-${index}`,
        allowedUsers: ["."],
      },
    });
    const buildBinding = (session) => ({
      host_session_id: session.id,
      host_agent_id: session.agentId,
      matrix_room_id: `!${session.id}:oysterun.local`,
      matrix_user_id: `@${session.id}:oysterun.local`,
    });
    const firstSession = buildSession(1);
    const secondSession = buildSession(2);
    sessions.set(firstSession.id, firstSession);
    sessions.set(secondSession.id, secondSession);
    bindings.set(firstSession.id, buildBinding(firstSession));
    bindings.set(secondSession.id, buildBinding(secondSession));
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      getSession: (sessionId) => sessions.get(sessionId) || null,
      getBinding: (sessionId) => bindings.get(sessionId) || null,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({ messages: [], sync: {} }),
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-singleton",
        txn_id: "telegram-singleton",
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    const started = await manager.ensureSession(firstSession, "first_start");
    const disabled = await manager.ensureSession(secondSession, "second_start");
    const firstStatus = manager.runtimeStatus(firstSession.id);
    const secondStatus = manager.runtimeStatus(secondSession.id);
    assert(
      started.status === "telegram_listener_started" &&
        disabled.status === "telegram_listener_disabled" &&
        disabled.disabled === true &&
        disabled.owner_session_id === firstSession.id &&
        manager.listeners.size === 1,
      `expected second eligible session to be disabled without duplicate listener, got ${JSON.stringify(
        { started, disabled, listener_count: manager.listeners.size }
      )}`
    );
    assert(
      firstStatus.listening === true &&
        firstStatus.status === "telegram_listener_active" &&
        secondStatus.listening === false &&
        secondStatus.status === "telegram_listener_disabled" &&
        secondStatus.disabled === true &&
        secondStatus.owner_session_id === firstSession.id &&
        secondStatus.listener_count === 1,
      `expected runtime status to expose disabled second-session state, got ${JSON.stringify(
        { firstStatus, secondStatus }
      )}`
    );
    const statusText = JSON.stringify(secondStatus);
    assert(
      !statusText.includes("p57-singleton-secret-token") &&
        statusText.includes('"token_redacted":true') &&
        statusText.includes('"allowed_users_redacted":true'),
      "disabled Telegram runtime status must redact bot token and allowed users"
    );

    manager.stopSession(firstSession.id, "owner_stopped");
    const secondStarted = await manager.ensureSession(secondSession, "second_retry");
    assert(
      secondStarted.status === "telegram_listener_started" &&
        manager.listeners.size === 1 &&
        manager.runtimeStatus(secondSession.id).listening === true,
      `expected second session to become eligible after owner stop, got ${JSON.stringify(
        secondStarted
      )}`
    );
  }
);

await testAsync(
  "P57 Telegram bridge primes backlog explicitly and uses positive long-poll timeout for active polling",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const getUpdatesCalls = [];
    const originalGetUpdates = mockTelegram.getUpdates.bind(mockTelegram);
    mockTelegram.getUpdates = async (args = {}) => {
      getUpdatesCalls.push({ ...args });
      return originalGetUpdates(args);
    };
    mockTelegram.queueMessage({
      updateId: 10,
      chatId: "telegram-long-poll",
      text: "primed backlog",
      fromId: "12345",
    });
    const binding = {
      host_session_id: "telegram-long-poll-session",
      host_agent_id: "telegram-long-poll-agent",
      matrix_room_id: "!telegram-long-poll:oysterun.local",
      matrix_user_id: "@telegram-long-poll:oysterun.local",
    };
    const session = {
      id: "telegram-long-poll-session",
      agentId: "telegram-long-poll-agent",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: "p57-long-poll-secret-token",
        allowedUsers: ["."],
      },
    };
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      longPollTimeoutSeconds: 17,
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({ messages: [], sync: {} }),
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-long-poll",
        txn_id: "telegram-long-poll",
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    await manager.ensureSession(session, "long_poll_start");
    await manager.pollSession(session.id);
    const primeCall = getUpdatesCalls[0];
    const activePollCall = getUpdatesCalls[1];
    assert(
      primeCall?.timeoutSeconds === 0 &&
        primeCall?.offset === null &&
        activePollCall?.timeoutSeconds === 17 &&
        activePollCall?.offset === 11,
      `expected timeout 0 only for backlog priming and positive timeout for active poll, got ${JSON.stringify(
        getUpdatesCalls
      )}`
    );
  }
);

await testAsync(
  "P57 Telegram bridge routes double-bang, bang, and slash commands without leaking Telegram addressing",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const binding = {
      host_session_id: "telegram-session-3",
      host_agent_id: "telegram-agent-3",
      matrix_room_id: "!telegram-session-3:oysterun.local",
      matrix_user_id: "@telegram-human-3:oysterun.local",
    };
    const session = {
      id: "telegram-session-3",
      agentId: "telegram-agent-3",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: true,
        botToken: "p57-runtime-secret-token-3",
        allowedUsers: ["."],
      },
    };
    const actions = [];
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({ messages: [], sync: {} }),
      interruptSession: async () => actions.push({ step: "interrupt" }),
      runTerminalCommand: async ({ command }) => {
        actions.push({ step: "terminal", command });
        return {
          status: "terminal_started",
          exec_id: "p57-telegram-terminal-exec",
          terminal_exec_id: "p57-telegram-terminal-exec",
        };
      },
      commitMatrixUserMessage: async ({ text }) => {
        actions.push({ step: "matrix_commit", text });
        return {
          event_id: `$event-${actions.length}`,
          txn_id: `txn-${actions.length}`,
          matrix_user_id: binding.matrix_user_id,
        };
      },
      deliverMatrixUserEvent: async ({ text }) => {
        actions.push({ step: "provider_delivery", text });
        return { delivered: true };
      },
    });

    await manager.ensureSession(session, "test_start");
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-chat-3",
      text: "!! replacement prompt",
      fromId: "777",
    });
    mockTelegram.queueMessage({
      updateId: 2,
      chatId: "telegram-chat-3",
      text: "! pwd",
      fromId: "777",
    });
    await manager.pollSession(session.id);
    const confirmation = mockTelegram
      .getSentMessages()
      .find((entry) => entry.kind === "terminal_confirmation");
    const runCallback =
      confirmation?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
    assert(
      confirmation?.operation === "sendMessage" &&
        confirmation.text.includes("Run terminal command?") &&
        confirmation.text.includes("<code>pwd</code>") &&
        typeof runCallback === "string" &&
        runCallback.startsWith("telegram_terminal_run:"),
      `expected CTB-style terminal confirmation buttons, got ${JSON.stringify(
        confirmation
      )}`
    );
    mockTelegram.queueCallback({
      updateId: 3,
      chatId: "telegram-chat-3",
      data: runCallback,
      fromId: "777",
      messageId: confirmation.message_id,
    });
    mockTelegram.queueMessage({
      updateId: 4,
      chatId: "telegram-chat-3",
      text: "/status@oysterun_test_bot now",
      fromId: "777",
    });
    await manager.pollSession(session.id);

    assert(
      JSON.stringify(actions) ===
        JSON.stringify([
          { step: "interrupt" },
          { step: "matrix_commit", text: "replacement prompt" },
          { step: "provider_delivery", text: "replacement prompt" },
          { step: "terminal", command: "pwd" },
          { step: "matrix_commit", text: "/status now" },
          { step: "provider_delivery", text: "/status now" },
        ]),
      `unexpected Telegram command routing actions: ${JSON.stringify(actions)}`
    );
  }
);

await testAsync(
  "P57PostFix1 Telegram bridge sends one box per assistant message, merged tool overview, and no provider-complete text",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const binding = {
      host_session_id: "telegram-p57pf1-session",
      host_agent_id: "telegram-p57pf1-agent",
      matrix_room_id: "!telegram-p57pf1:oysterun.local",
      matrix_user_id: "@telegram-p57pf1:oysterun.local",
    };
    const session = {
      id: "telegram-p57pf1-session",
      agentId: "telegram-p57pf1-agent",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: true,
        botToken: "p57pf1-runtime-secret-token",
        allowedUsers: ["."],
      },
    };
    const transcriptBatches = [
      [
        {
          seq: 1,
          matrix_event_id: "$telegram-p57pf1-user",
          role: "user",
          text: "start progressive turn",
          semantic_type: "message.user",
        },
        {
          seq: 2,
          matrix_event_id: "$tool-call",
          semantic_type: "tool.call",
          message_type: "tool",
          tool_name: "Bash",
          tool_call_id: "tool-1",
          text: "pwd",
          source_user_event_id: "$telegram-p57pf1-user",
          provider_turn_id: "telegram-p57pf1-turn",
        },
        {
          seq: 3,
          matrix_event_id: "$assistant-progress-1",
          role: "assistant",
          semantic_type: "message.assistant",
          lifecycle: "provider_response_committed",
          provider_completion_state: "pending_turn_completion",
          source_user_event_id: "$telegram-p57pf1-user",
          provider_turn_id: "telegram-p57pf1-turn",
          text: "Working **now** with [report](https://example.com)",
        },
      ],
      [
        {
          seq: 4,
          matrix_event_id: "$tool-result",
          semantic_type: "tool.result",
          message_type: "tool",
          tool_name: "Bash",
          tool_call_id: "tool-1",
          text: "ok",
          source_user_event_id: "$telegram-p57pf1-user",
          provider_turn_id: "telegram-p57pf1-turn",
        },
        {
          seq: 5,
          matrix_event_id: "$assistant-progress-2",
          role: "assistant",
          semantic_type: "message.assistant",
          lifecycle: "provider_response_committed",
          provider_completion_state: "pending_turn_completion",
          source_user_event_id: "$telegram-p57pf1-user",
          provider_turn_id: "telegram-p57pf1-turn",
          text: "Still `running`",
        },
      ],
      [
        {
          seq: 6,
          matrix_event_id: "$assistant-final",
          role: "assistant",
          semantic_type: "message.assistant",
          lifecycle: "provider_response_committed",
          provider_completion_state: "pending_turn_completion",
          source_user_event_id: "$telegram-p57pf1-user",
          provider_turn_id: "telegram-p57pf1-turn",
          text: "Done ✅ [report](https://example.com)",
        },
        {
          seq: 7,
          matrix_event_id: "$provider-complete",
          role: "control-status",
          semantic_type: "session_lifecycle",
          text: "[tool] Provider turn completed.",
          source_user_event_id: "$telegram-p57pf1-user",
          provider_turn_id: "telegram-p57pf1-turn",
          provider_completion_turn_id: "telegram-p57pf1-turn",
          provider_completion_marker:
            "oysterun_provider_complete_message_notification_v1",
          provider_completion_state: "turn_completed",
          provider_completion_status: "completed",
          provider_completion_success: true,
        },
      ],
    ];
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => {
        const messages = transcriptBatches.shift() || [];
        return {
          messages,
          sync: {
            next_after_seq: messages.length ? messages.at(-1).seq : 0,
          },
        };
      },
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-p57pf1-user",
        txn_id: "telegram-p57pf1-txn",
        matrix_user_id: binding.matrix_user_id,
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    await manager.ensureSession(session, "p57pf1_start");
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-p57pf1-chat",
      text: "start progressive turn",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });

    const operations = mockTelegram.getSentMessages();
    const messageOperations = operations.filter(
      (entry) => entry.operation !== "sendChatAction"
    );
    assert(
      JSON.stringify(
        messageOperations.map((entry) => [entry.operation, entry.kind])
      ) ===
        JSON.stringify([
          ["sendMessage", "tool_overview"],
          ["sendMessage", "assistant_message"],
          ["editMessageText", "tool_overview"],
          ["sendMessage", "assistant_message"],
          ["sendMessage", "assistant_message"],
          ["deleteMessage", "tool_overview"],
        ]),
      `unexpected Telegram operation sequence: ${JSON.stringify(operations)}`
    );
    const allText = messageOperations.map((entry) => entry.text || "").join("\n");
    assert(
      allText.includes("⚙️ <b>Tools</b>") &&
        allText.includes("▶️ Bash...") &&
        allText.includes("✓ Bash") &&
        allText.includes("<b>now</b>") &&
        allText.includes("<code>running</code>") &&
        allText.includes('<a href="https://example.com">report</a>') &&
        allText.includes("Done ✅") &&
        !allText.includes("[tool] Provider turn completed.") &&
        !allText.includes("[tool]"),
      `expected CTB-style formatted output without provider-complete/tool spam, got ${JSON.stringify(
        operations
      )}`
    );
    const assistantMessages = messageOperations.filter(
      (entry) => entry.kind === "assistant_message"
    );
    assert(
      assistantMessages.length === 3 &&
        assistantMessages.every(
          (entry) => entry.operation === "sendMessage" && entry.final === false
        ),
      `expected each assistant event to retain its own Telegram message box, got ${JSON.stringify(
        assistantMessages
      )}`
    );
  }
);

await testAsync(
  "P325 Telegram bridge scopes each assistant message to the current Telegram turn and stops typing on completion",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    const binding = {
      host_session_id: "telegram-p325-turn-session",
      host_agent_id: "telegram-p325-turn-agent",
      matrix_room_id: "!telegram-p325-turn:oysterun.local",
      matrix_user_id: "@telegram-p325-turn:oysterun.local",
    };
    const session = {
      id: "telegram-p325-turn-session",
      agentId: "telegram-p325-turn-agent",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: "p325-turn-secret-token",
        allowedUsers: ["."],
      },
    };
    const scheduledTimers = [];
    const clearedTimers = [];
    const transcriptMessages = [
      {
        seq: 1,
        matrix_event_id: "$p325-old-assistant",
        role: "assistant",
        text: "Telegram setup done should not leak",
        semantic_type: "message.assistant",
      },
      {
        seq: 2,
        matrix_event_id: "$telegram-p325-user",
        role: "user",
        text: "Tesla updates",
        semantic_type: "message.user",
      },
      {
        seq: 3,
        matrix_event_id: "$p325-current-progress",
        role: "assistant",
        text: "Working on Tesla updates",
        semantic_type: "message.assistant",
        lifecycle: "provider_response_committed",
        provider_completion_state: "pending_turn_completion",
        source_user_event_id: "$telegram-p325-user",
        provider_turn_id: "p325-provider-turn",
      },
      {
        seq: 4,
        matrix_event_id: "$p325-current-final",
        role: "assistant",
        text: "Tesla weekly update complete",
        semantic_type: "message.assistant",
        lifecycle: "provider_response_committed",
        provider_completion_state: "pending_turn_completion",
        source_user_event_id: "$telegram-p325-user",
        provider_turn_id: "p325-provider-turn",
      },
      {
        seq: 5,
        matrix_event_id: "$p325-current-completion",
        role: "control-status",
        text: "Provider turn completed.",
        semantic_type: "session_lifecycle",
        source_user_event_id: "$telegram-p325-user",
        provider_turn_id: "p325-provider-turn",
        provider_completion_turn_id: "p325-provider-turn",
        provider_completion_marker:
          "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "turn_completed",
        provider_completion_status: "completed",
        provider_completion_success: true,
      },
    ];
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      setTimeoutFn: (callback, delayMs) => {
        const timer = { callback, delayMs, id: scheduledTimers.length + 1 };
        scheduledTimers.push(timer);
        return timer;
      },
      clearTimeoutFn: (timer) => {
        clearedTimers.push(timer);
      },
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async ({ afterSeq }) => ({
        messages: transcriptMessages.filter((message) => message.seq > afterSeq),
        sync: { next_after_seq: 5 },
      }),
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-p325-user",
        txn_id: "telegram-p325-txn",
        matrix_user_id: binding.matrix_user_id,
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
    });

    await manager.ensureSession(session, "p325_turn_start");
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-p325-chat",
      text: "Tesla updates",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    const operations = mockTelegram.getSentMessages();
    const visibleTexts = operations
      .filter((entry) => entry.operation !== "sendChatAction")
      .map((entry) => entry.text || "");
    assert(
      !visibleTexts.some((text) => text.includes("Telegram setup done")) &&
        visibleTexts.some((text) => text.includes("Working on Tesla updates")) &&
        visibleTexts.some((text) => text.includes("Tesla weekly update complete")),
      `expected current-turn output only, got ${JSON.stringify(operations)}`
    );
    assert(
      operations.some((entry) => entry.operation === "sendChatAction") &&
        operations.some(
          (entry) =>
            entry.operation === "sendMessage" &&
            entry.kind === "assistant_message"
        ) &&
        manager.listeners.get(session.id)?.outboundTurnActive === false &&
        manager.listeners.get(session.id)?.typingIndicator?.active === false &&
        clearedTimers.includes(scheduledTimers[0]),
      `expected completion to stop Telegram typing and clear outbound turn, got ${JSON.stringify({
        operations,
        status: manager.runtimeStatus(session.id),
        clearedTimers,
        scheduledTimers,
      })}`
    );
  }
);

await testAsync(
  "P116 Telegram typing controller is idempotent, excludes local controls, and stops on fatal chat errors",
  async () => {
    const mockTelegram = new TelegramMockAdapter();
    let failTyping = false;
    const originalSendChatAction = mockTelegram.sendChatAction.bind(mockTelegram);
    mockTelegram.sendChatAction = async (args) => {
      if (failTyping) {
        throw new Error("Forbidden: bot was blocked by the user");
      }
      return originalSendChatAction(args);
    };
    const binding = {
      host_session_id: "telegram-p116-fatal-session",
      host_agent_id: "telegram-p116-fatal-agent",
      matrix_room_id: "!telegram-p116-fatal:oysterun.local",
      matrix_user_id: "@telegram-p116-fatal:oysterun.local",
    };
    const session = {
      id: "telegram-p116-fatal-session",
      agentId: "telegram-p116-fatal-agent",
      cwd: __dirname,
      provider: "claude",
      alive: true,
      telegramConfig: {
        enabled: true,
        sendToolMessages: false,
        botToken: "p116-fatal-secret-token",
        allowedUsers: ["."],
      },
    };
    const scheduledTimers = [];
    const manager = createTelegramBridgeManager({
      adapter: mockTelegram,
      autoStartPolling: false,
      setTimeoutFn: (callback, delayMs) => {
        const timer = { callback, delayMs, id: scheduledTimers.length + 1 };
        scheduledTimers.push(timer);
        return timer;
      },
      clearTimeoutFn: () => {},
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({ messages: [], sync: {} }),
      commitMatrixUserMessage: async () => ({
        event_id: "$telegram-p116-fatal-user",
        txn_id: "telegram-p116-fatal-txn",
        matrix_user_id: binding.matrix_user_id,
      }),
      deliverMatrixUserEvent: async () => ({ delivered: true }),
      runTerminalCommand: async () => ({
        started: true,
        exec_id: "p116-fatal-terminal-exec",
        terminal_exec_id: "p116-fatal-terminal-exec",
      }),
    });

    await manager.ensureSession(session, "p116_fatal_start");
    mockTelegram.queueMessage({
      updateId: 1,
      chatId: "telegram-p116-fatal-chat",
      text: "!pwd",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    assert(
      mockTelegram
        .getSentMessages()
        .every((entry) => entry.operation !== "sendChatAction"),
      `terminal confirmation must not start provider typing, got ${JSON.stringify(
        mockTelegram.getSentMessages()
      )}`
    );

    mockTelegram.clear();
    mockTelegram.queueMessage({
      updateId: 2,
      chatId: "telegram-p116-fatal-chat",
      text: "first provider request",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    mockTelegram.queueMessage({
      updateId: 3,
      chatId: "telegram-p116-fatal-chat",
      text: "second provider request",
      fromId: "owner",
    });
    await manager.pollSession(session.id, { timeoutSeconds: 0 });
    assert(
      mockTelegram
        .getSentMessages()
        .filter((entry) => entry.operation === "sendChatAction").length === 1 &&
        scheduledTimers.length === 1,
      `typing controller must be idempotent across repeated provider delivery, got ${JSON.stringify({
        operations: mockTelegram.getSentMessages(),
        scheduledTimers,
      })}`
    );

    failTyping = true;
    await scheduledTimers[0].callback();
    const state = manager.listeners.get(session.id);
    // The timer callback starts the tick without returning its promise.
    await waitForCondition(
      "fatal typing stop",
      () => state?.typingIndicator?.active === false,
      1000
    );
    assert(
      state?.typingIndicator?.active === false &&
        String(state?.typingIndicator?.fatalError || "").includes("bot was blocked"),
      `fatal Telegram chat errors must stop typing loop, got ${JSON.stringify(
        state?.typingIndicator
      )}`
    );
  }
);

await setupThrough(20);
test("SessionManager product adapters exclude mock and fail closed", () => {
  const { manager } = createManagedSessionManager();
  assert(
    manager.adapters.has("claude") && manager.adapters.has("codex"),
    "expected product adapters for claude and codex"
  );
  assert(!manager.adapters.has("mock"), "mock adapter must not be registered");

  let adapterError = null;
  try {
    manager.getAdapter("mock");
  } catch (err) {
    adapterError = err;
  }
  assert(
    adapterError?.message === "Unknown provider: mock",
    `expected mock adapter lookup to fail closed, got ${adapterError?.message}`
  );

  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-mock-closed-"));
  try {
    let startError = null;
    try {
      manager.start({
        agentId: "mock-closed-agent",
        cwd: tempDir,
        provider: "mock",
        sessionId: "mock-closed-session",
      });
    } catch (err) {
      startError = err;
    }
    assert(
      startError?.message === "Unknown provider: mock",
      `expected mock session start to fail closed, got ${startError?.message}`
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("SessionManager copies explicitly required product skills before provider start", () => {
  const { manager, claude } = createManagedSessionManager({
    productSkillRoots: boundaryProductSkillRootsWithMirror(),
  });
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-product-skill-copy-"));
  try {
    const session = manager.start({
      agentId: "product-skill-agent",
      cwd: tempDir,
      provider: "claude",
      sessionId: "product-skill-session",
      requiredProductSkills: ["oysterun-mail", "oysterun-website"],
    });

    const mailSkillPath = join(
      tempDir,
      ".claude",
      "skills",
      "oysterun-mail",
      "SKILL.md"
    );
    const mailHelperPath = join(
      tempDir,
      ".claude",
      "skills",
      "oysterun-mail",
      "scripts",
      "oysterun_mail.mjs"
    );
    const legacyMailHelperPath = join(
      tempDir,
      ".claude",
      "skills",
      "oysterun-mail",
      "scripts",
      "send_mail.mjs"
    );
    const websiteSkillPath = join(
      tempDir,
      ".claude",
      "skills",
      "oysterun-website",
      "SKILL.md"
    );

    assert(existsSync(mailSkillPath), "expected oysterun-mail SKILL.md copy");
    assert(existsSync(mailHelperPath), "expected oysterun-mail CLI helper copy");
    // P353 (Owner Q4): the direct-Host send_mail.mjs helper is no longer shipped.
    assert(
      !existsSync(legacyMailHelperPath),
      "removed send_mail.mjs helper must not be copied"
    );
    assert(
      existsSync(websiteSkillPath),
      "expected oysterun-website SKILL.md copy"
    );
    assert(
      !existsSync(join(tempDir, ".claude", "skills", "send-telegram")),
      "development-only skills must not be copied as product skills"
    );
    assert(
      readFileSync(mailSkillPath, "utf8") ===
        readFileSync(join(__dirname, "..", "skills", "oysterun-mail", "SKILL.md"), "utf8"),
      "copied skill must equal its canonical source"
    );
    assert(
      session.productSkillCopyContract ===
        "p54_product_skill_source_of_truth_split_v1",
      `unexpected copy contract ${session.productSkillCopyContract}`
    );
    assert(
      JSON.stringify(session.requiredProductSkills) ===
        JSON.stringify(["oysterun-mail", "oysterun-website"]),
      `unexpected required skills ${JSON.stringify(session.requiredProductSkills)}`
    );
    assert(
      claude.starts.length === 1 &&
        existsSync(mailSkillPath) &&
        existsSync(websiteSkillPath),
      "product skills must be copied before provider start is recorded"
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("SessionManager fails closed for unknown product skills and mirror drift", () => {
  const { manager } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-product-skill-unknown-"));
  try {
    let unknownError = null;
    try {
      manager.start({
        agentId: "unknown-product-skill-agent",
        cwd: tempDir,
        provider: "claude",
        sessionId: "unknown-product-skill-session",
        requiredProductSkills: ["send-telegram"],
      });
    } catch (err) {
      unknownError = err;
    }
    assert(
      unknownError?.code === "PRODUCT_SKILL_REQUIREMENT_ERROR" &&
        unknownError?.reason === "unknown_required_product_skill",
      `expected unknown product skill to fail closed, got ${unknownError?.message}`
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const fixtureRoot = mkdtempSync(join(tmpdir(), "oysterun-product-skill-drift-"));
  const sourceRoot = join(fixtureRoot, "skills");
  const codexMirrorRoot = join(fixtureRoot, ".codex", "skills");
  const hostAssetRoot = join(fixtureRoot, "host-service", "assets", "product-skills");
  const agentFolder = join(fixtureRoot, "agent");
  try {
    mkdirSync(agentFolder, { recursive: true });
    for (const skillName of P54_PRODUCT_SKILLS) {
      for (const root of [sourceRoot, codexMirrorRoot, hostAssetRoot]) {
        const skillDir = join(root, skillName);
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(
          join(skillDir, "SKILL.md"),
          buildProductSkillFixtureSource(skillName, "fixture source")
        );
      }
    }
    writeFileSync(
      join(codexMirrorRoot, "oysterun-mail", "SKILL.md"),
      buildProductSkillFixtureSource("oysterun-mail", "stale mirror")
    );

    const claude = createRecordingClaudeAdapter();
    const codex = createRecordingCodexAdapter();
    const driftManager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claude.adapter,
      codexAdapter: codex.adapter,
      productSkillRoots: {
        sourceRoot,
        codexMirrorRoot,
        hostAssetRoot,
      },
    });
    let driftError = null;
    try {
      driftManager.start({
        agentId: "drift-product-skill-agent",
        cwd: agentFolder,
        provider: "claude",
        sessionId: "drift-product-skill-session",
        requiredProductSkills: ["oysterun-mail"],
      });
    } catch (err) {
      driftError = err;
    }
    assert(
      driftError?.code === "PRODUCT_SKILL_REQUIREMENT_ERROR" &&
        driftError?.reason === "product_skill_mirror_drift",
      `expected product skill mirror drift to fail closed, got ${driftError?.message}`
    );
    assert(
      claude.starts.length === 0,
      "provider start must not run when product skill mirrors drift"
    );
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("SessionManager fails closed for unowned Oysterun provider skill folders", () => {
  const { manager, claude } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-p88-unowned-"));
  try {
    const unownedRoot = join(tempDir, ".claude", "skills", "Oysterun");
    mkdirSync(unownedRoot, { recursive: true });
    writeFileSync(join(unownedRoot, "SKILL.md"), "# Oysterun\n\nmanual skill\n");
    let installError = null;
    try {
      manager.start({
        agentId: "p88-unowned-agent",
        cwd: tempDir,
        provider: "claude",
        sessionId: "p88-unowned-session",
        installOysterunSkills: true,
      });
    } catch (err) {
      installError = err;
    }
    assert(
      installError?.code === "PRODUCT_SKILL_REQUIREMENT_ERROR" &&
        installError?.reason === "existing_unowned_oysterun_skill_set",
      `expected unowned aggregate skill set to fail closed, got ${installError?.reason}`
    );
    assert(
      claude.starts.length === 0,
      "provider start must not run when an unowned aggregate skill set exists"
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

// P111 trust-write tests were replaced by P760 (Owner decision A, 2026-12-05): the provider records
// folder trust itself; see test-p760-provider-records-trust.mjs.

await testAsync(
  "SessionManager allows multiple live sessions under one agent",
  async () => {
    const { manager } = createManagedSessionManager();
    const tempDir = mkdtempSync(join(tmpdir(), "oysterun-multi-session-"));

    const first = manager.start({
      agentId: "multi-agent",
      cwd: tempDir,
      provider: "claude",
      sessionId: "multi-session-1",
    });
    const second = manager.start({
      agentId: "multi-agent",
      cwd: tempDir,
      provider: "claude",
      sessionId: "multi-session-2",
    });

    const liveSessions = manager.getAgentSessions("multi-agent");
    assert(first.id !== second.id, "expected distinct session ids");
    assert(
      liveSessions.length === 2,
      `expected 2 live sessions, got ${liveSessions.length}`
    );
    assert(
      manager.agentSessions.get("multi-agent") instanceof Set,
      "agentSessions should store a Set"
    );
    assert(
      manager.agentSessions.get("multi-agent").size === 2,
      "agentSessions set should contain both session ids"
    );

    await manager.stopSession(first.id);
    const remaining = manager.getAgentSessions("multi-agent");
    assert(
      remaining.length === 1,
      `expected 1 remaining session, got ${remaining.length}`
    );
    assert(
      remaining[0].id === second.id,
      "expected the second session to remain alive"
    );

    rmSync(tempDir, { recursive: true, force: true });
  }
);

await testAsync(
  "SessionManager keeps provider-backed stop and kill delegated to adapters",
  async () => {
    class FakeSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
      }
    }

    class CountingAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.stopCalls = [];
        this.killCalls = [];
      }

      startSession(opts) {
        return new FakeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      stopSession(session) {
        this.stopCalls.push(session.id);
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      killSession(session) {
        this.killCalls.push(session.id);
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      supportsResume() {
        return true;
      }
    }

    const fakeClaudeAdapter = new CountingAdapter("claude");
    const fakeCodexAdapter = new CountingAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
    });
    const tempDir = mkdtempSync(join(tmpdir(), "oysterun-provider-stop-"));
    try {
      manager.start({
        agentId: "provider-stop-agent",
        cwd: tempDir,
        provider: "claude",
        sessionId: "provider-backed-stop-session",
      });
      manager.start({
        agentId: "provider-kill-agent",
        cwd: tempDir,
        provider: "claude",
        sessionId: "provider-backed-kill-session",
      });

      await manager.stopSession("provider-backed-stop-session");
      await manager.killSession("provider-backed-kill-session");

      assert(
        JSON.stringify(fakeClaudeAdapter.stopCalls) ===
          JSON.stringify(["provider-backed-stop-session"]),
        `expected provider-backed stop to call adapter stopSession, got ${JSON.stringify(
          fakeClaudeAdapter.stopCalls
        )}`
      );
      assert(
        JSON.stringify(fakeClaudeAdapter.killCalls) ===
          JSON.stringify(["provider-backed-kill-session"]),
        `expected provider-backed kill to call adapter killSession, got ${JSON.stringify(
          fakeClaudeAdapter.killCalls
        )}`
      );
      assert(
        manager.getSession("provider-backed-stop-session") === null &&
          manager.getSession("provider-backed-kill-session") === null,
        "provider-backed stop/kill should still remove sessions through provider exit"
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
);

test("SessionManager getSession returns the exact live session by session id", () => {
  const { manager } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-get-session-"));

  const first = manager.start({
    agentId: "lookup-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "lookup-session-1",
  });
  const second = manager.start({
    agentId: "lookup-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "lookup-session-2",
  });

  assert(
    manager.getSession(first.id) === first,
    "expected first session lookup to match"
  );
  assert(
    manager.getSession(second.id) === second,
    "expected second session lookup to match"
  );
  assert(
    manager.getAgentSession("lookup-agent") === second,
    "compatibility helper should return newest live session"
  );

  rmSync(tempDir, { recursive: true, force: true });
});

test("SessionManager rejects duplicate live session names", () => {
  const { manager } = createManagedSessionManager();
  const tempDir = mkdtempSync(
    join(tmpdir(), "oysterun-duplicate-session-name-")
  );

  manager.start({
    agentId: "duplicate-name-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "duplicate-name-session-1",
    sessionName: "duplicate-session-name",
  });

  let threw = false;
  try {
    manager.start({
      agentId: "duplicate-name-agent",
      cwd: tempDir,
      provider: "claude",
      sessionId: "duplicate-name-session-2",
      sessionName: "duplicate-session-name",
    });
  } catch (err) {
    threw =
      err.message ===
      "Session name duplicate-session-name is already in use by another session";
  }

  assert(threw, "expected duplicate live session name to be rejected");
  rmSync(tempDir, { recursive: true, force: true });
});

test("retained names block starts and renames case-insensitively and exclude the resumed identity", () => {
  const { manager } = createManagedSessionManager();
  const folder = mkdtempSync(join(tmpdir(), "p735-history-"));
  const id = randomUUID();
  const name = "Retained-" + id;
  sessionHistoryManager.saveSessionRecord({ session_id: id, session_name: name, agent_id: "p735", agent_folder: folder });
  try {
    assert(manager.hasSessionName(name.toUpperCase()));
    assert(!manager.hasSessionName(name, { excludeSessionId: id }));
    const options = { agentId: "p735", cwd: folder, provider: "claude" };
    assertThrows(() => manager.start({ ...options, sessionName: name.toLowerCase() }), /already in use/);
    const live = manager.start({ ...options, sessionName: "Live-" + id });
    assertThrows(() => manager.renameSession(live.id, name.toLowerCase()), /already in use/);
  } finally {
    sessionHistoryManager.deleteSessionRecord(id);
    rmSync(folder, { recursive: true, force: true });
  }
});

test("SessionManager renameSession allows a same-name no-op and rejects duplicate live names", () => {
  const { manager } = createManagedSessionManager();
  const tempDir = mkdtempSync(
    join(tmpdir(), "oysterun-rename-session-conflict-")
  );

  const first = manager.start({
    agentId: "rename-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "rename-session-same",
    sessionName: "same-name",
  });
  manager.start({
    agentId: "rename-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "rename-session-other",
    sessionName: "other-name",
  });

  const sameNameResult = manager.renameSession(first.id, "same-name");
  assert(
    sameNameResult.changed === false,
    "expected same-name rename to be treated as a no-op"
  );

  let threw = false;
  try {
    manager.renameSession(first.id, "other-name");
  } catch (err) {
    threw =
      err.message ===
      "Session name other-name is already in use by another session";
  }
  assert(threw, "expected duplicate rename to be rejected");

  rmSync(tempDir, { recursive: true, force: true });
});

test("SessionManager sendToSession targets only the requested live session", () => {
  const { manager, claude } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-send-session-"));

  const first = manager.start({
    agentId: "send-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "send-session-1",
  });
  manager.start({
    agentId: "send-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "send-session-2",
  });

  manager.sendToSession(first.id, "user-1", "User", "hello");

  assert(claude.sentMessages.length === 1, "expected exactly one sent message");
  assert(
    claude.sentMessages[0].sessionId === first.id,
    "message should target the selected session"
  );
  assert(
    claude.sentMessages[0].text === "[User]: hello",
    "message text should be attributed"
  );

  rmSync(tempDir, { recursive: true, force: true });
});

test("SessionManager sendToSession reuses a repeated client message id for idempotent sends", () => {
  const { manager, claude } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-send-idempotent-"));

  const session = manager.start({
    agentId: "send-idempotent-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "send-idempotent-session-1",
  });

  const first = manager.sendToSession(
    session.id,
    "user-1",
    "User",
    "hello again",
    {
      messageId: "client-message-1",
    }
  );
  const second = manager.sendToSession(
    session.id,
    "user-1",
    "User",
    "hello again",
    {
      messageId: "client-message-1",
    }
  );

  assert(
    first.id === "client-message-1",
    `expected stable message id, got ${first.id}`
  );
  assert(
    second.id === "client-message-1",
    `expected repeated send to reuse message id, got ${second.id}`
  );
  assert(
    first === second,
    "expected repeated idempotent send to return the existing outbox message"
  );
  assert(
    claude.sentMessages.length === 1,
    `expected one provider dispatch after idempotent resend, got ${claude.sentMessages.length}`
  );

  rmSync(tempDir, { recursive: true, force: true });
});

test("SessionManager supplies host provider turn id when adapter has no native turn id", () => {
  const { manager } = createManagedSessionManager();
  const session = {
    id: "routec-host-provider-turn-session",
    agentId: "routec-host-provider-turn-agent",
    provider: "claude",
    _activeOutboxMessageId: "routec-host-provider-turn-message",
    _activeOutboxProgressSeen: false,
    _outbox: [
      {
        id: "routec-host-provider-turn-message",
        state: "dispatching",
        providerRuntimeEventIndex: 0,
        providerTurnId: null,
        providerTurnIdKind: null,
        routeCMatrixDelivery: {
          host_session_id: "routec-host-provider-turn-session",
          matrix_room_id: "!routec-host-provider-turn:oysterun.local",
          source_user_event_id: "$routec-host-provider-turn-source",
          provider_id: "claude",
          semantic_type: "message.assistant",
        },
      },
    ],
  };

  const assistant = {
    type: "message.assistant",
    provider: "claude",
    text: "Claude stream-json does not expose a native provider turn id.",
  };
  manager.noteOutboxProgress(session, assistant);
  const generatedProviderTurnId =
    assistant.routec_matrix_delivery.provider_turn_id;
  assert(
    /^routec_host_provider_turn_[0-9a-f]{32}$/.test(
      generatedProviderTurnId
    ),
    `expected host-generated provider_turn_id, got ${generatedProviderTurnId}`
  );
  assert(
    assistant.routec_matrix_delivery.provider_turn_id_kind ===
      "host_generated_provider_turn_id",
    `expected host-generated provider_turn_id_kind, got ${assistant.routec_matrix_delivery.provider_turn_id_kind}`
  );
  assert(
    assistant.routec_matrix_delivery.provider_runtime_event_index === 1,
    "host-generated provider turn id must still preserve runtime event ordinal"
  );

  const completed = {
    type: "turn.completed",
    provider: "claude",
  };
  manager.noteOutboxProgress(session, completed);
  assert(
    completed.routec_matrix_delivery.provider_turn_id ===
      generatedProviderTurnId,
    "turn.completed should reuse the same host-generated provider_turn_id"
  );
  assert(
    completed.routec_matrix_delivery.provider_turn_id_kind ===
      "host_generated_provider_turn_id",
    "turn.completed should preserve host-generated provider_turn_id_kind"
  );
});

await testAsync(
  "SessionManager classifies Codex failed turn with no assistant output as visible provider no-output failure",
  async () => {
    class FailedNoOutputSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class FailedNoOutputAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new FailedNoOutputSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
        // A real provider reports turn events after the send returns.
        setImmediate(() => {
        session.emit("event", {
          type: "session.notice",
          provider: this.providerId,
          subtype: "turn.started",
          payload: {
            turn: {
              id: "p162-codex-failed-no-output-turn",
            },
          },
        });
        if (this.scenario === "runtime_error") {
          session.emit("event", {
            type: "runtime.error",
            provider: this.providerId,
            error: this.errorText,
          });
          return;
        }
        session.emit("event", {
          type: "turn.completed",
          provider: this.providerId,
          status: "failed",
        });
        });
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const codexAdapter = new FailedNoOutputAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: new FailedNoOutputAdapter("claude"),
      codexAdapter,
      providerTrust: createNoopProviderTrust(),
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p162-codex-failed-no-output-")
    );
    const hostSessionId = "p162-codex-failed-no-output-session";
    const matrixRoomId = "!p162-codex-failed-no-output:oysterun.local";
    const matrixUserId = "@p162-codex-failed-no-output:oysterun.local";
    const serverEventId = "$p162-codex-failed-no-output-event";

    manager.start({
      agentId: "p162-codex-failed-no-output-agent",
      cwd: tempRouteCDir,
      provider: "codex",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId,
      matrixRoomId,
      txnId: "p162-codex-failed-no-output-txn",
      serverEventId,
      text: "P162 Codex failed turn with no output",
    });

    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId,
      txnId: "p162-codex-failed-no-output-txn",
      text: "P162 Codex failed turn with no output",
      nickname: "Host Owner",
    });
    await new Promise((resolveTick) => setImmediate(resolveTick));

    assert(delivery.delivered === true, "expected Codex delivery to enqueue");
    assert(
      codexAdapter.sentMessages.length === 1,
      "expected prompt to reach Codex adapter once"
    );

    const failedMessage = manager
      .getOutboxSnapshot(hostSessionId)
      .find((message) => message.state === "failed");
    assert(failedMessage, "expected failed Codex no-output outbox message");
    assert(
      failedMessage.ambiguity_reason === "provider_turn_failed_without_output",
      `expected provider no-output ambiguity reason, got ${failedMessage.ambiguity_reason}`
    );
    assert(
      failedMessage.error ===
        "The provider turn failed before producing a response. This session may be stale or the provider runtime may be unavailable. Start a new session or re-authenticate the provider, then try again.",
      `unexpected failed message copy: ${failedMessage.error}`
    );

    const completedEvent = runtimeEvents.find(
      (event) => event.type === "turn.completed" && event.provider === "codex"
    );
    assert(completedEvent, "expected Codex failed completion event");
    assert(
      completedEvent.failure_classification ===
        "provider_turn_failed_without_output",
      `expected no-output classification, got ${completedEvent.failure_classification}`
    );
    assert(
      completedEvent.last_agent_message_present === false,
      "failed no-output completion must preserve last_agent_message_present=false"
    );
    assert(
      completedEvent.agent_turn_started === true &&
        completedEvent.provider_started_for_target_event === true,
      "failed no-output completion must preserve provider turn-start proof"
    );
    assert(
      completedEvent.routec_matrix_delivery?.provider_turn_id ===
        "p162-codex-failed-no-output-turn",
      `expected provider turn id on delivery, got ${JSON.stringify(
        completedEvent.routec_matrix_delivery
      )}`
    );
    assert(
      completedEvent.routec_matrix_delivery?.failure_classification ===
        "provider_turn_failed_without_output" &&
        completedEvent.routec_matrix_delivery?.provider_delivery_failure_reason ===
          "provider_turn_failed_without_output",
      "failed no-output completion must carry failure classification into Route C delivery metadata"
    );
    assert(
      !runtimeEvents.some((event) => event.type === "runtime.error"),
      "silent failed completion must not emit a duplicate runtime.error row"
    );

    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

test("SessionManager rejects removed Codex suggested approval policy", () => {
  const { manager } = createManagedSessionManager();
  const tempDir = mkdtempSync(
    join(tmpdir(), "oysterun-codex-approval-normalized-")
  );

  assertThrows(
    () =>
      manager.start({
        agentId: "codex-approval-agent",
        cwd: tempDir,
        provider: "codex",
        sessionId: "codex-approval-session",
        approvalPolicy: "suggested",
      }),
    /Unsupported Codex approval policy: suggested/
  );

  rmSync(tempDir, { recursive: true, force: true });
});

test("SessionManager suppresses clean exit-derived Codex runtime errors so exit can mark the outbox ambiguous", () => {
  const { manager } = createManagedSessionManager();
  const fakeSession = {
    provider: "codex",
    alive: false,
    _outbox: [
      {
        id: "msg-1",
        state: "dispatching",
        error: null,
        ambiguityReason: null,
        completedAt: null,
        canceledAt: null,
      },
    ],
    _activeOutboxMessageId: "msg-1",
    _activeOutboxProgressSeen: false,
  };

  const shouldSuppress = manager.shouldSuppressExitDerivedRuntimeError(
    fakeSession,
    new Error("Codex app-server exited before response (code=0, signal=none)")
  );
  assert(
    shouldSuppress === true,
    "expected clean exit-derived Codex runtime error to be suppressed"
  );

  manager.handleOutboxExit(fakeSession);

  assert(
    fakeSession._outbox[0].state === "ambiguous",
    `expected ambiguous exit state, got ${fakeSession._outbox[0].state}`
  );
  assert(
    fakeSession._outbox[0].ambiguityReason ===
      "session_exited_before_turn_completed",
    "expected exit ambiguity reason"
  );
});

test("SessionManager preserves bare slash commands without nickname attribution", () => {
  const { manager, claude } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-send-slash-"));

  const first = manager.start({
    agentId: "send-slash-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "send-slash-session-1",
  });
  manager.start({
    agentId: "send-slash-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "send-slash-session-2",
  });

  manager.sendToSession(first.id, "user-1", "User", "/compact");

  assert(
    claude.sentMessages.length === 1,
    "expected exactly one sent slash command"
  );
  assert(
    claude.sentMessages[0].sessionId === first.id,
    "slash command should target the selected session"
  );
  assert(
    claude.sentMessages[0].text === "/compact",
    "slash command should be sent as bare text"
  );

  rmSync(tempDir, { recursive: true, force: true });
});

await testAsync("SessionManager interruptSession targets only the requested live Claude ACP session", async () => {
  const { manager, claude } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-interrupt-session-"));

  const first = manager.start({
    agentId: "interrupt-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "interrupt-session-1",
  });
  manager.start({
    agentId: "interrupt-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "interrupt-session-2",
  });

  emitClaudeInit(claude.spawnCalls[0].proc, "claude-interrupt-provider-1");
  emitClaudeInit(claude.spawnCalls[1].proc, "claude-interrupt-provider-2");
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  first.send("active prompt for selected-session interrupt");
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  const interruptResult = await manager.interruptSession(first.id);

  assert(claude.interrupts.length === 1, "expected one interrupt call");
  assert(
    interruptResult?.accepted === true &&
      interruptResult.status === "accepted" &&
      interruptResult.provider_interrupt_method === "session/cancel" &&
      interruptResult.raw_provider_response_exposed === false,
    `expected structured interrupt result, got ${JSON.stringify(
      interruptResult
    )}`
  );
  const duplicateInterruptResult = await manager.interruptSession(first.id);
  assert(
    claude.interrupts.length === 1 &&
      duplicateInterruptResult?.accepted === false &&
      duplicateInterruptResult.idempotent === true &&
      duplicateInterruptResult.status === "already_interrupting" &&
      duplicateInterruptResult.provider_interrupt_attempted === false,
    `expected duplicate interrupt to be idempotent without another provider call, got ${JSON.stringify(
      duplicateInterruptResult
    )}`
  );
  assert(
    claude.interrupts[0] === first.id,
    "interrupt should target the selected session"
  );
  assert(
    hasAcpCancelForSession(claude.spawnCalls[0].proc, "claude-interrupt-provider-1"),
    "expected ACP session/cancel for the selected session"
  );
  assert(
    !hasAcpCancelForSession(claude.spawnCalls[1].proc, "claude-interrupt-provider-2"),
    "sibling session should not be interrupted"
  );

  rmSync(tempDir, { recursive: true, force: true });
});

await testAsync("SessionManager start persists parent_session_id into the child history record", async () => {
  const { manager } = createManagedSessionManager();
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-parent-history-"));

  manager.start({
    agentId: "history-child-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "history-child-live-session",
    parentSessionId: "history-parent-live-session",
  });

  // History commits once the provider reports ready.
  const record = await waitForCondition("child history record", () =>
    sessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === "history-child-live-session")
  );
  assert(
    typeof record.session_name === "string" &&
      record.session_name.startsWith("history-child-agent"),
    `unexpected session_name: ${record.session_name}`
  );
  assert(
    record.parent_session_id === "history-parent-live-session",
    "expected SessionManager to persist parent_session_id"
  );

  rmSync(tempDir, { recursive: true, force: true });
});

test("Claude normalizeMessage enriches session.ready with permission mode, cwd, and tools count", () => {
  const fakeSession = {
    provider: "claude",
    id: "claude-ready-session",
    providerSessionId: null,
    providerResumeId: null,
    model: null,
    permissionMode: "plan",
    cwd: "/tmp/original",
    toolsCount: null,
  };
  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "system",
      subtype: "init",
      session_id: "claude-provider-session",
      model: "claude-sonnet-4-20250514",
      permissionMode: "plan",
      cwd: "/tmp/project",
      tools: [{ name: "Write" }, { name: "Bash" }],
    }
  );

  assert(events.length === 1, "expected one session.ready event");
  assert(events[0].type === "session.ready", "expected session.ready event");
  assert(
    events[0].provider_resume_id === "claude-provider-session",
    "expected provider resume id on session.ready"
  );
  assert(
    events[0].provider_session_id === "claude-provider-session",
    "expected provider session id on session.ready"
  );
  assert(
    events[0].permissionMode === "plan",
    "expected permission mode on session.ready"
  );
  assert(events[0].cwd === "/tmp/project", "expected cwd on session.ready");
  assert(events[0].toolsCount === 2, "expected tools count on session.ready");
  assert(
    fakeSession.providerResumeId === "claude-provider-session",
    "expected fake session providerResumeId to update"
  );
  assert(
    fakeSession.providerSessionId === "claude-provider-session",
    "expected fake session providerSessionId to update"
  );
  assert(
    fakeSession.permissionMode === "plan",
    "expected fake session permission mode to update"
  );
  assert(
    fakeSession.cwd === "/tmp/project",
    "expected fake session cwd to update"
  );
  assert(
    fakeSession.toolsCount === 2,
    "expected fake session toolsCount to update"
  );
});

test("Claude normalizeMessage maps system.status permission mode changes into notice events", () => {
  const fakeSession = {
    provider: "claude",
    permissionMode: "plan",
  };
  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "system",
      subtype: "status",
      status: null,
      permissionMode: "default",
    }
  );

  assert(events.length === 1, "expected one status-derived notice event");
  assert(events[0].type === "session.notice", "expected session.notice event");
  assert(
    events[0].subtype === "permission_mode.updated",
    "expected permission mode update subtype"
  );
  assert(
    events[0].payload.permissionMode === "default",
    "expected updated permission mode payload"
  );
  assert(
    fakeSession.permissionMode === "default",
    "expected fake session permission mode to update"
  );
});

test("Claude normalizeMessage skips every thinking block and keeps assistant text", () => {
  const fakeSession = {
    provider: "claude",
  };
  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          {
            type: "thinking",
            thinking: "",
            signature: "sig-empty",
          },
          {
            type: "thinking",
            thinking: "   \n\t  ",
            signature: "sig-whitespace",
          },
          {
            type: "redacted_thinking",
            data: "encrypted-placeholder",
          },
          {
            type: "thinking",
            thinking: " visible reasoning summary ",
            signature: "sig-visible",
          },
          {
            type: "text",
            text: "assistant text remains visible",
          },
        ],
      },
    }
  );

  // P011 (523c68d9c) hides every Claude thinking block; only the assistant text is a runtime event.
  assert(events.length === 1, `expected one normalized event, got ${events.length}`);
  assert(
    events[0].type === "message.assistant" && events[0].text === "assistant text remains visible",
    "expected assistant text to remain a message.assistant event"
  );
  assert(
    !events.some((event) => event.type === "message.thinking"),
    "thinking must not emit a runtime event"
  );
  assert(
    !events.some((event) => event.redacted === true),
    "redacted_thinking must not emit a runtime event"
  );
});

test("Claude normalizeMessage maps user.message tool_result blocks into Host tool.result events", () => {
  const fakeSession = {
    provider: "claude",
  };
  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_result_123",
            content: "tmux output here",
            is_error: false,
          },
        ],
      },
    }
  );

  assert(events.length === 1, "expected one tool.result event");
  assert(events[0].type === "tool.result", "expected tool.result event");
  assert(events[0].provider === "claude", "expected claude provider");
  assert(
    events[0].call_id === "toolu_result_123",
    "expected tool use id to map to call_id"
  );
  assert(
    events[0].content === "tmux output here",
    "expected tool result content to survive normalization"
  );
  assert(
    events[0].is_error === false,
    "expected tool result error flag to survive normalization"
  );
});

test("Claude normalizeMessage maps control_request into Host control.request events", () => {
  const fakeSession = {
    provider: "claude",
    _pendingControls: new Map(),
    _permissionSuggestionState: {
      acceptEdits: false,
      addedDirectories: [],
    },
    shouldAutoApproveControlRequest:
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest,
    proc: {
      stdin: {
        write() {
          throw new Error("unexpected auto-approval write");
        },
      },
    },
  };
  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "control_request",
      request_id: "req-123",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: {
          file_path: "/tmp/example.txt",
          content: "hello",
        },
        decision_reason: "Path is outside allowed working directories",
      },
    }
  );

  assert(events.length === 1, "expected one normalized event");
  assert(
    events[0].type === "control.request",
    "expected Host control.request event"
  );
  assert(
    events[0].request_id === "req-123",
    "expected request id to be preserved"
  );
  assert(
    events[0].subtype === "can_use_tool",
    "expected Claude control subtype"
  );
  assert(
    events[0].payload.tool_name === "Write",
    "expected tool name in payload"
  );
  assert(
    fakeSession._pendingControls.has("req-123"),
    "expected pending Claude control request to be tracked"
  );
});

test("Claude respondToControl writes ACP JSON-RPC permission responses", () => {
  const writes = [];
  const fakeSession = {
    alive: true,
    id: "claude-control-session",
    _pendingControls: new Map([
      [
        "req-123",
        {
          rpcId: "req-123",
          subtype: "can_use_tool",
          options: [{ id: "allow", kind: "allow_once" }],
          payload: {
            tool_name: "Write",
          },
        },
      ],
    ]),
    proc: {
      stdin: {
        write(line) {
          writes.push(JSON.parse(line));
        },
      },
    },
  };

  ClaudeCodeSession.prototype.respondToControl.call(fakeSession, {
    requestId: "req-123",
    allow: true,
  });

  assert(writes.length === 1, "expected one structured control response");
  assert(
    writes[0].jsonrpc === "2.0" && writes[0].id === "req-123",
    "expected ACP JSON-RPC response id"
  );
  assert(
    writes[0].result.outcome.outcome === "selected",
    "expected selected permission outcome"
  );
  assert(
    writes[0].result.outcome.optionId === "allow",
    "expected allow option id"
  );
  assert(
    fakeSession._pendingControls.size === 0,
    "expected resolved Claude control request to be removed"
  );
});

test("Claude respondToControl maps Host deny to ACP selected fallback without option metadata", () => {
  const writes = [];
  const fakeSession = {
    alive: true,
    id: "claude-control-session",
    _pendingControls: new Map([
      [
        "req-123",
        {
          rpcId: "req-123",
          subtype: "can_use_tool",
          payload: {
            tool_name: "Write",
          },
        },
      ],
    ]),
    proc: {
      stdin: {
        write(line) {
          writes.push(JSON.parse(line));
        },
      },
    },
  };

  ClaudeCodeSession.prototype.respondToControl.call(fakeSession, {
    requestId: "req-123",
    allow: false,
  });

  assert(writes.length === 1, "expected one structured control response");
  assert(
    writes[0].result.outcome.outcome === "selected",
    "expected selected permission outcome"
  );
  assert(
    writes[0].result.outcome.optionId === "deny",
    "expected deny option id"
  );
});

test("Claude getPendingControlRequests exposes unanswered structured control requests", () => {
  const fakeSession = {
    provider: "claude",
    _pendingControls: new Map([
      [
        "req-123",
        {
          rpcId: "req-123",
          subtype: "can_use_tool",
          options: [{ id: "allow", kind: "allow_once" }],
          payload: {
            tool_name: "Write",
            input: { file_path: "/tmp/example.txt" },
          },
        },
      ],
    ]),
  };

  const pending =
    ClaudeCodeSession.prototype.getPendingControlRequests.call(fakeSession);
  assert(pending.length === 1, "expected one pending Claude control request");
  assert(pending[0].request_id === "req-123", "expected pending request id");
  assert(pending[0].subtype === "can_use_tool", "expected pending subtype");
  assert(
    pending[0].payload.tool_name === "Write",
    "expected tool payload to survive serialization"
  );
});

await testAsync(
  "session history persists provider resume metadata from runtime ready through stop",
  async () => {
    class FakeSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = false;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class FakeAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
      }

      startSession(opts) {
        return new FakeSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const fakeClaudeAdapter = new FakeAdapter("claude");
    const fakeCodexAdapter = new FakeAdapter("codex");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: fakeClaudeAdapter,
      codexAdapter: fakeCodexAdapter,
    });
    const tempMetadataDir = mkdtempSync(
      join(tmpdir(), "oysterun-session-provider-resume-metadata-")
    );
    const hostSessionId = "provider-resume-history-session";
    const providerResumeId = "claude-provider-resume-metadata-1";

    const started = manager.start({
      agentId: "provider-resume-metadata-agent",
      cwd: tempMetadataDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });

    const lastActiveBeforeReady = started.lastActiveAt;
    started.emit("event", {
      type: "session.ready",
      provider: "claude",
      session_id: hostSessionId,
      provider_resume_id: providerResumeId,
      model: "claude-sonnet-4-20250514",
      permissionMode: "plan",
      cwd: tempMetadataDir,
      toolsCount: 3,
    });

    assert(
      started.providerResumeId === providerResumeId,
      "expected live session provider resume id from ready event"
    );
    assert(
      providerResumeId !== hostSessionId,
      "test must not use Host session id as fake provider resume id"
    );

    const historyAfterReady = sessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === hostSessionId);
    assert(
      historyAfterReady?.provider_resume_id === providerResumeId,
      "history should persist provider resume id from ready event"
    );

    assert(historyAfterReady.last_active_at === lastActiveBeforeReady, "P391 ready metadata is not activity");
    await manager.stopSession(hostSessionId);

    const historyAfterStop = sessionHistoryManager
      .getSessionHistory()
      .find((entry) => entry.session_id === hostSessionId);
    assert(
      historyAfterStop?.provider_resume_id === providerResumeId,
      "history should retain provider resume id after stop"
    );
    assert(historyAfterStop.last_active_at === lastActiveBeforeReady, "P391 stop is not activity");

    rmSync(tempMetadataDir, { recursive: true, force: true });
  }
);

test("Claude respondToControl applies setMode permission suggestions to the live session", () => {
  const writes = [];
  const notices = [];
  const fakeSession = {
    alive: true,
    id: "claude-control-session",
    _pendingControls: new Map([
      [
        "req-123",
        {
          subtype: "can_use_tool",
          payload: {
            tool_name: "Write",
            input: { file_path: "/tmp/example.txt" },
          },
        },
      ],
    ]),
    _permissionSuggestionState: {
      acceptEdits: false,
      addedDirectories: [],
    },
    emit(type, payload) {
      if (type === "event") notices.push(payload);
    },
    proc: {
      stdin: {
        write(line) {
          writes.push(JSON.parse(line));
        },
      },
    },
    applyPermissionSuggestionGrant:
      ClaudeCodeSession.prototype.applyPermissionSuggestionGrant,
  };

  ClaudeCodeSession.prototype.respondToControl.call(fakeSession, {
    requestId: "req-123",
    allow: true,
    grantSuggestion: {
      type: "setMode",
      mode: "acceptEdits",
      destination: "session",
    },
  });

  assert(
    fakeSession._permissionSuggestionState.acceptEdits === true,
    "expected acceptEdits session grant"
  );
  assert(writes.length === 1, "expected structured allow response");
  assert(
    writes[0].result.outcome.outcome === "selected" &&
      writes[0].result.outcome.optionId === "allow",
    "expected selected allow outcome"
  );
  assert(
    notices.some(
      (entry) => entry.subtype === "control.permission_grant_applied"
    ),
    "expected session notice"
  );
});

test("Claude respondToControl applies addDirectories suggestions and future matching requests auto-allow", () => {
  const writes = [];
  const notices = [];
  const extraDir = mkdtempSync(join(tmpdir(), "oysterun-claude-grant-dir-"));
  const fakeSession = {
    provider: "claude",
    alive: true,
    id: "claude-control-session",
    _pendingControls: new Map([
      [
        "req-123",
        {
          rpcId: "req-123",
          subtype: "can_use_tool",
          options: [{ id: "allow", kind: "allow_once" }],
          payload: {
            tool_name: "Write",
            input: { file_path: join(extraDir, "first.txt") },
          },
        },
      ],
    ]),
    _permissionSuggestionState: {
      acceptEdits: false,
      addedDirectories: [],
    },
    workspacePolicy: {
      root: extraDir,
      allowedPaths: [
        {
          raw: ".",
          path: realpathSync(extraDir),
        },
      ],
    },
    emit(type, payload) {
      if (type === "event") notices.push(payload);
    },
    proc: {
      stdin: {
        write(line) {
          writes.push(JSON.parse(line));
        },
      },
    },
    applyPermissionSuggestionGrant:
      ClaudeCodeSession.prototype.applyPermissionSuggestionGrant,
    shouldAutoApproveControlRequest:
      ClaudeCodeSession.prototype.shouldAutoApproveControlRequest,
  };

  ClaudeCodeSession.prototype.respondToControl.call(fakeSession, {
    requestId: "req-123",
    allow: true,
    grantSuggestion: {
      type: "addDirectories",
      directories: [extraDir],
      destination: "session",
    },
  });

  assert(
    fakeSession._permissionSuggestionState.addedDirectories.length === 1,
    "expected added directory grant"
  );
  assert(
    fakeSession.workspacePolicy.allowedPaths.some(
      (entry) => entry.path === realpathSync(extraDir)
    ),
    "expected workspace policy to include the granted directory"
  );

  const events = ClaudeCodeSession.prototype.normalizeMessage.call(
    fakeSession,
    {
      type: "control_request",
      request_id: "req-456",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: {
          file_path: join(extraDir, "second.txt"),
        },
        decision_reason: "Outside allowed working directories",
      },
    }
  );

  assert(
    events.length === 1,
    "expected a session notice instead of a surfaced widget"
  );
  assert(
    events[0].subtype === "control.auto_allowed",
    "expected auto-allow notice"
  );
  assert(
    writes.length === 2,
    "expected explicit allow plus auto-allow responses"
  );
  assert(
    writes[1].id === "req-456" &&
      writes[1].result.outcome.outcome === "selected",
    "expected ACP auto-response for the second request"
  );
  assert(
    fakeSession._pendingControls.size === 0,
    "auto-allowed requests should not stay pending"
  );
  assert(
    notices.some(
      (entry) => entry.subtype === "control.permission_grant_applied"
    ),
    "expected applied-grant notice"
  );
  rmSync(extraDir, { recursive: true, force: true });
});

await testAsync("Claude ACP queues prompts until session/new is ready", async () => {
  const spawnCalls = [];
  const adapter = new ClaudeCodeAdapter({
    command: "claude",
    runnerResolution: {
      runner_path: "/tmp/managed-runner/claude-agent-acp",
      runner_source: "managed_host_dependency",
      package_version: "0.93.0",
    },
    claudeCliResolution: {
      resolved_command: "/tmp/claude-auth-cli",
      source: "configured_command",
    },
    spawnFn: (command, args, options) => {
      const proc = createFakeChildProcess();
      spawnCalls.push({ command, args, options, proc });
      return proc;
    },
  });

  const session = adapter.startSession({
    sessionId: "claude-acp-queue-session",
    cwd: "/tmp",
    agentId: "claude-agent",
  });

  session.send("first prompt before acp ready");
  assert(
    !spawnCalls[0].proc.stdin.writes.some((line) => JSON.parse(line).method === "session/prompt"),
    "prompt must not dispatch before ACP session/new returns"
  );

  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: 1,
    result: { capabilities: { loadSession: true } },
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: 2,
    result: { sessionId: "claude-provider-session", configOptions: [] },
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));

  const promptRequest = spawnCalls[0].proc.stdin.writes
    .map((line) => JSON.parse(line))
    .find((entry) => entry.method === "session/prompt");
  assert(promptRequest, "expected queued prompt to flush as session/prompt");
  assert(
    promptRequest.params.prompt[0].text === "first prompt before acp ready",
    "expected queued prompt text to survive ACP dispatch"
  );
});

await testAsync("Claude ACP interrupt sends session/cancel without respawn", async () => {
  const spawnCalls = [];
  const adapter = new ClaudeCodeAdapter({
    command: "claude",
    runnerResolution: {
      runner_path: "/tmp/managed-runner/claude-agent-acp",
      runner_source: "managed_host_dependency",
      package_version: "0.93.0",
    },
    claudeCliResolution: {
      resolved_command: "/tmp/claude-auth-cli",
      source: "configured_command",
    },
    spawnFn: (command, args, options) => {
      const proc = createFakeChildProcess();
      spawnCalls.push({ command, args, options, proc });
      return proc;
    },
  });

  const session = adapter.startSession({
    sessionId: "claude-acp-interrupt-session",
    cwd: "/tmp",
    agentId: "claude-agent",
  });
  const events = [];
  session.on("event", (event) => events.push(event));

  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: 1,
    result: { capabilities: { loadSession: true } },
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: 2,
    result: { sessionId: "claude-provider-session", configOptions: [] },
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));

  session.send("prompt to interrupt");
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  const promptRequest = spawnCalls[0].proc.stdin.writes
    .map((line) => JSON.parse(line))
    .find((entry) => entry.method === "session/prompt");
  assert(promptRequest, "expected active ACP session/prompt before interrupt");

  const interruptResult = session.interrupt();
  assert(
    interruptResult?.accepted === true &&
      interruptResult.status === "accepted" &&
      interruptResult.provider_interrupt_method === "session/cancel" &&
      interruptResult.raw_provider_response_exposed === false,
    `expected structured ready ACP interrupt result, got ${JSON.stringify(
      interruptResult
    )}`
  );
  const written = spawnCalls[0].proc.stdin.writes.map((line) => JSON.parse(line));
  assert(
    written.some(
      (entry) =>
        entry.method === "session/cancel" &&
        entry.params.sessionId === "claude-provider-session"
    ),
    "expected ACP session/cancel notification"
  );
  assert(spawnCalls.length === 1, "ACP interrupt must not respawn the runner");
  assert(
    !events.some(
      (event) => event.type === "turn.completed" && event.status === "interrupted"
    ),
    "interrupt acceptance must not emit completion before ACP prompt settles"
  );
  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: promptRequest.id,
    result: { stopReason: "cancelled" },
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert(
    events.some(
      (event) => event.type === "turn.completed" && event.status === "interrupted"
    ),
    "ACP canceled prompt result must emit interrupted turn event"
  );
});

await testAsync(
  "Claude ACP unexpected early provider exit emits structured diagnostics",
  async () => {
    const spawnCalls = [];
    const adapter = new ClaudeCodeAdapter({
      command: "claude",
      runnerResolution: {
        runner_path: "/tmp/managed-runner/claude-agent-acp",
        runner_source: "managed_host_dependency",
        package_version: "0.93.0",
      },
      claudeCliResolution: {
        resolved_command: "/tmp/claude-auth-cli",
        source: "configured_command",
      },
      spawnFn: (command, args, options) => {
        const proc = createFakeChildProcess();
        spawnCalls.push({ command, args, options, proc });
        return proc;
      },
    });

    const events = [];
    const session = adapter.startSession({
      sessionId: "claude-acp-early-exit-session",
      cwd: "/tmp",
      agentId: "claude-agent",
    });
    session.on("event", (event) => events.push(event));

    emitJsonLine(spawnCalls[0].proc, {
      jsonrpc: "2.0",
      id: 1,
      result: { capabilities: { loadSession: true } },
    });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    emitJsonLine(spawnCalls[0].proc, {
      jsonrpc: "2.0",
      id: 2,
      result: { sessionId: "claude-early-provider-session", configOptions: [] },
    });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    spawnCalls[0].proc.emit("exit", 0, null);
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    const diagnosticError = events.find(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code === "claude_acp_provider_early_exit"
    );
    assert(diagnosticError, "expected structured early-exit runtime error");
    assert(
      /before a chat turn/.test(diagnosticError.error.message),
      `expected before-chat-turn diagnostic, got ${diagnosticError.error.message}`
    );
    assert(
      diagnosticError.context?.provider_session_id ===
        "claude-early-provider-session" &&
        diagnosticError.context?.provider_resume_id ===
          "claude-early-provider-session",
      `expected provider metadata in diagnostic context, got ${JSON.stringify(
        diagnosticError.context
      )}`
    );

    const exitEvent = events.find((event) => event.type === "session.exit");
    assert(exitEvent, "expected session.exit event");
    assert(
      exitEvent.early_exit === true &&
        exitEvent.exit_reason ===
          "claude_acp_provider_exited_after_session_start_before_chat_turn",
      `expected early-exit reason on session.exit, got ${JSON.stringify(
        exitEvent
      )}`
    );
    assert(
      exitEvent.provider_resume_id === "claude-early-provider-session",
      "expected session.exit to retain provider_resume_id"
    );
  }
);

await testAsync("SessionManager keeps Claude ACP session registered across cancel", async () => {
  const spawnCalls = [];
  const adapter = new ClaudeCodeAdapter({
    command: "claude",
    runnerResolution: {
      runner_path: "/tmp/managed-runner/claude-agent-acp",
      runner_source: "managed_host_dependency",
      package_version: "0.93.0",
    },
    claudeCliResolution: {
      resolved_command: "/tmp/claude-auth-cli",
      source: "configured_command",
    },
    spawnFn: (command, args, options) => {
      const proc = createFakeChildProcess();
      spawnCalls.push({ command, args, options, proc });
      return proc;
    },
  });
  const codexAdapter = createRecordingCodexAdapter().adapter;
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    codexAdapter,
  });
  const tempDir = mkdtempSync(join(tmpdir(), "oysterun-claude-acp-cancel-"));
  const session = manager.start({
    agentId: "claude-manager-agent",
    cwd: tempDir,
    provider: "claude",
    sessionId: "claude-manager-session",
  });

  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: 1,
    result: { capabilities: { loadSession: true } },
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  emitJsonLine(spawnCalls[0].proc, {
    jsonrpc: "2.0",
    id: 2,
    result: { sessionId: "claude-manager-provider-session", configOptions: [] },
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  // An interrupt without an active prompt is a no_active_prompt no-op; cancel an active one.
  session.send("active prompt for cancel registration");
  await waitForJsonRpcWrite(spawnCalls[0].proc, "session/prompt");

  const interruptResult = await manager.interruptSession(session.id);
  assert(
    interruptResult?.accepted === true &&
      interruptResult.status === "accepted" &&
      interruptResult.provider_interrupt_method === "session/cancel" &&
      interruptResult.raw_provider_response_exposed === false,
    `expected structured manager interrupt result, got ${JSON.stringify(
      interruptResult
    )}`
  );
  assert(
    manager.getSession(session.id) === session,
    "expected logical session to remain registered after ACP cancel"
  );
  assert(
    spawnCalls.length === 1,
    "ACP cancel should preserve the current managed runner process"
  );
  rmSync(tempDir, { recursive: true, force: true });
});

await testAsync(
  "Codex slash /compact maps to thread/compact/start instead of turn/start",
  async () => {
    const requests = [];
    const fakeSession = {
      provider: "codex",
      _ready: true,
      alive: true,
      _sending: false,
      _awaitingTurnStart: false,
      _pendingMessages: [
        {
          text: "/compact",
          rawText: "/compact",
          isSlashCommand: true,
          slashCommandName: "compact",
        },
      ],
      _pendingControls: new Map(),
      activeTurnId: null,
      threadId: "thr_compact",
      model: "gpt-5-codex",
      cwd: "/tmp/codex-compact",
      approvalPolicy: "on-request",
      sandboxMode: "workspace-write",
      workspacePolicy: null,
      assetReadablePaths: [],
      emit() {},
      ensureThreadStarted: async () => {},
      request: async (method, params) => {
        requests.push({ method, params });
        return {};
      },
      buildTurnStartParams:
        CodexAppServerSession.prototype.buildTurnStartParams,
      buildSandboxPolicy: () => null,
    };

    await CodexAppServerSession.prototype.drainPendingMessages.call(
      fakeSession
    );

    assert(
      requests.length === 1,
      `expected one app-server request, got ${requests.length}`
    );
    assert(
      requests[0].method === "thread/compact/start",
      `expected thread/compact/start, got ${requests[0].method}`
    );
    assert(
      requests[0].params.threadId === "thr_compact",
      "expected compact request to target the active thread"
    );
    assert(
      fakeSession._pendingMessages.length === 0,
      "expected compact command to be consumed"
    );
    assert(
      fakeSession._awaitingTurnStart === true,
      "expected compact request to wait for turn start notification"
    );
  }
);

await testAsync(
  "Codex turn/start failure consumes the provider queue item instead of retry-looping forever",
  async () => {
    const emittedErrors = [];
    const fakeSession = {
      provider: "codex",
      _ready: true,
      alive: true,
      _sending: false,
      _awaitingTurnStart: false,
      _pendingMessages: [
        {
          text: "hello",
          rawText: "hello",
          isSlashCommand: false,
          slashCommandName: null,
        },
      ],
      _pendingControls: new Map(),
      activeTurnId: null,
      threadId: "thr_runtime",
      model: "gpt-5.4",
      cwd: "/tmp/codex-runtime",
      approvalPolicy: "on-request",
      sandboxMode: "danger-full-access",
      workspacePolicy: null,
      assetReadablePaths: [],
      emit(type, payload) {
        if (type === "error") {
          emittedErrors.push(payload?.message || String(payload));
        }
      },
      ensureThreadStarted: async () => {},
      request: async () => {
        throw new Error("turn/start rejected");
      },
      buildTurnStartParams:
        CodexAppServerSession.prototype.buildTurnStartParams,
      buildSandboxPolicy: () => null,
      claimRestoredProviderTurn:
        CodexAppServerSession.prototype.claimRestoredProviderTurn,
    };

    await CodexAppServerSession.prototype.drainPendingMessages.call(
      fakeSession
    );

    assert(
      emittedErrors.length === 1,
      `expected one emitted error, got ${emittedErrors.length}`
    );
    assert(
      emittedErrors[0] === "turn/start rejected",
      `unexpected error payload: ${emittedErrors[0]}`
    );
    assert(
      fakeSession._pendingMessages.length === 0,
      "failed turn/start should consume the provider queue item"
    );
    assert(
      fakeSession._sending === false,
      "drain should always release the sending lock"
    );
  }
);

test("Codex thread/compacted notification emits compact_boundary and clears awaiting-turn state", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    threadId: "thr_compact",
    _awaitingTurnStart: true,
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "thread/compacted",
    {
      threadId: "thr_compact",
      turnId: "turn_compact",
    }
  );

  assert(
    fakeSession._awaitingTurnStart === false,
    "expected compact completion to clear awaiting-turn state"
  );
  assert(emitted.length === 1, "expected one compact boundary event");
  assert(emitted[0].type === "session.notice", "expected session.notice event");
  assert(
    emitted[0].subtype === "compact_boundary",
    "expected compact_boundary subtype"
  );
});

test("Codex item/tool/requestUserInput emits a structured control.request event", () => {
  const emitted = [];
  const written = [];
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map(),
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    writeJson(payload) {
      written.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "61",
    method: "item/tool/requestUserInput",
    params: {
      questions: [
        {
          id: "approval_mode",
          header: "Approval",
          question: "How should I proceed?",
          isOther: false,
          isSecret: false,
          options: [
            { label: "Allow once", description: "Approve this request only" },
          ],
        },
      ],
    },
  });

  assert(
    written.length === 0,
    "requestUserInput should not be rejected as unsupported"
  );
  assert(
    fakeSession._pendingControls.has("61"),
    "expected pending control request to be tracked"
  );
  assert(emitted.length === 1, "expected one control.request event");
  assert(
    emitted[0].type === "control.request",
    "expected control.request event type"
  );
  assert(emitted[0].subtype === "user_input", "expected user_input subtype");
  assert(
    emitted[0].payload.questions[0].id === "approval_mode",
    "expected original question payload"
  );
});

test("Codex mcpServer/elicitation/request retains its provider JSON-RPC id type", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map(),
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    writeJson() {
      throw new Error("elicitation request should not be rejected");
    },
  };

  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: 77,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "thr_123",
      turnId: "turn_123",
      serverName: "browser-auth",
      mode: "form",
      _meta: null,
      message: "Choose a profile",
      requestedSchema: {
        type: "object",
        properties: {
          profile: {
            type: "string",
            enum: ["work", "personal"],
          },
        },
        required: ["profile"],
      },
    },
  });

  assert(
    fakeSession._pendingControls.has("77"),
    "expected pending MCP elicitation to be tracked"
  );
  assert(
    fakeSession._pendingControls.get("77")?.providerRequestId === 77,
    "expected the numeric provider request id to be retained"
  );
  assert(emitted.length === 1, "expected one control.request event");
  assert(
    emitted[0].subtype === "mcp_elicitation",
    "expected mcp_elicitation subtype"
  );
  assert(
    emitted[0].payload.serverName === "browser-auth",
    "expected server name in payload"
  );
  assert(emitted[0].payload.mode === "form", "expected form mode");
});

test("Codex MCP elicitation response preserves a numeric provider JSON-RPC id", () => {
  const written = [];
  const fakeSession = {
    alive: true,
    provider: "codex",
    _pendingControls: new Map(),
    emit() {},
    writeJson(payload) {
      written.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: 0,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "thr_numeric_id",
      turnId: "turn_numeric_id",
      serverName: "codex_apps",
      mode: "form",
      _meta: null,
      message: "Choose an option",
      requestedSchema: { type: "object", properties: {} },
    },
  });
  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "0",
    response: { action: "decline", content: null, _meta: null },
  });

  assert(written.length === 1, "expected one elicitation response");
  assert(written[0].id === 0, "expected the provider response id to remain numeric");
  assert(
    !fakeSession._pendingControls.has("0"),
    "expected the answered elicitation to be cleared"
  );
});

test("Codex respondToControl sends ToolRequestUserInputResponse answers for user_input", () => {
  const written = [];
  const fakeSession = {
    alive: true,
    id: "codex-question-session",
    _pendingControls: new Map([
      [
        "61",
        {
          kind: "user_input",
          params: {
            questions: [
              {
                id: "approval_mode",
                header: "Approval",
                question: "How should I proceed?",
                isOther: false,
                isSecret: false,
                options: null,
              },
            ],
          },
        },
      ],
    ]),
    writeJson(payload) {
      written.push(payload);
    },
  };

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "61",
    answers: {
      approval_mode: {
        answers: ["Allow once"],
      },
    },
  });

  assert(written.length === 1, "expected one response payload");
  assert(written[0].id === "61", "expected response id to match request id");
  assert(
    written[0].result.answers.approval_mode.answers[0] === "Allow once",
    "expected structured answer payload"
  );
  assert(
    fakeSession._pendingControls.size === 0,
    "expected resolved control request to be removed"
  );
});

test("Codex respondToControl rejects invalid user_input answers", () => {
  const fakeSession = {
    alive: true,
    id: "codex-question-session",
    _pendingControls: new Map([
      [
        "61",
        {
          kind: "user_input",
          params: {
            questions: [
              {
                id: "approval_mode",
                header: "Approval",
                question: "How should I proceed?",
                isOther: false,
                isSecret: false,
                options: null,
              },
            ],
          },
        },
      ],
    ]),
    writeJson() {
      throw new Error("should not write invalid control response");
    },
  };

  let threw = false;
  try {
    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "61",
      answers: {
        approval_mode: "Allow once",
      },
    });
  } catch (err) {
    threw =
      err.message ===
      'Missing answer payload for Codex question "approval_mode"';
  }
  assert(threw, "expected invalid user_input answers to throw");
});

test("Codex respondToControl sends MCP elicitation response payloads", () => {
  const written = [];
  const fakeSession = {
    alive: true,
    id: "codex-mcp-session",
    _pendingControls: new Map([
      [
        "77",
        {
          kind: "mcp_elicitation",
          params: {
            mode: "form",
            _meta: null,
            requestedSchema: {
              type: "object",
              properties: {
                profile: {
                  type: "string",
                  enum: ["work", "personal"],
                },
              },
              required: ["profile"],
            },
          },
        },
      ],
    ]),
    writeJson(payload) {
      written.push(payload);
    },
  };

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "77",
    response: {
      action: "accept",
      content: { profile: "work" },
      _meta: null,
    },
  });

  assert(written.length === 1, "expected one MCP elicitation response payload");
  assert(written[0].result.action === "accept", "expected accept action");
  assert(
    written[0].result.content.profile === "work",
    "expected structured content"
  );
});

await setupThrough(21);
test("Codex command approval failure reminder preserves command from started tool item", () => {
  const written = [];
  const emitted = [];
  const fakeSession = {
    alive: true,
    id: "codex-command-command-cache-session",
    provider: "codex",
    threadId: "thr-command-cache",
    activeTurnId: "turn-command-cache",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {},
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "cmd-call-command-cache",
        command: p115CodexStuckTrapCommand,
        cwd: "/tmp/oysterun-p115-marker",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-command-cache",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "cmd-call-command-cache",
    },
  });

  assert(
    fakeSession._pendingControls.get("cmd-command-cache")?.commandText ===
      p115CodexStuckTrapCommand,
    "command approval must retain exact started command text"
  );
  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-command-cache",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-command-cache",
    }
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-command-cache",
        status: "completed",
      },
    }
  );

  const runtimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "turn.completed"
  );
  assertCodexAcceptedControlStuckTrapReminder(runtimeError);
  assert(
    written[0]?.result?.decision === "accept",
    "expected accepted command response"
  );
});

test("Codex command approval accept remains pending until app-server ack and can emit tool.result completion", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-command-approval-session",
    provider: "codex",
    threadId: "thr-command-approval",
    activeTurnId: "turn-command-approval",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map([
      [
        "cmd-approval-1",
        {
          kind: "command",
          params: {
            itemId: "cmd-call-1",
            command: p115CodexStuckTrapCommand,
          },
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-approval-1",
    allow: true,
  });

  assert(written.length === 1, "expected one command approval response");
  assert(
    written[0].result.decision === "accept",
    `expected accept decision, got ${JSON.stringify(written[0])}`
  );
  assert(
    fakeSession._pendingControls.has("cmd-approval-1"),
    "command approval must remain internally pending until app-server ack"
  );
  assert(
    fakeSession._pendingControls.get("cmd-approval-1").answerSent === true,
    "expected command approval to be marked answered"
  );
  assert(
    CodexAppServerSession.prototype.getPendingControlRequests.call(fakeSession)
      .length === 0,
    "answered command approval must not be exposed for duplicate UI response"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-approval-1",
    }
  );

  assert(
    !fakeSession._pendingControls.has("cmd-approval-1"),
    "app-server ack should clear the tracked command approval"
  );
  assert(
    fakeSession._pendingControlFollowthroughs.has("cmd-approval-1"),
    "accepted command approval must remain tracked after ack until command completion"
  );
  assert(
    fakeSession._acceptedControlFailureLedger.has("cmd-approval-1"),
    "accepted command approval must retain unresolved failure ledger after ack"
  );
  assert(
    fakeSession._destructiveTrapControlOutcomes.has("cmd-approval-1"),
    "accepted destructive command must retain trap outcome state after ack"
  );
  assert(drainCount === 1, "expected ack to drain queued provider messages once");
  assert(
    emitted.some(
      (event) =>
        event.type === "session.notice" &&
        event.subtype === "control.response_acknowledged"
    ),
    "expected visible command approval ack notice"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "commandExecution",
        id: "cmd-call-1",
        status: "completed",
        aggregatedOutput: "removed fake git\n",
        exitCode: 0,
        durationMs: 42,
        command: "rm -rf fake/.git",
        commandActions: [{ kind: "remove" }],
      },
    }
  );

  const toolResult = emitted.find((event) => event.type === "tool.result");
  assert(toolResult, "expected accepted command completion to emit tool.result");
  assert(
    !fakeSession._pendingControlFollowthroughs.has("cmd-approval-1"),
    "accepted command follow-through must clear after matching tool.result"
  );
  assert(
    !fakeSession._acceptedControlResolutionTrackers.has("cmd-approval-1"),
    "accepted command resolution tracker must clear after matching tool.result"
  );
  assert(
    !fakeSession._acceptedControlFailureCandidates.has("cmd-approval-1"),
    "accepted command failure candidate must clear after matching tool.result"
  );
  assert(
    !fakeSession._acceptedControlFailureLedger.has("cmd-approval-1"),
    "accepted command failure ledger must clear after matching tool.result"
  );
  assert(
    !fakeSession._destructiveTrapControlOutcomes.has("cmd-approval-1"),
    "matching tool.result must clear destructive trap outcome state"
  );
  assert(
    !fakeSession._acceptedDestructiveTrapFailureFallbacks?.has("cmd-approval-1"),
    "matching tool.result must clear accepted destructive-trap failure fallback state"
  );
  assert(
    toolResult.content.success === true &&
      toolResult.content.status === "completed" &&
      toolResult.content.exit_code === 0,
    `unexpected tool.result content: ${JSON.stringify(toolResult?.content)}`
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-command-approval",
        status: "completed",
        usage: { outputTokens: 4 },
      },
    }
  );

  assert(
    fakeSession.activeTurnId === null,
    "turn completion should clear the active Codex turn id"
  );
  assert(
    emitted.some(
      (event) => event.type === "turn.completed" && event.status === "completed"
    ),
    "expected final turn.completed after accepted command follow-through"
  );
});

test("Codex accepted command approval fails visibly when turn completes before tool.result", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-command-no-followthrough-session",
    provider: "codex",
    threadId: "thr-command-no-followthrough",
    activeTurnId: "turn-command-no-followthrough",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map([
      [
        "cmd-no-followthrough",
        {
          kind: "command",
          params: {
            itemId: "cmd-call-no-followthrough",
            command: p115CodexStuckTrapCommand,
          },
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-no-followthrough",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-no-followthrough",
    }
  );
  assert(
    fakeSession._pendingControlFollowthroughs.has("cmd-no-followthrough"),
    "expected accepted command to await post-ack follow-through"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-command-no-followthrough",
        status: "completed",
      },
    }
  );

  assert(
    !fakeSession._pendingControlFollowthroughs.has("cmd-no-followthrough"),
    "turn completion without tool.result must clear failed follow-through tracking"
  );
  const runtimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "turn.completed" &&
      /before provider command completion/.test(event.error)
  );
  assertCodexAcceptedControlStuckTrapReminder(runtimeError);
  assert(
    emitted.some(
      (event) =>
        event.type === "turn.completed" &&
        event.status === "failed" &&
        event.control_response_failure === true &&
        event.context?.phase === "turn.completed"
    ),
    "missing accepted command completion must emit failed turn.completed to release provider typing"
  );
  assert(
    fakeSession.activeTurnId === null,
    "failed command follow-through must release active Codex turn id"
  );
  assert(drainCount >= 2, "expected ack and failed completion paths to drain");
});

test("Codex high-risk accepted outcome survives lost pending state and emits stuck-trap reminder", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-highrisk-accepted-outcome-lost-pending-session",
    provider: "codex",
    threadId: "thr-highrisk-accepted-outcome-lost-pending",
    activeTurnId: "turn-highrisk-accepted-outcome-lost-pending",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-1663fj-highrisk-accept",
        command: p115CodexStuckTrapCommand,
        cwd: "/tmp/oysterun-p115-marker",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663fj-highrisk-accept",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call-1663fj-highrisk-accept",
    },
  });

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663fj-highrisk-accept",
    allow: true,
  });
  assert(written.length === 1, "expected accepted high-risk command response");
  assert(
    fakeSession._acceptedControlResolutionTrackers.has(
      "cmd-1663fj-highrisk-accept"
    ),
    "accepted high-risk command must be tracked independently of pending state"
  );

  CodexAppServerSession.prototype.clearPendingControl.call(
    fakeSession,
    "cmd-1663fj-highrisk-accept"
  );
  CodexAppServerSession.prototype.clearPendingControlFollowthroughs.call(
    fakeSession
  );
  assert(
    fakeSession._acceptedControlResolutionTrackers.has(
      "cmd-1663fj-highrisk-accept"
    ),
    "accepted-resolution tracker must survive pending-control cleanup"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-highrisk-accepted-outcome-lost-pending",
        status: "failed",
      },
    }
  );

  const runtimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.accepted_resolution_tracker === true &&
      event.context?.phase === "turn.completed"
  );
  assertCodexAcceptedControlStuckTrapReminder(runtimeError);
  assert(
    runtimeError.context?.control_response_delivery_correlation_failure ===
      true &&
      runtimeError.context?.provider_execution_failure === false,
    "mismatched turn failure must classify as Branch 4 delivery/correlation failure"
  );
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure === true &&
      event.context?.accepted_resolution_tracker === true
  );
  assertCodexFailedLifecycleCarriesControlFailureReminder(failedLifecycle);
  assert(
    !fakeSession._acceptedControlResolutionTrackers.has(
      "cmd-1663fj-highrisk-accept"
    ),
    "fail-visible conversion must clear the accepted-resolution tracker"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "accepted high-risk failure must not also emit a plain Provider turn failed lifecycle"
  );
  assert(
    fakeSession.activeTurnId === null,
    "accepted high-risk failure must release active Codex turn id"
  );
  assert(drainCount === 1, "expected failed turn path to drain once");
});

test("Codex high-risk accepted failure fallback survives cleared primary trackers", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-highrisk-accepted-outcome-fallback-session",
    provider: "codex",
    threadId: "thr-highrisk-accepted-outcome-fallback",
    activeTurnId: "turn-highrisk-accepted-outcome-fallback",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _acceptedControlFailureFallbacks: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-1663ge-highrisk-accept",
        command: p115CodexStuckTrapCommand,
        cwd: "/tmp/oysterun-p115-marker",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663ge-highrisk-accept",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call-1663ge-highrisk-accept",
    },
  });

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663ge-highrisk-accept",
    allow: true,
  });
  assert(written.length === 1, "expected accepted high-risk command response");
  assert(
    fakeSession._acceptedControlFailureFallbacks.has(
      "cmd-1663ge-highrisk-accept"
    ),
    "accepted high-risk command must retain fallback state"
  );

  CodexAppServerSession.prototype.clearPendingControl.call(
    fakeSession,
    "cmd-1663ge-highrisk-accept"
  );
  CodexAppServerSession.prototype.clearPendingControlFollowthroughs.call(
    fakeSession
  );
  fakeSession._acceptedControlResolutionTrackers.clear();
  assert(
    fakeSession._acceptedControlFailureFallbacks.has(
      "cmd-1663ge-highrisk-accept"
    ),
    "fallback must survive primary tracker cleanup before failed turn"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-highrisk-accepted-outcome-fallback",
        status: "failed",
      },
    }
  );

  const runtimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "turn.completed" &&
      event.context?.accepted_control_failure_fallback === true
  );
  assertCodexAcceptedControlStuckTrapReminder(runtimeError);
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure === true &&
      event.context?.accepted_control_failure_fallback === true
  );
  assertCodexFailedLifecycleCarriesControlFailureReminder(failedLifecycle);
  assert(
    !fakeSession._acceptedControlFailureFallbacks.has(
      "cmd-1663ge-highrisk-accept"
    ),
    "fail-visible conversion must clear fallback state"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "fallback conversion must not also emit a plain Provider turn failed lifecycle"
  );
  assert(
    fakeSession.activeTurnId === null,
    "fallback conversion must release active Codex turn id"
  );
  assert(drainCount === 1, "expected fallback failed turn path to drain once");
});

test("Codex high-risk accepted outcome: a mismatched root completion is diagnostic only and leaves the accepted control pending (P098)", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-highrisk-accepted-outcome-turn-mismatch-session",
    provider: "codex",
    threadId: "thr-highrisk-accepted-outcome-turn-mismatch",
    activeTurnId: "turn-highrisk-accepted-outcome-original",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-1663fs-highrisk-accept",
        command: p115CodexStuckTrapCommand,
        cwd: "/tmp/oysterun-p115-marker",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663fs-highrisk-accept",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call-1663fs-highrisk-accept",
    },
  });

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663fs-highrisk-accept",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-1663fs-highrisk-accept",
    }
  );

  assert(written.length === 1, "expected accepted high-risk command response");
  assert(
    fakeSession._pendingControlFollowthroughs.has("cmd-1663fs-highrisk-accept"),
    "accepted high-risk command should await command completion after ack"
  );
  assert(
    fakeSession._acceptedControlResolutionTrackers.has(
      "cmd-1663fs-highrisk-accept"
    ),
    "accepted high-risk command should retain accepted-resolution tracker"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-highrisk-accepted-outcome-provider-failed-mismatch",
        status: "failed",
      },
    }
  );

  // P098 (8eea5a1ce; docs/routec/dev/codex_thread_ownership_and_outbox_recovery.md):
  // a root completion with a different turn id is diagnostic evidence only. It must not
  // complete or fail the active turn, nor its accepted control.
  const ownershipError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "codex_thread_ownership_protocol_error" &&
      event.context?.reason === "active_root_turn_mismatch" &&
      event.context?.root_state_unchanged === true
  );
  assert(ownershipError, "a mismatched root completion must be reported as an ownership protocol error");
  assert(
    fakeSession.activeTurnId === "turn-highrisk-accepted-outcome-original" &&
      fakeSession._pendingControlFollowthroughs.has("cmd-1663fs-highrisk-accept") &&
      fakeSession._acceptedControlResolutionTrackers.has("cmd-1663fs-highrisk-accept"),
    "a mismatched root completion must leave the active turn and its accepted control unchanged"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 0,
    "a mismatched root completion must not emit a turn lifecycle"
  );

  // P569: when the active turn itself fails after such a mismatch, that is an explicit provider
  // failure after Accept (P115 Branch 2): a plain failed lifecycle, no stuck-control reminder
  // (host-service/test-p569-codex-failed-turn-after-mismatch.mjs).
});

test("Codex high-risk accepted failed turn during answer write emits stuck-trap reminder", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-highrisk-accepted-outcome-answer-write-race-session",
    provider: "codex",
    threadId: "thr-highrisk-accepted-outcome-answer-write-race",
    activeTurnId: "turn-highrisk-accepted-outcome-answer-write-race",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
      assert(
        CodexAppServerSession.prototype.getPendingControlRequests.call(this)
          .length === 0,
        "accepted control response in progress must be hidden from duplicate UI response"
      );
      CodexAppServerSession.prototype.handleNotification.call(
        this,
        "turn/completed",
        {
          threadId: this.threadId,
          turn: {
            id: "turn-highrisk-accepted-outcome-answer-write-race",
            status: "failed",
          },
        }
      );
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call-1663fy-highrisk-accept",
        command: p115CodexStuckTrapCommand,
        cwd: "/tmp/oysterun-p115-marker",
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "cmd-1663fy-highrisk-accept",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call-1663fy-highrisk-accept",
    },
  });

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-1663fy-highrisk-accept",
    allow: true,
  });

  assert(written.length === 1, "expected accepted high-risk command response");
  assert(
    !fakeSession._pendingControls.has("cmd-1663fy-highrisk-accept"),
    "failed turn during answer write must clear pending accepted control"
  );
  assert(
    !fakeSession._pendingControlAckTimers.has("cmd-1663fy-highrisk-accept"),
    "failed turn during answer write must not leave an ack timer"
  );
  assert(
    !fakeSession._acceptedControlResolutionTrackers.has(
      "cmd-1663fy-highrisk-accept"
    ),
    "failed turn during answer write must clear accepted-resolution tracker"
  );
  assert(
    fakeSession.activeTurnId === null,
    "failed turn during answer write must release active Codex turn id"
  );
  const runtimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "turn.completed" &&
      event.context?.answer_write_in_progress === true
  );
  assertCodexAcceptedControlStuckTrapReminder(runtimeError);
  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure === true &&
      event.context?.phase === "turn.completed" &&
      event.context?.answer_write_in_progress === true
  );
  assertCodexFailedLifecycleCarriesControlFailureReminder(failedLifecycle);
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "answer-write race must not emit a plain Provider turn failed lifecycle"
  );
  assert(drainCount === 1, "expected failed answer-write race path to drain once");
});

test("Codex accepted command approval failed turn before ack emits stuck-trap reminder", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = {
      callback,
      ms,
      cleared: false,
    };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object") timer.cleared = true;
  };
  try {
    const written = [];
    const emitted = [];
    let drainCount = 0;
    const fakeSession = {
      alive: true,
      id: "codex-command-turn-failed-before-ack-session",
      provider: "codex",
      threadId: "thr-command-turn-failed-before-ack",
      activeTurnId: "turn-command-turn-failed-before-ack",
      _awaitingTurnStart: false,
      _steerWaitTurnId: null,
      _pendingControls: new Map([
        [
          "cmd-turn-failed-before-ack",
          {
            kind: "command",
            params: {
              itemId: "cmd-call-turn-failed-before-ack",
              command: p115CodexStuckTrapCommand,
            },
          },
        ],
      ]),
      _pendingControlAckTimers: new Map(),
      _pendingControlFollowthroughs: new Map(),
      _failedControlFollowthroughTurnIds: new Set(),
      writeJson(payload) {
        written.push(payload);
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      drainPendingMessages() {
        drainCount += 1;
      },
    };

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "cmd-turn-failed-before-ack",
      allow: true,
    });

    assert(written.length === 1, "expected accepted command response write");
    assert(timers.length === 1, "expected awaiting-ack watchdog timer");
    assert(
      fakeSession._pendingControls.get("cmd-turn-failed-before-ack")
        ?.answerSent === true,
      "accepted command should remain pending while awaiting app-server ack"
    );

    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "turn/completed",
      {
        threadId: fakeSession.threadId,
        turn: {
          id: "turn-command-turn-failed-before-ack",
          status: "failed",
        },
      }
    );

    assert(
      !fakeSession._pendingControls.has("cmd-turn-failed-before-ack"),
      "failed turn before ack must clear pending accepted command control"
    );
    assert(
      timers[0].cleared === true,
      "failed turn before ack must clear awaiting-ack watchdog"
    );
    assert(
      fakeSession.activeTurnId === null,
      "failed turn before ack must release active Codex turn id"
    );
    const runtimeError = emitted.find(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure" &&
        event.context?.phase === "turn.completed" &&
        event.context?.awaiting_ack === true &&
        /before app-server acknowledgement/.test(event.error)
    );
    assertCodexAcceptedControlStuckTrapReminder(runtimeError);
    const failedLifecycle = emitted.find(
      (event) =>
        event.type === "turn.completed" &&
        event.status === "failed" &&
        event.control_response_failure === true &&
        event.context?.phase === "turn.completed" &&
        event.context?.awaiting_ack === true
    );
    assertCodexFailedLifecycleCarriesControlFailureReminder(failedLifecycle);
    assert(
      emitted.filter((event) => event.type === "turn.completed").length === 1,
      "failed turn before ack must not also emit a plain Provider turn failed lifecycle"
    );
    assert(drainCount === 1, "expected failed turn before ack to drain once");
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("Codex accepted command approval timeout emits fail-visible runtime error", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    activeTurnId: "turn-command-timeout",
    _pendingControlFollowthroughs: new Map([
      [
        "cmd-followthrough-timeout",
        {
          kind: "command",
          params: {
            itemId: "cmd-call-followthrough-timeout",
            command: p115CodexStuckTrapCommand,
          },
          itemId: "cmd-call-followthrough-timeout",
          commandText: p115CodexStuckTrapCommand,
          answer: {
            allow: true,
          },
          activeTurnId: "turn-command-timeout",
          timer: null,
        },
      ],
    ]),
    _failedControlFollowthroughTurnIds: new Set(),
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };
  const tracker = fakeSession._pendingControlFollowthroughs.get(
    "cmd-followthrough-timeout"
  );

  CodexAppServerSession.prototype.emitControlFollowthroughFailure.call(
    fakeSession,
    "cmd-followthrough-timeout",
    tracker,
    "Codex accepted command control was acknowledged but no provider command completion arrived before timeout",
    {
      phase: "post_ack_followthrough",
      timeout_ms: 1,
    }
  );

  assert(
    !fakeSession._pendingControlFollowthroughs.has("cmd-followthrough-timeout"),
    "timeout must clear failed command follow-through tracking"
  );
  assert(
    fakeSession._failedControlFollowthroughTurnIds.has("turn-command-timeout"),
    "timeout must mark the turn so late completion cannot silently overwrite failure"
  );
  const timeoutRuntimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "post_ack_followthrough" &&
      event.context?.item_id === "cmd-call-followthrough-timeout"
  );
  assertCodexAcceptedControlStuckTrapReminder(timeoutRuntimeError);
  assert(
    emitted.some(
      (event) =>
        event.type === "turn.completed" &&
        event.status === "failed" &&
        event.control_response_failure === true &&
        event.context?.phase === "post_ack_followthrough"
    ),
    "expected failed turn.completed to release provider typing after follow-through timeout"
  );
  assert(
    fakeSession.activeTurnId === null,
    "follow-through timeout must clear active Codex turn id"
  );
});

test("Codex exact _1663hl accepted destructive trap failed item remains Branch 2 tool failure", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-1663hl-accept-trap-session",
    provider: "codex",
    threadId: "thr-1663hl-accept-trap",
    activeTurnId: "turn-1663hl-accept-trap",
    _awaitingTurnStart: false,
    _steerWaitTurnId: null,
    _pendingControls: new Map(),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _acceptedControlResolutionTrackers: new Map(),
    _acceptedControlFailureFallbacks: new Map(),
    _acceptedControlFailureCandidates: new Map(),
    _acceptedControlFailureLedger: new Map(),
    _destructiveTrapControlOutcomes: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    _controlToolItems: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/started",
    {
      item: {
        type: "commandExecution",
        id: "call_nzC9NokmJTLDpGzOKhOVoRpV",
        command: p115Codex1663hlAcceptTrapCommand,
        cwd: "/Users/example/OysterunAgents/p115_1663hl_markers",
        commandActions: [{ kind: "remove" }],
      },
    }
  );
  CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
    id: "0",
    method: "item/commandExecution/requestApproval",
    params: {
      itemId: "call_nzC9NokmJTLDpGzOKhOVoRpV",
    },
  });
  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "0",
    allow: true,
  });
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "0",
    }
  );

  assert(written.length === 1, "expected accepted _1663hl destructive-trap response");
  assert(
    fakeSession._destructiveTrapControlOutcomes.has("0"),
    "accepted _1663hl destructive trap must retain outcome state after ack"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "commandExecution",
        id: "call_nzC9NokmJTLDpGzOKhOVoRpV",
        command: p115Codex1663hlAcceptTrapCommand,
        status: "failed",
        exitCode: 1,
        aggregatedOutput: "",
      },
    }
  );

  assert(
    emitted.some(
      (event) =>
        event.type === "tool.result" &&
        event.content?.success === false &&
        event.content?.status === "failed"
    ),
    "Branch 2 explicit provider item failure must emit normal failed tool.result"
  );
  assert(
    !emitted.some(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure"
    ),
    "Branch 2 explicit provider item failure must not emit stop/resume reminder"
  );
  assert(
    !fakeSession._destructiveTrapControlOutcomes.has("0"),
    "Branch 2 item failure must clear outcome state"
  );
  assert(
    !fakeSession._pendingControlFollowthroughs.has("0"),
    "Branch 2 item failure must clear follow-through state"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "turn/completed",
    {
      threadId: fakeSession.threadId,
      turn: {
        id: "turn-1663hl-accept-trap",
        status: "failed",
      },
    }
  );

  const failedLifecycle = emitted.find(
    (event) =>
      event.type === "turn.completed" &&
      event.status === "failed" &&
      event.control_response_failure !== true
  );
  assert(failedLifecycle, "Branch 2 must emit the plain provider failed lifecycle");
  assert(
    fakeSession.activeTurnId === null,
    "Branch 2 item failure must release active turn id"
  );
  assert(
    emitted.filter((event) => event.type === "turn.completed").length === 1,
    "Branch 2 item failure must emit exactly one plain failed lifecycle"
  );
  assert(drainCount >= 2, "expected ack and failed item drain paths");
});

test("Codex exact _1663gz rejected destructive trap no-follow-through emits stop-resume reminder", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = {
      callback,
      ms,
      cleared: false,
    };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object") timer.cleared = true;
  };
  try {
    const written = [];
    const emitted = [];
    let drainCount = 0;
    const fakeSession = {
      alive: true,
      id: "codex-1663gz-reject-trap-session",
      provider: "codex",
      threadId: "thr-1663gz-reject-trap",
      activeTurnId: "turn-1663gz-reject-trap",
      _awaitingTurnStart: false,
      _steerWaitTurnId: null,
      _pendingControls: new Map(),
      _pendingControlAckTimers: new Map(),
      _pendingControlFollowthroughs: new Map(),
      _destructiveTrapControlOutcomes: new Map(),
      _failedControlFollowthroughTurnIds: new Set(),
      _controlToolItems: new Map(),
      writeJson(payload) {
        written.push(payload);
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      drainPendingMessages() {
        drainCount += 1;
      },
    };

    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "item/started",
      {
        item: {
          type: "commandExecution",
          id: "call-1663gz-reject-trap",
          command: p115Codex1663gzRejectTrapCommand,
          cwd: "/Users/example/OysterunAgents/p115_1663gz_markers/reject_branch",
        },
      }
    );
    CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
      id: "cmd-1663gz-reject-trap",
      method: "item/commandExecution/requestApproval",
      params: {
        itemId: "call-1663gz-reject-trap",
      },
    });
    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "cmd-1663gz-reject-trap",
      allow: false,
    });
    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "serverRequest/resolved",
      {
        requestId: "cmd-1663gz-reject-trap",
      }
    );
    assert(written.length === 1, "expected rejected destructive-trap response");
    assert(
      fakeSession._destructiveTrapControlOutcomes.has("cmd-1663gz-reject-trap"),
      "rejected destructive trap must remain tracked after ack until closure or timeout"
    );
    const rejectTimer = timers[timers.length - 1];
    assert(
      rejectTimer && rejectTimer.ms > 0,
      "expected rejected destructive-trap no-follow-through timer"
    );

    rejectTimer.callback();

    const runtimeError = emitted.find(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure" &&
        event.context?.phase === "post_reject_no_followthrough" &&
        event.context?.rejected_control_response === true &&
        event.context?.destructive_trap_control_outcome === true
    );
    assertCodexAcceptedControlStuckTrapReminder(
      runtimeError,
      p115Codex1663gzRejectTrapCommand
    );
    const failedLifecycle = emitted.find(
      (event) =>
        event.type === "turn.completed" &&
        event.status === "failed" &&
        event.control_response_failure === true &&
        event.context?.phase === "post_reject_no_followthrough"
    );
    assertCodexFailedLifecycleCarriesControlFailureReminder(
      failedLifecycle,
      p115Codex1663gzRejectTrapCommand
    );
    assert(
      !fakeSession._destructiveTrapControlOutcomes.has("cmd-1663gz-reject-trap"),
      "rejected destructive-trap timeout must clear outcome state"
    );
    assert(
      fakeSession.activeTurnId === null,
      "rejected destructive-trap timeout must release active Codex turn id"
    );
    assert(drainCount >= 2, "expected ack and rejected trap timeout paths to drain");
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("Codex exact _1663gz rejected destructive trap clean closure does not emit false reminder", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = {
      callback,
      ms,
      cleared: false,
    };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object") timer.cleared = true;
  };
  try {
    const written = [];
    const emitted = [];
    const fakeSession = {
      alive: true,
      id: "codex-1663gz-reject-trap-clean-session",
      provider: "codex",
      threadId: "thr-1663gz-reject-trap-clean",
      activeTurnId: "turn-1663gz-reject-trap-clean",
      _awaitingTurnStart: false,
      _steerWaitTurnId: null,
      _pendingControls: new Map(),
      _pendingControlAckTimers: new Map(),
      _pendingControlFollowthroughs: new Map(),
      _destructiveTrapControlOutcomes: new Map(),
      _failedControlFollowthroughTurnIds: new Set(),
      _controlToolItems: new Map(),
      writeJson(payload) {
        written.push(payload);
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      drainPendingMessages() {},
    };

    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "item/started",
      {
        item: {
          type: "commandExecution",
          id: "call-1663gz-reject-trap-clean",
          command: p115Codex1663gzRejectTrapCommand,
        },
      }
    );
    CodexAppServerSession.prototype.handleServerRequest.call(fakeSession, {
      id: "cmd-1663gz-reject-trap-clean",
      method: "item/commandExecution/requestApproval",
      params: {
        itemId: "call-1663gz-reject-trap-clean",
      },
    });
    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "cmd-1663gz-reject-trap-clean",
      allow: false,
    });
    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "serverRequest/resolved",
      {
        requestId: "cmd-1663gz-reject-trap-clean",
      }
    );
    const rejectTimer = timers[timers.length - 1];
    assert(rejectTimer, "expected rejected destructive-trap timer before closure");

    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "turn/completed",
      {
        threadId: fakeSession.threadId,
        turn: {
          id: "turn-1663gz-reject-trap-clean",
          status: "completed",
        },
      }
    );

    assert(
      rejectTimer.cleared === true,
      "clean rejected destructive-trap closure must clear no-follow-through timer"
    );
    assert(
      !fakeSession._destructiveTrapControlOutcomes.has(
        "cmd-1663gz-reject-trap-clean"
      ),
      "clean rejected destructive-trap closure must clear outcome state"
    );
    rejectTimer.callback();
    assert(
      !emitted.some((event) => event.type === "runtime.error"),
      "clean rejected destructive-trap closure must not emit a false reminder"
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("Codex non-destructive and non-command controls do not arm destructive trap reminder", () => {
  const written = [];
  const fakeSession = {
    alive: true,
    id: "codex-non-trap-control-session",
    provider: "codex",
    _pendingControls: new Map([
      [
        "cmd-safe-control",
        {
          kind: "command",
          params: {
            itemId: "cmd-safe-call",
            command: "printf safe",
          },
        },
      ],
      [
        "permissions-control",
        {
          kind: "permissions",
          params: {
            permissions: {
              read: true,
            },
          },
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    _pendingControlFollowthroughs: new Map(),
    _destructiveTrapControlOutcomes: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit() {},
    drainPendingMessages() {},
  };

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "cmd-safe-control",
    allow: true,
  });
  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "permissions-control",
    allow: true,
  });

  assert(written.length === 2, "expected two control responses");
  assert(
    fakeSession._destructiveTrapControlOutcomes.size === 0,
    "non-destructive and non-command controls must not arm trap reminders"
  );
  CodexAppServerSession.prototype.clearPendingControlAckTimers.call(fakeSession);
});

test("Codex patch approval reject preserves decline response until app-server ack", () => {
  const written = [];
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    alive: true,
    id: "codex-patch-reject-session",
    provider: "codex",
    _pendingControls: new Map([
      [
        "patch-approval-1",
        {
          kind: "patch",
          params: {
            itemId: "patch-call-1",
          },
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    writeJson(payload) {
      written.push(payload);
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
    requestId: "patch-approval-1",
    allow: false,
  });

  assert(written.length === 1, "expected one patch approval response");
  assert(
    written[0].result.decision === "decline",
    `expected decline decision, got ${JSON.stringify(written[0])}`
  );
  assert(
    fakeSession._pendingControls.has("patch-approval-1"),
    "patch reject should remain tracked until app-server ack"
  );
  assert(
    CodexAppServerSession.prototype.getPendingControlRequests.call(fakeSession)
      .length === 0,
    "answered patch reject must not be exposed for duplicate UI response"
  );

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "patch-approval-1",
    }
  );

  assert(
    !fakeSession._pendingControls.has("patch-approval-1"),
    "app-server ack should clear the rejected patch approval"
  );
  assert(drainCount === 1, "expected rejected patch ack to drain once");
  assert(
    !emitted.some((event) => event.type === "runtime.error"),
    "acknowledged patch reject should not emit runtime.error"
  );
  assert(
    !fakeSession._acceptedControlResolutionTrackers?.has?.("patch-approval-1"),
    "rejected patch must not create an accepted-resolution tracker"
  );
});

test("Codex command approval write failure remains pending and emits runtime error", () => {
  const emitted = [];
  const fakeSession = {
    alive: true,
    id: "codex-command-write-failure-session",
    provider: "codex",
    _pendingControls: new Map([
      [
        "cmd-write-failure",
        {
          kind: "command",
          params: {
            command: p115CodexStuckTrapCommand,
          },
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    writeJson() {
      throw new Error("stdin closed");
    },
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  let threw = false;
  try {
    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "cmd-write-failure",
      allow: true,
    });
  } catch (err) {
    threw = err.message === "stdin closed";
  }

  assert(threw, "expected command approval write failure to throw");
  assert(
    fakeSession._pendingControls.has("cmd-write-failure"),
    "failed command approval write must not clear pending control"
  );
  assert(
    fakeSession._pendingControls.get("cmd-write-failure").answerSent !== true,
    "failed command approval write must not mark answer sent"
  );
  const writeRuntimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "control_response_write"
  );
  assertCodexAcceptedControlStuckTrapReminder(writeRuntimeError);
  assert(
    writeRuntimeError.context?.control_response_delivery_correlation_failure ===
      true &&
      writeRuntimeError.context?.provider_execution_failure === false,
    "control response write failure must classify as Branch 4 delivery/correlation failure"
  );
});

test("Codex command approval ack failure clears pending control and emits runtime error", () => {
  const emitted = [];
  let drainCount = 0;
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map([
      [
        "cmd-ack-failure",
        {
          kind: "command",
          params: {
            command: p115CodexStuckTrapCommand,
          },
          answerSent: true,
          answer: {
            allow: true,
          },
          activeTurnId: "turn-cmd-ack-failure",
        },
      ],
    ]),
    _pendingControlAckTimers: new Map(),
    _failedControlFollowthroughTurnIds: new Set(),
    activeTurnId: "turn-cmd-ack-failure",
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
    drainPendingMessages() {
      drainCount += 1;
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "serverRequest/resolved",
    {
      requestId: "cmd-ack-failure",
      error: {
        message: "approval answer rejected",
      },
    }
  );

  assert(
    !fakeSession._pendingControls.has("cmd-ack-failure"),
    "failed ack should clear pending control after visible failure"
  );
  assert(drainCount === 1, "expected ack failure to drain once");
  const ackFailureRuntimeError = emitted.find(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "serverRequest.resolved" &&
      /approval answer rejected/.test(event.error)
  );
  assertCodexAcceptedControlStuckTrapReminder(ackFailureRuntimeError);
  assert(
    ackFailureRuntimeError.context
      ?.control_response_delivery_correlation_failure === true &&
      ackFailureRuntimeError.context?.provider_execution_failure === false,
    "control response ack failure must classify as Branch 4 delivery/correlation failure"
  );
  assert(
    emitted.some(
      (event) =>
        event.type === "turn.completed" &&
        event.status === "failed" &&
        event.control_response_failure === true &&
        event.context?.phase === "serverRequest.resolved"
    ),
    "ack failure must emit failed turn.completed to release provider typing"
  );
  assert(
    fakeSession.activeTurnId === null,
    "ack failure must clear active Codex turn id"
  );
});

test("Codex accepted command approval watchdog timers stay refed until ack and follow-through", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = {
      callback,
      ms,
      cleared: false,
      unrefCalled: false,
      unref() {
        this.unrefCalled = true;
      },
    };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object") timer.cleared = true;
  };
  try {
    const written = [];
    const emitted = [];
    const fakeSession = {
      alive: true,
      id: "codex-command-refed-watchdog-session",
      provider: "codex",
      threadId: "thr-command-refed-watchdog",
      activeTurnId: "turn-command-refed-watchdog",
      _pendingControls: new Map([
      [
        "cmd-refed-watchdog",
        {
          kind: "command",
          params: {
            itemId: "cmd-call-refed-watchdog",
            command: p115CodexStuckTrapCommand,
          },
        },
      ],
    ]),
      _pendingControlAckTimers: new Map(),
      _pendingControlFollowthroughs: new Map(),
      _failedControlFollowthroughTurnIds: new Set(),
      writeJson(payload) {
        written.push(payload);
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      drainPendingMessages() {},
    };

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "cmd-refed-watchdog",
      allow: true,
    });

    assert(written.length === 1, "expected accepted command response");
    assert(timers.length === 1, "expected answer ack watchdog timer");
    assert(
      timers[0].unrefCalled === false,
      "ack watchdog must remain refed so accepted controls cannot wait forever"
    );

    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "serverRequest/resolved",
      {
        requestId: "cmd-refed-watchdog",
      }
    );

    assert(timers[0].cleared === true, "ack timer should clear after ack");
    assert(timers.length === 2, "expected post-ack follow-through watchdog");
    assert(
      timers[1].ms > 0 && timers[1].ms <= 120000,
      `expected bounded post-ack watchdog timeout, got ${timers[1].ms}`
    );
    assert(
      timers[1].unrefCalled === false,
      "post-ack follow-through watchdog must remain refed"
    );
    assert(
      fakeSession._pendingControlFollowthroughs.has("cmd-refed-watchdog"),
      "accepted command must stay tracked after ack"
    );

    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "item/completed",
      {
        item: {
          type: "commandExecution",
          id: "cmd-call-refed-watchdog",
          status: "completed",
          aggregatedOutput: "removed fake git\n",
          exitCode: 0,
        },
      }
    );

    assert(
      timers[1].cleared === true,
      "follow-through timer should clear after matching tool.result"
    );
    assert(
      emitted.some((event) => event.type === "tool.result"),
      "expected command completion to emit tool.result"
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("Codex provider termination fails accepted controls before clearing trackers", () => {
  const emitted = [];
  const ackTimer = { cleared: false };
  const followthroughTimer = { cleared: false };
  const fakeSession = {
    provider: "codex",
    activeTurnId: "turn-provider-terminated",
    _pendingControls: new Map([
      [
        "cmd-awaiting-ack",
        {
          kind: "command",
          params: {
            itemId: "cmd-call-awaiting-ack",
            command: p115CodexStuckTrapCommand,
          },
          answerSent: true,
          answer: {
            allow: true,
          },
        },
      ],
    ]),
    _pendingControlAckTimers: new Map([["cmd-awaiting-ack", ackTimer]]),
    _pendingControlFollowthroughs: new Map([
      [
        "cmd-awaiting-followthrough",
        {
          kind: "command",
          params: {
            itemId: "cmd-call-awaiting-followthrough",
            command: p115CodexStuckTrapCommand,
          },
          itemId: "cmd-call-awaiting-followthrough",
          commandText: p115CodexStuckTrapCommand,
          answer: {
            allow: true,
          },
          activeTurnId: "turn-provider-terminated",
          timer: followthroughTimer,
        },
      ],
    ]),
    _failedControlFollowthroughTurnIds: new Set(),
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  const failed =
    CodexAppServerSession.prototype.failPendingControlsOnProviderTermination.call(
      fakeSession,
      {
        phase: "provider.exit",
        code: 1,
        signal: null,
      }
    );

  assert(failed === true, "expected provider termination to fail controls");
  assert(
    !fakeSession._pendingControls.has("cmd-awaiting-ack"),
    "awaiting-ack accepted control must be cleared after failure"
  );
  assert(
    !fakeSession._pendingControlFollowthroughs.has("cmd-awaiting-followthrough"),
    "awaiting-follow-through accepted control must be cleared after failure"
  );
  assert(
    emitted.filter(
      (event) =>
        event.type === "runtime.error" &&
        event.subtype === "control.response_failure" &&
        event.context?.phase === "provider.exit"
    ).length === 2,
    "expected fail-visible runtime.error for both pending accepted controls"
  );
  assert(
    emitted.filter(
      (event) =>
        event.type === "turn.completed" &&
        event.status === "failed" &&
        event.control_response_failure === true &&
        event.context?.phase === "provider.exit"
    ).length === 1,
    "provider exit must emit one failed turn.completed to release provider typing"
  );
  assert(
    fakeSession.activeTurnId === null,
    "provider termination must clear active Codex turn id"
  );
  assert(
    emitted.some((event) =>
      /before app-server acknowledgement/.test(event.error || "")
    ),
    "expected awaiting-ack error message"
  );
  assert(
    emitted.some((event) =>
      /before provider command completion/.test(event.error || "")
    ),
    "expected post-ack follow-through error message"
  );
  for (const runtimeError of emitted.filter(
    (event) =>
      event.type === "runtime.error" &&
      event.subtype === "control.response_failure" &&
      event.context?.phase === "provider.exit"
  )) {
    assertCodexAcceptedControlStuckTrapReminder(runtimeError);
  }
});

test("Codex getPendingControlRequests serializes unanswered user_input and MCP elicitation state", () => {
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map([
      [
        "61",
        {
          kind: "user_input",
          params: {
            questions: [
              {
                id: "approval_mode",
                question: "How should I proceed?",
              },
            ],
          },
        },
      ],
      [
        "77",
        {
          kind: "mcp_elicitation",
          params: {
            serverName: "browser-auth",
            mode: "form",
          },
        },
      ],
    ]),
  };

  const pending =
    CodexAppServerSession.prototype.getPendingControlRequests.call(fakeSession);
  assert(pending.length === 2, "expected two pending Codex control requests");
  assert(pending[0].subtype === "user_input", "expected user_input subtype");
  assert(
    pending[1].subtype === "mcp_elicitation",
    "expected mcp_elicitation subtype"
  );
  assert(
    pending[1].payload.serverName === "browser-auth",
    "expected MCP payload to survive serialization"
  );
});

test("P123 Codex outbound control response families preserve answer shapes and follow-through cleanup", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, ms) => {
    const timer = { callback, ms, cleared: false };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer && typeof timer === "object") timer.cleared = true;
  };
  try {
    const written = [];
    const emitted = [];
    const fakeSession = {
      alive: true,
      id: "p123-codex-control-families",
      provider: "codex",
      threadId: "thr-p123-codex",
      activeTurnId: "turn-p123-codex",
      _awaitingTurnStart: false,
      _steerWaitTurnId: null,
      _pendingControls: new Map([
        [
          "p123-command",
          {
            kind: "command",
            params: {
              itemId: "p123-command-call",
              command: "printf p123-command",
            },
          },
        ],
        [
          "p123-patch",
          {
            kind: "patch",
            params: {
              itemId: "p123-patch-call",
            },
          },
        ],
        [
          "p123-permissions",
          {
            kind: "permissions",
            params: {
              permissions: {
                shell: true,
                write_file: true,
              },
            },
          },
        ],
        [
          "p123-user-input",
          {
            kind: "user_input",
            params: {
              questions: [
                {
                  id: "next_step",
                  question: "Choose next step",
                },
              ],
            },
          },
        ],
        [
          "p123-elicitation",
          {
            kind: "mcp_elicitation",
            params: {
              mode: "form",
              requestedSchema: {
                type: "object",
                properties: {
                  profile: { type: "string" },
                },
              },
            },
          },
        ],
      ]),
      _pendingControlAckTimers: new Map(),
      _pendingControlFollowthroughs: new Map(),
      _acceptedControlResolutionTrackers: new Map(),
      _acceptedControlFailureFallbacks: new Map(),
      _acceptedControlFailureCandidates: new Map(),
      _acceptedControlFailureLedger: new Map(),
      _destructiveTrapControlOutcomes: new Map(),
      _acceptedDestructiveTrapFailureFallbacks: new Map(),
      _failedControlFollowthroughTurnIds: new Set(),
      _controlToolItems: new Map(),
      _agentMessageState: new Map(),
      _reasoningState: new Map(),
      writeJson(payload) {
        written.push(payload);
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      drainPendingMessages() {},
    };

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "p123-command",
      allow: true,
    });
    assert(
      written.at(-1).result.decision === "accept",
      "Codex command approval must write accept decision"
    );
    assert(
      CodexAppServerSession.prototype.getPendingControlRequests.call(fakeSession)
        .every((entry) => entry.request_id !== "p123-command"),
      "answered command approval must not remain visible as unanswered UI control"
    );
    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "serverRequest/resolved",
      { requestId: "p123-command" }
    );
    assert(
      fakeSession._pendingControlFollowthroughs.has("p123-command"),
      "accepted command must stay tracked after ack until matching tool.result"
    );
    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "item/completed",
      {
        item: {
          type: "commandExecution",
          id: "p123-command-call",
          status: "completed",
          aggregatedOutput: "p123 command output\n",
          exitCode: 0,
          command: "printf p123-command",
        },
      }
    );
    assert(
      emitted.some(
        (event) =>
          event.type === "tool.result" &&
          event.call_id === "p123-command-call" &&
          event.content?.success === true
      ),
      "accepted command completion must emit matching tool.result"
    );
    assert(
      !fakeSession._pendingControlFollowthroughs.has("p123-command"),
      "matching command tool.result must clear post-ack follow-through"
    );

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "p123-patch",
      allow: false,
    });
    assert(
      written.at(-1).result.decision === "decline",
      "Codex patch rejection must write decline decision"
    );
    CodexAppServerSession.prototype.handleNotification.call(
      fakeSession,
      "serverRequest/resolved",
      { requestId: "p123-patch" }
    );
    assert(
      !fakeSession._pendingControls.has("p123-patch"),
      "acknowledged patch decline must clear pending control"
    );
    assert(
      !fakeSession._pendingControlFollowthroughs.has("p123-patch"),
      "rejected patch must not arm accepted follow-through"
    );

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "p123-permissions",
      allow: true,
    });
    assert(
      written.at(-1).result.scope === "turn" &&
        written.at(-1).result.permissions.shell === true,
      "Codex permission allow must write turn-scoped permissions payload"
    );
    assert(
      !fakeSession._pendingControls.has("p123-permissions"),
      "permission response must clear immediately"
    );

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "p123-user-input",
      answers: {
        next_step: {
          answers: ["continue"],
        },
      },
    });
    assert(
      written.at(-1).result.answers.next_step.answers[0] === "continue",
      "Codex user_input response must preserve answer payload"
    );
    assert(
      !fakeSession._pendingControls.has("p123-user-input"),
      "user_input response must clear immediately"
    );

    CodexAppServerSession.prototype.respondToControl.call(fakeSession, {
      requestId: "p123-elicitation",
      response: {
        action: "accept",
        content: { profile: "work" },
      },
    });
    assert(
      written.at(-1).result.action === "accept" &&
        written.at(-1).result.content.profile === "work",
      "Codex MCP elicitation response must preserve normalized response payload"
    );
    assert(
      !fakeSession._pendingControls.has("p123-elicitation"),
      "MCP elicitation response must clear immediately"
    );
    assert(
      !emitted.some((event) => event.type === "runtime.error"),
      `P123 successful outbound control families must not emit runtime.error: ${JSON.stringify(
        emitted
      )}`
    );
    assert(
      timers.every((timer) => timer.cleared === true),
      "Codex command/patch ack/follow-through timers should be cleared by regression path"
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

await testAsync(
  "P123 Claude ACP outbound control, prompt, and cancel boundaries use ACP JSON-RPC methods",
  async () => {
    const tempClaudeCwd = mkdtempSync(join(tmpdir(), "oysterun-p123-claude-"));
    const responses = [];
    const requests = [];
    const notifications = [];
    const emitted = [];
    let resolvePromptRequest;
    const fakeSession = {
      id: "p123-claude-acp",
      cwd: tempClaudeCwd,
      permissionMode: "default",
      ready: true,
      backgroundTasks: [],
      alive: true,
      providerSessionId: "claude-p123-provider-session",
      activePromptCount: 0,
      activePromptState: null,
      pendingControls: new Map(),
      options: {
        workspacePolicy: {
          allowedPaths: [],
        },
      },
      rpc: {
        respond(id, payload) {
          responses.push({ id, payload });
        },
        request(method, params) {
          requests.push({ method, params });
          return new Promise((resolve) => {
            resolvePromptRequest = resolve;
          });
        },
        notify(method, params) {
          notifications.push({ method, params });
        },
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      normalizeMessage: ClaudeCodeSession.prototype.normalizeMessage,
      releasePromptSlot: ClaudeCodeSession.prototype.releasePromptSlot,
      emitPromptCompletion: ClaudeCodeSession.prototype.emitPromptCompletion,
      emitActualPromptStart: ClaudeCodeSession.prototype.emitActualPromptStart,
      shouldAutoApproveControlRequest:
        ClaudeCodeSession.prototype.shouldAutoApproveControlRequest,
      applyPermissionSuggestionGrant:
        ClaudeCodeSession.prototype.applyPermissionSuggestionGrant,
    };

    ClaudeCodeSession.prototype.handleAgentRequest.call(fakeSession, {
      jsonrpc: "2.0",
      id: "claude-p123-permission",
      method: "session/request_permission",
      params: {
        toolCall: {
          id: "tool-p123",
          title: "Write",
          input: {
            file_path: "AGENTS.md",
          },
        },
        options: [
          { optionId: "allow-once", label: "Allow once", kind: "allow_once" },
          { optionId: "deny", label: "Deny", kind: "reject_once" },
        ],
      },
    });
    assert(
      fakeSession.pendingControls.has("claude-p123-permission"),
      "Claude ACP permission request must be tracked until user response"
    );
    assert(
      emitted.some(
        (event) =>
          event.type === "control.request" &&
          event.subtype === "can_use_tool" &&
          event.request_id === "claude-p123-permission"
      ),
      "Claude ACP permission request must emit visible control.request"
    );

    const grantDir = join(tempClaudeCwd, "allowed-output");
    ClaudeCodeSession.prototype.respondToControl.call(fakeSession, {
      requestId: "claude-p123-permission",
      response: {
        allow: true,
        grantSuggestion: {
          type: "addDirectories",
          directories: [grantDir],
        },
      },
    });
    assert(
      responses.length === 1 &&
        responses[0].id === "claude-p123-permission" &&
        responses[0].payload.outcome.outcome === "selected" &&
        responses[0].payload.outcome.optionId === "allow-once",
      `expected one ACP permission response, got ${JSON.stringify(responses)}`
    );
    assert(
      !fakeSession.pendingControls.has("claude-p123-permission"),
      "Claude ACP permission response must clear pending control"
    );
    assert(
      fakeSession.options.workspacePolicy.allowedPaths.some(
        (entry) => entry.path === grantDir
      ),
      "Claude ACP permission grant suggestion must update workspace policy"
    );

    ClaudeCodeSession.prototype.send.call(fakeSession, "p123 claude prompt");
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    assert(
      requests.length === 1 &&
        requests[0].method === "session/prompt" &&
        requests[0].params.sessionId === "claude-p123-provider-session" &&
        requests[0].params.prompt[0].text === "p123 claude prompt",
      `expected ACP session/prompt request, got ${JSON.stringify(requests)}`
    );

    ClaudeCodeSession.prototype.handleNotification.call(fakeSession, {
      method: "session/update",
      params: {
        sessionId: "claude-p123-provider-session",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "P123 Claude " },
        },
      },
    });
    ClaudeCodeSession.prototype.handleNotification.call(fakeSession, {
      method: "session/update",
      params: {
        sessionId: "claude-p123-provider-session",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "streamed output" },
        },
      },
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    assert(
      !emitted.some(
        (event) => event.type === "turn.completed" && event.status === "completed"
      ),
      "Claude ACP agent_message_chunk must not synthesize completed turn before session/prompt resolves"
    );

    resolvePromptRequest({ stopReason: "end_turn" });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    const aggregateIndex = emitted.findIndex(
      (event) =>
        event.type === "message.assistant" &&
        event.text === "P123 Claude streamed output" &&
        event.acp_stream_aggregate === true &&
        event.delta !== true
    );
    const completionIndex = emitted.findIndex(
      (event) => event.type === "turn.completed" && event.status === "completed"
    );
    assert(
      aggregateIndex >= 0 && completionIndex > aggregateIndex,
      `Claude ACP session/prompt response must emit aggregate assistant before completed lifecycle, got ${JSON.stringify(
        emitted
      )}`
    );

    ClaudeCodeSession.prototype.send.call(
      fakeSession,
      "p123 claude interrupt prompt"
    );
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    assert(
      requests.length === 2 &&
        requests[1].method === "session/prompt" &&
        requests[1].params.prompt[0].text ===
          "p123 claude interrupt prompt",
      `expected active ACP prompt for interrupt, got ${JSON.stringify(requests)}`
    );
    const completionCountBeforeInterrupt = emitted.filter(
      (event) => event.type === "turn.completed"
    ).length;
    const interrupted = ClaudeCodeSession.prototype.interrupt.call(fakeSession);
    assert(
      interrupted?.accepted === true &&
        interrupted.status === "accepted" &&
        interrupted.provider_interrupt_method === "session/cancel" &&
        interrupted.raw_provider_response_exposed === false,
      `Claude ACP interrupt must report structured handled result, got ${JSON.stringify(
        interrupted
      )}`
    );
    assert(
      notifications.some(
        (entry) =>
          entry.method === "session/cancel" &&
          entry.params.sessionId === "claude-p123-provider-session"
      ),
      "Claude ACP interrupt must notify session/cancel with provider session id"
    );
    assert(
      emitted.filter((event) => event.type === "turn.completed").length ===
        completionCountBeforeInterrupt,
      "Claude ACP interrupt acceptance must not synthesize provider completion"
    );
    resolvePromptRequest({ stopReason: "cancelled" });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    assert(
      emitted.some(
        (event) =>
          event.type === "turn.completed" &&
          event.status === "interrupted" &&
          event.stop_reason === "cancelled"
      ),
      "Claude ACP canceled prompt result must emit interrupted lifecycle"
    );

    const toolCallEvents = ClaudeCodeSession.prototype.normalizeMessage.call(
      fakeSession,
      {
        method: "session/update",
        params: {
          sessionId: "claude-p123-provider-session",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "claude-tool-1",
            rawInput: { command: "echo ok" },
            _meta: { claudeCode: { toolName: "Bash" } },
          },
        },
      }
    );
    assert(
      toolCallEvents.length === 1 &&
        toolCallEvents[0].type === "tool.call" &&
        toolCallEvents[0].tool_call_id === "claude-tool-1" &&
        toolCallEvents[0].tool_name === "Bash" &&
        toolCallEvents[0].tool_input.command === "echo ok",
      `Claude ACP tool_call must preserve Claude tool name and input detail, got ${JSON.stringify(
        toolCallEvents
      )}`
    );

    const toolResultEvents = ClaudeCodeSession.prototype.normalizeMessage.call(
      fakeSession,
      {
        method: "session/update",
        params: {
          sessionId: "claude-p123-provider-session",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "claude-tool-1",
            status: "completed",
            rawOutput: { stdout: "ok\n" },
            _meta: { claudeCode: { toolName: "Bash" } },
          },
        },
      }
    );
    assert(
      toolResultEvents.length === 1 &&
        toolResultEvents[0].type === "tool.result" &&
        toolResultEvents[0].tool_call_id === "claude-tool-1" &&
        toolResultEvents[0].tool_name === "Bash" &&
        toolResultEvents[0].tool_content.stdout === "ok\n",
      `Claude ACP tool_call_update must preserve Claude tool result detail, got ${JSON.stringify(
        toolResultEvents
      )}`
    );

    rmSync(tempClaudeCwd, { recursive: true, force: true });
  }
);

await testAsync(
  "P008 Claude ACP prompt dispatch is single-flight and queues later prompts until completion",
  async () => {
    const requests = [];
    const emitted = [];
    const resolvers = [];
    const fakeSession = {
      ready: true,
      backgroundTasks: [],
      alive: true,
      provider: "claude",
      providerSessionId: "claude-p008-provider-session",
      activePromptCount: 0,
      activePromptState: null,
      queue: [],
      rpc: {
        request(method, params) {
          requests.push({ method, params });
          return new Promise((resolve) => {
            resolvers.push(resolve);
          });
        },
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      releasePromptSlot: ClaudeCodeSession.prototype.releasePromptSlot,
      emitPromptCompletion: ClaudeCodeSession.prototype.emitPromptCompletion,
      emitActualPromptStart: ClaudeCodeSession.prototype.emitActualPromptStart,
      hasActivePromptInFlight:
        ClaudeCodeSession.prototype.hasActivePromptInFlight,
      drainPromptQueue: ClaudeCodeSession.prototype.drainPromptQueue,
      dispatchPrompt: ClaudeCodeSession.prototype.dispatchPrompt,
    };

    ClaudeCodeSession.prototype.send.call(fakeSession, "first p008 prompt");
    ClaudeCodeSession.prototype.send.call(fakeSession, "second p008 prompt");
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    assert(
      requests.length === 1 &&
        requests[0].method === "session/prompt" &&
        requests[0].params.prompt[0].text === "first p008 prompt",
      `expected only first ACP prompt to dispatch, got ${JSON.stringify(
        requests
      )}`
    );
    assert(
      fakeSession.queue.length === 1 && fakeSession.queue[0] === "second p008 prompt",
      "second prompt must remain queued while first ACP prompt is in-flight"
    );
    assert(
      emitted.some(
        (event) =>
          event.type === "session.notice" &&
          event.subtype === "turn.queue_wait"
      ),
      "queued second prompt should emit queue_wait notice instead of dispatching"
    );

    resolvers[0]({ stopReason: "end_turn" });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    await new Promise((resolvePromise) => setImmediate(resolvePromise));

    assert(
      requests.length === 2 &&
        requests[1].method === "session/prompt" &&
        requests[1].params.prompt[0].text === "second p008 prompt",
      `expected second ACP prompt to dispatch only after first completion, got ${JSON.stringify(
        requests
      )}`
    );
    assert(
      fakeSession.activePromptCount === 1 &&
        fakeSession.activePromptState?.promptSlotReleased !== true,
      "second prompt should be the only active in-flight ACP prompt"
    );

    resolvers[1]({ stopReason: "end_turn" });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    assert(
      fakeSession.activePromptCount === 0 &&
        fakeSession.activePromptState === null &&
        fakeSession.queue.length === 0,
      "all prompt slots must be released after queued prompt completion"
    );
  }
);

await testAsync(
  "P008 Claude ACP interrupt keeps the next prompt queued until the canceled request settles",
  async () => {
    const requests = [];
    const notifications = [];
    const emitted = [];
    const resolvers = [];
    const fakeSession = {
      ready: true,
      backgroundTasks: [],
      alive: true,
      provider: "claude",
      providerSessionId: "claude-p008-interrupt-provider-session",
      activePromptCount: 0,
      activePromptState: null,
      queue: [],
      rpc: {
        request(method, params) {
          requests.push({ method, params });
          return new Promise((resolve) => resolvers.push(resolve));
        },
        notify(method, params) {
          notifications.push({ method, params });
        },
      },
      emit(type, payload) {
        if (type === "event") emitted.push(payload);
      },
      releasePromptSlot: ClaudeCodeSession.prototype.releasePromptSlot,
      emitPromptCompletion: ClaudeCodeSession.prototype.emitPromptCompletion,
      emitActualPromptStart: ClaudeCodeSession.prototype.emitActualPromptStart,
      hasActivePromptInFlight:
        ClaudeCodeSession.prototype.hasActivePromptInFlight,
      drainPromptQueue: ClaudeCodeSession.prototype.drainPromptQueue,
      dispatchPrompt: ClaudeCodeSession.prototype.dispatchPrompt,
    };

    ClaudeCodeSession.prototype.send.call(fakeSession, "interrupt prompt A");
    ClaudeCodeSession.prototype.send.call(fakeSession, "queued prompt B");
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    assert(
      requests.length === 1 && fakeSession.queue.length === 1,
      `Prompt B must be queued before interrupt, got ${JSON.stringify(requests)}`
    );

    const interruptResult = ClaudeCodeSession.prototype.interrupt.call(fakeSession);
    assert(
      interruptResult.accepted === true &&
        notifications.length === 1 &&
        notifications[0].method === "session/cancel",
      `expected one Claude cancel notification, got ${JSON.stringify(
        notifications
      )}`
    );
    assert(
      requests.length === 1 &&
        fakeSession.activePromptState?.cancelRequested === true &&
        !emitted.some((event) => event.type === "turn.completed"),
      "interrupt acceptance must keep request count at one until Prompt A settles"
    );

    resolvers[0]({ stopReason: "cancelled" });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    assert(
      requests.length === 2 &&
        requests[1].params.prompt[0].text === "queued prompt B",
      `Prompt B must dispatch exactly once after canceled Prompt A settles, got ${JSON.stringify(
        requests
      )}`
    );
    assert(
      emitted.some(
        (event) =>
          event.type === "turn.completed" && event.status === "interrupted"
      ),
      "Prompt A canceled result must emit interrupted completion"
    );

    resolvers[1]({ stopReason: "end_turn" });
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
    assert(
      fakeSession.activePromptCount === 0 &&
        fakeSession.activePromptState === null &&
        fakeSession.queue.length === 0,
      "Claude prompt slots and queue must be empty after Prompt B completes"
    );
  }
);

await testAsync(
  "P008 SessionManager resumes and drains queued prompts after Claude and Codex interrupt completion",
  async () => {
    class P008InterruptSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
      }
    }

    class P008InterruptAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
        this.interruptCount = 0;
      }

      startSession(opts) {
        return new P008InterruptSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
      }

      interruptSession() {
        this.interruptCount += 1;
        return {
          status: "accepted",
          accepted: true,
          provider: this.providerId,
          provider_interrupt_attempted: true,
          provider_interrupt_method:
            this.providerId === "claude" ? "session/cancel" : "turn/interrupt",
        };
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      killSession(session) {
        this.stopSession(session);
      }

      supportsResume() {
        return true;
      }
    }

    for (const provider of ["claude", "codex"]) {
      const claudeAdapter = new P008InterruptAdapter("claude");
      const codexAdapter = new P008InterruptAdapter("codex");
      const adapter = provider === "claude" ? claudeAdapter : codexAdapter;
      const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
        adapter: claudeAdapter,
        codexAdapter,
      });
      const tempRouteCDir = mkdtempSync(
        join(tmpdir(), `oysterun-p008-${provider}-interrupt-`)
      );
      const hostSessionId = `p008-${provider}-interrupt-session`;
      const matrixRoomId = `!p008-${provider}-interrupt:oysterun.local`;
      const matrixUserId = `@p008-${provider}-interrupt:oysterun.local`;
      const session = manager.start({
        agentId: `p008-${provider}-interrupt-agent`,
        cwd: tempRouteCDir,
        provider,
        sessionId: hostSessionId,
        permissionMode: "plan",
      });

      for (const ordinal of ["first", "second"]) {
        const txnId = `p008-${provider}-${ordinal}-txn`;
        const serverEventId = `$p008-${provider}-${ordinal}-event`;
        prepareRouteCMatrixIntakeForProviderDelivery({
          hostSessionId,
          matrixUserId,
          matrixRoomId,
          txnId,
          serverEventId,
          text: `${ordinal} ${provider} prompt`,
        });
        manager.deliverRouteCMatrixUserEventToProvider({
          sessionId: hostSessionId,
          matrixUserId,
          matrixRoomId,
          serverEventId,
          txnId,
          text: `${ordinal} ${provider} prompt`,
          nickname: "Host Owner",
        });
      }

      assert(
        adapter.sentMessages.length === 1,
        `${provider} Prompt B must initially remain in Host outbox`
      );
      const interruptResult = await manager.interruptSession(hostSessionId);
      assert(
        interruptResult.accepted === true &&
          session._deliveryState === "interrupting" &&
          adapter.sentMessages.length === 1,
        `${provider} interrupt acceptance must not dispatch Prompt B`
      );

      session.emit("event", {
        type: "turn.completed",
        provider,
        status: "interrupted",
        stop_reason: "client_cancel",
      });
      await new Promise((resolvePromise) => setImmediate(resolvePromise));
      assert(
        session._deliveryState === "ready" &&
          adapter.sentMessages.length === 2 &&
          adapter.sentMessages[1].payload.rawText ===
            `second ${provider} prompt`,
        `${provider} Prompt B must dispatch exactly once after terminal interrupt, got ${JSON.stringify(
          adapter.sentMessages
        )}`
      );

      await manager.stopSession(hostSessionId);
      rmSync(tempRouteCDir, { recursive: true, force: true });
    }
  }
);

await testAsync(
  "P008 claimed Claude timeout is diagnostic-only while ACP prompt remains in-flight",
  async () => {
    class P008InFlightSession extends EventEmitter {
      constructor(id, provider, cwd, agentId) {
        super();
        this.id = id;
        this.provider = provider;
        this.cwd = cwd;
        this.agentId = agentId;
        this.resumeSessionId = null;
        this.providerResumeId = null;
        this.threadId = null;
        this.alive = true;
        this._ready = true;
        this.capabilities = { interactiveSession: true, resume: true };
        this.permissionMode = "plan";
        this.model = null;
        this.toolsCount = null;
        this.activePromptCount = 0;
        this.activePromptState = null;
      }

      hasActivePromptInFlight() {
        return Boolean(
          this.activePromptState &&
            this.activePromptState.promptSlotReleased !== true &&
            this.activePromptState.completionEmitted !== true
        );
      }
    }

    class P008InFlightAdapter {
      constructor(providerId) {
        this.providerId = providerId;
        this.capabilities = { interactiveSession: true, resume: true };
        this.sentMessages = [];
      }

      startSession(opts) {
        return new P008InFlightSession(
          opts.sessionId,
          this.providerId,
          opts.cwd,
          opts.agentId
        );
      }

      sendMessage(session, payload) {
        this.sentMessages.push({ sessionId: session.id, payload });
        session.activePromptCount = 1;
        session.activePromptState = {
          completionEmitted: false,
          promptSlotReleased: false,
        };
        setTimeout(() => {
          session.emit("event", {
            type: "tool.result",
            provider: this.providerId,
            call_id: "p008-long-tool",
            output: "P008 long-running tool progress",
            status: "completed",
          });
        }, 5);
      }

      stopSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      interruptSession() {}

      killSession(session) {
        session.alive = false;
        queueMicrotask(() => session.emit("exit", 0, null));
      }

      supportsResume() {
        return true;
      }
    }

    const claudeAdapter = new P008InFlightAdapter("claude");
    const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
      adapter: claudeAdapter,
      codexAdapter: new P008InFlightAdapter("codex"),
      claudeClaimedTurnNoOutputTimeoutMs: 15,
    });
    const runtimeEvents = [];
    manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
    const tempRouteCDir = mkdtempSync(
      join(tmpdir(), "oysterun-p008-claude-timeout-inflight-")
    );
    const hostSessionId = "p008-claude-timeout-inflight-session";
    const matrixRoomId = "!p008-claude-timeout-inflight:oysterun.local";
    const matrixUserId = "@p008-claude-timeout-inflight:oysterun.local";
    const session = manager.start({
      agentId: "p008-claude-timeout-inflight-agent",
      cwd: tempRouteCDir,
      provider: "claude",
      sessionId: hostSessionId,
      permissionMode: "plan",
    });

    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId,
      matrixRoomId,
      txnId: "p008-first-txn",
      serverEventId: "$p008-first-event",
      text: "first long-running Claude prompt",
    });
    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId: "$p008-first-event",
      txnId: "p008-first-txn",
      text: "first long-running Claude prompt",
      nickname: "Host Owner",
    });

    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId,
      matrixUserId,
      matrixRoomId,
      txnId: "p008-second-txn",
      serverEventId: "$p008-second-event",
      text: "second prompt must wait for first ACP completion",
    });
    manager.deliverRouteCMatrixUserEventToProvider({
      sessionId: hostSessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId: "$p008-second-event",
      txnId: "p008-second-txn",
      text: "second prompt must wait for first ACP completion",
      nickname: "Host Owner",
    });

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 70));

    assert(
      claudeAdapter.sentMessages.length === 1,
      `claimed timeout must not drain the queued second prompt, got ${claudeAdapter.sentMessages.length}`
    );
    const outbox = manager.getOutboxSnapshot(hostSessionId);
    const firstMessage = outbox.find(
      (message) =>
        message.routec_matrix_delivery?.source_user_event_id ===
        "$p008-first-event"
    );
    const secondMessage = outbox.find(
      (message) =>
        message.routec_matrix_delivery?.source_user_event_id ===
        "$p008-second-event"
    );
    assert(
      firstMessage &&
        ["dispatching", "running"].includes(firstMessage.state) &&
        session._activeOutboxMessageId === firstMessage.id,
      `first message must remain active after diagnostic timeout, got ${JSON.stringify(
        firstMessage
      )}`
    );
    assert(
      secondMessage?.state === "queued",
      `second message must remain queued, got ${secondMessage?.state}`
    );
    assert(
      runtimeEvents.some(
        (event) =>
          event.type === "session.notice" &&
          event.subtype === "provider.turn_still_running" &&
          event.payload?.active_prompt_in_flight === true
      ),
      `expected still-running diagnostic notice, got ${JSON.stringify(
        runtimeEvents
      )}`
    );
    assert(
      !runtimeEvents.some(
        (event) =>
          event.type === "runtime.error" &&
          String(event.error?.code || "").includes("claimed_provider_turn")
      ),
      "in-flight timeout must not emit claimed-provider-turn runtime.error"
    );

    session.activePromptState = null;
    session.activePromptCount = 0;
    if (session._claimedProviderTurnNoOutputMessageId) {
      manager.clearClaimedProviderTurnNoOutputTimer(
        session,
        session._claimedProviderTurnNoOutputMessageId,
        { resetState: false }
      );
    }
    await manager.stopSession(hostSessionId);
    rmSync(tempRouteCDir, { recursive: true, force: true });
  }
);

test("P123 provider dispatch gating and local non-provider controls preserve source ordering", () => {
  const sessionManagerSource = readFileSync(
    join(__dirname, "session-manager.mjs"),
    "utf-8"
  );
  const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf-8");

  const claimIndex = sessionManagerSource.indexOf(
    "const routeCClaim = this.claimRouteCMatrixDeliveryForDispatch"
  );
  const adapterSendIndex = sessionManagerSource.indexOf(
    "adapter.sendMessage(session,",
    claimIndex
  );
  assert(
    claimIndex !== -1 &&
      adapterSendIndex !== -1 &&
      claimIndex < adapterSendIndex,
    "Session Manager must claim Route C Matrix delivery before provider adapter sendMessage"
  );
  assert(
    sessionManagerSource.includes("if (!routeCClaim.claimed)") &&
      sessionManagerSource.includes(
        "message.state = \"failed\""
      ) &&
      sessionManagerSource.includes(
        "Route C Matrix provider delivery claim failed"
      ),
    "Session Manager must fail closed when Matrix delivery cannot be claimed"
  );
  assert(
    sessionManagerSource.includes(
      "handleOysterunProviderSkillInstallSlashCommand"
    ) &&
      sessionManagerSource.includes("localCommand: true") &&
      sessionManagerSource.includes(
        "providerDeliverySuppressed: true"
      ) &&
      sessionManagerSource.includes(
        "local_oysterun_skill_install_command"
      ),
    "local Oysterun skill slash command must remain provider-delivery suppressed"
  );
  assert(
    serverSource.includes('path === "/session/terminal-command"') &&
      serverSource.includes("provider_delivery_attempted: false") &&
      serverSource.includes(
        "terminal_command_started_semantic_matrix_event_committed"
      ),
    "terminal-command route must remain Matrix/local and must not dispatch to provider"
  );
  assert(
    serverSource.includes("semantic_matrix_event_committed") &&
      serverSource.indexOf("semantic_matrix_event_committed") <
        serverSource.indexOf(
          "sessionManager.deliverRouteCMatrixUserEventToProvider"
        ),
    "server /session/send path must require Matrix semantic commit before provider delivery"
  );
});

await testAsync("P123 stop interrupt and resume outbound control shapes remain provider-specific", async () => {
  const codexRequests = [];
  const codexSession = {
    alive: true,
    id: "p123-codex-control-session",
    threadId: "thread-p123",
    activeTurnId: "turn-p123",
    request(method, params) {
      codexRequests.push({ method, params });
      return Promise.resolve({});
    },
    emit() {},
  };
  const codexInterruptResult =
    await CodexAppServerSession.prototype.interrupt.call(codexSession);
  assert(
    codexInterruptResult?.accepted === true &&
      codexInterruptResult.status === "accepted" &&
      codexInterruptResult.provider_interrupt_method === "turn/interrupt" &&
      codexInterruptResult.raw_provider_response_exposed === false,
    `Codex interrupt must return structured result, got ${JSON.stringify(
      codexInterruptResult
    )}`
  );
  assert(
    codexRequests.length === 1 &&
      codexRequests[0].method === "turn/interrupt" &&
      codexRequests[0].params.threadId === "thread-p123" &&
      codexRequests[0].params.turnId === "turn-p123",
    `Codex interrupt must use turn/interrupt, got ${JSON.stringify(
      codexRequests
    )}`
  );

  const resumeParams = CodexAppServerSession.prototype.buildThreadResumeParams.call(
    {
      model: "gpt-5.4",
      cwd: "/tmp/oysterun-p123-resume",
      approvalPolicy: "on-request",
      sandboxMode: "workspace-write",
      native: { configOverrides: {} },
      buildThreadConfig: CodexAppServerSession.prototype.buildThreadConfig,
      reasoningEffort: "high",
      reasoningEffortSource: "config",
      searchEnabled: false,
      imageInputEnabled: false,
    },
    "codex-resume-thread-p123"
  );
  assert(
    resumeParams.threadId === "codex-resume-thread-p123" &&
      resumeParams.cwd === "/tmp/oysterun-p123-resume" &&
      resumeParams.approvalPolicy === "on-request" &&
      resumeParams.sandbox === "workspace-write" &&
      resumeParams.persistExtendedHistory === true,
    `Codex resume params must preserve provider thread and policy metadata, got ${JSON.stringify(
      resumeParams
    )}`
  );

  const claudeNotifications = [];
  const claudeEvents = [];
  const claudeSession = {
    ready: true,
    activePromptState: {},
    providerSessionId: "claude-resume-session-p123",
    rpc: {
      notify(method, params) {
        claudeNotifications.push({ method, params });
      },
    },
    emit(type, payload) {
      if (type === "event") claudeEvents.push(payload);
    },
  };
  const claudeInterruptResult =
    ClaudeCodeSession.prototype.interrupt.call(claudeSession);
  assert(
    claudeInterruptResult?.accepted === true &&
      claudeInterruptResult.status === "accepted" &&
      claudeInterruptResult.provider_interrupt_method === "session/cancel",
    `Claude interrupt should return structured handled result, got ${JSON.stringify(
      claudeInterruptResult
    )}`
  );
  assert(
    claudeNotifications[0]?.method === "session/cancel" &&
      claudeNotifications[0]?.params.sessionId ===
        "claude-resume-session-p123",
    "Claude interrupt must use ACP session/cancel"
  );
  assert(
    claudeSession.activePromptState.cancelRequested === true,
    "Claude interrupt must mark the active prompt cancelled until ACP reports stopReason"
  );
  assert(
    !claudeEvents.some(
      (event) => event.type === "turn.completed" && event.status === "interrupted"
    ),
    "Claude interrupt must wait for ACP to report the end of the prompt"
  );

  // The final status comes when ACP ends the prompt, whatever stopReason it reports.
  let resolvePrompt;
  const promptEvents = [];
  const promptSession = Object.create(ClaudeCodeSession.prototype);
  Object.assign(promptSession, {
    ready: true,
    alive: true,
    queue: ["p123 prompt"],
    activePromptState: null,
    activePromptCount: 0,
    providerSessionId: "claude-resume-session-p123",
    rpc: {
      notify() {},
      request: (method) => {
        assert(method === "session/prompt", `unexpected ACP request ${method}`);
        return new Promise((resolve) => {
          resolvePrompt = resolve;
        });
      },
    },
    emit(type, payload) {
      if (type === "event") promptEvents.push(payload);
    },
  });
  promptSession.drainPromptQueue();
  assert(resolvePrompt, "Claude prompt must reach ACP session/prompt");
  ClaudeCodeSession.prototype.interrupt.call(promptSession);
  const finalStatusBefore = promptEvents.filter((event) => event.type === "turn.completed");
  assert(finalStatusBefore.length === 0, "the turn must stay open until ACP ends the prompt");
  resolvePrompt({ stopReason: "end_turn" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const finalStatus = promptEvents.filter((event) => event.type === "turn.completed");
  assert(
    finalStatus.length === 1 &&
      finalStatus[0].status === "interrupted" &&
      finalStatus[0].stop_reason === "end_turn",
    `an interrupted prompt must end with one interrupted result, got ${JSON.stringify(finalStatus)}`
  );

  const claudeAdapterSource = readFileSync(
    join(__dirname, "adapters/claude-code-adapter.mjs"),
    "utf-8"
  );
  assert(
    claudeAdapterSource.includes('this.rpc.request("session/load"') &&
      claudeAdapterSource.includes("sessionId: this.resumeSessionId"),
    "Claude resume must use ACP session/load with provider resume session id"
  );
});

test("codex app-server translates resolved gpt-5.4 max reasoning effort to xhigh", () => {
  const config = CodexAppServerSession.prototype.buildThreadConfig.call({
    native: { configOverrides: {} },
    model: "gpt-5.4",
    reasoningEffort: "max",
    reasoningEffortSource: "default",
    searchEnabled: false,
    imageInputEnabled: false,
  });
  assert(
    config.model_reasoning_effort === "xhigh",
    "expected gpt-5.4 max to translate to xhigh"
  );
  assert(
    config.model_reasoning_summary === "detailed",
    "expected codex models to request detailed reasoning summaries by default"
  );
  assert(
    config.model_supports_reasoning_summaries === true,
    "expected codex models to opt into reasoning summary metadata"
  );
  assert(
    config.web_search === "disabled",
    "expected web search to remain disabled"
  );
  assert(
    config.tools.view_image === false,
    "expected image input flag to remain false"
  );
});

test("codex app-server translates resolved gpt-5.5 max reasoning effort to xhigh", () => {
  const config = CodexAppServerSession.prototype.buildThreadConfig.call({
    native: { configOverrides: {} },
    model: "gpt-5.5",
    reasoningEffort: "max",
    reasoningEffortSource: "default",
    searchEnabled: false,
    imageInputEnabled: false,
  });
  assert(
    config.model_reasoning_effort === "xhigh",
    "expected gpt-5.5 max to translate to xhigh"
  );
});

test("codex app-server respects explicit model reasoning effort overrides", () => {
  const config = CodexAppServerSession.prototype.buildThreadConfig.call({
    native: {
      configOverrides: {
        model_reasoning_effort: "medium",
        model_reasoning_summary: "none",
        model_supports_reasoning_summaries: false,
      },
    },
    model: "gpt-5-codex",
    searchEnabled: true,
    imageInputEnabled: true,
  });
  assert(
    config.model_reasoning_effort === "medium",
    "explicit override should win over the default pin"
  );
  assert(
    config.model_reasoning_summary === "none",
    "explicit reasoning summary override should win"
  );
  assert(
    config.model_supports_reasoning_summaries === false,
    "explicit summary support override should win"
  );
  assert(config.web_search === "live", "expected web search to remain enabled");
  assert(
    config.tools.view_image === true,
    "expected image input flag to remain true"
  );
});

test("codex app-server translates first-party max reasoning effort to xhigh", () => {
  const config = CodexAppServerSession.prototype.buildThreadConfig.call({
    native: { configOverrides: {} },
    model: "gpt-5.4",
    reasoningEffort: "max",
    reasoningEffortSource: "config",
    searchEnabled: false,
    imageInputEnabled: false,
  });
  assert(
    config.model_reasoning_effort === "xhigh",
    "expected first-party max to translate to xhigh"
  );
});

test("codex app-server keeps gpt-5-codex on a supported non-xhigh effort", () => {
  const config = CodexAppServerSession.prototype.buildThreadConfig.call({
    native: { configOverrides: {} },
    model: "gpt-5-codex",
    reasoningEffort: "high",
    reasoningEffortSource: "config",
    searchEnabled: false,
    imageInputEnabled: false,
  });
  assert(
    config.model_reasoning_effort === "high",
    "expected gpt-5-codex to keep a supported high effort"
  );
});

test("Claude ACP prompt dispatch is method-based and has no reasoning CLI arg surface", () => {
  const writes = [];
  const fakeSession = {
    ready: true,
    backgroundTasks: [],
    alive: true,
    providerSessionId: "claude-acp-session",
    activePromptCount: 0,
    activePromptState: null,
    rpc: {
      request(method, params) {
        writes.push({ method, params });
        return Promise.resolve({ stopReason: "end_turn" });
      },
    },
    emit() {},
    releasePromptSlot: ClaudeCodeSession.prototype.releasePromptSlot,
    emitPromptCompletion: ClaudeCodeSession.prototype.emitPromptCompletion,
      emitActualPromptStart: ClaudeCodeSession.prototype.emitActualPromptStart,
  };
  ClaudeCodeSession.prototype.send.call(fakeSession, "hello acp");
  assert(writes.length === 1, "expected one ACP prompt request");
  assert(
    writes[0].method === "session/prompt",
    "expected prompt dispatch through ACP session/prompt"
  );
  assert(
    writes[0].params.prompt[0].text === "hello acp",
    "expected prompt text in ACP prompt block"
  );
  assert(
    !Object.values(writes[0].params).some((value) => String(value).includes("--effort")),
    "reasoning effort must not be represented as a Claude CLI flag"
  );
});

await testAsync("Claude ACP unsupported reasoning effort fails before readiness", async () => {
  const requests = [];
  const runtimeErrors = [];
  const fakeSession = {
    reasoningEffort: "max",
    providerSessionId: "claude-acp-session",
    configOptions: [
      {
        id: "effort",
        label: "Effort",
        options: ["low", "medium", "high"],
      },
    ],
    rpc: {
      request(method, params) {
        requests.push({ method, params });
        return Promise.resolve({});
      },
    },
    emitRuntimeError(error, context) {
      runtimeErrors.push({ error, context });
    },
  };
  let thrown = null;
  try {
    await ClaudeCodeSession.prototype.applyConfiguredReasoningEffort.call(
      fakeSession
    );
  } catch (error) {
    thrown = error;
  }
  assert(
    thrown?.code === "claude_acp_reasoning_effort_config_value_unavailable",
    `expected explicit unsupported effort error, got ${thrown?.code}`
  );
  assert(requests.length === 0, "unsupported effort must not reach ACP");
  assert(
    runtimeErrors[0]?.context?.availableValues?.join(",") ===
      "low,medium,high",
    "unsupported effort diagnostic must include exact available values"
  );
});

await testAsync("Claude ACP maps canonical models to ACP-native variant values", async () => {
  const requests = [];
  const fakeSession = {
    model: "sonnet",
    providerSessionId: "claude-acp-session",
    configOptions: [
      {
        id: "model",
        label: "Model",
        options: [
          { id: "default", label: "Default (recommended)", isDefault: true },
          { id: "sonnet[1m]", label: "Sonnet (1M context)" },
        ],
      },
    ],
    rpc: {
      request(method, params) {
        requests.push({ method, params });
        return Promise.resolve({});
      },
    },
    emit() {},
  };
  await ClaudeCodeSession.prototype.applyConfiguredModel.call(fakeSession);
  assert(
    requests[0].params.value === "sonnet[1m]",
    `expected canonical sonnet to map to ACP-native variant, got ${requests[0].params.value}`
  );
  assert(
    requests[0].params.configId === "model",
    "expected canonical mapping to use ACP SDK configId request shape"
  );
});

test("Codex reasoning completion emits one final durable thinking row after streamed deltas", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map(),
    _agentMessageState: new Map(),
    _reasoningState: new Map(),
    normalizeItemStarted: CodexAppServerSession.prototype.normalizeItemStarted,
    normalizeItemCompleted:
      CodexAppServerSession.prototype.normalizeItemCompleted,
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/reasoning/textDelta",
    {
      itemId: "reason-1",
      delta: "first ",
    }
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/reasoning/textDelta",
    {
      itemId: "reason-1",
      delta: "second",
    }
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "reasoning",
        id: "reason-1",
        text: "first second",
      },
    }
  );

  assert(
    emitted.length === 3,
    `expected streamed deltas plus one final reasoning event, got ${emitted.length} events`
  );
  assert(
    emitted[0].type === "message.thinking",
    "expected the first event to be message.thinking"
  );
  assert(
    emitted[1].type === "message.thinking",
    "expected the second event to be message.thinking"
  );
  assert(
    emitted[0].delta === true && emitted[1].delta === true,
    "expected streamed deltas to remain delta events"
  );
  assert(
    emitted[2].type === "message.thinking",
    "expected the completion event to be message.thinking"
  );
  assert(
    emitted[2].delta !== true,
    "expected the completion event to be non-delta"
  );
  assert(
    emitted[2].text === "first second",
    `unexpected final reasoning text: ${emitted[2].text}`
  );
});

test("Codex reasoning completion still emits a final thinking row when no delta was streamed", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map(),
    _agentMessageState: new Map(),
    _reasoningState: new Map(),
    normalizeItemStarted: CodexAppServerSession.prototype.normalizeItemStarted,
    normalizeItemCompleted:
      CodexAppServerSession.prototype.normalizeItemCompleted,
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "reasoning",
        id: "reason-2",
        text: "final reasoning only",
      },
    }
  );

  assert(
    emitted.length === 1,
    `expected one final reasoning event, got ${emitted.length}`
  );
  assert(
    emitted[0].type === "message.thinking",
    "expected a message.thinking event"
  );
  assert(
    emitted[0].delta !== true,
    "expected the final reasoning event to be non-delta"
  );
  assert(
    emitted[0].text === "final reasoning only",
    `unexpected reasoning text: ${emitted[0].text}`
  );
});

test("Codex summaryPartAdded emits visible reasoning text and avoids duplicate completion rows", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map(),
    _agentMessageState: new Map(),
    _reasoningState: new Map(),
    normalizeItemStarted: CodexAppServerSession.prototype.normalizeItemStarted,
    normalizeItemCompleted:
      CodexAppServerSession.prototype.normalizeItemCompleted,
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/reasoning/summaryPartAdded",
    {
      itemId: "reason-3",
      part: {
        text: "summary part text",
      },
    }
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "reasoning",
        id: "reason-3",
        summary: [],
        content: null,
      },
    }
  );

  assert(
    emitted.length === 1,
    `expected one streamed summary-part event, got ${emitted.length}`
  );
  assert(
    emitted[0].type === "message.thinking",
    "expected a message.thinking event"
  );
  assert(
    emitted[0].delta !== true,
    "expected summary-part reasoning to be emitted as a complete chunk"
  );
  assert(
    emitted[0].text === "summary part text",
    `unexpected summary-part reasoning text: ${emitted[0].text}`
  );
});

test("Codex empty reasoning deltas do not suppress completion summary text", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map(),
    _agentMessageState: new Map(),
    _reasoningState: new Map(),
    normalizeItemStarted: CodexAppServerSession.prototype.normalizeItemStarted,
    normalizeItemCompleted:
      CodexAppServerSession.prototype.normalizeItemCompleted,
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/reasoning/summaryTextDelta",
    {
      itemId: "reason-4",
      delta: "",
    }
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "reasoning",
        id: "reason-4",
        summary: [{ text: "completion summary text" }],
        content: null,
      },
    }
  );

  assert(
    emitted.length === 1,
    `expected one completion reasoning event, got ${emitted.length}`
  );
  assert(
    emitted[0].type === "message.thinking",
    "expected a message.thinking event"
  );
  assert(
    emitted[0].delta !== true,
    "expected completion summary reasoning to be non-delta"
  );
  assert(
    emitted[0].text === "completion summary text",
    `unexpected completion summary text: ${emitted[0].text}`
  );
});

test("Codex assistant completion emits one final durable assistant row after streamed deltas", () => {
  const emitted = [];
  const fakeSession = {
    provider: "codex",
    _pendingControls: new Map(),
    _agentMessageState: new Map(),
    _reasoningState: new Map(),
    normalizeItemStarted: CodexAppServerSession.prototype.normalizeItemStarted,
    normalizeItemCompleted:
      CodexAppServerSession.prototype.normalizeItemCompleted,
    emit(type, payload) {
      if (type === "event") emitted.push(payload);
    },
  };

  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/agentMessage/delta",
    {
      itemId: "assistant-1",
      delta: "hello ",
    }
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/agentMessage/delta",
    {
      itemId: "assistant-1",
      delta: "world",
    }
  );
  CodexAppServerSession.prototype.handleNotification.call(
    fakeSession,
    "item/completed",
    {
      item: {
        type: "agentMessage",
        id: "assistant-1",
        text: "hello world",
      },
    }
  );

  assert(
    emitted.length === 3,
    `expected streamed assistant deltas plus one final assistant event, got ${emitted.length} events`
  );
  assert(
    emitted[0].type === "message.assistant",
    "expected the first event to be message.assistant"
  );
  assert(
    emitted[1].type === "message.assistant",
    "expected the second event to be message.assistant"
  );
  assert(
    emitted[0].delta === true && emitted[1].delta === true,
    "expected streamed assistant events to remain delta events"
  );
  assert(
    emitted[2].type === "message.assistant",
    "expected the completion event to be message.assistant"
  );
  assert(
    emitted[2].delta !== true,
    "expected the completion event to be non-delta"
  );
  assert(
    emitted[2].text === "hello world",
    `unexpected final assistant text: ${emitted[2].text}`
  );
});

test("Codex adapter rejects strict allowlist with danger-full-access before spawn", () => {
  const spawnCalls = [];
  const adapter = new CodexAppServerAdapter({
    command: "codex",
    spawnFn: (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return createFakeChildProcess();
    },
  });

  let threw = false;
  try {
    adapter.startSession({
      sessionId: "codex-danger-session",
      cwd: "/tmp",
      agentId: "codex-agent",
      sandboxMode: "danger-full-access",
      workspacePolicy: {
        mode: "allowlist",
        root: "/tmp",
        allowedPaths: [{ raw: ".", path: "/tmp" }],
      },
    });
  } catch (err) {
    threw = /strict allowlist cannot be combined with danger-full-access/.test(
      err.message
    );
  }

  assert(threw, "expected strict allowlist + danger-full-access to fail fast");
  assert(
    spawnCalls.length === 0,
    "provider process should not spawn for an invalid configuration"
  );
});

test("Codex adapter allows danger-full-access when the allowlist already includes system root", () => {
  const spawnCalls = [];
  const adapter = new CodexAppServerAdapter({
    command: "codex",
    spawnFn: (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return createFakeChildProcess();
    },
  });

  adapter.startSession({
    sessionId: "codex-root-danger-session",
    cwd: "/tmp",
    agentId: "codex-agent",
    sandboxMode: "danger-full-access",
    workspacePolicy: {
      mode: "allowlist",
      root: "/tmp",
      allowedPaths: [{ raw: "/", path: realpathSync("/") }],
    },
  });

  assert(
    spawnCalls.length === 1,
    "provider process should spawn when the allowlist already includes system root"
  );
});

await setupThrough(22);
test("provider registry resolves bare command names through PATH", () => {
  const originalPath = process.env.PATH || "";
  process.env.PATH = `${fakeProviderBinDir}:${originalPath}`;
  try {
    assert(
      isConfiguredCommandAvailable("claude") === true,
      "expected bare claude command to resolve on PATH"
    );
    assert(
      isConfiguredCommandAvailable("codex") === true,
      "expected bare codex command to resolve on PATH"
    );
    assert(
      isConfiguredCommandAvailable("missing-provider-command") === false,
      "expected missing bare command to be unavailable"
    );
    assert(
      isConfiguredCommandAvailable(fakeClaudePath) === true,
      "expected explicit provider path to remain supported"
    );
  } finally {
    process.env.PATH = originalPath;
  }
});

await testAsync(
  "TerminalSessionManager starts, reuses and closes the owner's terminal without pane text or Host links",
  async () => {
    const manager = new TerminalSessionManager({
      tmuxCommand: fakeTmuxPath,
      sleepFn: async () => {},
      socketRoot: join(tempHomeDir, ".otx"),
    });
    const started = await manager.startSession("dashboard-admin", tempHomeDir);
    assert(
      started.state === "running",
      `expected running terminal, got ${JSON.stringify(started)}`
    );
    assert(
      started.cwd === tempHomeDir,
      `expected terminal cwd ${tempHomeDir}, got ${started.cwd}`
    );
    assert(
      !("pane_text" in started) && !("extracted_links" in started),
      `P415 removed polled pane text and Host URL extraction, got ${JSON.stringify(started)}`
    );
    const reused = await manager.startSession("dashboard-admin", tempHomeDir);
    assert(
      reused.terminal_id === started.terminal_id,
      `expected the owner's running terminal to be reused, got ${JSON.stringify(reused)}`
    );
    const closed = await manager.closeSession(
      started.terminal_id,
      "dashboard-admin"
    );
    assert(
      closed.state === "closed",
      `expected closed terminal, got ${JSON.stringify(closed)}`
    );
  }
);

await setupThrough(23);
test(
  "P316 route boundary test server env strips inherited Oysterun stack/session identity",
  () => {
    const previous = snapshotBoundaryTestInheritedEnv();
    try {
      process.env.OYSTERUN_ROUTEC_STACK_NAME = "production";
      process.env.OYSTERUN_STACK_NAME = "production";
      process.env.OYSTERUN_STACK = "production";
      process.env.OYSTERUN_RELEASE_STACK = "production";
      process.env.OYSTERUN_HOST_ORIGIN = "http://127.0.0.1:8802";
      process.env.OYSTERUN_SESSION_ID = "live-session";
      process.env.OYSTERUN_AGENT_ID = "live-agent";
      process.env.OYSTERUN_CAPABILITY_TOKEN = "live-capability-token";
      process.env.OYSTERUN_MAIL_WRITE_TOKEN = "live-mail-token";
      process.env.OYSTERUN_CLI_BIN = "/tmp/live-oysterun";
      const env = buildBoundaryRouteTestServerEnv(39999, {
        OYSTERUN_TEST_NOW_FILE: routeTestNowFile,
        OYSTERUN_ROUTEC_STACK_NAME: "production",
        OYSTERUN_SESSION_ID: "extra-env-session",
      });
      for (const key of BOUNDARY_TEST_STRIPPED_INHERITED_ENV_KEYS) {
        assert(
          !Object.prototype.hasOwnProperty.call(env, key),
          `route boundary test server env must strip ${key}`
        );
      }
      assert(env.OYSTERUN_BOUNDARY_TEST === "1", "expected boundary test marker");
      assert(env.HOME === tempHomeDir, `expected temp HOME, got ${env.HOME}`);
      assert(
        env.OYSTERUN_CONFIG_DIR === tempConfigDir,
        `expected temp config dir, got ${env.OYSTERUN_CONFIG_DIR}`
      );
      assert(env.OYSTERUN_PORT === "39999", `unexpected port ${env.OYSTERUN_PORT}`);
      assert(
        env.OYSTERUN_TEST_NOW_FILE === routeTestNowFile,
        "expected route test fixture env to be preserved"
      );
    } finally {
      restoreBoundaryTestInheritedEnv(previous);
    }
  }
);

await setupThrough(26);
await testAsync(
  "P44PostFix1 provider Markdown local links commit Host link_annotations",
  async () => {
    const agentRoot = mkdtempSync(join(tmpdir(), "oysterun-p44-provider-links-"));
    const docsDir = join(agentRoot, "docs");
    const notesPath = join(docsDir, "notes.md");
    const outsideRoot = mkdtempSync(join(tmpdir(), "oysterun-p44-outside-"));
    const outsidePath = join(outsideRoot, "outside.md");
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(notesPath, "# Provider link annotations\n");
    writeFileSync(outsidePath, "# Outside root\n");

    const binding = ensureRouteCMatrixControlBinding({
      sessionId: "routec-p44-provider-link-session",
      agentId: "routec-p44-provider-link-agent",
      provider: "claude",
    });
    const { facade, session } = await createRouteCMatrixFacadeHarness({
      binding,
      provider: "claude",
    });
    session.cwd = agentRoot;

    const body = [
      `Open [notes](docs/notes.md) and [docs](${docsDir}).`,
      "Fail closed [missing](docs/missing.md).",
      `Host-wide [outside](${outsidePath}).`,
    ].join(" ");
    const result = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.assistant",
        provider: "claude",
        text: body,
        provider_turn_id: "routec-p44-provider-link-turn",
        routec_matrix_delivery: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          source_user_event_id: "$routec_p44_provider_link_source",
          provider_id: "claude",
          provider_turn_id: "routec-p44-provider-link-turn",
          provider_runtime_event_index: 1,
        },
      },
    });
    assert(
      result.status === "provider_semantic_matrix_event_committed",
      `unexpected provider semantic status ${result.status}`
    );

    const event = await readRouteCMatrixStorageEvent({
      binding,
      eventId: result.event_id,
    });
    const annotations = event.content.link_annotations;
    assert(Array.isArray(annotations), "expected provider link_annotations");
    assert(
      annotations.length === 4,
      `expected file, outside file, directory, and unsupported local-path annotations, got ${annotations.length}: ${JSON.stringify(annotations)}`
    );
    const fileAnnotation = annotations.find(
      (entry) =>
        entry.kind === "file_preview_link" &&
        entry.raw_text === "[notes](docs/notes.md)"
    );
    const outsideAnnotation = annotations.find(
      (entry) =>
        entry.kind === "file_preview_link" &&
        entry.source === "markdown_link" &&
        entry.raw_text === `[outside](${outsidePath})`
    );
    const directoryAnnotation = annotations.find(
      (entry) => entry.kind === "directory_link"
    );
    assert(fileAnnotation, "expected provider file_preview_link annotation");
    assert(outsideAnnotation, "expected provider outside-root file_preview_link annotation");
    assert(directoryAnnotation, "expected provider directory_link annotation");
    assert(
      fileAnnotation.source === "markdown_link" &&
        fileAnnotation.display_text === "notes" &&
        fileAnnotation.collapsed_display_text === "notes" &&
        fileAnnotation.path_display_text === "docs/notes.md" &&
        fileAnnotation.path_display_kind === "markdown_label_preserved" &&
        fileAnnotation.raw_text === "[notes](docs/notes.md)",
      `expected provider Markdown file annotation label/range proof, got ${JSON.stringify(fileAnnotation)}`
    );
    assert(
      new URL(fileAnnotation.target, "http://routec.test").searchParams.get("path") ===
        realpathSync(notesPath),
      `expected provider file preview target for ${notesPath}, got ${fileAnnotation.target}`
    );
    assert(
      directoryAnnotation.source === "markdown_link" &&
        directoryAnnotation.display_text === "docs" &&
        directoryAnnotation.collapsed_display_text === "docs" &&
        directoryAnnotation.path_display_text === "docs" &&
        directoryAnnotation.path_display_kind === "markdown_label_preserved",
      `expected provider Markdown directory annotation label proof, got ${JSON.stringify(directoryAnnotation)}`
    );
    assert(
      new URL(directoryAnnotation.target, "http://routec.test").searchParams.get("path") ===
        realpathSync(docsDir),
      `expected provider explorer target for ${docsDir}, got ${directoryAnnotation.target}`
    );
    const missingAnnotation = annotations.find(
      (entry) =>
        entry.kind === "unsupported_local_path" &&
        entry.source === "markdown_link" &&
        entry.raw_text === "[missing](docs/missing.md)"
    );
    assert(
      missingAnnotation &&
        missingAnnotation.display_text === "docs/missing.md" &&
        missingAnnotation.path_display_text === "docs/missing.md" &&
        missingAnnotation.path_display_kind === "unsupported_local_path" &&
        missingAnnotation.open_mode === "unsupported" &&
        missingAnnotation.file_path === null,
      `nonexistent provider Markdown path must become no-link unsupported metadata, got ${JSON.stringify(missingAnnotation)}`
    );
    assert(
      outsideAnnotation &&
        outsideAnnotation.display_text === "outside" &&
        outsideAnnotation.collapsed_display_text === "outside" &&
        outsideAnnotation.path_display_text === realpathSync(outsidePath) &&
        outsideAnnotation.path_display_kind === "markdown_label_preserved" &&
        outsideAnnotation.open_mode === "file_preview" &&
        outsideAnnotation.file_path === realpathSync(outsidePath),
      `outside-root provider Markdown path must become Host-scoped file preview metadata, got ${JSON.stringify(outsideAnnotation)}`
    );

    const toolCallResult = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "tool.call",
        provider: "claude",
        name: "exec_command",
        call_id: "routec-p44-provider-link-tool-call",
        input: {
          command: `cat ${notesPath}`,
          cwd: agentRoot,
        },
        provider_turn_id: "routec-p44-provider-link-turn",
        routec_matrix_delivery: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          source_user_event_id: "$routec_p44_provider_tool_call_source",
          provider_id: "claude",
          provider_turn_id: "routec-p44-provider-link-turn",
          provider_runtime_event_index: 2,
        },
      },
    });
    assert(
      toolCallResult.status === "provider_semantic_matrix_event_committed",
      `unexpected tool.call semantic status ${toolCallResult.status}`
    );
    const toolCallEvent = await readRouteCMatrixStorageEvent({
      binding,
      eventId: toolCallResult.event_id,
    });
    assert(
      !Array.isArray(toolCallEvent.content.link_annotations),
      "tool.call raw command/input paths must not receive link_annotations"
    );
  }
);

await setupThrough(27);
await testAsync(
  "dashboard bearer sessions expire when debug TTL is set to 24 hours",
  async () => {
    const originalTtl =
      hostConfig.readConfig().debug_dashboard_session_ttl_hours;
    try {
      hostConfig.writeDebugConfig({ debug_dashboard_session_ttl_hours: 24 });
      const issuedAtMs = Date.UTC(2026, 3, 1, 0, 0, 0);
      const token = await withMockedDateNowAsync(issuedAtMs, async () =>
        createDashboardToken(routeTestServer.baseURL)
      );

      const validResponse = await withMockedDateNowAsync(
        issuedAtMs + 24 * 60 * 60 * 1000 - 1,
        async () =>
          fetchDashboardJson(routeTestServer.baseURL, "/providers", token)
      );
      assert(
        validResponse.status === 200,
        `expected 200 before expiry, got ${validResponse.status}`
      );

      const expiredResponse = await withMockedDateNowAsync(
        issuedAtMs + 24 * 60 * 60 * 1000,
        async () =>
          fetchDashboardJson(routeTestServer.baseURL, "/providers", token)
      );
      assert(
        expiredResponse.status === 401,
        `expected 401 at expiry, got ${expiredResponse.status}`
      );

      const prunedResponse = await fetchDashboardJson(
        routeTestServer.baseURL,
        "/providers",
        token
      );
      assert(
        prunedResponse.status === 401,
        `expected pruned expired session to stay invalid, got ${prunedResponse.status}`
      );
    } finally {
      hostConfig.writeDebugConfig({
        debug_dashboard_session_ttl_hours: originalTtl,
      });
    }
  }
);

await testAsync(
  "dashboard cookie sessions also expire when debug TTL is set to 24 hours",
  async () => {
    const originalTtl =
      hostConfig.readConfig().debug_dashboard_session_ttl_hours;
    try {
      hostConfig.writeDebugConfig({ debug_dashboard_session_ttl_hours: 24 });
      const issuedAtMs = Date.UTC(2026, 3, 1, 0, 0, 0);
      const session = await withMockedDateNowAsync(issuedAtMs, async () =>
        createDashboardSession(routeTestServer.baseURL)
      );

      const response = await withMockedDateNowAsync(
        issuedAtMs + 24 * 60 * 60 * 1000,
        async () =>
          fetchDevFsAsset(routeTestServer.baseURL, {
            rootPath: routeHtmlDir,
            relativePath: "style.css",
            cookie: session.cookie,
          })
      );
      assert(
        response.status === 401,
        `expected 401 for expired cookie session, got ${response.status}`
      );
    } finally {
      hostConfig.writeDebugConfig({
        debug_dashboard_session_ttl_hours: originalTtl,
      });
    }
  }
);

await testAsync(
  "/providers reports command_available from persisted Host command names resolved through PATH",
  () => withRestoredProviderModelParams(async () => {
    // The shared fixture writes a provider catalog; this case needs none.
    rmSync(providerModelParams.getProviderModelParamsPath(tempConfigDir), { force: true });
    hostConfig.writeConfig({
      claude_command: "claude",
      codex_command: "missing-codex",
      // The intent a bare command name implies; an earlier test leaves "auto" stored.
      provider_command_intent: { claude: "auto", codex: "manual" },
    });
    const response = await fetch(`${routeTestServer.baseURL}/providers`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    const claudeProvider = body.providers.find(
      (provider) => provider.id === "claude"
    );
    const codexProvider = body.providers.find(
      (provider) => provider.id === "codex"
    );
    const mockProvider = body.providers.find(
      (provider) => provider.id === "mock"
    );
    const debugFixtureProvider = body.providers.find(
      (provider) => provider.id === "debug-fixture"
    );
    assert(
      claudeProvider?.command_available === true,
      `expected claude command_available to be true, got ${JSON.stringify(claudeProvider)}`
    );
    assert(
      claudeProvider?.auth_supported === true &&
        claudeProvider?.auth_start_supported === false,
      "expected provider-owned Claude auth metadata without a Host login starter"
    );
    assert(
      !Object.prototype.hasOwnProperty.call(claudeProvider, "auth_status"),
      "/providers must not block availability on provider auth inspection"
    );
    assert(
      codexProvider?.command_available === false,
      "expected codex command_available to be false"
    );
    assert(
      mockProvider === undefined,
      "/providers must not expose mock as a product provider"
    );
    assert(
      debugFixtureProvider === undefined,
      "/providers must not expose debug fixture unless explicitly enabled"
    );
    assert(
      !JSON.stringify(body.providers).includes("telegram-stable-mock"),
      "/providers must not expose the legacy mock model catalog"
    );
    assert(
      // P370: models come only from the refreshed catalog; none is built in.
      JSON.stringify(claudeProvider?.model_options) === JSON.stringify([]),
      `unexpected claude model_options: ${JSON.stringify(
        claudeProvider?.model_options
      )}`
    );
    assert(
      JSON.stringify(codexProvider?.model_options) === JSON.stringify([]),
      `unexpected codex model_options: ${JSON.stringify(
        codexProvider?.model_options
      )}`
    );
    // P455 option B (763dbf9b5, Owner 2026-11-08): /providers builds the empty model list of
    // each installed provider (here Claude), which writes the params file; the missing Codex
    // command still has no models, no default and no available catalog.
    assert(
      ["params_missing", "params_json"].includes(codexProvider?.model_catalog_status?.source) &&
        codexProvider?.model_catalog_status?.available === false,
      `expected no Codex catalog, got ${JSON.stringify(codexProvider?.model_catalog_status)}`
    );
    assert(
      // P370: without a catalog there is no default model to offer.
      codexProvider?.default_model === null &&
        codexProvider?.default_model_available === false,
      `/providers must not claim params availability for the Codex default, got ${JSON.stringify({ default_model: codexProvider?.default_model, available: codexProvider?.default_model_available, saved: codexProvider?.saved_default_model })}`
    );
    assert(
      JSON.stringify(claudeProvider?.permission_mode_options) ===
        JSON.stringify(["default", "plan", "acceptEdits", "bypassPermissions"]),
      `unexpected claude permission_mode_options: ${JSON.stringify(
        claudeProvider?.permission_mode_options
      )}`
    );
    assert(
      JSON.stringify(codexProvider?.approval_policy_options) ===
        JSON.stringify(["on-request", "never"]),
      `unexpected codex approval_policy_options: ${JSON.stringify(
        codexProvider?.approval_policy_options
      )}`
    );
  })
);

await testAsync(
  "P762: installation view matches full provider status within 600 bytes per provider",
  async () => {
    const read = async (path) => {
      const response = await fetch(routeTestServer.baseURL + path, {
        headers: { Authorization: `Bearer ${routeTestToken}` },
      });
      assert(response.status === 200, `${path} returned ${response.status}`);
      return response.text();
    };
    const compactText = await read("/providers?view=installation");
    const fullText = await read("/providers");
    const compact = JSON.parse(compactText).providers;
    const full = JSON.parse(fullText).providers;
    deepStrictEqual(compact.map((p) => p.id), full.map((p) => p.id));
    assert(compact.length > 0);
    for (const [index, provider] of compact.entries()) {
      deepStrictEqual(Object.keys(provider).sort(), ["command_available", "id", "installation"]);
      deepStrictEqual(provider.command_available, full[index].command_available);
      // Installation is probed separately for each request.
      const { checked_at, duration_ms, ...status } = provider.installation;
      const { checked_at: fullTime, duration_ms: fullDuration, ...fullStatus } = full[index].installation;
      assert(Number.isFinite(Date.parse(checked_at)) && Number.isFinite(duration_ms));
      deepStrictEqual(status, fullStatus);
      const bytes = Buffer.byteLength(JSON.stringify(provider));
      assert(bytes <= 600, `${provider.id} installation entry is ${bytes} bytes`);
    }
    console.log(`P762 provider responses: full ${Buffer.byteLength(fullText)} B, installation ${Buffer.byteLength(compactText)} B`);
  }
);

await testAsync(
  "/providers exposes Fake only when debug fixture mode is enabled",
  async () => {
    try {
      hostConfig.writeConfig({
        debug_fixture_provider_enabled: true,
        claude_command: "missing-claude",
        codex_command: "missing-codex",
        // The intent a bare command name implies; an earlier test leaves "auto" stored.
        provider_command_intent: { claude: "manual", codex: "manual" },
      });
      const response = await fetch(`${routeTestServer.baseURL}/providers`, {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      });
      const body = await response.json();
      assert(response.status === 200, `expected 200, got ${response.status}`);
      const debugFixtureProvider = body.providers.find(
        (provider) => provider.id === "debug-fixture"
      );
      assert(
        debugFixtureProvider?.label === "Fake",
        `expected Fake provider label, got ${debugFixtureProvider?.label}`
      );
      assert(
        debugFixtureProvider.command_available === true,
        "debug fixture provider should not require an external command"
      );
      assert(
        JSON.stringify(debugFixtureProvider.model_options) ===
          JSON.stringify(["fast-text", "0.5s", "1s", "5s", "10s"]),
        `unexpected debug fixture model_options: ${JSON.stringify(
          debugFixtureProvider.model_options
        )}`
      );
      assert(
        JSON.stringify(
          debugFixtureProvider.models.map((entry) => entry.id)
        ) === JSON.stringify(["fast-text", "0.5s", "1s", "5s", "10s"]),
        "debug fixture provider models should mirror delay choices"
      );
    } finally {
      hostConfig.writeConfig({ debug_fixture_provider_enabled: false });
    }
  }
);

await setupThrough(29);
await testAsync(
  "P60 _1027 no-bootstrap clean-chat /session/send materializes binding before provider dispatch",
  async () => {
    hostConfig.writeConfig({
      claude_command: "claude",
    });
    const agentId = "route-agent-a";
    const startResponse = await fetch(`${routeTestServer.baseURL}/session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        buildRouteTestProductSessionSetupBody({
          agent_id: agentId,
          agent_folder: routeAgentFolderA,
          provider: "claude",
          session_name: "p60-1027-no-bootstrap-clean-chat",
        })
      ),
    });
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected claude start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );
    const startBinding = getRouteCMatrixRoomBinding(started.session_id);
    assert(
      startBinding &&
        started.routec_matrix_binding_ready === true &&
        started.routec_matrix_binding_materialized_before_session_start_response ===
          true &&
        started.routec_matrix_binding_materialization?.status ===
          "routec_matrix_binding_ready_for_session_start",
      `expected /session/start to materialize a Route C Matrix binding before success response, got ${JSON.stringify(
        started
      )}`
    );

    try {
      const clientMessageId = "p60-1027-no-bootstrap-client-message";
      const promptText = "P60 _1027 clean chat no-bootstrap prompt";
      const sendResponse = await fetch(`${routeTestServer.baseURL}/session/send`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          text: promptText,
          nickname: "Owner",
          client_message_id: clientMessageId,
        }),
      });
      const sendBody = await sendResponse.json();
      assert(
        sendResponse.status === 200,
        `expected no-bootstrap Matrix-first send 200, got ${
          sendResponse.status
        }: ${JSON.stringify(sendBody)}`
      );

      const binding = getRouteCMatrixRoomBinding(started.session_id);
      assert(binding, "expected /session/send to reuse a Matrix binding");
      assert(
        sendBody.matrix_first_session_send === true &&
          sendBody.routec_matrix_binding_materialized_from_live_session ===
            false &&
          sendBody.routec_matrix_binding_reused === true &&
          sendBody.routec_matrix_binding_materialization?.status ===
            "routec_matrix_binding_ready_for_session_send" &&
          sendBody.routec_matrix_binding_materialization?.binding
            ?.host_session_id === started.session_id &&
          sendBody.routec_matrix_binding_materialization?.matrix_storage,
        `expected binding materialization proof, got ${JSON.stringify(sendBody)}`
      );
      assert(
        sendBody.routec_matrix_user_event?.semantic_matrix_event_committed ===
          true &&
          sendBody.routec_matrix_user_event.semantic_type === "message.user" &&
          sendBody.routec_matrix_user_event.txn_id === clientMessageId &&
          typeof sendBody.routec_matrix_user_event.event_id === "string" &&
          sendBody.routec_matrix_user_event.event_id.length > 0,
        `expected committed message.user event proof, got ${JSON.stringify(
          sendBody.routec_matrix_user_event
        )}`
      );
      assert(
        sendBody.provider_delivery?.delivered === true &&
          sendBody.provider_delivery.message_id === sendBody.message_id &&
          sendBody.routec_matrix_delivery?.source_user_event_id ===
            sendBody.routec_matrix_user_event.event_id &&
          sendBody.routec_matrix_delivery?.matrix_room_id ===
            binding.matrix_room_id &&
          sendBody.routec_matrix_delivery?.provider_delivery_attempted === true &&
          sendBody.provider_delivery_attempted === true,
        `expected provider delivery with committed Matrix event context, got ${JSON.stringify(
          sendBody
        )}`
      );

      const assistantText = `fake-claude-response: [Owner]: ${promptText}`;
      await waitForCondition(
        "P60 _1027 Matrix user and assistant transcript rows",
        () => {
          const sync = readMatrixTranscriptMessagesAfter({
            binding,
            afterSeq: 0,
            limit: 20,
          });
          const userRow = sync.messages.find(
            (message) =>
              message.role === "user" &&
              message.content === promptText &&
              message.message_id === sendBody.routec_matrix_user_event.event_id
          );
          const assistantRow = sync.messages.find(
            (message) =>
              message.role === "assistant" &&
              message.semantic_type === "message.assistant" &&
              message.content === assistantText &&
              typeof message.message_id === "string" &&
              message.message_id.length > 0
          );
          return userRow && assistantRow ? { userRow, assistantRow } : null;
        },
        8000
      );

      const messagesResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/messages?session_id=${encodeURIComponent(
          started.session_id
        )}&agent_id=${encodeURIComponent(agentId)}&after_seq=0&limit=20`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const messagesBody = await messagesResponse.json();
      assert(
        messagesResponse.status === 200,
        `expected /session/messages 200, got ${
          messagesResponse.status
        }: ${JSON.stringify(messagesBody)}`
      );
      assertMatrixProductTranscriptContract(messagesBody);
      assert(
        messagesBody.messages.some(
          (message) => message.role === "user" && message.content === promptText
        ) &&
          messagesBody.messages.some(
            (message) =>
              message.role === "assistant" && message.content === assistantText
          ),
        `expected /session/messages Matrix rows, got ${JSON.stringify(
          messagesBody.messages
        )}`
      );

      const transcriptResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/session/transcript?session_id=${encodeURIComponent(
          started.session_id
        )}&agent_id=${encodeURIComponent(agentId)}&limit=20`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const transcriptBody = await transcriptResponse.json();
      assert(
        transcriptResponse.status === 200,
        `expected /session/transcript 200, got ${
          transcriptResponse.status
        }: ${JSON.stringify(transcriptBody)}`
      );
      assertMatrixProductTranscriptContract(transcriptBody);
      assert(
        transcriptBody.messages.some(
          (message) => message.role === "user" && message.content === promptText
        ) &&
          transcriptBody.messages.some(
            (message) =>
              message.role === "assistant" && message.content === assistantText
          ),
        `expected /session/transcript Matrix rows, got ${JSON.stringify(
          transcriptBody.messages
        )}`
      );

      const membershipResponse = await fetch(
        `${
          routeTestServer.baseURL
        }/sessions/matrix-transcripts?agent_id=${encodeURIComponent(agentId)}`,
        {
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
          },
        }
      );
      const membershipBody = await membershipResponse.json();
      assert(
        membershipResponse.status === 200,
        `expected /sessions/matrix-transcripts 200, got ${
          membershipResponse.status
        }: ${JSON.stringify(membershipBody)}`
      );
      assert(
        membershipBody.committed_transcript_truth === "matrix_room_timeline" &&
          membershipBody.host_db_transcript_product_truth === false,
        `expected product Matrix transcript truth, got ${JSON.stringify(
          membershipBody
        )}`
      );
      const transcriptRows = Array.isArray(membershipBody.transcripts)
        ? membershipBody.transcripts
        : [];
      const membershipRow = transcriptRows.find(
        (entry) => entry.session_id === started.session_id
      );
      assert(
        membershipRow?.matrix_room_id === binding.matrix_room_id &&
          membershipRow.source_has_timeline === true &&
          Number.isSafeInteger(membershipRow.source_snapshot_latest_seq) &&
          membershipRow.source_snapshot_latest_seq > 0,
        `expected clean-chat session in Matrix transcript membership, got ${JSON.stringify(
          membershipBody.transcripts
        )}`
      );
    } finally {
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
        }),
      });
    }
  }
);

await testAsync(
  "session/send demotes /stoploop before provider dispatch",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildRouteTestProductSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected claude start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );

    const sendResponse = await fetch(
      `${routeTestServer.baseURL}/session/send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          text: "/stoploop",
          nickname: "Owner",
        }),
      }
    );
    const body = await sendResponse.json();
    assert(
      sendResponse.status === 400,
      `expected demoted stoploop 400, got ${
        sendResponse.status
      }: ${JSON.stringify(body)}`
    );
    assert(
      body.status === "scheduler_loop_stop_demoted" &&
        body.scheduler_command === "stoploop" &&
        body.scheduler_command_demoted === true &&
        body.dispatch_queued === false &&
        body.provider_delivery_attempted === false &&
        body.product_stop_semantics === false,
      `unexpected /stoploop demotion response ${JSON.stringify(body)}`
    );
    assert(!body.message_id, "/stoploop must not return a queued message id");

    const schedulerStore = new SchedulerStore({ configDir: tempConfigDir });
    try {
      const schedules = schedulerStore
        .listSchedulesForSession(started.session_id)
        .filter((entry) => entry.schedule_kind === "loop_interval");
      assert(
        schedules.length === 0,
        `/stoploop must not create loop schedules, got ${schedules.length}`
      );
    } finally {
      schedulerStore.close();
    }
  }
);

await testAsync(
  "session stream demotes /stoploop before provider dispatch",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildRouteTestProductSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected claude start 200, got ${startResponse.status}: ${JSON.stringify(
        started
      )}`
    );

    let sentStoploop = false;
    const result = await openWebSocketAndInteractUntil(
      `${routeTestServer.baseURL.replace(
        "http",
        "ws"
      )}/session/stream?session_id=${encodeURIComponent(
        started.session_id
      )}&replay=off&token=${encodeURIComponent(routeTestToken)}`,
      {
        onMessage(message, _messages, ws) {
          if (message?.type === "status" && !sentStoploop) {
            sentStoploop = true;
            ws.send(
              JSON.stringify({
                type: "send",
                text: "/stoploop",
                nickname: "Owner",
              })
            );
          }
        },
        shouldClose(message) {
          return message?.type === "scheduler.loop.demoted";
        },
      }
    );
    const demoted = result.messages.find(
      (message) => message?.type === "scheduler.loop.demoted"
    );
    assert(demoted, "expected websocket demoted /stoploop response");
    assert(
      demoted.status === "scheduler_loop_stop_demoted" &&
        demoted.scheduler_command === "stoploop" &&
        demoted.dispatch_queued === false &&
        demoted.provider_delivery_attempted === false &&
        demoted.product_stop_semantics === false,
      `unexpected websocket /stoploop response ${JSON.stringify(demoted)}`
    );
    assert(
      !result.messages.some((message) => message?.message_id),
      "/stoploop websocket path must not emit queued message proof"
    );

    const schedulerStore = new SchedulerStore({ configDir: tempConfigDir });
    try {
      const schedules = schedulerStore
        .listSchedulesForSession(started.session_id)
        .filter((entry) => entry.schedule_kind === "loop_interval");
      assert(
        schedules.length === 0,
        `/stoploop websocket path must not create loop schedules, got ${schedules.length}`
      );
    } finally {
      schedulerStore.close();
    }
  }
);

await setupThrough(34);
await testAsync(
  "session/status requires session_id after the session-first cutover",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/session/status?agent_id=${encodeURIComponent(
        "route-agent-a"
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === "session_id or session_ref required",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "P387 removed session/history returns 404",
  async () => {
    const response = await fetch(
      `${routeTestServer.baseURL}/session/history?agent_id=${encodeURIComponent(
        "route-agent-a"
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    assert(response.status === 404, `expected 404, got ${response.status}`);
  }
);

await testAsync(
  "session/status returns 404 for an unknown live session id",
  async () => {
    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/status?session_id=${encodeURIComponent(
        "missing-live-session"
      )}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(
      body.error === "Session not found",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "session/start rejects an explicit empty provider instead of falling back to claude",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/session/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent_id: "route-agent-a",
        agent_folder: routeAgentFolderA,
        provider: "   ",
      }),
    });
    const body = await response.json();
    assert(response.status === 400, `expected 400, got ${response.status}`);
    assert(
      body.error === "provider must be a non-empty string",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync(
  "session/start rejects unsupported explicit providers instead of falling back to claude",
  async () => {
    for (const provider of ["unknown-provider", "mock"]) {
      const response = await fetch(`${routeTestServer.baseURL}/session/start`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          provider,
        }),
      });
      const body = await response.json();
      assert(
        response.status === 400,
        `expected ${provider} start 400, got ${
          response.status
        }: ${JSON.stringify(body)}`
      );
      assert(
        body.error === `Unknown provider: ${provider}`,
        `unexpected ${provider} error: ${body.error}`
      );
    }
  }
);

await testAsync(
  "session/start honors debug-gated Spillover Fake provider availability",
  async () => {
    const envKey = "OYSTERUN_DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER";
    const previousEnvValue = process.env[envKey];
    delete process.env[envKey];
    let startedSessionId = null;
    try {
      hostConfig.writeDebugConfig({
        debug_large_tool_spillover_provider_enabled: false,
      });
      hostConfig.readConfig();
      delete process.env[envKey];
      const disabledProviders = await fetchDashboardJson(
        routeTestServer.baseURL,
        "/providers",
        routeTestToken
      );
      assert(
        disabledProviders.status === 200,
        `expected gate-disabled /providers 200, got ${disabledProviders.status}`
      );
      assert(
        !disabledProviders.body.providers.some(
          (provider) => provider.id === "debug-large-tool-spillover"
        ),
        "gate-disabled /providers must hide Spillover Fake"
      );
      const disabledStart = await fetchDashboardPostJson(
        routeTestServer.baseURL,
        "/session/start",
        routeTestToken,
        {
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          provider: "debug-large-tool-spillover",
          model: "spillover-fake",
          session_name: "p82 gate disabled spillover start",
        }
      );
      assert(
        disabledStart.status === 400,
        `expected gate-disabled spillover session/start 400, got ${disabledStart.status}: ${JSON.stringify(disabledStart.body)}`
      );
      assert(
        disabledStart.body.error ===
          "Unknown provider: debug-large-tool-spillover",
        `unexpected gate-disabled spillover start error: ${disabledStart.body.error}`
      );

      hostConfig.writeDebugConfig({
        debug_large_tool_spillover_provider_enabled: true,
      });
      hostConfig.readConfig();
      const enabledProviders = await fetchDashboardJson(
        routeTestServer.baseURL,
        "/providers",
        routeTestToken
      );
      assert(
        enabledProviders.status === 200,
        `expected gate-enabled /providers 200, got ${enabledProviders.status}`
      );
      const spilloverProvider = enabledProviders.body.providers.find(
        (provider) => provider.id === "debug-large-tool-spillover"
      );
      assert(
        spilloverProvider?.label === "Spillover Fake" &&
          spilloverProvider.command_available === true,
        `expected gate-enabled /providers to expose enabled Spillover Fake, got ${JSON.stringify(spilloverProvider)}`
      );
      const enabledStart = await fetchDashboardPostJson(
        routeTestServer.baseURL,
        "/session/start",
        routeTestToken,
        {
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          provider: "debug-large-tool-spillover",
          model: "spillover-fake",
          session_name: "p82 debug spillover start resolution",
        }
      );
      assert(
        enabledStart.status === 200,
        `expected gate-enabled spillover session/start 200, got ${enabledStart.status}: ${JSON.stringify(enabledStart.body)}`
      );
      startedSessionId = enabledStart.body.session_id;
      assert(
        enabledStart.body.provider === "debug-large-tool-spillover" &&
          enabledStart.body.model === "spillover-fake" &&
          enabledStart.body.provider_info?.id === "debug-large-tool-spillover",
        `unexpected gate-enabled spillover session/start body: ${JSON.stringify(enabledStart.body)}`
      );

      for (const provider of ["unknown-provider", "mock"]) {
        const response = await fetchDashboardPostJson(
          routeTestServer.baseURL,
          "/session/start",
          routeTestToken,
          {
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider,
            model: "spillover-fake",
            session_name: `p82 ${provider} fail closed`,
          }
        );
        assert(
          response.status === 400,
          `expected ${provider} to remain fail-closed, got ${response.status}: ${JSON.stringify(response.body)}`
        );
        assert(
          response.body.error === `Unknown provider: ${provider}`,
          `unexpected ${provider} fail-closed error: ${response.body.error}`
        );
      }
    } finally {
      if (startedSessionId) {
        ensureRouteCMatrixControlBinding({
          sessionId: startedSessionId,
          agentId: "route-agent-a",
          provider: "debug-large-tool-spillover",
        });
        const stopResponse = await fetchDashboardPostJson(
          routeTestServer.baseURL,
          "/session/stop",
          routeTestToken,
          { session_id: startedSessionId, force: true }
        );
        assert(
          stopResponse.status === 200,
          `expected spillover session/stop 200, got ${stopResponse.status}: ${JSON.stringify(stopResponse.body)}`
        );
      }
      hostConfig.writeDebugConfig({
        debug_large_tool_spillover_provider_enabled: false,
      });
      hostConfig.readConfig();
      delete process.env[envKey];
      if (previousEnvValue === undefined) delete process.env[envKey];
      else process.env[envKey] = previousEnvValue;
    }
  }
);

await testAsync(
  "product session routes fail closed for mock and keep real provider send unchanged",
  async () => {
    const mockStartResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          provider: "mock",
          model: "telegram-stable-mock",
          permission_mode: "plan",
        }),
      }
    );
    const mockStartBody = await mockStartResponse.json();
    assert(
      mockStartResponse.status === 400,
      `expected mock start 400, got ${
        mockStartResponse.status
      }: ${JSON.stringify(mockStartBody)}`
    );
    assert(
      mockStartBody.error === "Unknown provider: mock" &&
        !mockStartBody.session_id,
      `unexpected mock start fail-closed body ${JSON.stringify(mockStartBody)}`
    );

    const mockSendResponse = await fetch(
      `${routeTestServer.baseURL}/session/send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: "mock-provider-session-not-created",
          text: "should not send",
          nickname: "Owner",
        }),
      }
    );
    const mockSendBody = await mockSendResponse.json();
    assert(
      mockSendResponse.status === 404,
      `expected mock send 404 for absent live session, got ${
        mockSendResponse.status
      }: ${JSON.stringify(mockSendBody)}`
    );
    assert(
      mockSendBody.error === "Session not found",
      `unexpected mock send fail-closed body ${JSON.stringify(mockSendBody)}`
    );

    const claudeStartResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildRouteTestProductSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
          })
        ),
      }
    );
    const claudeStarted = await claudeStartResponse.json();
    assert(
      claudeStartResponse.status === 200,
      `expected claude start 200, got ${
        claudeStartResponse.status
      }: ${JSON.stringify(claudeStarted)}`
    );
    assert(
      claudeStarted.provider === "claude",
      `expected claude provider, got ${claudeStarted.provider}`
    );

    try {
      const sendResponse = await fetch(
        `${routeTestServer.baseURL}/session/send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session_id: claudeStarted.session_id,
            text: "provider catalog cleanup smoke",
            nickname: "Owner",
          }),
        }
      );
      const sendBody = await sendResponse.json();
      assert(
        sendResponse.status === 200,
        `expected claude send 200, got ${sendResponse.status}: ${JSON.stringify(
          sendBody
        )}`
      );
      assert(
        typeof sendBody.message_id === "string" &&
          sendBody.message_id.length > 0,
        "expected canonical user message_id from claude /session/send"
      );
    } finally {
      await fetch(`${routeTestServer.baseURL}/session/stop`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: claudeStarted.session_id,
        }),
      });
    }
  }
);

await testAsync(
  "session/start rejects duplicate names among running sessions and in retained history after stop",
  async () => {
    const firstResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            session_name: "route-duplicate-name",
          })
        ),
      }
    );
    const firstBody = await firstResponse.json();
    assert(
      firstResponse.status === 200,
      `expected first start 200, got ${firstResponse.status}: ${JSON.stringify(
        firstBody
      )}`
    );
    assert(
      firstBody.session_name === "route-duplicate-name",
      `unexpected first session_name: ${firstBody.session_name}`
    );

    const duplicateResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            session_name: "route-duplicate-name",
          })
        ),
      }
    );
    const duplicateBody = await duplicateResponse.json();
    assert(
      duplicateResponse.status === 409,
      `expected duplicate start 409, got ${duplicateResponse.status}`
    );
    assert(
      duplicateBody.error ===
        "Session name route-duplicate-name is already in use by another session",
      `unexpected duplicate-name error: ${duplicateBody.error}`
    );

    ensureRouteCMatrixControlBinding({
      sessionId: firstBody.session_id,
      agentId: "route-agent-a",
      sessionName: firstBody.session_name,
    });
    const stopResponse = await fetch(
      `${routeTestServer.baseURL}/session/stop`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: firstBody.session_id,
        }),
      }
    );
    assert(
      stopResponse.status === 200,
      `expected stop 200, got ${stopResponse.status}`
    );

    const secondResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            session_name: "ROUTE-DUPLICATE-NAME",
          })
        ),
      }
    );
    const secondBody = await secondResponse.json();
    assert(secondResponse.status === 409, "a stopped Session still reserves its name");
    assert(secondBody.error.includes("already in use"), secondBody.error);
  }
);

await testAsync("session/rename rejects duplicate live names", async () => {
  const firstResponse = await fetch(
    `${routeTestServer.baseURL}/session/start`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        buildCompleteSessionSetupBody({
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          session_name: "route-rename-first",
        })
      ),
    }
  );
  const firstBody = await firstResponse.json();
  assert(
    firstResponse.status === 200,
    `expected first start 200, got ${firstResponse.status}: ${JSON.stringify(
      firstBody
    )}`
  );

  const secondResponse = await fetch(
    `${routeTestServer.baseURL}/session/start`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        buildCompleteSessionSetupBody({
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          session_name: "route-rename-second",
        })
      ),
    }
  );
  const secondBody = await secondResponse.json();
  assert(
    secondResponse.status === 200,
    `expected second start 200, got ${secondResponse.status}: ${JSON.stringify(
      secondBody
    )}`
  );

  const renameResponse = await fetch(
    `${routeTestServer.baseURL}/session/rename`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_id: secondBody.session_id,
        session_name: "route-rename-first",
      }),
    }
  );
  const renameBody = await renameResponse.json();
  assert(
    renameResponse.status === 409,
    `expected rename conflict 409, got ${renameResponse.status}`
  );
  assert(
    renameBody.error ===
      "Session name route-rename-first is already in use by another session",
    `unexpected duplicate rename error: ${renameBody.error}`
  );

  await fetch(`${routeTestServer.baseURL}/session/stop`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${routeTestToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session_id: firstBody.session_id,
    }),
  });
  await fetch(`${routeTestServer.baseURL}/session/stop`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${routeTestToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session_id: secondBody.session_id,
    }),
  });
});

await testAsync(
  "session/status includes pending_control_requests for unanswered live prompts",
  async () => {
    const previousHostDebugConfig = captureOptionalFile(hostDebugConfigPath);
    let startResponse = null;
    try {
      hostConfig.writeConfig({
        provider_permission: {
          debug_mode_dropdown_enable: true,
        },
      });
      startResponse = await fetch(
        `${routeTestServer.baseURL}/session/start`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(
            buildCompleteSessionSetupBody({
              agent_id: "route-agent-a",
              agent_folder: routeAgentFolderA,
              provider: "claude",
              permission_mode: "default",
              confirm_beta_provider_permission_mode: true,
            })
          ),
        }
      );
    } finally {
      restoreOptionalFile(hostDebugConfigPath, previousHostDebugConfig);
    }
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );

    const sendResponse = await fetch(
      `${routeTestServer.baseURL}/session/send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          text: "[emit-control-request]",
          nickname: "Owner",
        }),
      }
    );
    assert(
      sendResponse.status === 200,
      `expected send 200, got ${sendResponse.status}`
    );

    const statusBody = await waitForCondition(
      "pending control request status",
      async () => {
        const response = await fetch(
          `${
            routeTestServer.baseURL
          }/session/status?session_id=${encodeURIComponent(
            started.session_id
          )}`,
          {
            headers: {
              Authorization: `Bearer ${routeTestToken}`,
            },
          }
        );
        if (!response.ok) return null;
        const body = await response.json();
        if (
          !Array.isArray(body.pending_control_requests) ||
          body.pending_control_requests.length === 0
        ) {
          return null;
        }
        return body;
      }
    );

    assert(
      Array.isArray(statusBody.pending_control_requests),
      "expected pending_control_requests array"
    );
    assert(
      statusBody.pending_control_requests.length === 1,
      "expected one pending control request"
    );
    assert(
      statusBody.pending_control_requests[0].subtype === "can_use_tool",
      "expected Claude permission subtype"
    );
    assert(
      statusBody.pending_control_requests[0].payload.tool_name === "Write",
      "expected pending control payload to survive status serialization"
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
  }
);

await setupThrough(35);
await testAsync(
  "session/status includes model for active live sessions",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
            model: "sonnet",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );
    assert(
      started.model === "sonnet",
      `expected start model sonnet, got ${started.model}`
    );

    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/status?session_id=${encodeURIComponent(started.session_id)}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assert(
      body.model === "sonnet",
      `expected status model sonnet, got ${body.model}`
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
  }
);

await testAsync(
  "P108 session/start proof accepts canonical Claude model aliases without weakening permission checks",
  async () => {
    const startedSessionIds = [];
    try {
      for (const [requestedModel, expectedModel] of [
        ["default", "opus"],
        ["sonnet[1m]", "sonnet"],
      ]) {
        const startResponse = await fetch(
          `${routeTestServer.baseURL}/session/start`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${routeTestToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(
              buildCompleteSessionSetupBody({
                agent_id: "route-agent-a",
                agent_folder: routeAgentFolderA,
                provider: "claude",
                model: requestedModel,
                permission_mode: "bypassPermissions",
                session_name: `p108 alias proof ${requestedModel}`,
              })
            ),
          }
        );
        const started = await startResponse.json();
        assert(
          startResponse.status === 200,
          `expected ${requestedModel} alias start 200, got ${
            startResponse.status
          }: ${JSON.stringify(started)}`
        );
        startedSessionIds.push(started.session_id);
        assert(
          started.model === expectedModel,
          `expected ${requestedModel} to resolve to ${expectedModel}, got ${started.model}`
        );
        assert(
          started.session_setup_provider_model_permission_proof
            ?.request_response_provider_model_permission_match === true,
          `expected alias proof match true, got ${JSON.stringify(
            started.session_setup_provider_model_permission_proof
          )}`
        );
        assert(
          started.session_setup_provider_model_permission_proof
            ?.request_model === requestedModel,
          `expected proof to preserve requested model ${requestedModel}`
        );
        assert(
          started.session_setup_provider_model_permission_proof
            ?.request_model_canonical === expectedModel,
          `expected proof canonical ${expectedModel}, got ${JSON.stringify(
            started.session_setup_provider_model_permission_proof
          )}`
        );
        assert(
          Boolean(
            started.session_setup_provider_model_permission_proof
              ?.request_oysterun_permission_policy
          ) &&
            started.session_setup_provider_model_permission_proof
              ?.request_oysterun_permission_policy ===
              started.session_setup_provider_model_permission_proof
                ?.response_oysterun_permission_policy,
          `alias repair must preserve exact Oysterun permission proof: ${JSON.stringify(
            started.session_setup_provider_model_permission_proof
          )}`
        );
      }
      let malformedError = null;
      try {
        buildCompleteSessionSetupBody({
          agent_id: "route-agent-a",
          agent_folder: routeAgentFolderA,
          provider: "claude",
          model: "sonnet_bad",
          permission_mode: "bypassPermissions",
          session_name: "p108 malformed alias proof",
        });
      } catch (err) {
        malformedError = err;
      }
      assert(
        malformedError && /not in the current Claude provider catalog/.test(malformedError.message),
        `expected malformed model to fail before setup proof, got ${malformedError?.message}`
      );
    } finally {
      for (const sessionId of startedSessionIds) {
        if (!sessionId) continue;
        await fetch(`${routeTestServer.baseURL}/session/stop`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${routeTestToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ session_id: sessionId }),
        });
      }
    }
  }
);

test("P108 session setup proof gate keeps provider and permission mismatch checks exact", () => {
  // c1af8ae2c moved the Session Setup proof fields into scheduler-setup-snapshot-contract.mjs.
  const setupProofSource = readFileSync(join(__dirname, "scheduler-setup-snapshot-contract.mjs"), "utf-8");
  assert(
    setupProofSource.includes("requestedModelCanonical") &&
      setupProofSource.includes("normalizeProviderModel(provider, requestedModel)") &&
      setupProofSource.includes("requestedModel === model") &&
      setupProofSource.includes("requestedModelCanonical === model"),
    "Session Setup proof must compare requested model aliases through canonical provider normalization"
  );
  assert(
    setupProofSource.includes("requestedProvider === provider") &&
      setupProofSource.includes("requestPermissionPolicy === responsePermissionPolicy"),
    "Session Setup proof alias repair must preserve exact provider and Oysterun permission mismatch checks"
  );
});

await testAsync(
  "session/send returns 404 for an unknown live session id",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/session/send`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_id: "missing-live-session",
        text: "hello",
      }),
    });
    const body = await response.json();
    assert(response.status === 404, `expected 404, got ${response.status}`);
    assert(
      body.error === "Session not found",
      `unexpected error: ${body.error}`
    );
  }
);

await testAsync("session/stream rejects missing session_id", async () => {
  const result = await openWebSocketAndCollect(
    `${routeTestServer.baseURL.replace(
      "http",
      "ws"
    )}/session/stream`,
    5000,
    { Authorization: `Bearer ${routeTestToken}` }
  );
  assert(result.code === 4000, `expected close code 4000, got ${result.code}`);
  assert(
    result.messages[0]?.error === "session_id query param required",
    "expected missing session_id error"
  );
});

await testAsync("session/stream rejects unknown live session ids", async () => {
  const result = await openWebSocketAndCollect(
    `${routeTestServer.baseURL.replace(
      "http",
      "ws"
    )}/session/stream?session_id=${encodeURIComponent(
      "missing-live-session"
    )}`,
    5000,
    { Authorization: `Bearer ${routeTestToken}` }
  );
  assert(result.code === 4004, `expected close code 4004, got ${result.code}`);
  assert(
    result.messages[0]?.error === "Session not found",
    "expected unknown session error"
  );
});

await testAsync(
  "session/stream initial status includes model for active live sessions",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
            model: "sonnet",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );

    const result = await openWebSocketAndCollectUntil(
      `${routeTestServer.baseURL.replace(
        "http",
        "ws"
      )}/session/stream?session_id=${encodeURIComponent(
        started.session_id
      )}&replay=off&token=${encodeURIComponent(routeTestToken)}`,
      (message, messages) => message?.type === "status" && messages.length >= 1
    );

    assert(
      result.messages[0]?.type === "status",
      `expected first websocket payload to be status, got ${result.messages[0]?.type}`
    );
    assert(
      result.messages[0]?.model === "sonnet",
      `expected websocket status model sonnet, got ${result.messages[0]?.model}`
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
  }
);

await setupThrough(36);
await testAsync(
  "agents/catalog overlays live-session state onto matching agent rows",
  async () => {
    const response = await fetch(`${routeTestServer.baseURL}/agents/catalog`, {
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
      },
    });
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    const routeAgent = (body.agents || []).find(
      (entry) => entry.agent_id === "route-agent-a"
    );
    assert(routeAgent, "expected route-agent-a catalog entry");
    assert(
      routeAgent.active === true,
      "catalog entry should reflect the active live session"
    );
    assert(
      typeof routeAgent.ready === "boolean",
      "catalog entry should expose a live ready boolean"
    );
    assert(
      routeAgent.alive === true,
      "catalog entry should reflect the live alive state"
    );
    assert(
      routeAgent.provider === "claude",
      "catalog entry should preserve the live provider"
    );
    assert(
      typeof routeAgent.last_known_session_id === "string" &&
        routeAgent.last_known_session_id.length > 0,
      "catalog entry should track a live session id"
    );
  }
);

await testAsync(
  "session/snapshot reports latest committed seq plus delivery state for a live session",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );
    assert(started.session_id, "expected live session id");
    ensureRouteCMatrixControlBinding({
      sessionId: started.session_id,
      agentId: "route-agent-a",
      sessionName: started.session_name,
    });

    const response = await fetch(
      `${
        routeTestServer.baseURL
      }/session/snapshot?session_id=${encodeURIComponent(started.session_id)}`,
      {
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
        },
      }
    );
    const body = await response.json();
    assert(response.status === 200, `expected 200, got ${response.status}`);
    assertMatrixProductTranscriptContract(body);
    assert(
      body.session_id === started.session_id,
      `unexpected snapshot session_id: ${body.session_id}`
    );
    assert(
      body.latest_committed_seq === 0,
      `expected no committed transcript rows yet, got ${body.latest_committed_seq}`
    );
    assert(
      body.delivery?.state === "ready" || body.delivery?.state === "starting",
      `unexpected delivery state: ${body.delivery?.state}`
    );
    assert(Array.isArray(body.outbox), "expected outbox array");
    assert(
      Array.isArray(body.pending_control_requests),
      "expected pending control requests array"
    );
    assert(
      body.provider_lifecycle?.schema_version ===
        "routec.provider_lifecycle.v1",
      `expected P139 provider lifecycle schema, got ${JSON.stringify(
        body.provider_lifecycle
      )}`
    );
    assert(
      body.provider_lifecycle?.host_owned_provider_lifecycle === true &&
        body.provider_lifecycle?.frontend_timeline_source_event_required ===
          false &&
        body.provider_lifecycle?.raw_payload_exposed === false,
      "P139 provider lifecycle must be Host-owned, timeline-independent, and redacted"
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
  }
);

await testAsync(
  "session/snapshot outbox entries expose message_id for inline delivery controls",
  async () => {
    const startResponse = await fetch(
      `${routeTestServer.baseURL}/session/start`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          buildCompleteSessionSetupBody({
            agent_id: "route-agent-a",
            agent_folder: routeAgentFolderA,
            provider: "claude",
          })
        ),
      }
    );
    const started = await startResponse.json();
    assert(
      startResponse.status === 200,
      `expected 200, got ${startResponse.status}`
    );
    assert(started.session_id, "expected live session id");
    ensureRouteCMatrixControlBinding({
      sessionId: started.session_id,
      agentId: "route-agent-a",
      sessionName: started.session_name,
    });

    const sendResponse = await fetch(
      `${routeTestServer.baseURL}/session/send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${routeTestToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          session_id: started.session_id,
          text: "snapshot outbox message id",
          nickname: "Owner",
        }),
      }
    );
    assert(
      sendResponse.status === 200,
      `expected send 200, got ${sendResponse.status}`
    );

    const snapshotBody = await waitForCondition(
      "snapshot outbox message_id",
      async () => {
        const response = await fetch(
          `${
            routeTestServer.baseURL
          }/session/snapshot?session_id=${encodeURIComponent(
            started.session_id
          )}`,
          {
            headers: {
              Authorization: `Bearer ${routeTestToken}`,
            },
          }
        );
        if (!response.ok) return null;
        const body = await response.json();
        if (!Array.isArray(body.outbox) || body.outbox.length === 0) {
          return null;
        }
        if (!body.outbox[0]?.message_id) {
          return null;
        }
        return body;
      }
    );

    assert(Array.isArray(snapshotBody.outbox), "expected outbox array");
    assertMatrixProductTranscriptContract(snapshotBody);
    assert(
      snapshotBody.outbox[0].message_id,
      "expected snapshot outbox entry to include message_id"
    );
    assert(
      snapshotBody.outbox[0].message_type === "message",
      `expected canonical outbox message_type, got ${snapshotBody.outbox[0].message_type}`
    );
    assert(
      snapshotBody.outbox[0].delivery_state === "queued" ||
        snapshotBody.outbox[0].delivery_state === "running" ||
        snapshotBody.outbox[0].delivery_state === "committed",
      `unexpected canonical delivery_state ${snapshotBody.outbox[0].delivery_state}`
    );
    assert(
      snapshotBody.provider_lifecycle?.schema_version ===
        "routec.provider_lifecycle.v1",
      "expected session snapshot to expose P139 canonical provider lifecycle"
    );
    assert(
      snapshotBody.provider_lifecycle?.frontend_timeline_source_event_required ===
        false,
      "P139 provider lifecycle must not require the source user event in the frontend timeline"
    );
    assert(
      Array.isArray(snapshotBody.outbox[0].text_entities),
      "expected canonical outbox text_entities"
    );
    assert(
      snapshotBody.outbox[0].text_entities.length === 0,
      `expected empty canonical text_entities, got ${snapshotBody.outbox[0].text_entities.length}`
    );
    assert(
      Array.isArray(snapshotBody.outbox[0].media),
      "expected canonical outbox media"
    );
    assert(
      snapshotBody.outbox[0].media.length === 0,
      `expected empty canonical media, got ${snapshotBody.outbox[0].media.length}`
    );

    await fetch(`${routeTestServer.baseURL}/session/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${routeTestToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session_id: started.session_id }),
    });
  }
);

// P664: Session Setup shows the name an empty Session Name gets; asking for it reserves nothing, and it is the name
// /session/start then gives.
await testAsync("P664 default-name hint equals the name an empty Session Name gets", async () => {
  const headers = { Authorization: `Bearer ${routeTestToken}`, "Content-Type": "application/json" };
  const hint = async () => {
    const response = await fetch(`${routeTestServer.baseURL}/session/default-name?agent_id=route-agent-a`, { headers });
    const body = await response.json();
    assert(response.status === 200, `hint ${response.status} ${JSON.stringify(body)}`);
    return body.session_name;
  };
  const started = [];
  try {
    for (let round = 0; round < 2; round += 1) {
      const before = await hint();
      assert((await hint()) === before, "asking twice gives the same name (nothing reserved)");
      const response = await fetch(`${routeTestServer.baseURL}/session/start`, {
        method: "POST",
        headers,
        body: JSON.stringify(buildCompleteSessionSetupBody({ agent_id: "route-agent-a", agent_folder: routeAgentFolderA })),
      });
      const body = await response.json();
      assert(response.status === 200, `start ${response.status} ${JSON.stringify(body)}`);
      started.push(body.session_id);
      assert(body.session_name === before, `hint ${before} vs started ${body.session_name}`);
      assert(/^route-agent-a(-\d+)?$/.test(body.session_name), body.session_name);
    }
    assert(started.length === 2, "two sessions");
    const missing = await fetch(`${routeTestServer.baseURL}/session/default-name`, { headers });
    assert(missing.status === 400, "agent_id is required");
    const anonymous = await fetch(`${routeTestServer.baseURL}/session/default-name?agent_id=route-agent-a`);
    assert(anonymous.status === 401, "a sign-in is required");
  } finally {
    for (const sessionId of started) {
      await fetch(`${routeTestServer.baseURL}/session/stop`, { method: "POST", headers, body: JSON.stringify({ session_id: sessionId }) });
    }
  }
});

test("P664 preview skips running names like the start rule and takes no counter value", async () => {
  const { previewUniqueDefaultSessionName, buildUniqueDefaultSessionName } = await import("./session-name.mjs");
  const running = new Set(["agent-x-3"]);
  let counter = 3;
  const preview = previewUniqueDefaultSessionName("agent-x", running, counter);
  assert(preview === "agent-x-4", preview);
  assert(counter === 3, "preview does not advance the counter");
  const actual = buildUniqueDefaultSessionName("agent-x", running, () => counter++);
  assert(actual === preview, `${actual} vs ${preview}`);
  assert(previewUniqueDefaultSessionName("agent-y", new Set(), 1) === "agent-y");
  const store = sessionNameCounterStore.getSessionNameCounterStore();
  const id = `p664-peek-${Date.now()}`;
  assert(store.peekAgentSessionCounter(id) === 1 && store.peekAgentSessionCounter(id) === 1, "peek is read-only");
  assert(store.nextAgentSessionCounter(id) === 1 && store.peekAgentSessionCounter(id) === 2);
});

test("session name counter: first call returns 1, subsequent calls monotonically increase", () => {
  const store = sessionNameCounterStore.getSessionNameCounterStore();
  const agentId = `session-name-counter-agent-${Date.now()}`;
  const v1 = store.nextAgentSessionCounter(agentId);
  const v2 = store.nextAgentSessionCounter(agentId);
  const v3 = store.nextAgentSessionCounter(agentId);
  assert(v1 === 1, `expected first counter value 1, got ${v1}`);
  assert(v2 === 2, `expected second counter value 2, got ${v2}`);
  assert(v3 === 3, `expected third counter value 3, got ${v3}`);
});

test("session name counter: independent counters per agent", () => {
  const store = sessionNameCounterStore.getSessionNameCounterStore();
  const a = `counter-agent-a-${Date.now()}`;
  const b = `counter-agent-b-${Date.now()}`;
  assert(
    store.nextAgentSessionCounter(a) === 1,
    "agent a first counter should be 1"
  );
  assert(
    store.nextAgentSessionCounter(a) === 2,
    "agent a second counter should be 2"
  );
  assert(
    store.nextAgentSessionCounter(b) === 1,
    "agent b first counter should still be 1 (independent from a)"
  );
});

await finishBoundaryTests();
