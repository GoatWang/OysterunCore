import { spawn } from "child_process";
import {
  readConfig,
  toProviderNativeReasoningEffort,
} from "./config.mjs";
import {
  createProviderUnavailableError,
} from "./provider-registry.mjs";
import {
  detectProviderInstallation,
  resolveProviderCommand as resolveSharedProviderCommand,
} from "./provider-command-detection.mjs";
import { codexAcceptsToolsViewImage, parseCodexCliVersion } from "./codex-legacy-config-keys.mjs";
import { DEFAULT_SCHEDULER_RUN_TIMEOUT_SECONDS } from "./scheduler-run-timeout-policy.mjs";
import {
  captureProcessStartIdentity,
  terminateOwnedProcessTree,
} from "./provider-process-tree.mjs";

const DEFAULT_SCHEDULER_DIRECT_RUN_TIMEOUT_MS =
  DEFAULT_SCHEDULER_RUN_TIMEOUT_SECONDS * 1000;
const DEFAULT_GRACEFUL_EXIT_MS = 5_000;
const DEFAULT_FORCED_EXIT_MS = 2_000;
const MAX_CAPTURE_CHARS = 24_000;
const MAX_SUMMARY_CHARS = 700;

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function requireString(value, fieldName) {
  const normalized = normalizeString(value);
  if (!normalized) throw new Error(`${fieldName} required`);
  return normalized;
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

function collectAllowedDirs(runtime, cwd) {
  const root = normalizeString(cwd);
  const entries = Array.isArray(runtime?.workspacePolicy?.allowedPaths)
    ? runtime.workspacePolicy.allowedPaths
    : [];
  const seen = new Set();
  const dirs = [];
  for (const entry of entries) {
    const candidate = normalizeString(entry?.path || entry);
    if (!candidate || candidate === root || seen.has(candidate)) continue;
    seen.add(candidate);
    dirs.push(candidate);
  }
  return dirs;
}

function appendLimited(existing, chunk) {
  const next = `${existing}${chunk}`;
  if (next.length <= MAX_CAPTURE_CHARS) {
    return { value: next, truncated: false };
  }
  return {
    value: next.slice(next.length - MAX_CAPTURE_CHARS),
    truncated: true,
  };
}

function compactOutput(value) {
  return normalizeString(String(value || "").replace(/\s+/g, " "));
}

function normalizeChildEnv(env) {
  if (!env || typeof env !== "object" || Array.isArray(env)) return {};
  const normalized = {};
  for (const [key, value] of Object.entries(env)) {
    const normalizedKey = normalizeString(key);
    if (!normalizedKey || value === null || value === undefined) continue;
    normalized[normalizedKey] = String(value);
  }
  return normalized;
}

function normalizeRedactionValues(values) {
  if (!Array.isArray(values)) return [];
  return values
    .map((entry) => normalizeString(entry))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
}

function redactText(value, redactionValues) {
  let redacted = String(value || "");
  for (const token of redactionValues) {
    redacted = redacted.split(token).join("[redacted]");
  }
  return redacted;
}

// Lines that are not JSON events (Codex prints its events as JSON on stdout).
function nonJsonLines(value) {
  return String(value || "")
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      try {
        JSON.parse(trimmed);
        return false;
      } catch {
        return true;
      }
    })
    .join("\n");
}

function buildSummary({ commandLabel, exitCode, signal, stdout, stderr }) {
  const status =
    exitCode === 0
      ? "completed"
      : signal
      ? `failed signal=${signal}`
      : `failed exit=${exitCode}`;
  const output = compactOutput(stdout) || compactOutput(stderr);
  const suffix = output ? `; ${output.slice(0, MAX_SUMMARY_CHARS)}` : "";
  return `${commandLabel} ${status}${suffix}`;
}

function resolveProviderCommand(provider) {
  const config = readConfig();
  const resolution = resolveSharedProviderCommand(provider, { config });
  if (resolution.status !== "resolved") {
    throw createProviderUnavailableError(provider, {
      config,
      command: resolution.command,
    });
  }
  return resolution.command;
}

