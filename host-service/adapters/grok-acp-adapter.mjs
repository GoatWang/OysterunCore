import { guardProviderChildStdin } from "../provider-child-stdin.mjs";
import { GrokCallbackReplay } from "../callback-provider-replay.mjs";
import { providerRetrySignal } from '../provider-retry-state.mjs';
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { lstatSync, mkdirSync, realpathSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ProviderStdoutLines } from "./provider-stdout-lines.mjs";

// ACP SDK 0.27+ exports no zod schema entry point, but its own connection
// validates with dist/schema/zod.gen.js. Load that file from the single SDK
// copy the Host pins (shared with the Claude bridge) so Grok keeps the SDK's
// exact validation.
export const ACP_SDK_ZOD_SCHEMA_PATH = join(
  dirname(createRequire(import.meta.url).resolve("@agentclientprotocol/sdk")),
  "schema",
  "zod.gen.js"
);
const {
  zAuthenticateResponse,
  zInitializeResponse,
  zLoadSessionResponse,
  zNewSessionResponse,
  zPromptResponse,
  zRequestPermissionRequest,
  zSetSessionConfigOptionResponse,
  zSessionNotification,
} = await import(pathToFileURL(ACP_SDK_ZOD_SCHEMA_PATH).href);

import { getConfigDir } from "../config.mjs";
import {
  createUnsupportedGrokVersionError,
  inspectGrokCommandVersion,
} from "../grok-version.mjs";
import {
  PROVIDER_METADATA_RESUME_IDENTITY_KIND,
  normalizeResumeIdentity,
} from "../provider-resume-contract.mjs";

const JSONRPC_VERSION = "2.0";
const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_READINESS_TIMEOUT_MS = 60_000;
const DEFAULT_PROMPT_TIMEOUT_MS = 0;
const TOOL_STATUSES = new Set(["pending", "in_progress", "completed", "failed"]);
const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed"]);
const ERROR_TOOL_STATUSES = new Set(["failed"]);
const AUTH_FAILURE_PATTERN =
  /\b(auth|authentication|credential|login|logged\s*out|unauthorized|forbidden|401|403)\b/i;

function stableJson(value) {
  return JSON.stringify(value);
}

function compactObject(value) {
  return Object.fromEntries(
    Object.entries(value || {}).filter(
      ([, entry]) => entry !== undefined && entry !== null && entry !== ""
    )
  );
}

export function grokModelUsages(usage) {
  if (!usage?.modelUsage || typeof usage.modelUsage !== 'object') return [];
  return Object.entries(usage.modelUsage).map(([model, modelUsage]) => ({
    model,
    usage: modelUsage,
    model_is_real: true,
  }));
}

function textFromContent(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textFromContent).join("");
  if (!value || typeof value !== "object") return "";
  if (value.type === "text" && typeof value.text === "string") {
    return value.text;
  }
  if (value.content !== undefined) return textFromContent(value.content);
  return typeof value.text === "string" ? value.text : "";
}

function withTimeout(promise, timeoutMs, label, code) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`${label} timed out after ${timeoutMs}ms`);
        error.code = code;
        reject(error);
      }, timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

function schemaValue(schema, value, label) {
  const parsed = schema.safeParse(value);
  if (parsed.success) return value;
  const error = new Error(`Grok ACP ${label} failed ACP SDK schema validation`);
  error.code = "grok_acp_schema_invalid";
  error.data = {
    schema: label,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      code: issue.code,
    })),
  };
  throw error;
}

function classifyProviderError(error) {
  const message = String(error?.message || error || "Grok ACP request failed");
  const status = Number(
    error?.data?.status ??
      error?.data?.statusCode ??
      error?.data?.status_code ??
      error?.statusCode
  );
  const code = error?.code;
  if (status === 429 || code === 429 || code === -32003 || code === "rate_limit_exceeded") {
    return { error_scope: "provider_rate_limit", rate_limited: true };
  }
  if (AUTH_FAILURE_PATTERN.test(message) || status === 401 || status === 403) {
    return {
      error_scope: "provider_authentication",
      authentication_failed: true,
    };
  }
  return { error_scope: "provider_runtime" };
}

function safeProviderErrorData(error) {
  const source = error?.data;
  if (!source || typeof source !== "object" || Array.isArray(source))
    return null;
  return compactObject({
    status: source.status ?? source.statusCode ?? source.status_code,
    code: source.code,
    type: source.type,
    retry_after_ms:
      source.retry_after_ms ?? source.retryAfterMs ?? source.retry_after,
  });
}

function describeError(error) {
  return compactObject({
    code: error?.code,
    message: error?.message || String(error || "unknown error"),
    rpc_method: error?.rpc_method,
    data: safeProviderErrorData(error),
    ...classifyProviderError(error),
  });
}

