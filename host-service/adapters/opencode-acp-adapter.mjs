import { guardProviderChildStdin } from "../provider-child-stdin.mjs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { pathToFileURL } from "node:url";
import { ProviderStdoutLines } from "./provider-stdout-lines.mjs";
import { ACP_SDK_ZOD_SCHEMA_PATH } from "./grok-acp-adapter.mjs";
import {
  PROVIDER_METADATA_RESUME_IDENTITY_KIND,
  normalizeResumeIdentity,
} from "../provider-resume-contract.mjs";
import { listDescendantPids, terminateProcesses } from "../provider-process-tree.mjs";
import {
  OpencodeExportError,
  opencodeAcpUsage,
  opencodeExportFormat,
  readOpencodeTurnCalls,
  runOpencodeExport,
} from "../opencode-usage-export.mjs";

const {
  zInitializeResponse,
  zNewSessionResponse,
  zPromptResponse,
  zResumeSessionResponse,
  zSessionNotification,
  zSetSessionConfigOptionResponse,
} = await import(pathToFileURL(ACP_SDK_ZOD_SCHEMA_PATH).href);

// P486 stage 2 (proposal 20261108_7 "決定彙整與第二階段範圍", Owner 2026-11-13):
// OpenCode live Session and Scheduler run over `opencode acp`.
// - Q1: the user signs in with `opencode auth login` in a terminal; Oysterun
//   never calls ACP authenticate and never lets OpenCode pick its free default
//   model: the Session's model is always set explicitly.
// - Q2: full permission, injected at launch (P645: OPENCODE_CONFIG_CONTENT).
// - QU1-A: token usage from OpenCode's own per-call records (`opencode export`).
// - P645 (Owner 2026-11-23): OpenCode runs without subagents inside Oysterun;
//   the launch permission denies the task tool, so the model has no subagent
//   tool on 1.x or 2.x. Upstream is tracked weekly before integrating them.
// - QU3: the chosen effort is applied after the model; a model that does not
//   offer it uses its own default and the Chat says so.

export const OPENCODE_PROVIDER_ID = "opencode";
const JSONRPC_VERSION = "2.0";
const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_READINESS_TIMEOUT_MS = 60_000;
// A turn with no OpenCode activity for this long ends with an error (OpenCode
// sends nothing when a provider stops answering, e.g. a used-up free tier).
const DEFAULT_PROMPT_INACTIVITY_TIMEOUT_MS = 10 * 60_000;
const ACP_INVALID_PARAMS_CODE = -32602;
const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed"]);
const TOKEN_REFRESH_FAILED_PATTERN = /token refresh failed/i;
// Every permission OpenCode asks about, allowed (Q2), except the task
// (subagent) tool (P645). OPENCODE_CONFIG_CONTENT is merged over the user's
// opencode.json, so each known key is set as well as the "*" catch-all.
// OpenCode 2.x no longer reads OPENCODE_PERMISSION, and on 1.x it is applied
// last and would allow task again, so it is never set.
export const OPENCODE_LAUNCH_PERMISSION = Object.freeze({
  ...Object.fromEntries(
    ["*", "read", "edit", "glob", "grep", "list", "bash", "external_directory", "todowrite",
      "webfetch", "websearch", "lsp", "doom_loop", "skill"].map((key) => [key, "allow"])
  ),
  task: "deny",
});
// Variables Oysterun no longer sets and drops when the Host inherited them.
const OPENCODE_RETIRED_LAUNCH_ENV = ["OPENCODE_PERMISSION", "OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS"];

export function buildOpencodeAcpCommandArgs() {
  return ["acp"];
}

export function buildOpencodeAcpEnv() {
  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: OPENCODE_LAUNCH_PERMISSION }),
    // OpenCode must not update itself while a Session runs.
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  };
}

export function buildOpencodeAcpLaunchEnv(baseEnv = {}) {
  const env = { ...baseEnv, ...buildOpencodeAcpEnv() };
  for (const name of OPENCODE_RETIRED_LAUNCH_ENV) delete env[name];
  return env;
}

// Login detection (Q1): an OpenCode provider that is not signed in drops its
// models from the list (`-32602 model not found`), and a revoked sign-in fails
// with `Token refresh failed: 401`.
export function isOpencodeAuthenticationError(error) {
  return TOKEN_REFRESH_FAILED_PATTERN.test(String(error?.message || ""));
}

function compactObject(value) {
  return Object.fromEntries(
    Object.entries(value || {}).filter(([, entry]) => entry !== undefined && entry !== null && entry !== "")
  );
}

function textFromContent(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textFromContent).join("");
  if (!value || typeof value !== "object") return "";
  if (value.type === "text" && typeof value.text === "string") return value.text;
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
  const error = new Error(`OpenCode ACP ${label} failed ACP SDK schema validation`);
  error.code = "opencode_acp_schema_invalid";
  error.data = {
    schema: label,
    issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code })),
  };
  throw error;
}

function configOption(configOptions, id) {
  return (Array.isArray(configOptions) ? configOptions : []).find(
    (option) => String(option?.id || "").trim().toLowerCase() === id
  );
}

function optionValues(option) {
  return (Array.isArray(option?.options) ? option.options : [])
    .map((entry) => (typeof entry?.value === "string" ? entry.value : null))
    .filter(Boolean);
}