function addCodexConfigArg(args, key, value) {
  const normalizedKey = normalizeString(key);
  if (!normalizedKey) return;
  if (typeof value === "boolean") {
    args.push("-c", `${normalizedKey}=${value ? "true" : "false"}`);
    return;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    args.push("-c", `${normalizedKey}=${String(value)}`);
    return;
  }
  const normalizedValue = normalizeString(value);
  if (normalizedValue) {
    args.push("-c", `${normalizedKey}=${tomlString(normalizedValue)}`);
  }
}

function buildCodexExecArgs({ runtime, prompt, cwd, codexVersion = null }) {
  const args = [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--cd",
    cwd,
    "--json",
  ];
  const nativeArgs = Array.isArray(runtime?.native?.args)
    ? runtime.native.args
    : [];
  args.push(...nativeArgs);
  const model = normalizeString(runtime?.model);
  if (model) args.push("--model", model);
  const profile = normalizeString(runtime?.native?.profile);
  if (profile) args.push("--profile", profile);
  const sandboxMode = normalizeString(runtime?.sandboxMode);
  if (sandboxMode) args.push("--sandbox", sandboxMode);
  const approvalPolicy = normalizeString(runtime?.approvalPolicy);
  if (approvalPolicy) {
    addCodexConfigArg(args, "approval_policy", approvalPolicy);
  }
  const effort = toProviderNativeReasoningEffort(
    "codex",
    runtime?.reasoningEffort,
    runtime?.model
  );
  if (effort && runtime?.reasoningEffortSource !== "native") {
    addCodexConfigArg(args, "model_reasoning_effort", effort);
  }
  addCodexConfigArg(
    args,
    "web_search",
    runtime?.searchEnabled === true ? "live" : "disabled"
  );
  // P774: only a Codex before 0.131.0 knows tools.view_image.
  if (runtime?.imageInputEnabled !== undefined && codexAcceptsToolsViewImage(codexVersion)) {
    addCodexConfigArg(
      args,
      "tools.view_image",
      runtime.imageInputEnabled === true
    );
  }
  if (runtime?.native?.configOverrides) {
    for (const [key, value] of Object.entries(runtime.native.configOverrides)) {
      if (key === "model_reasoning_effort") continue;
      addCodexConfigArg(args, key, value);
    }
  }
  for (const dir of collectAllowedDirs(runtime, cwd)) {
    args.push("--add-dir", dir);
  }
  args.push(prompt);
  return args;
}

// P423 item 3: one `agy -p` per run. agy waits for its own subagents before it
// exits, so the final `result` event carries the whole run.
export const AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY =
  "Provider login is required before this session can continue. Run agy in a terminal on this Host to sign in, then run the schedule again.";

function buildAgyPrintArgs({ runtime, prompt }) {
  const args = ["-p", prompt, "--output-format", "stream-json", "--dangerously-skip-permissions"];
  const model = normalizeString(runtime?.model);
  if (model) args.push("--model", model);
  const effort = toProviderNativeReasoningEffort("agy", runtime?.reasoningEffort, runtime?.model);
  if (effort) args.push("--effort", effort);
  return args;
}

// `agy -p` usage is snake_case and cumulative for the process. Like agy acp,
// output_tokens already include thinking_tokens and total = input + cache read + output.
// agy -p has no cache-write field: cache write does not apply to it and counts as 0,
// so a run is "partial" only when a reported core field is really missing.
export function agyPrintUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
  const converted = {
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    cachedReadTokens: count(usage.cache_read_tokens),
    cachedWriteTokens: count(usage.cache_write_tokens) ?? 0,
    thoughtTokens: count(usage.thinking_tokens),
    totalTokens: count(usage.total_tokens),
  };
  return Object.fromEntries(Object.entries(converted).filter(([, value]) => value !== undefined));
}

export function isAgyPrintAuthenticationFailure({ result, stderr }) {
  const error = String(result?.error || "");
  return (
    /authentication failed or timed out/i.test(error) ||
    /authentication required/i.test(error) ||
    /authentication required/i.test(String(stderr || ""))
  );
}

