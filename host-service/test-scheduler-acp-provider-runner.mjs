// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import { EventEmitter } from "events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  SchedulerAcpProviderRunner,
  runSchedulerAcpProviderCommand,
} from "./scheduler-acp-provider-runner.mjs";
import { ClaudeCodeAdapter } from "./adapters/claude-code-adapter.mjs";
import { AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY } from "./scheduler-direct-provider-runner.mjs";
import { buildSchedulerFailureMail } from "./scheduler-failure-mail.mjs";
import { SchedulerService } from "./scheduler-service.mjs";
import { SchedulerStore } from "./scheduler-store.mjs";
import { MailStore } from "./mail-store.mjs";
import { writeProviderModelParams } from "./provider-model-params.mjs";
writeProviderModelParams({ provider_models: {
  claude: { models: [{
    id: "sonnet", reasoningEffortOptions: ["low", "medium", "high"], defaultReasoningEffort: "high",
  }] },
  xai: { models: [{
    id: "grok-4.6", reasoningEffortOptions: ["high"], defaultReasoningEffort: "high",
  }] },
} });
import { deriveBrowserRootProjectId } from "./browser-root-project-index.mjs";
import { prepareProviderRuntimeWorkspace } from "./session-manager.mjs";
import { formatScheduleRuleTitle } from "./scheduler-rule-model.mjs";

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error?.stack || error}`);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createFakeAdapter({ onSend = null, onStart = null } = {}) {
  const state = {
    startOptions: null,
    sent: [],
    interrupted: 0,
    stopped: 0,
    killed: 0,
    responses: [],
    operations: [],
    session: null,
  };
  const adapter = {
    startSession(options) {
      state.startOptions = options;
      const session = new EventEmitter();
      session.alive = true;
      session.ready = false;
      state.session = session;
      queueMicrotask(() => {
        if (onStart) {
          onStart({ adapter, session, state });
          return;
        }
        session.ready = true;
        session.emit("event", { type: "session.ready" });
      });
      return session;
    },
    sendMessage(session, text) {
      state.sent.push(text);
      onSend?.({ adapter, session, state, text });
    },
    respondToControl(_session, response) {
      state.operations.push("respond");
      state.responses.push(response);
      return true;
    },
    interruptSession() {
      state.operations.push("interrupt");
      state.interrupted += 1;
      return { accepted: true };
    },
    stopSession(session) {
      state.operations.push("stop");
      state.stopped += 1;
      queueMicrotask(() => {
        if (!session.alive) return;
        session.alive = false;
        session.emit("exit", 0, "SIGTERM");
        session.emit("event", { type: "session.exit", code: 0, signal: "SIGTERM" });
      });
    },
    killSession(session) {
      state.operations.push("kill");
      state.killed += 1;
      session.alive = false;
      session.emit("exit", null, "SIGKILL");
    },
  };
  return { adapter, state };
}

const runtime = {
  provider: "claude",
  model: "sonnet",
  permissionMode: "bypassPermissions",
  workspacePolicy: { allowedPaths: [] },
};

const grokRuntime = {
  provider: "xai",
  model: "grok-4.6",
  reasoningEffort: "high",
  approvalPolicy: "always-approve",
  workspacePolicy: { allowedPaths: [] },
};

await test("waits for real turn completion and disposes the ACP child", async () => {
  let resolveTurn;
  const fake = createFakeAdapter({
    onSend({ session }) {
      session.emit("event", {
        type: "tool.call",
        tool_name: "Bash",
        tool_input: { command: "echo secret-token" },
      });
      session.emit("event", {
        type: "tool.result",
        tool_name: "Bash",
        output: "secret-token",
      });
      resolveTurn = () => {
        session.emit("event", {
          type: "message.assistant",
          text: "finished secret-token",
        });
        session.emit("event", { type: "turn.completed", status: "completed" });
      };
    },
  });
  let settled = false;
  const runPromise = runSchedulerAcpProviderCommand({
    runtime,
    cwd: process.cwd(),
    prompt: "run once",
    messageId: "success-1",
    env: { OYSTERUN_CAPABILITY_TOKEN: "secret-token" },
    redactionValues: ["secret-token"],
    adapterFactory: () => fake.adapter,
    timeoutMs: 1_000,
    gracefulExitMs: 50,
    forcedExitMs: 50,
  }).then((result) => {
    settled = true;
    return result;
  });
  await delay(10);
  assert(fake.state.sent.length === 1, "expected exactly one ACP prompt");
  assert(settled === false, "tool output must not complete the Scheduler run");
  resolveTurn();
  const result = await runPromise;
  assert(result.ok === true, "expected successful provider result");
  assert(
    result.host_dispatch_path === "schedulerAcpProviderRunner.transient",
    "expected transient ACP dispatch provenance"
  );
  assert(
    !JSON.stringify(result).includes("secret-token") &&
      result.stdout.includes("[redacted]"),
    "expected capability token redaction"
  );
  assert(
    fake.state.stopped === 1 &&
      fake.state.killed === 0 &&
      result.provider_process_exited === true,
    "expected graceful provider cleanup"
  );
  assert(
    fake.state.session.listenerCount("event") === 0,
    "transient runner must detach its provider event listener"
  );
});

await test("Grok uses the transient ACP adapter path and forwards usage", async () => {
  const usage = [];
  let selectedProvider = null;
  const fake = createFakeAdapter({
    onSend({ session }) {
      session.emit("event", {
        type: "usage.record",
        provider: "xai",
        model: "grok-4.6",
        input_tokens: 12,
        output_tokens: 3,
      });
      session.emit("event", { type: "turn.completed", status: "completed" });
    },
  });
  const result = await runSchedulerAcpProviderCommand({
    runtime: grokRuntime,
    cwd: process.cwd(),
    prompt: "scheduled Grok run",
    messageId: "grok-scheduler-1",
    onUsage: (event) => usage.push(event),
    adapterFactory: (provider) => {
      selectedProvider = provider;
      return fake.adapter;
    },
    timeoutMs: 1_000,
    gracefulExitMs: 50,
    forcedExitMs: 50,
  });
  assert(selectedProvider === "xai", "expected the Grok adapter selection");
  assert(result.ok === true && result.provider === "xai", "expected Grok success");
  assert(
    result.command_label === "xai acp transient" &&
      result.log_summary.startsWith("xai acp transient completed"),
    "Grok run metadata must name its actual provider"
  );
  assert(
    usage.length === 1 && usage[0].model === "grok-4.6",
    "Grok usage.record must follow the shared Scheduler callback"
  );
  assert(
    fake.state.startOptions.model === "grok-4.6" &&
      fake.state.startOptions.approvalPolicy === "always-approve",
    "expected the configured Grok runtime"
  );
});

await test("fails closed when ACP requests interaction", async () => {
  const fake = createFakeAdapter({
    onSend({ session }) {
      session.emit("event", {
        type: "control.request",
        request_id: "permission-1",
        subtype: "can_use_tool",
      });
    },
  });
  const result = await runSchedulerAcpProviderCommand({
    runtime,
    cwd: process.cwd(),
    prompt: "request permission",
    adapterFactory: () => fake.adapter,
    timeoutMs: 1_000,
    gracefulExitMs: 50,
    forcedExitMs: 50,
  });
  assert(result.ok === false, "interaction-required run must fail");
  assert(
    result.error_summary === "scheduler_provider_interaction_required",
    "expected structured interaction-required error"
  );
  assert(
    fake.state.responses[0]?.outcome?.outcome === "cancelled",
    "expected pending ACP request cancellation"
  );
  assert(fake.state.interrupted === 1, "expected prompt cancellation");
});

await test("times out without treating output as completion", async () => {
  const fake = createFakeAdapter({
    onSend({ session }) {
      session.emit("event", {
        type: "message.assistant",
        text: "partial output only",
        delta: true,
      });
    },
  });
  const result = await runSchedulerAcpProviderCommand({
    runtime,
    cwd: process.cwd(),
    prompt: "never complete",
    adapterFactory: () => fake.adapter,
    timeoutMs: 20,
    gracefulExitMs: 50,
    forcedExitMs: 50,
  });
  assert(
    result.ok === false &&
      result.signal === "timeout" &&
      result.error_summary === "scheduler_provider_run_timed_out",
    "expected terminal timeout result"
  );
  assert(fake.state.interrupted === 1, "timeout must cancel the active prompt");
  assert(result.provider_process_exited === true, "timeout must dispose child");
});

await test("records provider exit before completion as failure", async () => {
  const fake = createFakeAdapter({
    onSend({ session }) {
      session.alive = false;
      session.emit("event", {
        type: "session.exit",
        code: 2,
        signal: null,
        exit_diagnostic: { summary: "runner exited early" },
      });
      session.emit("exit", 2, null);
    },
  });
  const result = await runSchedulerAcpProviderCommand({
    runtime,
    cwd: process.cwd(),
    prompt: "exit",
    adapterFactory: () => fake.adapter,
    timeoutMs: 1_000,
    gracefulExitMs: 50,
    forcedExitMs: 50,
  });
  assert(
    result.ok === false &&
      result.exit_code === 2 &&
      result.error_summary === "runner exited early",
    "expected early-exit failure result"
  );
});

await test("fails when provider exits before session.ready", async () => {
  const fake = createFakeAdapter({
    onStart({ session }) {
      session.alive = false;
      session.emit("event", {
        type: "session.exit",
        code: 3,
        signal: null,
        exit_diagnostic: { summary: "bootstrap exit" },
      });
      session.emit("exit", 3, null);
    },
  });
  const result = await runSchedulerAcpProviderCommand({
    runtime,
    cwd: process.cwd(),
    prompt: "never sent",
    adapterFactory: () => fake.adapter,
    timeoutMs: 1_000,
    gracefulExitMs: 50,
    forcedExitMs: 50,
  });
  assert(fake.state.sent.length === 0, "prompt must not be sent before ready");
  assert(
    result.ok === false && result.error_summary === "bootstrap exit",
    "expected startup early-exit failure"
  );
});

await test("records rejected ACP prompt result as failure", async () => {
  const fake = createFakeAdapter({
    onSend({ session }) {
      session.emit("event", {
        type: "turn.completed",
        status: "error",
        stop_reason: "provider_rejected",
      });
    },
  });
  const result = await runSchedulerAcpProviderCommand({
    runtime,
    cwd: process.cwd(),
    prompt: "reject",
    adapterFactory: () => fake.adapter,
    timeoutMs: 1_000,
    gracefulExitMs: 50,
    forcedExitMs: 50,
  });
  assert(
    result.ok === false && result.error_summary === "provider_rejected",
    "expected rejected ACP result failure"
  );
});

await test("timeout escalates cancel, SIGTERM, then SIGKILL", async () => {
  const fake = createFakeAdapter();
  fake.adapter.stopSession = () => {
    fake.state.operations.push("stop");
    fake.state.stopped += 1;
  };
  const result = await runSchedulerAcpProviderCommand({
    runtime,
    cwd: process.cwd(),
    prompt: "force cleanup",
    adapterFactory: () => fake.adapter,
    timeoutMs: 20,
    gracefulExitMs: 10,
    forcedExitMs: 20,
  });
  assert(result.ok === false && result.signal === "timeout", "expected timeout");
  assert(
    fake.state.operations.join(",") === "interrupt,stop,kill" &&
      result.provider_force_killed === true &&
      result.provider_process_exited === true,
    `expected ordered cleanup escalation, got ${fake.state.operations.join(",")}`
  );
});

await test("runner stopAll cancels and awaits every active run", async () => {
  let started = 0;
  let cancelled = 0;
  const runner = new SchedulerAcpProviderRunner({
    runCommand: ({ signal }) =>
      new Promise((resolve) => {
        started += 1;
        signal.addEventListener(
          "abort",
          () => {
            cancelled += 1;
            resolve({ ok: false, signal: "cancelled" });
          },
          { once: true }
        );
      }),
  });
  const first = runner.run({});
  const second = runner.run({});
  await delay(0);
  assert(
    started === 2 && runner.getActiveRunCount() === 2,
    "expected two tracked active runs"
  );
  await runner.stopAll();
  await Promise.all([first, second]);
  assert(
    cancelled === 2 && runner.getActiveRunCount() === 0,
    "stopAll must await cancellation cleanup"
  );
});

await test("real Claude adapter waits for fake ACP session/prompt result", async () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-acp-"));
  const runnerPath = join(fixtureDir, "fake-claude-acp");
  writeFileSync(
    runnerPath,
    `#!/usr/bin/env node