function roundedDurationMs(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function modelProviderId(model) {
  const slash = String(model || "").indexOf("/");
  return slash > 0 ? model.slice(0, slash) : null;
}

export function opencodeSignInRequiredError(model, cause) {
  const providerId = modelProviderId(model);
  const error = new Error(
    `OpenCode is not signed in${providerId ? ` to ${providerId}` : ""} for model ${model}. ` +
      "Run opencode auth login in a terminal on this Host, then restart this Session."
  );
  error.code = "opencode_authentication_required";
  error.error_scope = "provider_authentication";
  error.authentication_failed = true;
  error.model = model;
  error.rpc_method = cause?.rpc_method;
  return error;
}

function opencodeModelRequiredError() {
  const error = new Error("Choose an OpenCode model for this Session. OpenCode's free default model is not used.");
  error.code = "opencode_model_required";
  return error;
}

function describeError(error) {
  const authenticationFailed = error?.authentication_failed === true || isOpencodeAuthenticationError(error);
  const status = Number(error?.data?.status ?? error?.data?.statusCode);
  const rateLimited = status === 429 || Number(error?.code) === 429;
  return compactObject({
    code: authenticationFailed && error?.code !== "opencode_authentication_required"
      ? "opencode_authentication_failed"
      : error?.code,
    message: error?.message || String(error || "unknown error"),
    rpc_method: error?.rpc_method,
    error_scope: authenticationFailed ? "provider_authentication" : rateLimited ? "provider_rate_limit" : "provider_runtime",
    ...(authenticationFailed ? { authentication_failed: true } : {}),
    ...(rateLimited ? { rate_limited: true } : {}),
  });
}

// OpenCode 1.19.5 opens a tool card with only the working folder as input
// (`{cwd}`), sends the real input (command, subagent description and prompt)
// in the first update, and renames the card to a description. The Host takes a
// card's input from its first event, so the card is held until its input is
// known (or it ends), and it keeps the tool's own name (`bash`, `task`) with
// the description as its title.
function hasRealToolInput(rawInput) {
  return Boolean(rawInput) && typeof rawInput === "object" &&
    Object.keys(rawInput).some((key) => key !== "cwd");
}

// Streaming text and tool cards. `cards` (per Session) remembers each card's
// name and whether its tool.call was sent.
export function normalizeOpencodeSessionUpdate(params, cards = new Map()) {
  schemaValue(zSessionNotification, params, "SessionNotification");
  const update = params.update;
  const type = update.sessionUpdate;
  if (type === "agent_thought_chunk") return [];
  if (type === "agent_message_chunk") {
    const text = textFromContent(update.content);
    return text ? [{ type: "message.assistant", text, delta: true }] : [];
  }
  if (type === "user_message_chunk") {
    const text = textFromContent(update.content);
    return text ? [{ type: "message.user.echo", text, delta: true }] : [];
  }
  if (type === "tool_call" || type === "tool_call_update") {
    if (!update.toolCallId) {
      const error = new Error(`OpenCode ACP ${type} is missing toolCallId`);
      error.code = "opencode_acp_tool_call_id_missing";
      throw error;
    }
    let card = cards.get(update.toolCallId);
    if (!card) {
      card = { name: update.title || "tool", input: null, called: false, kind: update.kind };
      cards.set(update.toolCallId, card);
    }
    if (hasRealToolInput(update.rawInput)) card.input = update.rawInput;
    else if (!card.input && update.rawInput && typeof update.rawInput === "object") card.fallbackInput = update.rawInput;
    if (update.kind) card.kind = update.kind;
    const base = compactObject({
      call_id: update.toolCallId,
      tool_call_id: update.toolCallId,
      name: card.name,
      tool_name: card.name,
      title: type === "tool_call_update" ? update.title : undefined,
      kind: card.kind,
    });
    const status = update.status || (type === "tool_call" ? "pending" : "in_progress");
    const terminal = TERMINAL_TOOL_STATUSES.has(status);
    const events = [];
    if (!card.called && (card.input || terminal)) {
      card.called = true;
      const input = card.input || card.fallbackInput || null;
      events.push({ ...base, type: "tool.call", input, tool_input: input, status: terminal ? "in_progress" : status });
    }
    if (!card.called) return events;
    if (terminal) {
      const rawOutput = update.rawOutput && typeof update.rawOutput === "object" && !Array.isArray(update.rawOutput)
        ? update.rawOutput : {};
      const output = textFromContent(update.content) || (typeof rawOutput.output === "string" ? rawOutput.output : "");
      // Stored like Claude's rawOutput (P423 agy fix): an object, never ACP's content array.
      const result = compactObject({
        output,
        exit_code: Number.isInteger(rawOutput.metadata?.exit) ? rawOutput.metadata.exit : undefined,
        subagent_session_id: typeof rawOutput.metadata?.sessionId === "string" ? rawOutput.metadata.sessionId : undefined,
        status,
      });
      events.push({
        ...base,
        type: "tool.result",
        text: output || `${update.title || card.name}: ${status}`,
        output,
        content: result,
        tool_content: result,
        ...(Number.isInteger(result.exit_code) ? { exit_code: result.exit_code } : {}),
        status,
        is_error: status === "failed",
      });
      cards.delete(update.toolCallId);
      return events;
    }
    if (type === "tool_call_update" && events.length === 0) {
      events.push({ ...base, type: "tool.update", input: card.input, tool_input: card.input, status });
    }
    return events;
  }
  return [{ type: "session.notice", subtype: type, data: update }];
}

class AssistantAssembler {
  constructor() {
    this.buffer = "";
  }

  consume(event) {
    if (event.type === "message.assistant" && event.delta === true) this.buffer += event.text || "";
    return [event];
  }

  flush() {
    if (!this.buffer) return null;
    const event = { type: "message.assistant", text: this.buffer };
    this.buffer = "";
    return event;
  }
}

class JsonRpcLineClient {
  constructor(session, proc) {
    this.session = session;
    this.proc = proc;
    guardProviderChildStdin(proc, "opencode");
    this.nextId = 1;
    this.pending = new Map();
    this.lines = new ProviderStdoutLines((line) => this.handleLine(line));
    this.expectedClose = false;
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => this.lines.push(String(chunk)));
  }

  handleLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      const error = new Error("Invalid OpenCode ACP JSON-RPC line");
      error.code = "opencode_acp_json_invalid";
      this.session.emitRuntimeError(error, { phase: "jsonrpc_parse" });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(message, "id") && !message.method) {
      const pending = this.pending.get(String(message.id));
      if (!pending) {
        const error = new Error("Unexpected OpenCode ACP response id");
        error.code = "opencode_acp_response_id_unknown";
        this.session.emitRuntimeError(error, { phase: "jsonrpc_response" });
        return;
      }
      this.pending.delete(String(message.id));
      if (message.error) {
        const error = new Error(message.error.message || "OpenCode ACP request failed");
        error.code = message.error.code;
        error.data = message.error.data;
        error.rpc_method = pending.method;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method && Object.prototype.hasOwnProperty.call(message, "id")) {
      this.session.handleAgentRequest(message);
    } else if (message.method) {
      this.session.handleNotification(message);
    }
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(String(id), { method, resolve: resolvePromise, reject: rejectPromise });
    });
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
    this.write({ jsonrpc: JSONRPC_VERSION, id, error: { code: -32601, message } });
  }

  write(message) {
    if (!this.expectedClose) this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  close() {
    for (const pending of this.pending.values()) {
      const error = new Error("OpenCode ACP process closed");
      error.code = "opencode_acp_process_closed";
      error.rpc_method = pending.method;
      pending.reject(error);
    }
    this.pending.clear();
  }
}