function agyPrintOutcome({ exitCode, agyResult, stdout, stderr }) {
  if (exitCode === 0 && agyResult?.status === "SUCCESS") {
    const response = compactOutput(agyResult.response);
    return {
      ok: true,
      log_summary: `agy -p completed${response ? `; ${response.slice(0, MAX_SUMMARY_CHARS)}` : ""}`,
      provider_response: typeof agyResult.response === "string" ? agyResult.response : "",
      provider_conversation_id: normalizeString(agyResult.conversation_id) || null,
    };
  }
  if (isAgyPrintAuthenticationFailure({ result: agyResult, stderr })) {
    return {
      ok: false,
      error_summary: AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY,
      log_summary: AGY_SCHEDULER_LOGIN_REQUIRED_SUMMARY,
      authentication_failed: true,
    };
  }
  const detail = compactOutput(agyResult?.error) || compactOutput(stderr) || compactOutput(stdout);
  const summary = `agy -p failed${exitCode === null ? "" : ` exit=${exitCode}`}${detail ? `; ${detail.slice(0, MAX_SUMMARY_CHARS)}` : ""}`;
  return { ok: false, error_summary: summary, log_summary: summary };
}

function buildProviderCommand({ provider, runtime, prompt, cwd, codexVersion = null }) {
  if (provider === "claude") {
    throw new Error(
      "Scheduler direct Claude print-mode runtime was removed; start Claude through the ACP session runtime."
    );
  }
  if (provider === "codex") {
    return {
      command: resolveProviderCommand(provider),
      args: buildCodexExecArgs({ runtime, prompt, cwd, codexVersion }),
      commandLabel: "codex exec",
    };
  }
  if (provider === "agy") {
    return {
      command: resolveProviderCommand(provider),
      args: buildAgyPrintArgs({ runtime, prompt }),
      commandLabel: "agy -p",
      env: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    };
  }
  throw new Error(`Unsupported Scheduler direct provider: ${provider}`);
}

export function buildSchedulerDirectProviderCommandForTest(input) {
  return buildProviderCommand(input);
}