function buildCommandArgs(options) {
  const args = ["--no-auto-update"];
  if (options.approvalPolicy === "default") {
    args.push("--permission-mode", "default");
  }
  args.push("agent");
  if (options.model) args.push("--model", options.model);
  if (options.reasoningEffort && options.reasoningEffort !== "auto") {
    args.push("--reasoning-effort", options.reasoningEffort);
  }
  if (options.approvalPolicy !== "default") args.push("--always-approve");
  args.push("--leader-socket", options.leaderSocket, "stdio");
  return args;
}

function assertCustomLeaderSocket(socketPath) {
  const parent = dirname(socketPath);
  mkdirSync(parent, { recursive: true });
  const effectiveSocket = resolve(realpathSync(parent), basename(socketPath));
  const defaultSocket = resolve(homedir(), ".grok", "leader.sock");
  if (effectiveSocket === defaultSocket) {
    const error = new Error(
      "Oysterun refuses to use the user's default Grok leader socket"
    );
    error.code = "grok_default_leader_socket_forbidden";
    throw error;
  }
  return effectiveSocket;
}

export function normalizeGrokSessionUpdate(params, state = {}) {
  schemaValue(zSessionNotification, params, "SessionNotification");
  const update = params.update;
  const type = update.sessionUpdate;
  // ACP SDK 1.x replaces an unknown tool status with undefined instead of
  // rejecting it; the raw value is used below, so keep rejecting it here.
  if (
    (type === "tool_call" || type === "tool_call_update") &&
    update.status != null &&
    !TOOL_STATUSES.has(update.status)
  ) {
    const error = new Error(
      "Grok ACP SessionNotification failed ACP SDK schema validation"
    );
    error.code = "grok_acp_schema_invalid";
    error.data = {
      schema: "SessionNotification",
      issues: [{ path: "update.status", code: "invalid_union" }],
    };
    throw error;
  }
  if (type === "agent_thought_chunk") return [];
  if (type === "agent_message_chunk") {
    const text = textFromContent(update.content);
    return text ? [{ type: "message.assistant", text, delta: true }] : [];
  }
  if (type === "user_message_chunk") {
    const text = textFromContent(update.content);
    return text ? [{ type: "message.user.echo", text, delta: true }] : [];
  }
  if (type === "tool_call") {
    if (!update.toolCallId) {
      const error = new Error("Grok ACP tool_call is missing toolCallId");
      error.code = "grok_acp_tool_call_id_missing";
      throw error;
    }
    state.toolCallIds?.add(update.toolCallId);
    return [
      {
        type: "tool.call",
        call_id: update.toolCallId,
        tool_call_id: update.toolCallId,
        name: update.title,
        tool_name: update.title,
        input: update.rawInput ?? null,
        tool_input: update.rawInput ?? null,
        status: update.status || "pending",
      },
    ];
  }
  if (type === "tool_call_update") {
    if (!update.toolCallId) {
      const error = new Error(
        "Grok ACP tool_call_update is missing toolCallId"
      );
      error.code = "grok_acp_tool_call_id_missing";
      throw error;
    }
    if (state.toolCallIds && !state.toolCallIds.has(update.toolCallId)) {
      const error = new Error(
        "Grok ACP tool_call_update does not correlate to a known toolCallId"
      );
      error.code = "grok_acp_tool_call_id_unknown";
      throw error;
    }
    const status = update.status || "in_progress";
    if (TERMINAL_TOOL_STATUSES.has(status)) {
      return [
        {
          type: "tool.result",
          call_id: update.toolCallId,
          tool_call_id: update.toolCallId,
          name: update.title || "tool",
          tool_name: update.title || "tool",
          output: textFromContent(update.content) || update.rawOutput || "",
          content: update.content ?? update.rawOutput ?? null,
          status,
          is_error: ERROR_TOOL_STATUSES.has(status),
        },
      ];
    }
    return [
      {
        type: "tool.update",
        call_id: update.toolCallId,
        tool_call_id: update.toolCallId,
        name: update.title || "tool",
        tool_name: update.title || "tool",
        content: update.content ?? null,
        status,
      },
    ];
  }
  return [{ type: "session.notice", subtype: type, data: update }];
}

function isGrokAssistantSegmentBoundary(event) {
  if (!event || typeof event !== "object") return false;
  const eventType = typeof event.type === "string" ? event.type.trim() : "";
  return (
    eventType.startsWith("tool.") ||
    eventType === "control.request" ||
    eventType === "control.outcome" ||
    eventType === "runtime.error" ||
    eventType === "session.exit"
  );
}

export class GrokAssistantAssembler {
  constructor() {
    this.buffer = "";
  }

  consume(event) {
    if (!event || typeof event !== "object") return [];
    if (event.type === "message.assistant" && event.delta === true) {
      this.buffer += event.text || "";
      return [event];
    }
    if (isGrokAssistantSegmentBoundary(event)) {
      const flushed = this.flush();
      return flushed ? [flushed, event] : [event];
    }
    return [event];
  }

  flush() {
    const text = this.buffer;
    this.buffer = "";
    if (!text.trim()) return null;
    return { type: "message.assistant", text };
  }
}