// P647 item 5: session/update kinds that are not a command's output.
const OPENCODE_NON_CONTENT_UPDATES = new Set(["available_commands_update", "usage_update", "current_mode_update",
  "config_option_update", "session_info_update"]);
export function opencodeMajorVersion(version) {
  const match = /^v?(\d+)\./.exec(String(version || "").trim());
  return match ? Number(match[1]) : 0;
}

export class OpencodeAcpSession extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.id = options.sessionId || "";
    this.agentId = options.agentId || "";
    this.cwd = options.cwd || process.cwd();
    this.provider = OPENCODE_PROVIDER_ID;
    this.transport = "acp";
    this.model = options.model || "";
    this.reasoningEffort = options.reasoningEffort || null;
    this.reasoningEffortSource = options.reasoningEffortSource || null;
    this.appliedReasoningEffort = null;
    this.reasoningEffortFallback = null;
    this.permissionMode = null;
    this.resumeSessionId = options.resumeSessionId || "";
    this.providerSessionId = "";
    this.providerResumeId = "";
    this.agentVersion = null;
    this.capabilities = { interactiveSession: true, resume: true };
    this.queue = [];
    this.preReadyNotifications = [];
    this.activePromptState = null;
    this.toolInputs = new Map();
    this.toolCards = new Map();
    this.recordedCallIds = new Set();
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
    this.commandArgs = buildOpencodeAcpCommandArgs();
    this.launchEnv = buildOpencodeAcpLaunchEnv({ ...process.env, ...(this.options.runtimeEnv || {}) });
    let proc;
    try {
      proc = (this.options.spawnFn || spawn)(this.options.command, this.commandArgs, {
        cwd: this.cwd,
        env: this.launchEnv,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      this.rejectReadiness(error);
      return;
    }
    this.proc = proc;
    guardProviderChildStdin(proc, "opencode");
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
    this.readinessStageTimings = {};
    this.readinessStartedAt = performance.now();
    withTimeout(
      this.bootstrap(),
      this.options.readinessTimeoutMs || DEFAULT_READINESS_TIMEOUT_MS,
      "OpenCode ACP readiness",
      "opencode_acp_readiness_timeout"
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
      this.readinessStageTimings[stage] = { success: true, duration_ms: roundedDurationMs(startedAt) };
      return result;
    } catch (error) {
      if (error && typeof error === "object") error.readiness_stage ||= stage;
      this.readinessStageTimings[stage] = {
        success: false,
        duration_ms: roundedDurationMs(startedAt),
        error_code: error?.code || `opencode_acp_${stage.replaceAll("/", "_")}_failed`,
      };
      throw error;
    }
  }

  async openSession() {
    const params = { cwd: this.cwd, mcpServers: [] };
    if (!this.resumeSessionId) {
      const result = await this.runReadinessStage("session/new", () => this.rpc.request("session/new", params));
      return { method: "session/new", raw: schemaValue(zNewSessionResponse, result, "NewSessionResponse") };
    }
    // Resume without replaying history: Oysterun's own Chat history is the record.
    const result = await this.runReadinessStage("session/resume", () =>
      this.rpc.request("session/resume", { ...params, sessionId: this.resumeSessionId })
    );
    return { method: "session/resume", raw: schemaValue(zResumeSessionResponse, result, "ResumeSessionResponse") };
  }

  // Q1: the model is always set; a model missing from OpenCode's list means
  // its provider is not signed in. QU3: effort is sent after the model (a
  // model change resets OpenCode's effort to the model's default).
  async applyModelSelection(raw) {
    if (!this.model) throw opencodeModelRequiredError();
    const offered = optionValues(configOption(raw?.configOptions, "model"));
    if (!offered.includes(this.model)) throw opencodeSignInRequiredError(this.model);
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
      if (Number(error?.code) === ACP_INVALID_PARAMS_CODE) throw opencodeSignInRequiredError(this.model, error);
      throw error;
    }
    if (configOption(result.configOptions, "model")?.currentValue !== this.model) {
      throw opencodeSignInRequiredError(this.model);
    }
    const effortOption = configOption(result.configOptions, "effort");
    const modelDefault = typeof effortOption?.currentValue === "string" ? effortOption.currentValue : null;
    this.appliedReasoningEffort = modelDefault;
    if (!this.reasoningEffort || this.reasoningEffort === modelDefault) return result.configOptions;
    if (!optionValues(effortOption).includes(this.reasoningEffort)) {
      this.reasoningEffortFallback = { requested: this.reasoningEffort, used: modelDefault, reason: "not_offered" };
      return result.configOptions;
    }
    const effortResult = schemaValue(
      zSetSessionConfigOptionResponse,
      await this.rpc.request("session/set_config_option", {
        sessionId: this.providerSessionId,
        configId: "effort",
        value: this.reasoningEffort,
      }),
      "SetSessionConfigOptionResponse"
    );
    const applied = configOption(effortResult.configOptions, "effort")?.currentValue;
    if (applied !== this.reasoningEffort) {
      // P650: an offered effort OpenCode then reports as not applied no longer fails the start with a generic Host
      // error: the Session runs with what OpenCode reports (its model default) and the Chat says so, as for an
      // effort the model does not offer (QU3). session.ready records it as reasoning_effort_fallback.
      this.appliedReasoningEffort = typeof applied === "string" ? applied : modelDefault;
      this.reasoningEffortFallback = {
        requested: this.reasoningEffort,
        used: this.appliedReasoningEffort,
        reason: "not_applied",
      };
      (this.options.logWarn || console.warn)(
        `[opencode] reasoning_effort_unapplied model=${this.model} requested=${this.reasoningEffort}` +
          ` read_back=${typeof applied === "string" ? applied : "none"} opencode_version=${this.agentVersion || "unknown"}`
      );
      return effortResult.configOptions;
    }
    this.appliedReasoningEffort = applied;
    return effortResult.configOptions;
  }

  async bootstrap() {
    const initialize = schemaValue(
      zInitializeResponse,
      await this.runReadinessStage("initialize", () =>
        this.rpc.request("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientInfo: { name: "Oysterun Host", version: "p486" },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        })
      ),
      "InitializeResponse"
    );
    this.agentVersion = typeof initialize.agentInfo?.version === "string" ? initialize.agentInfo.version : null;
    let opened;
    try {
      opened = await this.openSession();
    } catch (error) {
      if (isOpencodeAuthenticationError(error)) throw opencodeSignInRequiredError(this.model, error);
      throw error;
    }
    this.providerSessionId = opened.raw.sessionId || this.resumeSessionId;
    if (!this.providerSessionId) {
      const error = new Error("OpenCode ACP session did not return a sessionId");
      error.code = "opencode_acp_session_id_missing";
      error.readiness_stage = opened.method;
      throw error;
    }
    this.providerResumeId = this.providerSessionId;
    this.liveConfigOptions = (await this.runReadinessStage("model", () => this.applyModelSelection(opened.raw)))
      || opened.raw?.configOptions;
    this.recordHelperProcesses();
    this.ready = true;
    const event = {
      type: "session.ready",
      provider: OPENCODE_PROVIDER_ID,
      provider_session_id: this.providerSessionId,
      provider_resume_id: this.providerResumeId,
      model: this.model || null,
      reasoning_effort: this.appliedReasoningEffort,
      ...(this.reasoningEffortFallback ? { reasoning_effort_fallback: { ...this.reasoningEffortFallback } } : {}),
      cwd: this.cwd,
      permissionMode: null,
      runtime: {
        protocol: "acp",
        command: this.options.command,
        command_args: [...this.commandArgs],
        opencode_version: this.agentVersion,
        session_method: opened.method,
        retained_process: true,
        readiness_stage_timings: { ...this.readinessStageTimings },
        readiness_total_ms: roundedDurationMs(this.readinessStartedAt),
      },
    };
    this.emit("event", event);
    for (const { message } of this.preReadyNotifications.splice(0)) this.handleNotification(message);
    this.drainPromptQueue();
    return event;
  }

  // P516 (Owner Q-3 A: live model switching covers OpenCode): switch model and
  // effort on the same OpenCode conversation with the read-back checks of
  // applyModelSelection. A model that does not offer the effort uses its
  // default (QU3). A failure restores the previous selection first.
  async applyLiveModelSwitch({ model, reasoningEffort }) {
    const previous = { model: this.model, reasoningEffort: this.reasoningEffort };
    const raw = () => ({ configOptions: this.liveConfigOptions });
    this.model = model;
    this.reasoningEffort = reasoningEffort || null;
    this.reasoningEffortFallback = null;
    try {
      this.liveConfigOptions = (await this.applyModelSelection(raw())) || this.liveConfigOptions;
    } catch (error) {
      this.model = previous.model;
      this.reasoningEffort = previous.reasoningEffort;
      try {
        this.liveConfigOptions = (await this.applyModelSelection(raw())) || this.liveConfigOptions;
      } catch {
        // The original error is the result the user sees.
      }
      throw error;
    }
    return { model: this.model, reasoningEffort: this.appliedReasoningEffort };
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
      provider: OPENCODE_PROVIDER_ID,
      protocol: "acp",
      ready: this.ready === true,
      alive: this.alive === true,
      opencode_version: this.agentVersion,
      retained_process: true,
      stderr_bytes: this.stderrBytes,
      raw_stderr_exposed: false,
    };
  }

  send(text) {
    this.queue.push(typeof text === "object" ? text : { text: String(text || ""), messageId: randomUUID() });
    this.drainPromptQueue();
  }

  // Q4: OpenCode 1.x merges a second session/prompt into the running turn and
  // loses the first answer, and 2.x rejects it, so a message sent during a turn
  // waits for it.
  drainPromptQueue() {
    if (!this.ready || this.activePromptState || !this.queue.length) return;
    const prompt = this.queue.shift();
    const messageId = prompt.messageId || randomUUID();
    const state = {
      assembler: new AssistantAssembler(),
      cancelRequested: false,
      completed: false,
      messageId,
      usageKey: `${this.providerSessionId}:${messageId}`,
      startedAtMs: Date.now(),
      childSessionIds: new Set(),
      sawToolCall: false,
      sawSubagent: false,
      // P647 item 5: a provider slash command and whether OpenCode sent any update for it.
      slashCommand: /^\s*\//.test(String(prompt.text ?? "")),
      sawContentUpdate: false,
    };
    this.activePromptState = state;
    this.emit("event", {
      type: "session.notice",
      provider: OPENCODE_PROVIDER_ID,
      subtype: "turn.started",
      payload: { source: "acp_session_prompt" },
    });
    this.emit("event", { type: "usage.record", provider: OPENCODE_PROVIDER_ID, key: state.usageKey,
      ...this.usageModel(), message_id: messageId, usage: null, finalized: false });
    this.armInactivityTimer(state);
    this.rpc.request("session/prompt", {
      sessionId: this.providerSessionId,
      prompt: [{ type: "text", text: prompt.text }],
    })
      .then(async (rawResult) => {
        this.clearInactivityTimer(state);
        if (state.cancelRequested) this.terminateToolProcesses("cancelled_turn");
        if (state.completed) return;
        const result = schemaValue(zPromptResponse, rawResult, "PromptResponse");
        // The usage is read before the turn ends: the Scheduler disposes the run at turn end.
        await this.recordTurnUsage(state, result.usage);
        if (state.completed) return;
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
        // P647 item 5 (Owner Q1 A): OpenCode 2.x answers a slash command at once and never streams its result over
        // ACP (upstream anomalyco/opencode#54371; task Host: no update during /review or 90 s after). The Host's
        // no-output row says so for this turn.
        if (state.slashCommand && !state.sawContentUpdate && event.status === "completed" &&
            opencodeMajorVersion(this.agentVersion) >= 2) {
          event.opencode_command_result_not_streamed = true;
        }
        if (this.reasoningEffortFallback && !this.reasoningEffortFallback.shown && event.status === "completed") {
          this.reasoningEffortFallback.shown = true;
          const { requested, used, reason } = this.reasoningEffortFallback;
          const text = (reason === "not_applied"
            ? `OpenCode did not apply effort ${requested} for model ${this.model}; `
            : `OpenCode model ${this.model} does not offer effort ${requested}; `) +
            `this Session uses the model's default (${used || "default"}). Choose another effort to change it.`;
          Object.assign(event, { semantic_body: text, body: text, display_text: text });
        }
        this.emit("event", event);
      })
      .catch((error) => {
        this.clearInactivityTimer(state);
        this.emit("event", { type: "usage.record", provider: OPENCODE_PROVIDER_ID, key: state.usageKey,
          ...this.usageModel(), message_id: messageId, usage: null, finalized: true });
        if (state.completed) return;
        const reported = isOpencodeAuthenticationError(error) ? opencodeSignInRequiredError(this.model, error) : error;
        this.emitRuntimeError(reported, { phase: "prompt" });
        state.completed = true;
        this.emit("event", { type: "turn.completed", status: "error", error: describeError(reported) });
      })
      .finally(() => {
        if (this.activePromptState === state) this.activePromptState = null;
        this.drainPromptQueue();
      });
  }

  armInactivityTimer(state) {
    const timeoutMs = this.options.promptInactivityTimeoutMs ?? DEFAULT_PROMPT_INACTIVITY_TIMEOUT_MS;
    if (!timeoutMs || timeoutMs <= 0) return;
    this.clearInactivityTimer(state);
    state.inactivityTimer = setTimeout(() => {
      if (state.completed || this.activePromptState !== state) return;
      const error = new Error(`OpenCode sent nothing for ${Math.round(timeoutMs / 1000)} seconds; this turn was stopped.`);
      error.code = "opencode_acp_prompt_inactive";
      state.cancelRequested = true;
      this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
      this.terminateToolProcesses("inactive_turn");
      this.emitRuntimeError(error, { phase: "prompt" });
      state.completed = true;
      const finalMessage = state.assembler.flush();
      if (finalMessage) this.emit("event", finalMessage);
      this.emit("event", { type: "usage.record", provider: OPENCODE_PROVIDER_ID, key: state.usageKey,
        ...this.usageModel(), message_id: state.messageId, usage: null, finalized: true });
      this.emit("event", { type: "turn.completed", status: "error", error: describeError(error) });
      this.activePromptState = null;
      this.drainPromptQueue();
    }, timeoutMs);
    state.inactivityTimer.unref?.();
  }

  clearInactivityTimer(state) {
    if (state?.inactivityTimer) clearTimeout(state.inactivityTimer);
    if (state) state.inactivityTimer = null;
  }

  usageModel() {
    return this.model ? { model: this.model, model_is_real: true } : {};
  }

  // "v2" from OpenCode 2.0.0 on (`opencode session export`, 2.x records), else "v1".
  exportFormat() {
    return opencodeExportFormat(this.agentVersion);
  }

  readExport(sessionId) {
    if (typeof this.options.exportFn === "function") return this.options.exportFn(sessionId);
    return runOpencodeExport(this.options.command, sessionId, {
      format: this.exportFormat(),
      cwd: this.cwd,
      env: this.launchEnv,
      ...(this.options.spawnExportFn ? { spawnFn: this.options.spawnExportFn } : {}),
    });
  }

  // QU1-A: one usage row per OpenCode model call of this turn (main Session
  // and the subagents it started). The turn's own row carries its first call;
  // every further call is its own row with no turn count. When the records
  // cannot be read, the ACP numbers (last call only) are recorded as partial.
  async recordTurnUsage(state, acpUsage) {
    if (this.options.usageExport === false) {
      this.recordAcpFallback(state, acpUsage, null);
      return;
    }
    let read;
    try {
      read = await readOpencodeTurnCalls({
        sessionId: this.providerSessionId,
        // A small allowance: OpenCode stamps the user message after the prompt request.
        sinceMs: state.startedAtMs - 2_000,
        childSessionIds: [...state.childSessionIds],
        exportFn: (id) => this.readExport(id),
        format: this.exportFormat(),
      });
    } catch (error) {
      this.recordAcpFallback(state, acpUsage, error);
      return;
    }
    const calls = read.calls.filter((call) => call.completed && !this.recordedCallIds.has(call.id));
    if (!calls.length) {
      this.recordAcpFallback(state, acpUsage, null);
      return;
    }
    const mainIndex = calls.findIndex((call) => !call.subagent);
    // 2.x subagents run in the background: their calls and the main agent's answer
    // to their result come after the turn, so a turn that started one is partial.
    const subagentCallsMissing = this.exportFormat() === "v2" && read.child_session_ids.length > 0;
    calls.forEach((call, index) => {
      this.recordedCallIds.add(call.id);
      const own = index === (mainIndex >= 0 ? mainIndex : 0);
      this.emit("event", {
        type: "usage.record",
        provider: OPENCODE_PROVIDER_ID,
        key: own ? state.usageKey : `${this.providerSessionId}:call:${call.id}`,
        message_id: state.messageId,
        model: call.model,
        model_is_real: true,
        usage: own && subagentCallsMissing ? { ...call.usage, usageIsIncomplete: true } : call.usage,
        ...(own ? {} : { turn_count: 0 }),
        finalized: true,
      });
    });
  }

  recordAcpFallback(state, acpUsage, error) {
    if (error) this.logExportDiagnostic(error);
    const usage = opencodeAcpUsage(acpUsage);
    this.emit("event", {
      type: "usage.record",
      provider: OPENCODE_PROVIDER_ID,
      key: state.usageKey,
      ...this.usageModel(),
      message_id: state.messageId,
      // 1.x ACP reports only the turn's last model call: the row is partial when the
      // turn used tools or subagents. 2.x ACP reports every call of the main Session
      // (P644), so only a turn with a subagent is partial there.
      usage: usage
        ? {
            ...usage,
            usageIsIncomplete:
              this.exportFormat() === "v2"
                ? state.childSessionIds.size > 0 || state.sawSubagent === true
                : Boolean(error) || state.sawToolCall,
          }
        : null,
      finalized: true,
    });
  }

  logExportDiagnostic(error) {
    const details = error instanceof OpencodeExportError ? error.details || {} : {};
    const fields = Array.isArray(details.mismatches) ? details.mismatches.join(",") : "";
    (this.options.logWarn || console.warn)(
      `[opencode-usage] ${error?.code === "opencode_export_format_mismatch" ? "export_format_mismatch" : "export_unavailable"}` +
        ` opencode_version=${details.opencode_version || this.agentVersion || "unknown"}` +
        ` code=${error?.code || "unknown"}${fields ? ` fields=${fields}` : ""}`
    );
  }

  handleNotification(message) {
    if (message.method !== "session/update") return;
    if (!this.providerSessionId) {
      this.preReadyNotifications.push({ message });
      return;
    }
    try {
      if (message.params?.sessionId !== this.providerSessionId) {
        const error = new Error("OpenCode ACP session/update does not belong to this provider Session");
        error.code = "opencode_acp_session_identity_mismatch";
        throw error;
      }
      const update = message.params.update;
      const state = this.activePromptState && !this.activePromptState.completed ? this.activePromptState : null;
      if (state) this.armInactivityTimer(state);
      this.trackTaskCard(update, state);
      const events = normalizeOpencodeSessionUpdate(message.params, this.toolCards);
      if (state) {
        if (update.sessionUpdate === "tool_call") state.sawToolCall = true;
        if (!OPENCODE_NON_CONTENT_UPDATES.has(update.sessionUpdate)) state.sawContentUpdate = true;
        for (const event of events.flatMap((entry) => state.assembler.consume(entry))) this.emit("event", event);
        return;
      }
      for (const event of events) this.emit("event", event);
    } catch (error) {
      this.emitRuntimeError(error, { phase: "session_update" });
    }
  }

  // Subagent cards (P645: Oysterun denies the task tool, but OpenCode 1.x's own
  // /review still runs one in the foreground): the child Session ID, which
  // comes with the completed card, is read for the turn's usage.
  trackTaskCard(update, state) {
    if (update?.sessionUpdate !== "tool_call" && update?.sessionUpdate !== "tool_call_update") return;
    const callId = update.toolCallId;
    if (update.rawInput && typeof update.rawInput === "object" && Object.keys(update.rawInput).length) {
      this.toolInputs.set(callId, update.rawInput);
      // A subagent call (2.x `subagent`: agent and prompt; 1.x `task`: subagent_type and prompt).
      if (state && typeof update.rawInput.prompt === "string" &&
        (typeof update.rawInput.agent === "string" || typeof update.rawInput.subagent_type === "string")) {
        state.sawSubagent = true;
      }
    }
    const metadata = update.rawOutput?.metadata;
    // 1.x names it sessionId, 2.x sessionID (P644).
    const rawChildId = metadata?.sessionId ?? metadata?.sessionID;
    const childId = typeof rawChildId === "string" ? rawChildId : null;
    if (!childId || update.status !== "completed") return;
    state?.childSessionIds.add(childId);
  }

  // The background-work view shows a running turn only: OpenCode has no
  // subagents inside Oysterun (P645).
  getClaudeBackgroundWork() {
    const active = this.activePromptState && !this.activePromptState.completed;
    return {
      schema: "oysterun.claude_background_work.v1",
      stop_mode: "none",
      replying: Boolean(active),
      still_working: false,
      blocks_next_message: false,
      tasks: [],
    };
  }

  // Q2: OpenCode runs with full permission, so no permission card is shown. A
  // request that still arrives is allowed, never left waiting (a waiting
  // subagent request would hold the turn forever).
  handleAgentRequest(message) {
    if (message.method === "session/request_permission") {
      const options = Array.isArray(message.params?.options) ? message.params.options : [];
      const allow = options.find((option) => option?.kind === "allow_always") ||
        options.find((option) => option?.kind === "allow_once");
      if (allow?.optionId) {
        this.rpc.respond(message.id, { outcome: { outcome: "selected", optionId: allow.optionId } });
        this.emit("event", {
          type: "control.auto_response",
          request_id: String(message.id),
          behavior: "allow",
          option_id: allow.optionId,
          reason: "full-permission",
        });
        return;
      }
    }
    this.rpc.reject(message.id, `Unsupported OpenCode ACP request method ${message.method}`);
    const error = new Error(`Unsupported OpenCode ACP request method ${message.method}`);
    error.code = "opencode_acp_request_unsupported";
    this.emitRuntimeError(error, { phase: "agent_request" });
  }

  respondToControl() {
    return false;
  }

  getPendingControlRequests() {
    return [];
  }

  // P645: OpenCode 2.x `opencode acp` runs its own `opencode serve` child,
  // started before the Session is ready. Ending it on Stop ended the whole
  // OpenCode Session ("exited (1)", next message 404). The processes already
  // under `opencode acp` when the Session became ready are OpenCode's own and
  // stay; tool commands started later, also under that server, still end.
  recordHelperProcesses() {
    const rootPid = this.proc?.pid;
    this.helperPids = new Set(Number.isInteger(rootPid) ? listDescendantPids(rootPid, this.options) : []);
  }

  terminateToolProcesses(reason) {
    const rootPid = this.proc?.pid;
    if (!Number.isInteger(rootPid)) return [];
    const helpers = this.helperPids || new Set();
    const toolPids = listDescendantPids(rootPid, this.options).filter((pid) => !helpers.has(pid));
    const terminated = terminateProcesses(toolPids, this.options);
    if (terminated.length) {
      this.emit("event", {
        type: "session.notice",
        provider: OPENCODE_PROVIDER_ID,
        subtype: "opencode.tool_processes_terminated",
        payload: { reason, count: terminated.length },
      });
    }
    return terminated;
  }

  // Stop sends session/cancel and ends the turn's tool commands; OpenCode's
  // own server stays (P645).
  interrupt() {
    const base = {
      provider: OPENCODE_PROVIDER_ID,
      provider_interrupt_method: "session/cancel",
      provider_session_id_present: Boolean(this.providerSessionId),
    };
    if (!this.ready || !this.providerSessionId) {
      return { ...base, status: "not_ready", accepted: false, idempotent: true, provider_interrupt_attempted: false };
    }
    const active = this.activePromptState && !this.activePromptState.completed ? this.activePromptState : null;
    if (!active) {
      return { ...base, status: "no_active_prompt", accepted: false, idempotent: true, provider_interrupt_attempted: false };
    }
    if (active?.cancelRequested) {
      return { ...base, status: "already_interrupting", accepted: true, idempotent: true, provider_interrupt_attempted: false };
    }
    active.cancelRequested = true;
    this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
    const terminated = this.terminateToolProcesses("stop");
    return { ...base, status: "accepted", accepted: true, idempotent: false, provider_interrupt_attempted: true,
      tool_processes_terminated: terminated.length, raw_provider_response_exposed: false };
  }

  stop() {
    if (!this.proc || !this.alive || this.stopping) return;
    const descendants = Number.isInteger(this.proc.pid) ? listDescendantPids(this.proc.pid, this.options) : [];
    this.stopping = true;
    const state = this.activePromptState;
    if (state && !state.completed && this.providerSessionId) {
      this.clearInactivityTimer(state);
      state.cancelRequested = true;
      state.completed = true;
      this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
      const finalMessage = state.assembler.flush();
      if (finalMessage) this.emit("event", finalMessage);
      this.emit("event", { type: "turn.completed", status: "interrupted", stop_reason: "cancelled" });
    }
    this.rpc.expectedClose = true;
    this.proc.stdin.end();
    this.proc.kill("SIGTERM");
    terminateProcesses(descendants, this.options);
  }

  kill() {
    if (!this.proc || !this.alive) return;
    const descendants = Number.isInteger(this.proc.pid) ? listDescendantPids(this.proc.pid, this.options) : [];
    this.stopping = true;
    this.rpc.expectedClose = true;
    this.proc.kill("SIGKILL");
    terminateProcesses(descendants, this.options);
  }

  handleProcessExit(code, signal) {
    const earlyExit = !this.stopping && Boolean(this.providerSessionId);
    if (this.activePromptState) this.clearInactivityTimer(this.activePromptState);
    this.alive = false;
    this.ready = false;
    this.rpc?.close();
    if (!this.readinessSettled) {
      const error = new Error("OpenCode ACP provider exited before readiness");
      error.code = "opencode_acp_provider_early_exit";
      this.rejectReadiness(error);
    }
    if (earlyExit) {
      const error = new Error("OpenCode ACP provider exited before Session completion");
      error.code = "opencode_acp_provider_early_exit";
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
    this.emit("event", {
      type: "runtime.error",
      provider: OPENCODE_PROVIDER_ID,
      error: normalized,
      error_scope: normalized.error_scope,
      rate_limited: normalized.rate_limited === true,
      authentication_failed: normalized.authentication_failed === true,
      context,
    });
  }
}