import readline from "readline";
import { randomUUID } from "crypto";
const rl = readline.createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
rl.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
    return;
  }
  if (message.method === "session/new") {
    send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "scheduler-acp-" + randomUUID(), commands: [] } });
    return;
  }
  if (message.method === "session/set_mode") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "session/prompt") {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: message.params.sessionId, update: { sessionUpdate: "agent_message_chunk", messageId: "assistant-1", content: { type: "text", text: "real adapter result" } } } });
    setTimeout(() => send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } }), 25);
  }
});
`,
    "utf8"
  );
  chmodSync(runnerPath, 0o755);
  try {
    const result = await runSchedulerAcpProviderCommand({
      runtime,
      cwd: fixtureDir,
      prompt: "adapter integration",
      messageId: "adapter-integration-1",
      adapterFactory: () =>
        new ClaudeCodeAdapter({
          runnerResolution: {
            runner_path: runnerPath,
            runner_source: "scheduler_acp_test_fixture",
          },
          claudeCliResolution: {
            resolved_command: process.execPath,
            source: "scheduler_acp_test_fixture",
          },
        }),
      timeoutMs: 1_000,
      gracefulExitMs: 250,
      forcedExitMs: 250,
    });
    assert(
      result.ok === true,
      `expected real adapter ACP run success, got ${JSON.stringify(result)}`
    );
    assert(
      result.stdout.includes("real adapter result"),
      "expected confirmed assistant output after prompt result"
    );
    assert(
      result.provider_process_exited === true,
      "expected fake ACP child exit proof"
    );
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

await test("server dispatch bypasses Host session and Matrix ownership", async () => {
  const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const start = serverSource.indexOf(
    "async function dispatchHostScheduleThroughTransientAcp"
  );
  const end = serverSource.indexOf(
    "function createSchedulerSessionDispatcher",
    start
  );
  assert(start >= 0 && end > start, "expected transient ACP dispatch function");
  const dispatchSource = serverSource.slice(start, end);
  assert(
    dispatchSource.includes("prepareProviderRuntimeWorkspace") &&
      dispatchSource.includes("acpProviderRunner.run"),
    "expected shared runtime preparation and scheduler-owned runner"
  );
  const runnerSource = readFileSync(
    new URL("./scheduler-acp-provider-runner.mjs", import.meta.url),
    "utf8"
  );
  assert(
    runnerSource.includes("new GrokAcpAdapter") &&
      runnerSource.includes('provider !== "xai"'),
    "Scheduler transient dispatch must select the Grok ACP adapter for xai"
  );
  assert(
    !dispatchSource.includes("activeSessionManager.start(") &&
      !dispatchSource.includes("sendToSession(") &&
      !dispatchSource.includes("createRouteCMatrix"),
    "transient Scheduler dispatch must not create Host session or Matrix state"
  );
  const directRunnerSource = readFileSync(
    new URL("./scheduler-direct-provider-runner.mjs", import.meta.url),
    "utf8"
  );
  assert(
    directRunnerSource.includes('"--ephemeral"') &&
      directRunnerSource.includes('provider === "codex"'),
    "Codex must retain its direct ephemeral runner"
  );
});

await test("Scheduler records terminal ACP result instead of queue time", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-service-acp-"));
  const agentFolder = join(configDir, "scheduler-agent");
  mkdirSync(agentFolder, { recursive: true });
  const agentId = deriveBrowserRootProjectId("scheduler-agent");
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-07-22T08:00:00.000Z"),
  });
  const service = new SchedulerService({
    store,
    clock: () => new Date("2026-07-22T08:00:00.000Z"),
    getBrowserRootProjects: () => [
      { project_id: agentId, agent_folder: agentFolder },
    ],
    getProjectIndexGeneration: () => 1,
  });
  try {
    const created = service.createHostScheduleForDashboard({
      targetBinding: {
        kind: "setup_snapshot",
        agent_id: agentId,
        setup_snapshot: {
          provider: "claude",
          model: "sonnet",
          reasoning_effort: "high",
          permission_mode: "bypassPermissions",
          agent_folder: agentFolder,
        },
      },
      agentId,
      prompt: "one transient run",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
      enabled: false,
    });
    const result = await service.runHostScheduleTestForDashboard({
      scheduleId: created.schedule.id,
      now: "2026-07-22T08:10:00.000Z",
      dispatcher: {
        async dispatchHostScheduleAcpTransient({ messageId }) {
          const running = service.serializeHostScheduleForApi(
            service.requireHostSchedule(created.schedule.id)
          );
          assert(
            running.last_outcome === "running",
            "Scheduler run must remain claimed while ACP is in flight"
          );
          await delay(20);
          return {
            ok: true,
            provider: "claude",
            command_label: "claude acp transient",
            host_dispatch_path: "schedulerAcpProviderRunner.transient",
            message_id: messageId,
            started_at: "2026-07-22T08:10:00.100Z",
            completed_at: "2026-07-22T08:10:20.100Z",
            exit_code: 0,
            signal: null,
            stdout: "completed output\n",
            stderr: "",
            log_summary: "claude acp transient completed",
          };
        },
      },
    });
    assert(result.status === "test_run_dispatched", "expected successful test run");
    assert(
      result.transient_acp_run === true && result.direct_provider_run === false,
      "expected transient ACP run metadata"
    );
    const run = store.listScheduleRuns(created.schedule.id)[0];
    assert(
      run.completed_at === "2026-07-22T08:10:20.100Z" &&
        run.metadata.provider_completed_at === "2026-07-22T08:10:20.100Z" &&
        run.metadata.host_dispatch_path ===
          "schedulerAcpProviderRunner.transient",
      "Scheduler completion must use the terminal ACP result timestamp"
    );
  } finally {
    service.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await test("Scheduler dispatches xai setup snapshots through transient ACP", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-service-xai-"));
  const agentFolder = join(configDir, "grok-scheduler-agent");
  mkdirSync(agentFolder, { recursive: true });
  const agentId = deriveBrowserRootProjectId("grok-scheduler-agent");
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date("2026-11-01T08:00:00.000Z"),
  });
  const service = new SchedulerService({
    store,
    clock: () => new Date("2026-11-01T08:00:00.000Z"),
    getBrowserRootProjects: () => [
      { project_id: agentId, agent_folder: agentFolder },
    ],
    getProjectIndexGeneration: () => 1,
  });
  let transientDispatches = 0;
  try {
    const created = service.createHostScheduleForDashboard({
      targetBinding: {
        kind: "setup_snapshot",
        agent_id: agentId,
        setup_snapshot: {
          provider: "xai",
          model: "grok-4.6",
          reasoning_effort: "high",
          approval_policy: "always-approve",
          agent_folder: agentFolder,
        },
      },
      agentId,
      prompt: "one scheduled Grok run",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
      enabled: false,
    });
    const result = await service.runHostScheduleTestForDashboard({
      scheduleId: created.schedule.id,
      now: "2026-11-01T08:10:00.000Z",
      dispatcher: {
        async dispatchHostScheduleAcpTransient({ messageId }) {
          transientDispatches += 1;
          return {
            ok: true,
            provider: "xai",
            command_label: "xai acp transient",
            host_dispatch_path: "schedulerAcpProviderRunner.transient",
            message_id: messageId,
            started_at: "2026-11-01T08:10:00.100Z",
            completed_at: "2026-11-01T08:10:01.100Z",
            exit_code: 0,
            signal: null,
            stdout: "Grok completed\n",
            stderr: "",
            log_summary: "xai acp transient completed",
          };
        },
        async dispatchHostScheduleDirect() {
          throw new Error("xai must not use the direct provider runner");
        },
      },
    });
    assert(
      transientDispatches === 1 && result.transient_acp_run === true,
      "expected one xai transient ACP dispatch"
    );
    const run = store.listScheduleRuns(created.schedule.id)[0];
    assert(
      run.metadata.provider === "xai" &&
        run.metadata.provider_command === "xai acp transient" &&
        run.metadata.host_dispatch_path === "schedulerAcpProviderRunner.transient",
      "xai run history must retain actual provider metadata"
    );
  } finally {
    service.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await test("normal sessions and transient runs share runtime workspace preparation", async () => {
  const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-runtime-prepare-"));
  try {
    const prepared = prepareProviderRuntimeWorkspace({
      cwd: agentFolder,
      provider: "claude",
      runtimeCapabilityEnv: {
        OYSTERUN_CAPABILITY_TOKEN: "scoped-token",
        OYSTERUN_MAIL_WRITE_TOKEN: "scoped-token",
      },
      sessionPath: "/user/bin:/usr/bin:/bin",
    });
    assert(
      prepared.normalizedRuntimeEnv.OYSTERUN_CAPABILITY_TOKEN ===
        "scoped-token" &&
        prepared.normalizedRuntimeEnv.OYSTERUN_MAIL_WRITE_TOKEN === "scoped-token" &&
        prepared.normalizedRuntimeEnv.PATH === "/user/bin:/usr/bin:/bin",
      "expected scoped runtime capability env during shared preparation"
    );
    // P760: preparation writes no provider trust file.
    assert(!Object.hasOwn(prepared, "providerTrustedFolder"), "no provider trust write in preparation");
    assert(
      !Object.hasOwn(prepared.normalizedRuntimeEnv, "OYSTERUN_DASHBOARD_TOKEN"),
      "runtime preparation must not invent dashboard authority"
    );
  } finally {
    rmSync(agentFolder, { recursive: true, force: true });
  }
});

await test("Host schedule titles match the Scheduler card timing summaries", async () => {
  const cases = [
    [
      { type: "once", at: "2026-11-01T08:01:00.000Z", timezone: "UTC" },
      "Once at Sun, Nov 1, 08:01 AM",
    ],
    [
      { type: "daily", time: "08:01", timezone: "UTC" },
      "Daily at 08:01 UTC",
    ],
    [
      { type: "weekly", weekdays: [2], time: "08:01", timezone: "UTC" },
      "Every Tuesday at 08:01 UTC",
    ],
    [
      { type: "monthly", day_of_month: 15, time: "08:01", timezone: "UTC" },
      "Monthly on day 15 at 08:01 UTC",
    ],
  ];
  for (const [rule, expected] of cases) {
    assert(formatScheduleRuleTitle(rule) === expected, `expected ${expected}`);
  }
});

await test("missing stored provider fails the scheduled run and creates one normal Mail", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-missing-provider-"));
  const agentFolder = join(configDir, "scheduler-agent");
  mkdirSync(agentFolder, { recursive: true });
  const agentId = deriveBrowserRootProjectId("scheduler-agent");
  const fixedNow = "2026-11-01T08:00:00.000Z";
  const store = new SchedulerStore({
    configDir,
    clock: () => new Date(fixedNow),
  });
  const mailStore = new MailStore({
    configDir,
    clock: () => new Date(fixedNow),
  });
  const notifications = [];
  const installationChecks = [];
  const service = new SchedulerService({
    store,
    mailStore,
    getHostOrigin: () => "http://127.0.0.1:2322",
    clock: () => new Date(fixedNow),
    getBrowserRootProjects: () => [
      { project_id: agentId, agent_folder: agentFolder },
    ],
    getProjectIndexGeneration: () => 1,
    async getProviderInstallation(provider) {
      installationChecks.push(provider);
      return {
        provider,
        state: "not_installed",
        reason: "not_found",
        command_path: null,
        source: "automatic",
        version: null,
      };
    },
    onMailCommitted(mail) {
      notifications.push(mail);
    },
  });
  let dispatches = 0;
  try {
    const created = service.createHostScheduleForDashboard({
      targetBinding: {
        kind: "setup_snapshot",
        agent_id: agentId,
        setup_snapshot: {
          provider: "xai",
          model: "grok-4.6",
          reasoning_effort: "high",
          approval_policy: "always-approve",
          agent_folder: agentFolder,
        },
      },
      agentId,
      prompt: "Keep the stored Grok provider",
      rule: { type: "daily", time: "08:01", timezone: "UTC" },
    });
    const result = await service.drainDueSchedules({
      now: "2026-11-01T08:02:00.000Z",
      dispatcher: {
        async dispatchHostScheduleAcpTransient() {
          dispatches += 1;
          return { ok: true };
        },
      },
    });
    const expected =
      "Scheduled run Daily at 08:01 UTC failed: Grok is not installed on this Host. Reinstall it or edit the schedule to use another provider.";
    assert(result.failed_count === 1, "expected one failed scheduled run");
    assert(result.runs[0].reason === expected, "run must expose the exact failure reason");
    assert(dispatches === 0, "missing provider must fail before provider dispatch");
    assert(
      installationChecks.length === 1 && installationChecks[0] === "xai",
      "the run must check its stored provider"
    );
    const retained = service.requireHostSchedule(created.schedule.id);
    assert(
      retained.metadata.target_binding.setup_snapshot.provider === "xai",
      "a failed run must not rewrite the stored provider"
    );
    const runs = store.listScheduleRuns(created.schedule.id);
    assert(
      runs.length === 1 && runs[0].status === "failed" && runs[0].error === expected,
      "run history must retain the exact provider-unavailable reason"
    );
    const dashboardRun = service.serializeHostScheduleRunForDashboard(
      retained,
      runs[0]
    );
    assert(
      dashboardRun.error_summary === expected,
      "Scheduler run history must show the exact provider-unavailable reason"
    );
    const mail = mailStore.listMailItems({ filter: "all" });
    assert(mail.length === 1 && mail[0].summary.includes("Grok installed on this Host"), "Mail explains which provider needs installation");
    assert(
      notifications.length === 1 && notifications[0].id === mail[0].id,
      "normal Mail notification callback must run exactly once"
    );
  } finally {
    service.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

for (const reason of [
  "codex exec failed exit=1; processed 503 records before the file was removed",
  "authentication succeeded, then disk full",
  "codex exec failed exit=1; last successful check returned HTTP 503 Service Unavailable",
]) {
  await test(`P740: ordinary output does not diagnose a provider failure: ${reason}`, () => {
    const mail = buildSchedulerFailureMail({
      schedule: { id: "schedule", title: "Nightly check" }, run: { id: "run" }, reason,
    });
    assert(mail.summary.includes("unclear whether the problem is temporary"), mail.summary);
    assert(mail.summary.endsWith("No further run is scheduled."), mail.summary);
    assert(mail.bodyHtml.includes(`<code>${reason}</code>`), mail.bodyHtml);
  });
}

await test("P740: the Antigravity remedy appears once, followed by its distinct exit detail", () => {
  const mail = buildSchedulerFailureMail({
    schedule: { id: "schedule", title: "Nightly check", metadata: { timezone: "UTC" } },
    run: { id: "run", metadata: { provider_authentication_required: true, provider_command: "agy -p", provider_exit_code: 1 } },
    provider: "agy", reason: AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY,
    nextRunAt: "2026-12-06T09:00:00Z",
  });
  assert(mail.summary.startsWith(AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY), mail.summary);
  assert(mail.summary.includes("Dec 6, 2026") && mail.summary.includes("9:00 AM"), mail.summary);
  assert(mail.bodyHtml.split("Run agy in a terminal").length === 2, mail.bodyHtml);
  assert(mail.bodyHtml.includes("<code>agy -p exited with code 1</code>"), mail.bodyHtml);
});

await test("P740: a temporary provider outage keeps the full schedule title and one escaped detail", () => {
  const name = "Daily status for Research & Development and all regional support teams";
  const detail = "HTTP 503 <unavailable>";
  const mail = buildSchedulerFailureMail({
    schedule: { id: "schedule", title: name, metadata: { timezone: "UTC" } },
    run: { id: "run" }, providerError: "HTTP 503 Service Unavailable", reason: detail, nextRunAt: "2026-12-06T09:00:00Z",
  });
  assert(mail.title === `[FAIL] ${name}`, mail.title);
  assert(mail.bodyHtml.includes(`<td>${name.replace("&", "&amp;")}</td>`), mail.bodyHtml);
  assert(mail.summary.includes("temporarily unavailable") && mail.summary.includes("Dec 6"), mail.summary);
  assert(mail.bodyHtml.startsWith(`<p>${mail.summary}</p>`), mail.bodyHtml);
  assert(!mail.summary.includes("503") && mail.bodyHtml.split("HTTP 503 &lt;unavailable&gt;").length === 2, mail.bodyHtml);
});

await test("P605: failed and timed-out scheduled runs send one [FAIL] Mail each; a Test run sends none", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-failure-mail-"));
  const agentFolder = join(configDir, "scheduler-agent");
  mkdirSync(agentFolder, { recursive: true });
  const agentId = deriveBrowserRootProjectId("scheduler-agent");
  const fixedNow = "2026-11-01T08:00:00.000Z";
  const store = new SchedulerStore({ configDir, clock: () => new Date(fixedNow) });
  const mailStore = new MailStore({ configDir, clock: () => new Date(fixedNow) });
  const notifications = [];
  const service = new SchedulerService({
    store,
    mailStore,
    getHostOrigin: () => "http://127.0.0.1:2322",
    clock: () => new Date(fixedNow),
    getBrowserRootProjects: () => [{ project_id: agentId, agent_folder: agentFolder }],
    getProjectIndexGeneration: () => 1,
    async getProviderInstallation(provider) {
      return { provider, state: "installed", reason: null, command_path: "/x", source: "automatic", version: "1" };
    },
    onMailCommitted(mail) {
      notifications.push(mail);
    },
  });
  const targetBinding = {
    kind: "setup_snapshot",
    agent_id: agentId,
    setup_snapshot: {
      provider: "xai",
      model: "grok-4.6",
      reasoning_effort: "high",
      approval_policy: "always-approve",
      agent_folder: agentFolder,
    },
  };
  const outcomes = [];
  const dispatcher = {
    async dispatchHostScheduleAcpTransient() {
      return outcomes.shift();
    },
  };
  try {
    const timedOutSchedule = service.createHostScheduleForDashboard({
      targetBinding,
      agentId,
      title: "Daily health report",
      prompt: "Collect health",
      rule: { type: "daily", time: "08:01", timezone: "UTC" },
      runTimeoutSeconds: 3600,
    }).schedule;
    const failedSchedule = service.createHostScheduleForDashboard({
      targetBinding,
      agentId,
      prompt: "Summarize yesterday's work for the whole team and mail it to me",
      rule: { type: "daily", time: "08:01", timezone: "UTC" },
    }).schedule;
    outcomes.push(
      { ok: false, signal: "timeout", error_summary: "scheduler_provider_run_timed_out" },
      {
        ok: false,
        log_summary:
          "crash reading /Users/owner/.oysterun/secret.json with token=abcdefghijklmnop sk-live1234567890",
      }
    );
    const result = await service.drainDueSchedules({ now: "2026-11-01T08:02:00.000Z", dispatcher });
    assert(result.runs.length === 2, `expected two runs, got ${result.runs.length}`);
    const mail = mailStore.listMailItems({ filter: "all" });
    assert(mail.length === 2 && notifications.length === 2, `expected two Mail, got ${mail.length}`);
    const byTitle = Object.fromEntries(mail.map((item) => [item.title, item]));
    const timedOutMail = byTitle["[FAIL] Daily health report"];
    assert(timedOutMail, `timed-out Mail title: ${JSON.stringify(Object.keys(byTitle))}`);
    assert(timedOutMail.summary.includes("1 h time limit") && timedOutMail.summary.includes("Nov 2, 2026"), timedOutMail.summary);
    assert(timedOutMail.severity === "error", "Mail severity is error");
    const failedMail = byTitle["[FAIL] Summarize yesterday's work for the whole team and mail it to me"];
    assert(failedMail, `failed Mail uses the full first line: ${JSON.stringify(Object.keys(byTitle))}`);
    assert(failedMail.summary.startsWith("The AI stopped before finishing."), failedMail.summary);
    assert(failedMail.body_html.includes("<td>Summarize yesterday&#39;s work for the whole team and mail it to me</td>"), "table has the full name");
    assert(failedMail.body_html.split(failedMail.summary).length === 2, "explanation appears once");
    assert(!failedMail.summary.includes("crash reading"), "raw detail stays out of preview");
    assert(failedMail.body_html.split("crash reading").length === 2, "one redacted technical detail");
    assert(failedMail.body_html.indexOf("crash reading") > failedMail.body_html.indexOf("</table>"), "detail follows explanation");
    const leaked = JSON.stringify(mail);
    for (const secret of ["/Users/owner", "secret.json", "abcdefghijklmnop", "sk-live1234567890"]) {
      assert(!leaked.includes(secret), `Mail must not contain ${secret}`);
    }
    const failedRun = store.listScheduleRuns(failedSchedule.id)[0];
    assert(
      failedMail.body_html.includes(`/app/scheduler?schedule_id=${failedSchedule.id}&amp;view=runs`),
      "Mail links to the schedule's runs"
    );
    assert(
      failedMail.schedule_run_id === failedRun.id || failedMail.metadata?.failure_kind === "failed",
      "Mail names the failed run"
    );
    // A replay of the same run does not send a second Mail.
    service.sendHostScheduleRunFailureMail({
      schedule: service.requireHostSchedule(failedSchedule.id),
      run: failedRun,
      timedOut: false,
      reason: "again",
      targetBinding,
      nextRunAt: null,
    });
    assert(mailStore.listMailItems({ filter: "all" }).length === 2, "same run sends one Mail");
    assert(notifications.length === 2, "no second notification");
    // A failed Test run is watched on screen: no Mail.
    outcomes.push({ ok: false, log_summary: "test run broke" });
    await service.runHostScheduleTestForDashboard({ scheduleId: timedOutSchedule.id, dispatcher, now: "2026-11-01T09:00:00.000Z" });
    assert(mailStore.listMailItems({ filter: "all" }).length === 2, "a failed Test run sends no Mail");
    // A successful run sends no Mail.
    outcomes.push({ ok: true }, { ok: true });
    await service.drainDueSchedules({ now: "2026-11-02T08:02:00.000Z", dispatcher });
    assert(mailStore.listMailItems({ filter: "all" }).length === 2, "a dispatched run sends no Mail");
  } finally {
    service.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await test("P605: a once schedule still ends after its timed-out run sends the failure Mail", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-once-timeout-"));
  const agentFolder = join(configDir, "scheduler-agent");
  mkdirSync(agentFolder, { recursive: true });
  const agentId = deriveBrowserRootProjectId("scheduler-agent");
  let now = "2026-11-01T08:00:00.000Z";
  const store = new SchedulerStore({ configDir, clock: () => new Date(now) });
  const mailStore = new MailStore({ configDir, clock: () => new Date(now) });
  const service = new SchedulerService({
    store,
    mailStore,
    getHostOrigin: () => "http://127.0.0.1:2322",
    clock: () => new Date(now),
    getBrowserRootProjects: () => [{ project_id: agentId, agent_folder: agentFolder }],
    getProjectIndexGeneration: () => 1,
    async getProviderInstallation(provider) {
      return { provider, state: "installed", reason: null, command_path: "/x", source: "automatic", version: "1" };
    },
  });
  const outcomes = [];
  const dispatcher = { async dispatchHostScheduleAcpTransient() { return outcomes.shift(); } };
  try {
    const created = service.createHostScheduleForDashboard({
      targetBinding: {
        kind: "setup_snapshot",
        agent_id: agentId,
        setup_snapshot: { provider: "xai", model: "grok-4.6", reasoning_effort: "high", approval_policy: "always-approve", agent_folder: agentFolder },
      },
      agentId,
      title: "Once",
      prompt: "once",
      rule: { type: "once", at: "2026-11-01T08:01:00.000Z", timezone: "UTC" },
      runTimeoutSeconds: 60,
    }).schedule;
    outcomes.push({ ok: false, signal: "timeout", error_summary: "scheduler_provider_run_timed_out" });
    now = "2026-11-01T08:02:00.000Z";
    const first = await service.drainDueSchedules({ now, dispatcher });
    assert(first.runs.length === 1 && first.runs[0].status === "timed_out", JSON.stringify(first.runs));
    const afterTimeout = service.getHostScheduleForDashboard(created.id);
    assert(
      afterTimeout.status === "stopped" && afterTimeout.next_run_at === null,
      `after timeout: ${afterTimeout.status} ${afterTimeout.next_run_at}`
    );
    const [notice] = mailStore.listMailItems({ filter: "all" });
    assert(notice.summary.includes("No further run is scheduled."), notice.summary);
    const later = await service.drainDueSchedules({ now: "2026-11-01T08:10:00.000Z", dispatcher });
    assert(later.runs.length === 0, "the ended once schedule is not claimed again");
  } finally {
    service.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

await test("P612: a Test run leaves the schedule's status and next run alone (once and daily)", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-scheduler-test-run-state-"));
  const agentFolder = join(configDir, "scheduler-agent");
  mkdirSync(agentFolder, { recursive: true });
  const agentId = deriveBrowserRootProjectId("scheduler-agent");
  let now = "2026-11-01T08:00:00.000Z";
  const store = new SchedulerStore({ configDir, clock: () => new Date(now) });
  const service = new SchedulerService({
    store,
    getHostOrigin: () => "http://127.0.0.1:2322",
    clock: () => new Date(now),
    getBrowserRootProjects: () => [{ project_id: agentId, agent_folder: agentFolder }],
    getProjectIndexGeneration: () => 1,
    async getProviderInstallation(provider) {
      return { provider, state: "installed", reason: null, command_path: "/x", source: "automatic", version: "1" };
    },
  });
  const outcomes = [];
  const dispatcher = { async dispatchHostScheduleAcpTransient() { return outcomes.shift(); } };
  const targetBinding = {
    kind: "setup_snapshot",
    agent_id: agentId,
    setup_snapshot: { provider: "xai", model: "grok-4.6", reasoning_effort: "high", approval_policy: "always-approve", agent_folder: agentFolder },
  };
  try {
    const once = service.createHostScheduleForDashboard({
      targetBinding, agentId, title: "Once", prompt: "once",
      rule: { type: "once", at: "2026-11-01T08:01:00.000Z", timezone: "UTC" },
    }).schedule;
    const daily = service.createHostScheduleForDashboard({
      targetBinding, agentId, title: "Daily", prompt: "daily",
      rule: { type: "daily", time: "09:00", timezone: "UTC" },
    }).schedule;
    outcomes.push({ ok: true });
    now = "2026-11-01T08:02:00.000Z";
    const first = await service.drainDueSchedules({ now, dispatcher });
    assert(first.runs.length === 1 && first.runs[0].status === "dispatched", JSON.stringify(first.runs));
    const ended = service.getHostScheduleForDashboard(once.id);
    const dailyBefore = service.getHostScheduleForDashboard(daily.id);
    for (const outcome of [{ ok: true }, { ok: false, log_summary: "test broke" }]) {
      outcomes.push(outcome, outcome);
      now = "2026-11-01T08:03:00.000Z";
      await service.runHostScheduleTestForDashboard({ scheduleId: once.id, dispatcher, now });
      await service.runHostScheduleTestForDashboard({ scheduleId: daily.id, dispatcher, now });
      const onceAfter = service.getHostScheduleForDashboard(once.id);
      assert(
        onceAfter.status === ended.status && onceAfter.next_run_at === ended.next_run_at && onceAfter.enabled === ended.enabled,
        `once changed by a Test run: ${JSON.stringify([ended.status, ended.next_run_at, onceAfter.status, onceAfter.next_run_at])}`
      );
      const dailyAfter = service.getHostScheduleForDashboard(daily.id);
      assert(
        dailyAfter.status === dailyBefore.status && dailyAfter.next_run_at === dailyBefore.next_run_at,
        `daily changed by a Test run: ${JSON.stringify([dailyBefore.next_run_at, dailyAfter.next_run_at])}`
      );
    }
    now = "2026-11-01T08:30:00.000Z";
    const again = await service.drainDueSchedules({ now, dispatcher });
    assert(again.runs.length === 0, `a Test run revived the once schedule: ${JSON.stringify(again.runs)}`);
    const disabled = service.updateHostScheduleForDashboard({ scheduleId: once.id, enabled: false });
    assert(disabled.schedule.enabled === false, "the ended once schedule can be turned off");
    const runs = store.listScheduleRuns(once.id);
    assert(runs.length === 3, `the once schedule keeps its run plus two Test runs, got ${runs.length}`);
  } finally {
    service.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