class JsonRpcLineClient {
  constructor(session, proc) {
    this.session = session;
    this.proc = proc;
    guardProviderChildStdin(proc, "xai");
    this.nextId = 1;
    this.pending = new Map();
    this.lines = new ProviderStdoutLines((line) => this.handleLine(line));
    this.expectedClose = false;
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => this.consume(chunk));
  }

  consume(chunk) {
    this.lines.push(String(chunk));
  }

  handleLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      const error = new Error("Invalid Grok ACP JSON-RPC line");
      error.code = "grok_acp_json_invalid";
      this.session.emitRuntimeError(error, { phase: "jsonrpc_parse" });
      return;
    }
    if (
      Object.prototype.hasOwnProperty.call(message, "id") &&
      !message.method
    ) {
      const pending = this.pending.get(String(message.id));
      // P647 item 4: Grok also answers its own internal requests on this stream (a "skills-reload" response during
      // /review). Oysterun's request ids are numeric; a non-numeric id Oysterun never sent is not an error.
      if (!pending && typeof message.id === "string" && !/^\d+$/.test(message.id)) return;
      if (!pending) {
        const error = new Error("Unexpected Grok ACP response id");
        error.code = "grok_acp_response_id_unknown";
        this.session.emitRuntimeError(error, { phase: "jsonrpc_response" });
        return;
      }
      this.pending.delete(String(message.id));
      if (message.error) {
        const error = new Error(
          message.error.message || "Grok ACP request failed"
        );
        error.code = message.error.code;
        error.data = message.error.data;
        error.rpc_method = pending.method;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (
      message.method &&
      Object.prototype.hasOwnProperty.call(message, "id")
    ) {
      this.session.handleAgentRequest(message);
    } else if (message.method) {
      this.session.handleNotification(message);
    }
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(String(id), {
        method,
        resolve: resolvePromise,
        reject: rejectPromise,
      });
    });
    promise.requestId = id;
    this.write({ jsonrpc: JSONRPC_VERSION, id, method, params });
    return promise;
  }

  notify(method, params = {}) {
    this.write({ jsonrpc: JSONRPC_VERSION, method, params });
  }

  respond(id, result) {
    this.write({ jsonrpc: JSONRPC_VERSION, id, result });
  }

  reject(id, message) {
    this.write({
      jsonrpc: JSONRPC_VERSION,
      id,
      error: { code: -32601, message },
    });
  }

  write(message) {
    if (!this.expectedClose)
      this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  close() {
    for (const pending of this.pending.values()) {
      pending.reject(new Error("Grok ACP process closed"));
    }
    this.pending.clear();
  }
}

