#!/usr/bin/env node
import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { EventEmitter } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const runtimeVerifierSource = readFileSync(
  new URL("../tool_scripts/verify_oysterun_runtime.mjs", import.meta.url),
  "utf8"
);
assert(
  runtimeVerifierSource.includes(
    "const CLAUDE_ACP_PROBE_TIMEOUT_MS = 60000;"
  ),
  "fresh-install runtime verification must allow the bounded 60-second Claude ACP cold-start ceiling"
);
assert(
  runtimeVerifierSource.includes('arg === "--package-install"') &&
    runtimeVerifierSource.includes(
      "verification_mode: probeClaudeAcpInitialize"
    ),
  "postinstall and release-time Claude ACP verification modes must remain explicit"
);

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function createFakeAcpProcess({
  initializeDelayMs = 0,
  sessionDelayMs = 0,
  modelDelayMs = 0,
  configOptions = [],
  exitOnMethod = "",
} = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr.setEncoding = () => {};
  proc.exited = false;
  proc.stdin = {
    writable: true,
    writes: [],
    write(chunk) {
      this.writes.push(String(chunk));
      const request = JSON.parse(String(chunk));
      if (!Object.prototype.hasOwnProperty.call(request, "id")) return;
      if (request.method === exitOnMethod) {
        queueMicrotask(() => {
          proc.exited = true;
          proc.emit("exit", 17, null);
        });
        return;
      }
      const delay =
        request.method === "initialize"
          ? initializeDelayMs
          : request.method === "session/set_config_option"
          ? modelDelayMs
          : sessionDelayMs;
      setTimeout(() => {
        if (proc.exited) return;
        const result =
          request.method === "initialize"
            ? { capabilities: { loadSession: true } }
            : request.method === "session/new" ||
              request.method === "session/load"
            ? {
                sessionId: `provider-${request.id}`,
                configOptions,
                commands: [],
              }
            : {};
        proc.stdout.emit(
          "data",
          `${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`
        );
      }, delay);
    },
    end() {
      this.writable = false;
    },
  };
  proc.kill = (signal = "SIGTERM") => {
    if (proc.exited) return;
    proc.exited = true;
    queueMicrotask(() => proc.emit("exit", null, signal));
  };
  return proc;
}