export async function runSchedulerDirectProviderCommand({
  runtime,
  cwd,
  prompt,
  messageId,
  onUsage = () => {},
  env = {},
  redactionValues = [],
  spawnFn = spawn,
  detectCodexInstallation = detectProviderInstallation,
  timeoutMs = DEFAULT_SCHEDULER_DIRECT_RUN_TIMEOUT_MS,
  gracefulExitMs = DEFAULT_GRACEFUL_EXIT_MS,
  forcedExitMs = DEFAULT_FORCED_EXIT_MS,
  signal: abortSignal = null,
  processTableWithIdentityFn = null,
  killFn = null,
  initialRootStart = null,
} = {}) {
  const provider = requireString(runtime?.provider, "provider");
  const resolvedCwd = requireString(cwd, "cwd");
  const inputText = requireString(prompt, "prompt");
  const redactionTokens = normalizeRedactionValues(redactionValues);
  const startedAt = new Date().toISOString();
  const buildCancelledBeforeSpawnResult = (label) => ({
    ok: false,
    provider,
    command_label: label,
    host_dispatch_path: `schedulerDirectProviderRunner.${label}`,
    message_id: normalizeString(messageId) || null,
    started_at: startedAt,
    completed_at: new Date().toISOString(),
    exit_code: null,
    signal: "cancelled",
    stdout: "",
    stderr: "",
    stdout_truncated: false,
    stderr_truncated: false,
    redacted_sensitive_env: redactionTokens.length > 0,
    lifecycle_state: "scheduler_provider_run_cancelled",
    provider_process_exited: true,
    provider_force_killed: false,
    error_summary: "scheduler_provider_run_cancelled",
    log_summary: buildSummary({
      commandLabel: label,
      exitCode: null,
      signal: "cancelled",
      stdout: "",
      stderr: "",
    }),
  });
  if (abortSignal?.aborted) {
    return buildCancelledBeforeSpawnResult(`${provider} direct`);
  }
  const codexVersion = provider === "codex"
    ? parseCodexCliVersion((await detectCodexInstallation("codex", { config: readConfig() })).version)
    : null;
  if (abortSignal?.aborted) {
    return buildCancelledBeforeSpawnResult(provider === "codex" ? "codex exec" : `${provider} direct`);
  }
  const { command, args, commandLabel, env: providerEnv = {} } = buildProviderCommand({
    provider,
    runtime,
    prompt: inputText,
    cwd: resolvedCwd,
    codexVersion,
  });
  if (abortSignal?.aborted) {
    return buildCancelledBeforeSpawnResult(commandLabel);
  }
  const childEnv = { ...process.env, ...normalizeChildEnv(env), ...providerEnv };
  return await new Promise((resolve, reject) => {
    let usageLine = "";
    let usageReported = false;
    let agyResult = null;
    // P557: Codex prints JSON events (--json); the run summary shows its reply or
    // error as text, never the raw events.
    let codexReply = "";
    let codexError = "";
    const readUsageLine = (line) => {
      try {
        const event = JSON.parse(line);
        if (provider === "codex") {
          if (event.type === "item.completed" && event.item?.type === "agent_message" &&
            typeof event.item.text === "string" && event.item.text.trim()) {
            codexReply = event.item.text;
          } else if (event.type === "turn.failed" && typeof event.error?.message === "string") {
            codexError = event.error.message;
          } else if (event.type === "error" && typeof event.message === "string") {
            codexError = event.message;
          }
        }
        if (provider === "agy" && event.event === "result" && event.result && typeof event.result === "object") {
          // A later result (another turn of the same process) replaces the earlier one.
          agyResult = event.result;
          return;
        }
        if (event.type === 'turn.completed') {
          usageReported = true;
          onUsage({ type: 'usage.record', provider, key: `scheduler:${messageId}`,
            usage: event.usage ?? null, model: runtime.model ?? null,
            model_is_real: Boolean(runtime.model), finalized: true });
        }
      } catch { /* stdout includes non-JSON diagnostics; never retain them as usage */ }
    };
    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let settled = false;
    let terminalReason = null;
    let childExited = false;
    let timeout = null;
    let child;
    let spawnedRootStart =
      typeof initialRootStart === "string" && initialRootStart.trim()
        ? initialRootStart.trim()
        : null;
    const isDirectChildExited = () =>
      childExited ||
      (child != null &&
        (typeof child.exitCode === "number" || typeof child.signalCode === "string"));
    const isRealOsChild = () =>
      process.platform !== "win32" &&
      Number.isInteger(child?.pid) &&
      child.pid > 1 &&
      (spawnFn === spawn || child?.constructor?.name === "ChildProcess");
    const finish = (rawResult) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      abortSignal?.removeEventListener?.("abort", onAbort);
      const safeStdout = redactText(stdout, redactionTokens);
      const safeStderr = redactText(stderr, redactionTokens);
      const agyOutcome =
        provider === "agy" && !terminalReason
          ? agyPrintOutcome({ exitCode: rawResult.exit_code, agyResult, stdout: safeStdout, stderr: safeStderr })
          : null;
      const result = agyOutcome
        ? {
            ...rawResult,
            ...agyOutcome,
            provider_response: agyOutcome.provider_response === undefined
              ? undefined
              : redactText(agyOutcome.provider_response, redactionTokens),
            log_summary: redactText(agyOutcome.log_summary, redactionTokens),
            ...(agyOutcome.error_summary
              ? { error_summary: redactText(agyOutcome.error_summary, redactionTokens) }
              : {}),
          }
        : rawResult;
      resolve({
        ...result,
        provider,
        command_label: commandLabel,
        host_dispatch_path: `schedulerDirectProviderRunner.${commandLabel}`,
        message_id: normalizeString(messageId) || null,
        started_at: startedAt,
        completed_at: new Date().toISOString(),
        stdout: safeStdout,
        stderr: safeStderr,
        stdout_truncated: stdoutTruncated,
        stderr_truncated: stderrTruncated,
        redacted_sensitive_env: redactionTokens.length > 0,
        lifecycle_state: result.ok
          ? "succeeded"
          : result.error_summary || result.signal || "failed",
        provider_process_exited:
          typeof result.provider_process_exited === "boolean"
            ? result.provider_process_exited
            : childExited,
        provider_force_killed: result.provider_force_killed === true,
        ...(Array.isArray(result.remaining_owned_pids) && result.remaining_owned_pids.length > 0
          ? { remaining_owned_pids: result.remaining_owned_pids }
          : {}),
        ...(Array.isArray(result.unverified_owned_pids) && result.unverified_owned_pids.length > 0
          ? { unverified_owned_pids: result.unverified_owned_pids }
          : {}),
        ...(result.cleanup_verification_error
          ? { cleanup_verification_error: result.cleanup_verification_error }
          : {}),
        log_summary: result.log_summary || buildSummary({
          commandLabel,
          exitCode: result.exit_code,
          signal: result.signal,
          ...(provider === "codex"
            ? {
                stdout: redactText(codexReply || codexError, redactionTokens),
                stderr: nonJsonLines(safeStderr),
              }
            : { stdout: safeStdout, stderr: safeStderr }),
        }),
      });
    };
    const waitForExit = (waitMs) => {
      if (childExited) return Promise.resolve(true);
      return new Promise((resolve) => {
        let done = false;
        const complete = (value) => {
          if (done) return;
          done = true;
          clearTimeout(waitTimer);
          child?.off?.("close", onExit);
          child?.off?.("exit", onExit);
          resolve(value);
        };
        const onExit = () => complete(true);
        const waitTimer = setTimeout(() => complete(childExited), waitMs);
        child?.on?.("close", onExit);
        child?.on?.("exit", onExit);
      });
    };
    const spawnOptions = {
      cwd: resolvedCwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
      ...(process.platform !== "win32" ? { detached: true } : {}),
    };
    const terminate = async (reason) => {
      if (settled || terminalReason) return;
      terminalReason = reason;
      if (timeout) clearTimeout(timeout);
      const isRealChild = isRealOsChild();
      const {
        exited,
        forceKilled,
        remainingPids,
        unverifiedPids = [],
        verificationError = null,
      } = await terminateOwnedProcessTree({
        rootPid: child?.pid ?? null,
        processGroupId: isRealChild && spawnOptions.detached ? child.pid : null,
        initialRootStart: spawnedRootStart,
        child,
        isChildExited: isDirectChildExited,
        waitForChildExit: waitForExit,
        useOsProcessTree: isRealChild,
        gracefulMs: gracefulExitMs,
        forcedMs: forcedExitMs,
        ...(typeof processTableWithIdentityFn === "function"
          ? { processTableWithIdentityFn }
          : {}),
        ...(typeof killFn === "function" ? { killFn } : {}),
      });
      if (!exited) {
        console.warn(
          `[scheduler-direct] owned process tree cleanup failed for ${provider} (${reason}): child_exited=${childExited} remaining_pids=${JSON.stringify(remainingPids)}${unverifiedPids.length > 0 ? ` unverified_pids=${JSON.stringify(unverifiedPids)}` : ""}${verificationError ? ` verification_error=${verificationError}` : ""}`
        );
      }
      finish({
        ok: false,
        exit_code: null,
        signal: reason === "timeout" ? "timeout" : "cancelled",
        error_summary: exited
          ? reason === "timeout"
            ? "scheduler_provider_run_timed_out"
            : "scheduler_provider_run_cancelled"
          : "scheduler_provider_cleanup_failed",
        provider_process_exited: exited,
        provider_force_killed: forceKilled,
        ...(remainingPids.length > 0 ? { remaining_owned_pids: remainingPids } : {}),
        ...(unverifiedPids.length > 0 ? { unverified_owned_pids: unverifiedPids } : {}),
        ...(verificationError ? { cleanup_verification_error: verificationError } : {}),
      });
    };
    const onAbort = () => {
      void terminate("cancelled");
    };
    try {
      child = spawnFn(command, args, spawnOptions);
    } catch (err) {
      reject(err);
      return;
    }
    if (!child || typeof child.on !== "function") {
      reject(
        new Error("Scheduler direct provider spawn did not return a process")
      );
      return;
    }
    if (
      spawnedRootStart === null &&
      isRealOsChild() &&
      typeof processTableWithIdentityFn !== "function" &&
      !isDirectChildExited()
    ) {
      spawnedRootStart = captureProcessStartIdentity(child.pid);
    }
    child.stdout?.on?.("data", (chunk) => {
      usageLine += chunk.toString();
      let newline;
      while ((newline = usageLine.indexOf('\n')) >= 0) {
        readUsageLine(usageLine.slice(0, newline));
        usageLine = usageLine.slice(newline + 1);
      }
      // Provider content can be arbitrarily large; only usage JSON needs this buffer.
      if (usageLine.length > 1024 * 1024) usageLine = '';
      const result = appendLimited(stdout, chunk.toString());
      stdout = result.value;
      stdoutTruncated = stdoutTruncated || result.truncated;
    });
    child.stderr?.on?.("data", (chunk) => {
      const result = appendLimited(stderr, chunk.toString());
      stderr = result.value;
      stderrTruncated = stderrTruncated || result.truncated;
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      reject(err);
    });
    child.on("close", (code, signal) => {
      if (usageLine) readUsageLine(usageLine);
      if (provider === "agy" && agyResult && !usageReported) {
        usageReported = true;
        onUsage({ type: 'usage.record', provider, key: `scheduler:${messageId}`,
          usage: agyPrintUsage(agyResult.usage), model: runtime.model ?? null,
          model_is_real: Boolean(runtime.model), finalized: true });
      }
      if (!usageReported) onUsage({ type: 'usage.record', provider,
        key: `scheduler:${messageId}`, usage: null, model: runtime.model ?? null,
        model_is_real: Boolean(runtime.model), finalized: true });
      childExited = true;
      if (terminalReason) return;
      finish({
        ok: code === 0,
        exit_code: typeof code === "number" ? code : null,
        signal: signal || null,
      });
    });
    child.on("exit", (code, signal) => {
      childExited = true;
      // agy's outcome is its last stdout line, so it finishes on "close".
      if (terminalReason || provider === "agy") return;
      finish({
        ok: code === 0,
        exit_code: typeof code === "number" ? code : null,
        signal: signal || null,
      });
    });
    if (abortSignal?.aborted) {
      onAbort();
    } else {
      abortSignal?.addEventListener?.("abort", onAbort, { once: true });
    }
    if (!terminalReason && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeout = setTimeout(() => {
        void terminate("timeout");
      }, timeoutMs);
      timeout.unref?.();
    }
  });
}