export class OpencodeAcpAdapter {
  constructor(options = {}) {
    this.options = { ...options };
    this.providerId = OPENCODE_PROVIDER_ID;
    this.capabilities = { interactiveSession: true, resume: true };
    this.sessions = new Map();
    this.providerOwners = new Map();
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
      : this.options.command || "opencode";
  }

  startSession(options = {}) {
    const command = options.command || this.getConfiguredCommand();
    const resumeOwnerId = normalizeResumeIdentity(options.resumeSessionId);
    if (resumeOwnerId && this.providerOwners.has(resumeOwnerId)) {
      const error = new Error("This OpenCode conversation already has a live Oysterun Session owner.");
      error.code = "opencode_resume_owner_conflict";
      throw error;
    }
    const key = options.sessionId || "";
    if (resumeOwnerId) this.providerOwners.set(resumeOwnerId, key);
    const session = new OpencodeAcpSession({
      ...this.options,
      ...options,
      command,
    });
    const sessionKey = options.sessionId || session.id;
    this.sessions.set(sessionKey, session);
    session.on("event", (event) => {
      if (event?.type !== "session.ready" || !event.provider_resume_id) return;
      const currentOwner = this.providerOwners.get(event.provider_resume_id);
      if (currentOwner && currentOwner !== sessionKey) {
        const error = new Error("This OpenCode conversation already has a live Oysterun Session owner.");
        error.code = "opencode_resume_owner_conflict";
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
    return this.sessions.size === 0;
  }
}