function roundedDurationMs(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function grokModelUnavailableError(model) {
  const error = new Error(`Grok does not currently provide model ${model}`);
  error.code = "grok_model_unavailable";
  error.provider = "xai";
  error.model = model;
  error.rpc_method = "session/set_config_option";
  return error;
}

export class GrokAcpSession extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.id = options.sessionId || "";
    this.agentId = options.agentId || "";
    this.cwd = options.cwd || process.cwd();
    this.provider = "xai";
    this.transport = "acp";
    this.model = options.model || "";
    this.reasoningEffort = options.reasoningEffort || null;
    this.reasoningEffortSource = options.reasoningEffortSource || null;
    this.approvalPolicy = options.approvalPolicy || "always-approve";
    this.permissionMode = this.approvalPolicy;
    this.resumeSessionId = options.resumeSessionId || "";
    this.callbackReplay = this.resumeSessionId ? new GrokCallbackReplay(this.resumeSessionId) : null;
    this.providerSessionId = "";
    this.providerResumeId = "";
    this.capabilities = { interactiveSession: true, resume: true };
    this.queue = [];
    this.pendingControls = new Map();
    this.seenUpdates = new Set();
    this.preReadyNotifications = [];
    this.toolCallIds = new Set();
    this.activePromptState = null;
    this.activePromptCount = 0;
    this.stderrBytes = 0;
    this.alive = false;
    this.ready = false;
    this.stopping = false;
    this.readinessSettled = false;
    this.readinessPromise = new Promise((resolvePromise, rejectPromise) => {
      this.resolveReadinessPromise = resolvePromise;
      this.rejectReadinessPromise = rejectPromise;
    });
    this.readinessPromise.catch(() => {});
    this.start();
  }

  start() {
    mkdirSync(dirname(this.options.leaderSocket), { recursive: true });
    let proc;
    try {
      proc = (this.options.spawnFn || spawn)(
        this.options.command,
        buildCommandArgs(this.options),
        {
          cwd: this.cwd,
          env: { ...process.env, ...(this.options.runtimeEnv || {}) },
          stdio: ["pipe", "pipe", "pipe"],
        }
      );
    } catch (error) {
      this.rejectReadiness(error);
      return;
    }
    this.proc = proc;
    guardProviderChildStdin(proc, "xai");
    this.commandArgs = buildCommandArgs(this.options);
    this.alive = true;
    this.rpc = new JsonRpcLineClient(this, proc);
    proc.stderr?.setEncoding?.("utf8");
    proc.stderr?.on("data", (chunk) => {
      this.stderrBytes += Buffer.byteLength(String(chunk));
    });
    proc.on("error", (error) => {
      this.emitRuntimeError(error, { phase: "process" });
      this.rejectReadiness(error);
    });
    proc.on("exit", (code, signal) => this.handleProcessExit(code, signal));
    // P365: startup stage timings in the shape the Claude adapter reports.
    this.readinessStageTimings = {};
    this.readinessStartedAt = performance.now();
    withTimeout(
      this.bootstrap(),
      this.options.readinessTimeoutMs || DEFAULT_READINESS_TIMEOUT_MS,
      "Grok ACP readiness",
      "grok_acp_readiness_timeout"
    ).then(
      (event) => this.resolveReadiness(event),
      (error) => {
        this.emitRuntimeError(error, {
          phase: error?.readiness_stage || "readiness",
          readiness_stage_timings: { ...this.readinessStageTimings },
          readiness_total_ms: roundedDurationMs(this.readinessStartedAt),
        });
        this.rejectReadiness(error);
        this.stop();
      }
    );
  }

  async runReadinessStage(stage, action) {
    const startedAt = performance.now();
    try {
      const result = await action();
      this.readinessStageTimings[stage] = {
        success: true,
        duration_ms: roundedDurationMs(startedAt),
      };
      return result;
    } catch (error) {
      if (error && typeof error === "object") error.readiness_stage ||= stage;
      this.readinessStageTimings[stage] = {
        success: false,
        duration_ms: roundedDurationMs(startedAt),
        error_code: error?.code || `grok_acp_${stage.replaceAll("/", "_")}_failed`,
      };
      throw error;
    }
  }

  // P516: Grok switches its model on the same ACP session and reads it back.
  // Its reasoning effort is a launch argument, so it is not switched live.
  get liveReasoningEffortSwitchSupported() {
    return false;
  }

  async applyLiveModelSwitch({ model }) {
    const previous = this.model;
    this.model = model;
    try {
      await this.applyConfiguredModel();
    } catch (error) {
      this.model = previous;
      throw error;
    }
    return { model: this.model, reasoningEffort: this.reasoningEffort };
  }

  async applyConfiguredModel() {
    if (!this.model) return null;
    let result;
    try {
      result = schemaValue(
        zSetSessionConfigOptionResponse,
        await this.rpc.request("session/set_config_option", {
          sessionId: this.providerSessionId,
          configId: "model",
          value: this.model,
        }),
        "SetSessionConfigOptionResponse"
      );
    } catch (error) {
      if (Number(error?.code) !== -32602) throw error;
      throw grokModelUnavailableError(this.model);
    }
    const modelOption = (Array.isArray(result?.configOptions)
      ? result.configOptions
      : []
    ).find(
      (option) => String(option?.id || "").trim().toLowerCase() === "model"
    );
    const currentValue =
      typeof modelOption?.currentValue === "string"
        ? modelOption.currentValue.trim()
        : "";
    if (currentValue !== this.model) {
      throw grokModelUnavailableError(this.model);
    }
    return currentValue;
  }

  async bootstrap() {
    const initialize = schemaValue(
      zInitializeResponse,
      await this.runReadinessStage("initialize", () =>
        this.rpc.request("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientInfo: { name: "Oysterun Host", version: "p204" },
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
        })
      ),
      "InitializeResponse"
    );
    const authMethods = Array.isArray(initialize.authMethods)
      ? initialize.authMethods
      : [];
    const cachedAuth = authMethods.find(
      (method) => method.id === "cached_token"
    );
    if (!cachedAuth) {
      const error = new Error(
        "Grok authentication is required. Run grok login in Host Terminal, then restart this Session."
      );
      error.code = "grok_authentication_required";
      error.error_scope = "provider_authentication";
      throw error;
    }
    try {
      schemaValue(
        zAuthenticateResponse,
        await this.runReadinessStage("authenticate", () =>
          this.rpc.request("authenticate", {
            methodId: "cached_token",
            _meta: { headless: true },
          })
        ),
        "AuthenticateResponse"
      );
    } catch (error) {
      error.code ||= "grok_authentication_failed";
      error.error_scope = "provider_authentication";
      throw error;
    }
    // Grok 1.0.70 rejects additionalDirectories unconditionally. It is not a
    // Grok permission boundary; omitting it preserves the provider's existing
    // always-approve file and shell behavior outside cwd.
    const sessionParams = compactObject({
      cwd: this.cwd,
      mcpServers: [],
    });
    const method = this.resumeSessionId ? "session/load" : "session/new";
    // Only session/load replays history; session/new may emit live activity.
    this.historyReplayActive = method === "session/load";
    let rawSession;
    try {
      rawSession = await this.runReadinessStage(method, () =>
        this.rpc.request(
          method,
          this.resumeSessionId
            ? { ...sessionParams, sessionId: this.resumeSessionId }
            : sessionParams
        )
      );
    } finally {
      this.historyReplayActive = false;
    }
    const sessionResult = schemaValue(
      this.resumeSessionId ? zLoadSessionResponse : zNewSessionResponse,
      rawSession,
      this.resumeSessionId ? "LoadSessionResponse" : "NewSessionResponse"
    );
    this.providerSessionId = sessionResult.sessionId || this.resumeSessionId;
    if (!this.providerSessionId) {
      const error = new Error("Grok ACP session did not return a sessionId");
      error.code = "grok_acp_session_id_missing";
      error.readiness_stage = method;
      throw error;
    }
    this.providerResumeId = this.providerSessionId;
    await this.runReadinessStage("session/set_config_option", () =>
      this.applyConfiguredModel()
    );
    this.callbackReplay?.finish();
    this.ready = true;
    const event = {
      type: "session.ready",
      provider: "xai",
      provider_session_id: this.providerSessionId,
      provider_resume_id: this.providerResumeId,
      model: this.model || null,
      reasoning_effort: this.reasoningEffort,
      cwd: this.cwd,
      permissionMode: this.approvalPolicy,
      runtime: {
        protocol: "acp",
        command: this.options.command,
        command_args: [...this.commandArgs],
        grok_version: this.options.versionStatus.version,
        leader_socket_scope: "host_config_runtime",
        retained_process: true,
        readiness_stage_timings: { ...this.readinessStageTimings },
        readiness_total_ms: roundedDurationMs(this.readinessStartedAt),
      },
    };
    this.emit("event", event);
    for (const { message, historyReplay } of this.preReadyNotifications.splice(0)) {
      this.handleNotification(message, historyReplay);
    }
    this.drainPromptQueue();
    return event;
  }

  resolveReadiness(value) {
    if (this.readinessSettled) return;
    this.readinessSettled = true;
    this.resolveReadinessPromise(value);
  }

  rejectReadiness(error) {
    if (this.readinessSettled) return;
    this.readinessSettled = true;
    this.rejectReadinessPromise(error);
  }

  waitUntilReady() {
    return this.readinessPromise;
  }

  getReadinessDiagnostic() {
    return {
      provider: "xai",
      protocol: "acp",
      ready: this.ready === true,
      alive: this.alive === true,
      grok_version: this.options.versionStatus?.version || null,
      retained_process: true,
      stderr_bytes: this.stderrBytes,
      raw_stderr_exposed: false,
    };
  }

  send(text) {
    this.queue.push(typeof text === "object" ? text : { text: String(text || ""), messageId: randomUUID() });
    this.drainPromptQueue();
  }

  drainPromptQueue() {
    if (!this.ready || this.activePromptState || !this.queue.length) return;
    const prompt = this.queue.shift();
    const state = {
      assembler: new GrokAssistantAssembler(),
      cancelRequested: false,
      completed: false,
    };
    this.activePromptState = state;
    this.activePromptCount += 1;
    this.seenUpdates.clear();
    this.toolCallIds.clear();
    this.emit("event", {
      type: "session.notice",
      provider: "xai",
      subtype: "turn.started",
      payload: {
        source: "acp_session_prompt",
      },
    });
    this.emit("event", { type: "usage.record", provider: "xai",
      key: `${this.providerSessionId}:${prompt.messageId}`, message_id: prompt.messageId,
      usage: null, finalized: false });
    withTimeout(
      this.rpc.request("session/prompt", {
        sessionId: this.providerSessionId,
        prompt: [{ type: "text", text: prompt.text }],
      }),
      this.options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
      "Grok ACP prompt",
      "grok_acp_prompt_timeout"
    )
      .then((rawResult) => {
        const usage = rawResult?._meta?.usage ?? rawResult?.usage ?? null;
        const modelUsages = grokModelUsages(usage);
        this.emit("event", { type: "usage.record", provider: "xai",
          key: `${this.providerSessionId}:${prompt.messageId}`, message_id: prompt.messageId,
          usage, ...(modelUsages.length ? { model_usages: modelUsages } : {}),
          finalized: true });
        if (state.completed) return;
        const result = schemaValue(
          zPromptResponse,
          rawResult,
          "PromptResponse"
        );
        const finalMessage = state.assembler.flush();
        if (finalMessage) this.emit("event", finalMessage);
        state.completed = true;
        const event = {
          type: "turn.completed",
          status:
            state.cancelRequested || result.stopReason === "cancelled"
              ? "interrupted"
              : result.stopReason === "end_turn"
              ? "completed"
              : result.stopReason,
          stop_reason: result.stopReason,
        };
        if (result.usage !== undefined && result.usage !== null) {
          event.usage = result.usage;
        }
        this.emit("event", event);
      })
      .catch((error) => {
        this.emit("event", { type: "usage.record", provider: "xai",
          key: `${this.providerSessionId}:${prompt.messageId}`, message_id: prompt.messageId,
          usage: null, finalized: true });
        if (state.completed) return;
        this.emitRuntimeError(error, { phase: "prompt" });
        state.completed = true;
        this.emit("event", {
          type: "turn.completed",
          status: "error",
          error: describeError(error),
        });
      })
      .finally(() => {
        this.activePromptState = null;
        this.activePromptCount = Math.max(0, this.activePromptCount - 1);
        this.drainPromptQueue();
      });
  }

  reconcileCallbackAcceptance(text) {
    return this.callbackReplay?.classify(text) || { status: "unknown", reason: "grok_restored_history_unavailable" };
  }

  // P647 item 4 (task Host trace of /review): the main session calls spawn_subagent, Grok then announces the child
  // session with an _x.ai/ notification (queue/changed first) and only after that streams the child's session/update.
  // A session announced that way during a prompt that started a subagent is this session's child.
  noteGrokSubagentSession(message) {
    const params = message?.params;
    const prompt = this.activePromptState;
    if (!params?.sessionId || !this.providerSessionId || !prompt || prompt.completed) return;
    if (params.sessionId === this.providerSessionId) {
      if (message.method === "session/update" && params.update?.sessionUpdate === "tool_call" &&
          params.update?.title === "spawn_subagent") {
        prompt.grokSubagentSpawnSeen = true;
      }
      return;
    }
    if (prompt.grokSubagentSpawnSeen === true && typeof message.method === "string" && message.method.startsWith("_x.ai/")) {
      (this.grokSubagentSessionIds ||= new Set()).add(params.sessionId);
    }
  }

  handleNotification(message, historyReplay = this.historyReplayActive === true) {
    this.callbackReplay?.consume(message);
    this.noteGrokSubagentSession(message);
    if (message.method === '_x.ai/session_notification') {
      const update = message.params?.update;
      if (message.params?.sessionId !== this.providerSessionId && this.activePromptState && !this.activePromptState.completed &&
          update?.sessionUpdate === 'turn_completed' && update?.usage) {
        const modelUsages = grokModelUsages(update.usage);
        this.emit('event', { type: 'usage.record', provider: 'xai', source: 'background',
          key: `subagent:${message.params.sessionId}:${update.prompt_id || message._meta?.eventId || 'turn'}`,
          usage: update.usage, ...(modelUsages.length ? { model_usages: modelUsages } : {}),
          turn_count: 0, finalized: true });
        return;
      }
      if (message.params?.sessionId !== this.providerSessionId || !this.activePromptState || this.activePromptState.completed) return;
      const retry = providerRetrySignal('xai', message.params?.update);
      if (retry) this.emit('event', { type: 'provider.retry', provider: this.provider, retry });
      return;
    }
    if (message.method !== "session/update") return;
    if (!this.providerSessionId) {
      this.preReadyNotifications.push({ message, historyReplay });
      return;
    }
    const dedupeKey = stableJson(message.params);
    if (this.seenUpdates.has(dedupeKey)) return;
    this.seenUpdates.add(dedupeKey);
    try {
      if (message.params?.sessionId !== this.providerSessionId) {
        // P647 item 4: a subagent this session started (noteGrokSubagentSession) streams its own session's updates
        // through this process. Like Claude's subagents (P348) they are not shown in the main Chat; its result
        // reaches the main session as the spawn_subagent tool result. Any other session is still an identity error.
        if (this.grokSubagentSessionIds?.has(message.params?.sessionId)) return;
        const error = new Error(
          "Grok ACP session/update does not belong to this provider Session"
        );
        error.code = "grok_acp_session_identity_mismatch";
        throw error;
      }
      const events = normalizeGrokSessionUpdate(message.params, {
        toolCallIds: this.toolCallIds,
      });
      for (const event of events.flatMap((entry) =>
        this.activePromptState?.assembler
          ? this.activePromptState.assembler.consume(entry)
          : [entry]
      )) {
        if (historyReplay) event.history_replay = true;
        this.emit("event", event);
      }
    } catch (error) {
      this.emitRuntimeError(error, { phase: "session_update" });
    }
  }

  handleAgentRequest(message) {
    if (message.method !== "session/request_permission") {
      this.rpc.reject(
        message.id,
        `Unsupported Grok ACP request method ${message.method}`
      );
      return;
    }
    try {
      schemaValue(
        zRequestPermissionRequest,
        message.params,
        "RequestPermissionRequest"
      );
      if (message.params.sessionId !== this.providerSessionId) {
        const error = new Error(
          "Grok ACP permission request does not belong to this provider Session"
        );
        error.code = "grok_acp_session_identity_mismatch";
        throw error;
      }
      const toolCallId = message.params.toolCall.toolCallId;
      if (!toolCallId || !this.toolCallIds.has(toolCallId)) {
        const error = new Error(
          "Grok ACP permission request does not correlate to a known toolCallId"
        );
        error.code = "grok_acp_permission_tool_call_unknown";
        throw error;
      }
      const optionIds = message.params.options.map((option) => option.optionId);
      for (const required of ["allow-edits-session", "reject-once"]) {
        if (!optionIds.includes(required)) {
          const error = new Error(
            `Grok ACP permission request is missing required option ${required}`
          );
          error.code = "grok_acp_permission_option_missing";
          throw error;
        }
      }
      const requestId = String(message.id);
      if (this.approvalPolicy === "always-approve") {
        this.rpc.respond(message.id, {
          outcome: { outcome: "selected", optionId: "allow-edits-session" },
        });
        this.emit("event", {
          type: "control.auto_response",
          request_id: requestId,
          behavior: "allow",
          option_id: "allow-edits-session",
          reason: "always-approve",
        });
        return;
      }
      const event = {
        type: "control.request",
        request_id: requestId,
        subtype: "can_use_tool",
        tool_name: message.params.toolCall.title || "tool",
        payload: {
          subtype: "can_use_tool",
          request_id: requestId,
          tool_call_id: toolCallId,
          options: message.params.options.map((option) => ({
            id: option.optionId,
            label: option.name,
            kind: option.kind,
          })),
        },
      };
      this.pendingControls.set(requestId, {
        rpcId: message.id,
        options: optionIds,
        event,
      });
      // P824: flush any buffered Grok assistant explanation before the permission card.
      const flushed = this.activePromptState?.assembler?.flush();
      if (flushed) this.emit("event", flushed);
      this.emit("event", event);
    } catch (error) {
      this.rpc.reject(message.id, error.message);
      this.emitRuntimeError(error, { phase: "permission_request" });
    }
  }

  respondToControl(payload = {}) {
    const requestId = String(
      payload.request_id ?? payload.requestId ?? payload.id ?? ""
    );
    const pending = this.pendingControls.get(requestId);
    if (!pending) return false;
    const response = payload.response || payload;
    const allow = response.allow !== false && response.behavior !== "deny";
    const optionId =
      response.optionId ||
      response.option_id ||
      (allow ? "allow-edits-session" : "reject-once");
    if (!pending.options.includes(optionId)) {
      const error = new Error(`Unknown Grok permission option ${optionId}`);
      error.code = "grok_acp_permission_option_unknown";
      throw error;
    }
    this.rpc.respond(pending.rpcId, {
      outcome: { outcome: "selected", optionId },
    });
    this.pendingControls.delete(requestId);
    return true;
  }

  getPendingControlRequests() {
    return [...this.pendingControls.values()].map((entry) => entry.event);
  }

  interrupt() {
    if (!this.ready || !this.providerSessionId) {
      return {
        status: "not_ready",
        accepted: false,
        idempotent: true,
        provider: "xai",
        provider_interrupt_attempted: false,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: Boolean(this.providerSessionId),
      };
    }
    if (!this.activePromptState || this.activePromptState.completed) {
      return {
        status: "no_active_prompt",
        accepted: false,
        idempotent: true,
        provider: "xai",
        provider_interrupt_attempted: false,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: true,
      };
    }
    if (this.activePromptState.cancelRequested) {
      return {
        status: "already_interrupting",
        accepted: true,
        idempotent: true,
        provider: "xai",
        provider_interrupt_attempted: false,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: true,
      };
    }
    this.activePromptState.cancelRequested = true;
    this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
    return {
      status: "accepted",
      accepted: true,
      idempotent: false,
      provider: "xai",
      provider_interrupt_attempted: true,
      provider_interrupt_method: "session/cancel",
      provider_session_id_present: true,
      raw_provider_response_exposed: false,
    };
  }

  stop() {
    if (!this.proc || !this.alive || this.stopping) return;
    this.stopping = true;
    if (
      this.activePromptState &&
      !this.activePromptState.completed &&
      this.providerSessionId
    ) {
      this.activePromptState.cancelRequested = true;
      this.activePromptState.completed = true;
      this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
      const finalMessage = this.activePromptState.assembler.flush();
      if (finalMessage) this.emit("event", finalMessage);
      this.emit("event", {
        type: "turn.completed",
        status: "interrupted",
        stop_reason: "cancelled",
      });
    }
    this.rpc.expectedClose = true;
    this.proc.stdin.end();
    this.proc.kill("SIGTERM");
  }

  kill() {
    if (!this.proc || !this.alive) return;
    this.stopping = true;
    this.rpc.expectedClose = true;
    this.proc.kill("SIGKILL");
  }

  handleProcessExit(code, signal) {
    const earlyExit = !this.stopping && Boolean(this.providerSessionId);
    this.alive = false;
    this.ready = false;
    this.rpc?.close();
    if (!this.readinessSettled) {
      const error = new Error("Grok ACP provider exited before readiness");
      error.code = "grok_acp_provider_early_exit";
      this.rejectReadiness(error);
    }
    if (earlyExit) {
      const error = new Error(
        "Grok ACP provider exited before Session completion"
      );
      error.code = "grok_acp_provider_early_exit";
      this.emitRuntimeError(error, { phase: "exit", code, signal });
    }
    this.emit("event", {
      type: "session.exit",
      code,
      signal,
      provider_session_id: this.providerSessionId || null,
      provider_resume_id: this.providerResumeId || null,
      early_exit: earlyExit,
    });
    this.emit("exit", code, signal);
  }

  emitRuntimeError(error, context = {}) {
    if (this.stopping) return;
    const normalized = describeError(error);
    if (error?.error_scope) normalized.error_scope = error.error_scope;
    this.emit("event", {
      type: "runtime.error",
      provider: "xai",
      error: normalized,
      error_scope: normalized.error_scope,
      rate_limited: normalized.rate_limited === true,
      authentication_failed: normalized.authentication_failed === true,
      context,
    });
  }
}