const testRoot = mkdtempSync(join(tmpdir(), "oysterun-p058-"));
const configDir = join(testRoot, "config");
const workspace = join(testRoot, "workspace");
mkdirSync(configDir, { recursive: true });
mkdirSync(workspace, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;

try {
  const [{ ClaudeCodeAdapter }, { SessionManager }, sessionHistory] =
    await Promise.all([
      import("./adapters/claude-code-adapter.mjs"),
      import("./session-manager.mjs"),
      import("./session-history.mjs"),
    ]);

  const spawnDelays = [
    { initializeDelayMs: 40, sessionDelayMs: 0 },
    {
      initializeDelayMs: 0,
      sessionDelayMs: 0,
      configOptions: [
        {
          id: "effort",
          label: "Effort",
          options: ["low", "medium", "high"],
        },
      ],
    },
  ];
  const spawnedProcesses = [];
  const adapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: {
      runner_path: "/tmp/p058-controlled-claude-agent-acp",
      runner_source: "p058_controlled_fixture",
      package_name: "@agentclientprotocol/claude-agent-acp",
      package_version: "0.93.0",
    },
    claudeCliResolution: {
      resolved_command: process.execPath,
      source: "p058_controlled_fixture",
    },
    initializeTimeoutMs: 15,
    sessionTimeoutMs: 100,
    readinessTimeoutMs: 150,
    spawnFn: () => {
      const proc = createFakeAcpProcess(
        spawnDelays[spawnedProcesses.length] || {}
      );
      spawnedProcesses.push(proc);
      return proc;
    },
  });
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true }),
    },
  });

  const failedSession = manager.start({
    agentId: "p058-agent",
    cwd: workspace,
    provider: "claude",
    sessionId: "p058-timeout",
    sessionName: "p058-timeout",
  });
  assert(
    sessionHistory.getSessionHistory().length === 0,
    "history must remain empty while ACP initialize is pending"
  );
  let timeoutError = null;
  try {
    await failedSession.waitUntilReady();
  } catch (error) {
    timeoutError = error;
  }
  assert(
    timeoutError?.code === "claude_acp_initialize_timeout",
    `expected named initialize timeout, got ${timeoutError?.code}`
  );
  await sleep(25);
  assert(
    sessionHistory.getSessionHistory().length === 0,
    "failed before-ready session must not create history"
  );

  const readySession = manager.start({
    agentId: "p058-agent",
    cwd: workspace,
    provider: "claude",
    sessionId: "p058-ready",
    sessionName: "p058-ready",
    reasoningEffort: "high",
    reasoningEffortSource: "request",
  });
  assert(
    sessionHistory.getSessionHistory().length === 0,
    "retry history must remain empty until the new process is ready"
  );
  await readySession.waitUntilReady();
  const history = sessionHistory.getSessionHistory();
  assert(
    history.length === 1 && history[0].session_id === "p058-ready",
    `expected only the ready retry in history, got ${JSON.stringify(history)}`
  );
  assert(
    history[0].reasoning_effort === "high" &&
      history[0].provider_applied_config?.reasoning_effort?.applied_effort ===
        "high" &&
      history[0].provider_applied_config?.reasoning_effort?.acknowledged ===
        true,
    `ready history must retain the provider-applied effort receipt, got ${JSON.stringify(
      history[0]
    )}`
  );
  assert(
    spawnedProcesses.length === 2 &&
      readySession.proc === spawnedProcesses[1] &&
      failedSession.proc !== readySession.proc,
    "retry must use a new process and the successful readiness process must remain live"
  );
  assert(
    readySession.getReadinessDiagnostic().stage_timings.initialize?.success ===
      true &&
      readySession.getReadinessDiagnostic().stage_timings["session/new"]
        ?.success === true,
    "readiness diagnostics must contain named initialize and session/new timings"
  );
  assert(
    readFileSync(join(configDir, "session-history.json"), "utf8").includes(
      "p058-ready"
    ),
    "ready history must be durable"
  );
  await manager.killSession(readySession.id);

  const sessionTimeoutAdapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: adapter.options.runnerResolution,
    claudeCliResolution: adapter.options.claudeCliResolution,
    initializeTimeoutMs: 100,
    sessionTimeoutMs: 15,
    readinessTimeoutMs: 150,
    spawnFn: () => createFakeAcpProcess({ sessionDelayMs: 40 }),
  });
  const sessionTimeoutManager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: sessionTimeoutAdapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: manager.providerTrust,
  });
  const sessionTimeout = sessionTimeoutManager.start({
    agentId: "p058-agent",
    cwd: workspace,
    provider: "claude",
    sessionId: "p058-session-timeout",
    sessionName: "p058-session-timeout",
  });
  let sessionTimeoutError = null;
  try {
    await sessionTimeout.waitUntilReady();
  } catch (error) {
    sessionTimeoutError = error;
  }
  assert(
    sessionTimeoutError?.code === "claude_acp_session_new_timeout",
    `expected named session/new timeout, got ${sessionTimeoutError?.code}`
  );

  const modelTimeoutAdapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: adapter.options.runnerResolution,
    claudeCliResolution: adapter.options.claudeCliResolution,
    initializeTimeoutMs: 100,
    sessionTimeoutMs: 100,
    modelTimeoutMs: 15,
    readinessTimeoutMs: 150,
    spawnFn: () =>
      createFakeAcpProcess({
        modelDelayMs: 40,
        configOptions: [
          {
            id: "model",
            values: [{ id: "sonnet", label: "Sonnet" }],
          },
        ],
      }),
  });
  const modelTimeoutManager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: modelTimeoutAdapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: manager.providerTrust,
  });
  const modelTimeout = modelTimeoutManager.start({
    agentId: "p058-agent",
    cwd: workspace,
    provider: "claude",
    model: "sonnet",
    sessionId: "p058-model-timeout",
    sessionName: "p058-model-timeout",
  });
  let modelTimeoutError = null;
  try {
    await modelTimeout.waitUntilReady();
  } catch (error) {
    modelTimeoutError = error;
  }
  assert(
    modelTimeoutError?.code === "claude_acp_model_timeout",
    `expected named model timeout, got ${modelTimeoutError?.code}`
  );

  // Both stages can outlast the previous fixed limits during a busy startup.
  const delayedAdapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: adapter.options.runnerResolution,
    claudeCliResolution: adapter.options.claudeCliResolution,
    spawnFn: () => createFakeAcpProcess({
      sessionDelayMs: 31_000, modelDelayMs: 16_000,
      configOptions: [{ id: "model", values: [{ id: "sonnet", label: "Sonnet" }] }],
    }),
  });
  const delayed = delayedAdapter.startSession({ sessionId: "p748-slow-new", cwd: workspace, model: "sonnet" });
  await delayed.waitUntilReady();
  const stages = delayed.getReadinessDiagnostic().stage_timings;
  assert(stages["session/new"].duration_ms >= 30_000 && stages.model.duration_ms >= 15_000,
    "a slow new Session and its model selection must both complete within the new defaults");
  delayed.stop();

  const earlyExitAdapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: adapter.options.runnerResolution,
    claudeCliResolution: adapter.options.claudeCliResolution,
    initializeTimeoutMs: 100,
    sessionTimeoutMs: 100,
    readinessTimeoutMs: 150,
    spawnFn: () => createFakeAcpProcess({ exitOnMethod: "initialize" }),
  });
  const earlyExitManager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: earlyExitAdapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: manager.providerTrust,
  });
  const earlyExit = earlyExitManager.start({
    agentId: "p058-agent",
    cwd: workspace,
    provider: "claude",
    sessionId: "p058-early-exit",
    sessionName: "p058-early-exit",
  });
  let earlyExitError = null;
  try {
    await earlyExit.waitUntilReady();
  } catch (error) {
    earlyExitError = error;
  }
  assert(
    earlyExitError?.code === "claude_acp_provider_early_exit",
    `expected named early exit, got ${earlyExitError?.code}`
  );

  const spawnFailureAdapter = new ClaudeCodeAdapter({
    command: process.execPath,
    runnerResolution: adapter.options.runnerResolution,
    claudeCliResolution: adapter.options.claudeCliResolution,
    spawnFn: () => {
      throw new Error("controlled spawn failure");
    },
  });
  const spawnFailureManager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: spawnFailureAdapter,
    getCurrentConfig: () => ({ claude_command: process.execPath }),
    providerTrust: manager.providerTrust,
  });
  const spawnFailure = spawnFailureManager.start({
    agentId: "p058-agent",
    cwd: workspace,
    provider: "claude",
    sessionId: "p058-spawn-failure",
    sessionName: "p058-spawn-failure",
  });
  let spawnFailureError = null;
  try {
    await spawnFailure.waitUntilReady();
  } catch (error) {
    spawnFailureError = error;
  }
  assert(
    spawnFailureError?.code === "claude_acp_process_spawn_failed",
    `expected named spawn failure, got ${spawnFailureError?.code}`
  );

  const failedIds = new Set(
    sessionHistory.getSessionHistory().map((entry) => entry.session_id)
  );
  for (const failedId of [
    "p058-timeout",
    "p058-session-timeout",
    "p058-model-timeout",
    "p058-early-exit",
    "p058-spawn-failure",
  ]) {
    assert(
      !failedIds.has(failedId),
      `failed before-ready session ${failedId} must not create history`
    );
  }

  const { buildProviderRuntimeStartupFailureResponse } = await import(
    "./provider-startup-preflight.mjs"
  );
  const response = buildProviderRuntimeStartupFailureResponse({
    provider: "claude",
    error: Object.assign(
      new Error(`password=secret ${"x".repeat(1200)}`),
      {
        code: "claude_acp_initialize_timeout",
        readiness_stage: "initialize",
      }
    ),
    session: sessionTimeout,
  });
  assert(
    response.provider_error_message.includes("password=[REDACTED]") &&
      !response.provider_error_message.includes("password=secret") &&
      response.provider_error_message.length < 900 &&
      response.provider_startup.log_query.includes("provider-startup") &&
      response.history_written === false,
    "provider startup failure response must be bounded, redacted, actionable, and history-safe"
  );

  process.stdout.write(
    `${JSON.stringify({
      status: "passed",
      named_initialize_timeout: true,
      named_session_timeout: true,
      named_model_timeout: true,
      named_early_exit: true,
      named_spawn_failure: true,
      failed_history_absent: true,
      ready_history_committed: true,
      retry_uses_new_process: true,
      retained_ready_process: true,
      readiness_stage_timings: true,
      bounded_redacted_failure_response: true,
    })}\n`
  );
} finally {
  rmSync(testRoot, { recursive: true, force: true });
}