export class SchedulerDirectProviderRunner {
  constructor({ runCommand = runSchedulerDirectProviderCommand } = {}) {
    this.runCommand = runCommand;
    this.activeRuns = new Set();
    this.stopping = false;
  }

  async run(options = {}) {
    const controller = new AbortController();
    const externalSignal = options.signal;
    const abortFromExternal = () => controller.abort();
    if (this.stopping || externalSignal?.aborted) controller.abort();
    externalSignal?.addEventListener?.("abort", abortFromExternal, {
      once: true,
    });
    const entry = { controller, promise: null };
    this.activeRuns.add(entry);
    const promise = Promise.resolve().then(() =>
      this.runCommand({ ...options, signal: controller.signal })
    );
    entry.promise = promise;
    try {
      return await promise;
    } finally {
      externalSignal?.removeEventListener?.("abort", abortFromExternal);
      this.activeRuns.delete(entry);
    }
  }

  async stopAll({ timeoutMs = null } = {}) {
    this.stopping = true;
    const drain = async () => {
      while (this.activeRuns.size > 0) {
        const active = [...this.activeRuns];
        for (const entry of active) entry.controller.abort();
        await Promise.allSettled(active.map((entry) => entry.promise));
      }
    };
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      await drain();
      return { settled: true, timed_out: false };
    }
    let timer = null;
    const timedOut = await Promise.race([
      drain().then(() => false),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    return { settled: !timedOut, timed_out: timedOut };
  }

  getActiveRunCount() {
    return this.activeRuns.size;
  }
}