export class GrokAcpAdapter {
  constructor(options = {}) {
    this.options = { ...options };
    this.providerId = "xai";
    this.capabilities = { interactiveSession: true, resume: true };
    this.sessions = new Map();
    this.providerOwners = new Map();
    this.ownedLeaderSockets = new Set();
  }

  supportsResume() {
    return true;
  }

  getResumeIdentityKind() {
    return PROVIDER_METADATA_RESUME_IDENTITY_KIND;
  }

  resolveResumeIdentityFromHistory(record) {
    return normalizeResumeIdentity(record?.provider_resume_id);
  }

  getConfiguredCommand() {
    return typeof this.options.getConfiguredCommand === "function"
      ? this.options.getConfiguredCommand()
      : this.options.command || "grok";
  }

  startSession(options = {}) {
    const command = options.command || this.getConfiguredCommand();
    const versionStatus = (
      this.options.versionProbe || inspectGrokCommandVersion
    )(command);
    if (versionStatus?.supported !== true) {
      throw createUnsupportedGrokVersionError(versionStatus);
    }
    const requestedLeaderSocket =
      options.leaderSocket ||
      this.options.leaderSocket ||
      resolve(getConfigDir(), "runtime", "grok-leader.sock");
    const leaderSocket = assertCustomLeaderSocket(requestedLeaderSocket);
    const resumeOwnerId = normalizeResumeIdentity(options.resumeSessionId);
    if (resumeOwnerId && this.providerOwners?.has(resumeOwnerId)) {
      const error = new Error(
        "This Grok conversation already has a live Oysterun Session owner."
      );
      error.code = "grok_resume_owner_conflict";
      throw error;
    }
    const key = options.sessionId || "";
    if (resumeOwnerId) this.providerOwners.set(resumeOwnerId, key);
    const session = new GrokAcpSession({
      ...this.options,
      ...options,
      command,
      leaderSocket,
      versionStatus,
    });
    const sessionKey = options.sessionId || session.id;
    this.sessions.set(sessionKey, session);
    this.ownedLeaderSockets.add(leaderSocket);
    session.on("event", (event) => {
      if (event?.type !== "session.ready" || !event.provider_resume_id) return;
      const currentOwner = this.providerOwners.get(event.provider_resume_id);
      if (currentOwner && currentOwner !== sessionKey) {
        const error = new Error(
          "This Grok conversation already has a live Oysterun Session owner."
        );
        error.code = "grok_resume_owner_conflict";
        session.emitRuntimeError(error, { phase: "resume_owner" });
        session.stop();
        return;
      }
      this.providerOwners.set(event.provider_resume_id, sessionKey);
    });
    session.on("exit", () => {
      this.sessions.delete(sessionKey);
      for (const [providerSessionId, owner] of this.providerOwners.entries()) {
        if (owner === sessionKey) this.providerOwners.delete(providerSessionId);
      }
    });
    return session;
  }

  sendMessage(session, message) {
    session.send(typeof message === "string" ? message : {
      text: message?.text ?? message?.rawText ?? message?.content ?? "",
      messageId: message?.messageId || randomUUID(),
    });
  }

  respondToControl(session, response) {
    return session.respondToControl(response);
  }

  interruptSession(session) {
    return session.interrupt();
  }

  stopSession(session) {
    session.stop();
  }

  killSession(session) {
    session.kill();
  }

  async shutdown() {
    const sessions = [...this.sessions.values()];
    for (const session of sessions) session.stop();
    await Promise.all(
      sessions.map(
        (session) =>
          new Promise((resolvePromise) => {
            if (!session.alive) return resolvePromise();
            const killTimer = setTimeout(() => session.kill(), 5_000);
            const settleTimer = setTimeout(resolvePromise, 7_000);
            killTimer.unref?.();
            settleTimer.unref?.();
            session.once("exit", () => {
              clearTimeout(killTimer);
              clearTimeout(settleTimer);
              resolvePromise();
            });
          })
      )
    );
    if (this.sessions.size > 0) return false;
    for (const socketPath of this.ownedLeaderSockets) {
      let stats;
      try {
        stats = lstatSync(socketPath);
      } catch (error) {
        if (error?.code === "ENOENT") continue;
        throw error;
      }
      if (!stats.isSocket() && !stats.isFile() && !stats.isSymbolicLink()) {
        continue;
      }
      unlinkSync(socketPath);
    }
    this.ownedLeaderSockets.clear();
    return true;
  }
}

export { buildCommandArgs as buildGrokAcpCommandArgs };
