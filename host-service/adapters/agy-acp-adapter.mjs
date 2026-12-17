import { guardProviderChildStdin } from "../provider-child-stdin.mjs";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, mkdirSync, openSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ProviderStdoutLines } from "./provider-stdout-lines.mjs";
import { ACP_SDK_ZOD_SCHEMA_PATH } from "./grok-acp-adapter.mjs";
import {
  PROVIDER_METADATA_RESUME_IDENTITY_KIND,
  normalizeResumeIdentity,
} from "../provider-resume-contract.mjs";
import {
  listDescendantPids,
  terminateProcesses,
} from "../provider-process-tree.mjs";
import { getConfigDir } from "../config.mjs";
import {
  OYSTERUN_AGY_HOOK_SPOOL_ENV,
  OYSTERUN_AGY_HOOK_NODE_ENV,
  OYSTERUN_AGY_HOOK_SCRIPT_ENV,
  AGY_HOOK_SCRIPT_PATH,
  agyCreatedSubagentId,
  agySubagentEnds,
  agyWakeAnswer,
  installOysterunAgyHooks,
  readAgyTranscript,
} from "../agy-background-work.mjs";

const {
  zInitializeResponse,
  zLoadSessionResponse,
  zNewSessionResponse,
  zPromptResponse,
  zResumeSessionResponse,
  zSessionNotification,
  zSetSessionConfigOptionResponse,
} = await import(pathToFileURL(ACP_SDK_ZOD_SCHEMA_PATH).href);

// P423 stage 2a: Google Antigravity (agy) live Session over `agy acp`
// (proposal 20261027_5 "第二階段需求", items 2–7). The user signs in to agy in
// a terminal; `agy acp` reuses that login. Oysterun never calls the ACP
// `authenticate` or `logout` methods: `logout` also signs the user's terminal
// agy out, because both share one login file.

export const AGY_PROVIDER_ID = "agy";
const JSONRPC_VERSION = "2.0";
const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_READINESS_TIMEOUT_MS = 60_000;
const DEFAULT_PROMPT_TIMEOUT_MS = 0;
const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed"]);
const ERROR_TOOL_STATUSES = new Set(["failed"]);
const ACP_AUTH_REQUIRED_CODE = -32000;
const ACP_INVALID_PARAMS_CODE = -32602;
// agy 1.5.3: session/resume of a conversation it cannot read.
const AGY_RESUME_MISSING_PATTERN = /^Failed to read session\b/i;
// Item 9.5: ACP replays an earlier background answer before the user message echo.
const AGY_REPLAYED_UPDATE_TYPES = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"]);
// Item 9.6: a stopped row stays marked about 6 s (P348).
export const AGY_STOPPED_ROW_LINGER_MS = 6000;
const AGY_CREATED_RECORD_WAIT_MS = 60_000;
export const AGY_WAKE_ANSWER_UNREADABLE =
  "Antigravity finished work in the background, but Oysterun could not read it. Check your next message.";
export const AGY_BACKGROUND_DETECTION_UNAVAILABLE =
  "Background completion detection is unavailable: Oysterun could not update ~/.gemini/config/hooks.json. Subagent results appear in your next message.";
// An Oysterun notice is the plain Oysterun Host line that ends the turn, never a tool card.
const noticeBody = (text) => ({ semantic_body: text, body: text, display_text: text });
// agy 1.5.3 thinking levels; `xhigh` and `max` are rejected with -32602.
export const AGY_REASONING_EFFORT_OPTIONS = Object.freeze(["low", "medium", "high"]);

export function buildAgyAcpCommandArgs() {
  return ["acp", "--dangerously-skip-permissions"];
}

// Login detection (item 2): `-32000` with "Authentication required", or the
// logged-out variant, on session/new, session/load, session/resume or
// session/prompt. A revoked access token is not detectable (known limit 7).
export function isAgyAuthenticationRequiredError(error) {
  if (Number(error?.code) !== ACP_AUTH_REQUIRED_CODE) return false;
  const message = String(error?.message || "");
  return (
    /^authentication required\b/i.test(message) ||
    /^logged out\b/i.test(message) ||
    error?.data?.reason === "logged_out"
  );
}

function compactObject(value) {
  return Object.fromEntries(
    Object.entries(value || {}).filter(
      ([, entry]) => entry !== undefined && entry !== null && entry !== ""
    )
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
  const error = new Error(`agy ACP ${label} failed ACP SDK schema validation`);
  error.code = "agy_acp_schema_invalid";
  error.data = {
    schema: label,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      code: issue.code,
    })),
  };
  throw error;
}

function authenticationRequiredError(cause) {
  const error = new Error(
    "agy login is required. Run agy in a terminal to sign in, then restart this Session."
  );
  error.code = "agy_authentication_required";
  error.error_scope = "provider_authentication";
  error.authentication_failed = true;
  error.rpc_method = cause?.rpc_method;
  return error;
}

function describeError(error) {
  const authenticationFailed =
    error?.authentication_failed === true || isAgyAuthenticationRequiredError(error);
  const status = Number(error?.data?.status ?? error?.data?.statusCode);
  const rateLimited = status === 429 || Number(error?.code) === 429;
  return compactObject({
    code: authenticationFailed ? "agy_authentication_required" : error?.code,
    message: error?.message || String(error || "unknown error"),
    rpc_method: error?.rpc_method,
    error_scope: authenticationFailed
      ? "provider_authentication"
      : rateLimited
      ? "provider_rate_limit"
      : "provider_runtime",
    ...(authenticationFailed ? { authentication_failed: true } : {}),
    ...(rateLimited ? { rate_limited: true } : {}),
  });
}

function configOption(configOptions, id) {
  return (Array.isArray(configOptions) ? configOptions : []).find(
    (option) => String(option?.id || "").trim().toLowerCase() === id
  );
}

function roundedDurationMs(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function agyToolName(update) {
  return update.name || update.title || "tool";
}

// Item 5: streaming text, tool cards and the Session title. Thought chunks
// follow the other ACP providers, which do not show them.
export function normalizeAgySessionUpdate(params) {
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
      const error = new Error(`agy ACP ${type} is missing toolCallId`);
      error.code = "agy_acp_tool_call_id_missing";
      throw error;
    }
    const name = agyToolName(update);
    const card = compactObject({
      call_id: update.toolCallId,
      tool_call_id: update.toolCallId,
      name,
      tool_name: name,
      title: update.title,
      kind: update.kind,
    });
    const input = update.rawInput ?? update.args ?? null;
    if (type === "tool_call") {
      return [{ ...card, type: "tool.call", input, tool_input: input, status: update.status || "pending" }];
    }
    const status = update.status || "in_progress";
    if (TERMINAL_TOOL_STATUSES.has(status)) {
      const result = agyToolResultPayload(update, status);
      return [
        {
          ...card,
          type: "tool.result",
          // The Chat card text and View details read these (Claude stores rawOutput the same way):
          // `output` is the command output, the rest (exit code, diff, status) is result metadata.
          text: agyToolResultText(update, result),
          output: result.output,
          content: result,
          tool_content: result,
          ...(Number.isInteger(result.exit_code) ? { exit_code: result.exit_code } : {}),
          status,
          is_error: ERROR_TOOL_STATUSES.has(status),
        },
      ];
    }
    return [{ ...card, type: "tool.update", input, tool_input: input, content: update.content ?? null, status }];
  }
  return [{ type: "session.notice", subtype: type, data: update }];
}

// agy sends a command's output as text content (and rawOutput.output) with
// rawOutput.exit_code, and a file write or edit as ACP diff content.
function agyToolResultPayload(update, status) {
  const blocks = Array.isArray(update.content) ? update.content : [];
  const diffs = blocks
    .filter((block) => block?.type === "diff" && typeof block.path === "string")
    .map((block) => compactObject({ path: block.path, oldText: block.oldText, newText: block.newText }));
  const text = textFromContent(blocks.filter((block) => block?.type !== "diff"));
  const rawOutput = update.rawOutput && typeof update.rawOutput === "object" && !Array.isArray(update.rawOutput)
    ? update.rawOutput
    : {};
  const output = text || (typeof rawOutput.output === "string" ? rawOutput.output : "");
  return {
    output,
    ...(Number.isInteger(rawOutput.exit_code) ? { exit_code: rawOutput.exit_code } : {}),
    ...(diffs.length === 1 ? { diff: diffs[0] } : diffs.length > 1 ? { diffs } : {}),
    status,
  };
}

function agyToolResultText(update, result) {
  if (result.output.trim()) return result.output;
  const paths = result.diff ? [result.diff.path] : (result.diffs || []).map((diff) => diff.path);
  if (paths.length) return `Changed ${paths.join(", ")}`;
  return `${update.title || update.name || "tool"}: ${result.status}`;
}

function isAgyAssistantSegmentBoundary(event) {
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

export class AgyAssistantAssembler {
  constructor() {
    this.buffer = "";
  }

  consume(event) {
    if (!event || typeof event !== "object") return [];
    if (event.type === "message.assistant" && event.delta === true) {
      this.buffer += event.text || "";
      return [event];
    }
    if (isAgyAssistantSegmentBoundary(event)) {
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
    guardProviderChildStdin(proc, "agy");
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
      const error = new Error("Invalid agy ACP JSON-RPC line");
      error.code = "agy_acp_json_invalid";
      this.session.emitRuntimeError(error, { phase: "jsonrpc_parse" });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(message, "id") && !message.method) {
      const pending = this.pending.get(String(message.id));
      if (!pending) {
        const error = new Error("Unexpected agy ACP response id");
        error.code = "agy_acp_response_id_unknown";
        this.session.emitRuntimeError(error, { phase: "jsonrpc_response" });
        return;
      }
      this.pending.delete(String(message.id));
      if (message.error) {
        const error = new Error(message.error.message || "agy ACP request failed");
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

  reject(id, message) {
    this.write({ jsonrpc: JSONRPC_VERSION, id, error: { code: -32601, message } });
  }

  write(message) {
    if (!this.expectedClose) this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  close() {
    for (const pending of this.pending.values()) {
      const error = new Error("agy ACP process closed");
      error.code = "agy_acp_process_closed";
      error.rpc_method = pending.method;
      pending.reject(error);
    }
    this.pending.clear();
  }
}

export class AgyAcpSession extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.id = options.sessionId || "";
    this.agentId = options.agentId || "";
    this.cwd = options.cwd || process.cwd();
    this.provider = AGY_PROVIDER_ID;
    this.transport = "acp";
    this.model = options.model || "";
    this.reasoningEffort = options.reasoningEffort || null;
    this.reasoningEffortSource = options.reasoningEffortSource || null;
    this.permissionMode = null;
    this.resumeSessionId = options.resumeSessionId || "";
    this.startFreshIfProviderConversationMissing =
      options.startFreshIfProviderConversationMissing === true;
    this.providerConversationStartedFresh = null;
    this.providerSessionId = "";
    this.providerResumeId = "";
    this.agentVersion = null;
    this.capabilities = { interactiveSession: true, resume: true };
    this.queue = [];
    this.preReadyNotifications = [];
    this.activePromptState = null;
    this.subagents = [];
    this.pendingCreations = [];
    this.subagentSeq = 0;
    this.wake = null;
    this.shownWakeAnswers = 0;
    this.transcriptPath = null;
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
    this.commandArgs = buildAgyAcpCommandArgs();
    const hookEnv = this.setUpHooks();
    let proc;
    try {
      proc = (this.options.spawnFn || spawn)(this.options.command, this.commandArgs, {
        cwd: this.cwd,
        env: {
          ...process.env,
          ...(this.options.runtimeEnv || {}),
          ...hookEnv,
          // Item 1: agy must not update itself while a Session runs.
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      this.rejectReadiness(error);
      return;
    }
    this.proc = proc;
    guardProviderChildStdin(proc, "agy");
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
      "agy ACP readiness",
      "agy_acp_readiness_timeout"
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
        error_code: error?.code || `agy_acp_${stage.replaceAll("/", "_")}_failed`,
      };
      throw error;
    }
  }

  async openSession() {
    const params = { cwd: this.cwd, mcpServers: [] };
    if (!this.resumeSessionId) {
      const result = await this.runReadinessStage("session/new", () =>
        this.rpc.request("session/new", params)
      );
      return { method: "session/new", raw: schemaValue(zNewSessionResponse, result, "NewSessionResponse") };
    }
    // Item 6: resume without replaying history; Oysterun's own Chat history is
    // the record. session/load only when Oysterun holds no conversation for it.
    try {
      const result = await this.runReadinessStage("session/resume", () =>
        this.rpc.request("session/resume", { ...params, sessionId: this.resumeSessionId })
      );
      return { method: "session/resume", raw: schemaValue(zResumeSessionResponse, result, "ResumeSessionResponse") };
    } catch (error) {
      if (
        !this.startFreshIfProviderConversationMissing ||
        !AGY_RESUME_MISSING_PATTERN.test(String(error?.message || ""))
      ) {
        throw error;
      }
    }
    this.providerConversationStartedFresh = {
      reason: "no_provider_conversation",
      previous_provider_resume_id: this.resumeSessionId,
    };
    this.historyReplayActive = true;
    try {
      const result = await this.runReadinessStage("session/load", () =>
        this.rpc.request("session/load", { ...params, sessionId: this.resumeSessionId })
      );
      return { method: "session/load", raw: schemaValue(zLoadSessionResponse, result, "LoadSessionResponse") };
    } finally {
      this.historyReplayActive = false;
    }
  }

  // Item 4: the catalog holds agy's base model ids (the `model` config option)
  // with their thinking levels. session/set_model takes agy's combined id
  // (`<model>-<level>`) when agy lists one; the thinking level is then set
  // through the `thought_level` config option and both are read back.
  async applyModelSelection(raw) {
    if (!this.model && !this.reasoningEffort) return null;
    const availableModelIds = (Array.isArray(raw?.models?.availableModels) ? raw.models.availableModels : [])
      .map((entry) => (typeof entry?.modelId === "string" ? entry.modelId : null))
      .filter(Boolean);
    if (this.model) {
      const combined = this.reasoningEffort ? `${this.model}-${this.reasoningEffort}` : null;
      const modelId = combined && availableModelIds.includes(combined) ? combined : this.model;
      const modelOption = configOption(raw?.configOptions, "model");
      const offered =
        availableModelIds.includes(modelId) ||
        (Array.isArray(modelOption?.options) && modelOption.options.some((option) => option?.value === this.model));
      if (!offered) throw agyModelUnavailableError(this.model);
      try {
        await this.rpc.request("session/set_model", { sessionId: this.providerSessionId, modelId });
      } catch (error) {
        if (Number(error?.code) === ACP_INVALID_PARAMS_CODE) throw agyModelUnavailableError(this.model);
        throw error;
      }
    }
    let configOptions = raw?.configOptions;
    if (this.reasoningEffort) {
      let result;
      try {
        result = schemaValue(
          zSetSessionConfigOptionResponse,
          await this.rpc.request("session/set_config_option", {
            sessionId: this.providerSessionId,
            configId: "thought_level",
            value: this.reasoningEffort,
          }),
          "SetSessionConfigOptionResponse"
        );
      } catch (error) {
        if (Number(error?.code) === ACP_INVALID_PARAMS_CODE) {
          throw agyReasoningEffortUnavailableError(this.model, this.reasoningEffort);
        }
        throw error;
      }
      configOptions = result.configOptions;
      if (configOption(configOptions, "thought_level")?.currentValue !== this.reasoningEffort) {
        throw agyReasoningEffortUnavailableError(this.model, this.reasoningEffort);
      }
      if (this.model && configOption(configOptions, "model")?.currentValue !== this.model) {
        throw agyModelUnavailableError(this.model);
      }
    }
    return configOptions;
  }

  // P516: switch model and thinking level on the same ACP session with the
  // read-back checks of applyModelSelection. A failure restores the previous
  // selection on the provider before it is reported.
  async applyLiveModelSwitch({ model, reasoningEffort }) {
    const previous = { model: this.model, reasoningEffort: this.reasoningEffort };
    const raw = () => ({ ...(this.openedSessionRaw || {}), configOptions: this.liveConfigOptions });
    this.model = model;
    this.reasoningEffort = reasoningEffort || null;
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
    this.activeModel = this.model || this.activeModel;
    return { model: this.model, reasoningEffort: this.reasoningEffort };
  }

  async bootstrap() {
    const initialize = schemaValue(
      zInitializeResponse,
      await this.runReadinessStage("initialize", () =>
        this.rpc.request("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientInfo: { name: "Oysterun Host", version: "p423" },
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
      if (isAgyAuthenticationRequiredError(error)) throw authenticationRequiredError(error);
      throw error;
    }
    this.providerSessionId = opened.raw.sessionId || this.resumeSessionId;
    if (!this.providerSessionId) {
      const error = new Error("agy ACP session did not return a sessionId");
      error.code = "agy_acp_session_id_missing";
      error.readiness_stage = opened.method;
      throw error;
    }
    if (this.resumeSessionId && this.providerSessionId !== this.resumeSessionId) {
      const error = new Error("agy ACP resumed a different conversation than requested");
      error.code = "agy_acp_session_identity_mismatch";
      error.readiness_stage = opened.method;
      throw error;
    }
    this.providerResumeId = this.providerSessionId;
    this.openedSessionRaw = opened.raw;
    const configOptions = await this.runReadinessStage("model", () => this.applyModelSelection(opened.raw));
    this.liveConfigOptions = configOptions || opened.raw?.configOptions || null;
    // Item 5: usage is recorded under the model the Session uses, the same id the Scheduler records.
    this.activeModel = this.model || configOption(configOptions || opened.raw?.configOptions, "model")?.currentValue || null;
    this.ready = true;
    const event = {
      type: "session.ready",
      provider: AGY_PROVIDER_ID,
      provider_session_id: this.providerSessionId,
      provider_resume_id: this.providerResumeId,
      ...(this.providerConversationStartedFresh
        ? { provider_conversation_started_fresh: { ...this.providerConversationStartedFresh } }
        : {}),
      model: this.model || null,
      reasoning_effort: this.reasoningEffort,
      cwd: this.cwd,
      permissionMode: null,
      runtime: {
        protocol: "acp",
        command: this.options.command,
        command_args: [...this.commandArgs],
        agy_version: this.agentVersion,
        session_method: opened.method,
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
      provider: AGY_PROVIDER_ID,
      protocol: "acp",
      ready: this.ready === true,
      alive: this.alive === true,
      agy_version: this.agentVersion,
      retained_process: true,
      stderr_bytes: this.stderrBytes,
      raw_stderr_exposed: false,
    };
  }

  send(text) {
    this.queue.push(typeof text === "object" ? text : { text: String(text || ""), messageId: randomUUID() });
    this.drainPromptQueue();
  }

  // Item 3: a message sent during a turn waits for the turn to end; agy's
  // "steer" (a second session/prompt in the same turn) is not used. Item 9:
  // nothing is sent while the main Agent writes a background answer.
  drainPromptQueue() {
    if (!this.ready || this.activePromptState || !this.queue.length || this.wake) return;
    const prompt = this.queue.shift();
    const state = {
      assembler: new AgyAssistantAssembler(),
      cancelRequested: false,
      completed: false,
      // Item 9.5: output before the user message echo repeats background answers already shown.
      dropPreEcho: this.shownWakeAnswers > 0,
      userEchoSeen: false,
    };
    this.shownWakeAnswers = 0;
    this.activePromptState = state;
    const emitTurn = (event) => this.emit("event", event);
    const messageId = prompt.messageId || randomUUID();
    const usageKey = `${this.providerSessionId}:${messageId}`;
    this.emit("event", {
      type: "session.notice",
      provider: AGY_PROVIDER_ID,
      subtype: "turn.started",
      payload: { source: "acp_session_prompt" },
    });
    this.emit("event", { type: "usage.record", provider: AGY_PROVIDER_ID, key: usageKey, ...this.usageModel(),
      message_id: messageId, usage: null, finalized: false });
    this.emitBackgroundWorkNotice();
    withTimeout(
      this.rpc.request("session/prompt", {
        sessionId: this.providerSessionId,
        prompt: [{ type: "text", text: prompt.text }],
      }),
      this.options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
      "agy ACP prompt",
      "agy_acp_prompt_timeout"
    )
      .then((rawResult) => {
        // Item 5: per-turn usage, also on a cancelled turn.
        const usage = rawResult?.usage ?? null;
        this.emit("event", { type: "usage.record", provider: AGY_PROVIDER_ID, key: usageKey, ...this.usageModel(),
          message_id: messageId, usage, finalized: true });
        if (state.cancelRequested) this.terminateToolProcesses("cancelled_turn");
        if (state.completed) return;
        const result = schemaValue(zPromptResponse, rawResult, "PromptResponse");
        const finalMessage = state.assembler.flush();
        if (finalMessage) emitTurn(finalMessage);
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
        if (usage) event.usage = usage;
        // Item 8: shown once, on the first normally completed turn.
        if (this.hookNoticePending && event.status === "completed") {
          this.hookNoticePending = false;
          Object.assign(event, noticeBody(AGY_BACKGROUND_DETECTION_UNAVAILABLE));
        }
        emitTurn(event);
      })
      .catch((error) => {
        this.emit("event", { type: "usage.record", provider: AGY_PROVIDER_ID, key: usageKey, ...this.usageModel(),
          message_id: messageId, usage: null, finalized: true });
        if (state.completed) return;
        const reported = isAgyAuthenticationRequiredError(error) ? authenticationRequiredError(error) : error;
        this.emitRuntimeError(reported, { phase: "prompt" });
        state.completed = true;
        emitTurn({ type: "turn.completed", status: "error", error: describeError(reported) });
      })
      .finally(() => {
        this.activePromptState = null;
        this.emitBackgroundWorkNotice();
        this.drainPromptQueue();
      });
  }

  handleNotification(message, historyReplay = this.historyReplayActive === true) {
    if (message.method !== "session/update") return;
    if (!this.providerSessionId) {
      this.preReadyNotifications.push({ message, historyReplay });
      return;
    }
    try {
      if (message.params?.sessionId !== this.providerSessionId) {
        const error = new Error("agy ACP session/update does not belong to this provider Session");
        error.code = "agy_acp_session_identity_mismatch";
        throw error;
      }
      const state = this.activePromptState && !this.activePromptState.completed ? this.activePromptState : null;
      const updateType = message.params?.update?.sessionUpdate;
      if (state && updateType === "user_message_chunk") state.userEchoSeen = true;
      if (state?.dropPreEcho && !state.userEchoSeen && AGY_REPLAYED_UPDATE_TYPES.has(updateType)) return;
      if (!historyReplay) this.trackSubagentCard(message.params.update);
      const events = normalizeAgySessionUpdate(message.params);
      for (const event of events.flatMap((entry) =>
        this.activePromptState?.assembler ? this.activePromptState.assembler.consume(entry) : [entry]
      )) {
        if (historyReplay) event.history_replay = true;
        this.emit("event", event);
      }
    } catch (error) {
      this.emitRuntimeError(error, { phase: "session_update" });
    }
  }

  // agy runs with --dangerously-skip-permissions, so it sends no permission
  // request; any agent-to-client request is unsupported.
  handleAgentRequest(message) {
    this.rpc.reject(message.id, `Unsupported agy ACP request method ${message.method}`);
    const error = new Error(`Unsupported agy ACP request method ${message.method}`);
    error.code = "agy_acp_request_unsupported";
    this.emitRuntimeError(error, { phase: "agent_request" });
  }

  respondToControl() {
    return false;
  }

  getPendingControlRequests() {
    return [];
  }

  // Item 7: agy keeps commands it moved to the background running after a
  // cancel, so Stop also ends every descendant of this Session's agy process.
  terminateToolProcesses(reason) {
    const rootPid = this.proc?.pid;
    if (!Number.isInteger(rootPid)) return [];
    const pids = listDescendantPids(rootPid, this.options);
    const terminated = terminateProcesses(pids, this.options);
    if (terminated.length) {
      this.emit("event", {
        type: "session.notice",
        provider: AGY_PROVIDER_ID,
        subtype: "agy.tool_processes_terminated",
        payload: { reason, count: terminated.length },
      });
    }
    return terminated;
  }

  // Item 7: Stop sends session/cancel and ends every descendant of this Session's agy process.
  // Section 9.8 (Owner 2026-11-09): there is no Stop all for agy. Subagents keep running inside
  // agy after a cancel, so Stop leaves their rows; users ask agy in the Chat to stop one.
  interrupt() {
    const base = {
      provider: AGY_PROVIDER_ID,
      provider_interrupt_method: "session/cancel",
      provider_session_id_present: Boolean(this.providerSessionId),
    };
    if (!this.ready || !this.providerSessionId) {
      return { ...base, status: "not_ready", accepted: false, idempotent: true, provider_interrupt_attempted: false };
    }
    const active = this.activePromptState && !this.activePromptState.completed ? this.activePromptState : null;
    // A background wake is agy's own turn; Stop ends it like a user turn.
    const wake = this.wake;
    if (!active && !wake) {
      // agy may end its turn while commands it moved to the background still run; Stop ends them.
      const terminated = this.terminateToolProcesses("stop_without_turn");
      if (terminated.length) {
        return { ...base, status: "accepted", accepted: true, idempotent: false, provider_interrupt_attempted: false,
          tool_processes_terminated: terminated.length, release_delivery_state: true, raw_provider_response_exposed: false };
      }
      return { ...base, status: "no_active_prompt", accepted: false, idempotent: true,
        provider_interrupt_attempted: false, tool_processes_terminated: 0 };
    }
    if (active?.cancelRequested) {
      return { ...base, status: "already_interrupting", accepted: true, idempotent: true, provider_interrupt_attempted: false };
    }
    if (active) active.cancelRequested = true;
    this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
    if (!active) this.wake = null;
    const terminated = this.terminateToolProcesses(active ? "stop" : "stop_background_wake");
    this.emitBackgroundWorkNotice();
    return { ...base, status: "accepted", accepted: true, idempotent: false, provider_interrupt_attempted: true,
      tool_processes_terminated: terminated.length, raw_provider_response_exposed: false,
      // Stopping agy's own turn completes no user turn; the Session is free again.
      ...(active ? {} : { release_delivery_state: true }) };
  }

  usageModel() {
    return this.activeModel ? { model: this.activeModel, model_is_real: true } : {};
  }

  ownEvent(event, turnId) {
    return { ...event, claude_initiated: true, claude_initiated_turn_id: turnId };
  }

  // ── Item 8/9: hooks spool, subagent rows and background wakes ──────────────

  setUpHooks() {
    this.hookNoticePending = false;
    this.hookSpoolPath = null;
    if (this.options.agyHooks === false) return {};
    let installed;
    try {
      installed = (this.options.installHooksFn || installOysterunAgyHooks)({
        homeDir: this.options.hooksHomeDir || homedir(),
      });
    } catch (error) {
      installed = { installed: false, reason: error?.code || "hooks_install_failed" };
    }
    if (!installed.installed) {
      // Item 8: the Session chats normally; subagent results still show in the next message.
      this.hookNoticePending = true;
      this.hooksUnavailableReason = installed.reason;
      return {};
    }
    const spoolDir = this.options.hookSpoolDir || join(getConfigDir(), "runtime", "agy-hooks");
    mkdirSync(spoolDir, { recursive: true, mode: 0o700 });
    this.hookSpoolPath = join(spoolDir, `${this.id || "session"}-${randomUUID()}.jsonl`);
    writeFileSync(this.hookSpoolPath, "", { mode: 0o600 });
    this.hookSpoolOffset = 0;
    this.hookSpoolBuffer = "";
    this.hookSpoolTimer = setInterval(() => this.readHookSpool(), this.options.hookPollMs || 200);
    this.hookSpoolTimer.unref?.();
    return {
      [OYSTERUN_AGY_HOOK_SPOOL_ENV]: this.hookSpoolPath,
      // P720: the Host-neutral hooks.json command runs this Host's hook.
      [OYSTERUN_AGY_HOOK_NODE_ENV]: process.execPath,
      [OYSTERUN_AGY_HOOK_SCRIPT_ENV]: AGY_HOOK_SCRIPT_PATH,
    };
  }

  readHookSpool() {
    if (!this.hookSpoolPath) return;
    this.retryPendingCreations();
    let size;
    try {
      size = statSync(this.hookSpoolPath).size;
    } catch {
      return;
    }
    if (size <= this.hookSpoolOffset) return;
    const fd = openSync(this.hookSpoolPath, "r");
    try {
      const buffer = Buffer.alloc(size - this.hookSpoolOffset);
      readSync(fd, buffer, 0, buffer.length, this.hookSpoolOffset);
      this.hookSpoolOffset = size;
      this.hookSpoolBuffer += buffer.toString("utf8");
    } finally {
      closeSync(fd);
    }
    const lines = this.hookSpoolBuffer.split("\n");
    this.hookSpoolBuffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        this.handleHookRecord(JSON.parse(line));
      } catch (error) {
        this.emitRuntimeError(error, { phase: "agy_hook" });
      }
    }
  }

  readTranscript() {
    return (this.options.readTranscriptFn || readAgyTranscript)(this.transcriptPath);
  }

  handleHookRecord(record) {
    if (!this.providerSessionId || this.stopping) return;
    const main = record.conversation_id === this.providerSessionId;
    if (main && record.transcript_path) this.transcriptPath = record.transcript_path;
    if (main && record.event === "PostToolUse" && record.tool_name === "invoke_subagent") {
      this.mapCreatedSubagent(record);
    }
    // Item 9.1: a main-Agent PreInvocation with no ACP turn open starts a background wake;
    // later PreInvocations belong to the same wake; the main Agent's Stop ends it (fullyIdle ignored).
    if (main && record.event === "PreInvocation" && !this.activePromptState && !this.wake) {
      this.wake = {
        id: `agy-background-${randomUUID()}`,
        initialNumSteps: record.initial_num_steps,
        started_at_ms: Date.now(),
      };
      this.emitBackgroundWorkNotice();
    }
    this.scanSubagents();
    // P824: flush buffered text on a main-conversation Stop hook during an open
    // session/prompt turn (e.g. schedule wait with fully_idle: false) without
    // completing the turn or triggering background wake completion.
    if (
      main &&
      record.event === "Stop" &&
      this.activePromptState &&
      !this.activePromptState.completed
    ) {
      const flushed = this.activePromptState.assembler.flush();
      if (flushed) this.emit("event", flushed);
    }
    if (main && record.event === "Stop" && this.wake && !this.activePromptState) {
      this.finishWake(this.wake);
    }
  }

  trackSubagentCard(update) {
    if (!update || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return;
    const name = update.name || update.title;
    const existing = this.subagents.find((row) => row.task_id === update.toolCallId);
    if (update.sessionUpdate === "tool_call" && name === "invoke_subagent" && !existing) {
      const input = update.rawInput || update.args || {};
      this.subagents.push({
        task_id: update.toolCallId,
        role: typeof input.Role === "string" ? input.Role : null,
        prompt: typeof input.Prompt === "string" ? input.Prompt : null,
        type_name: typeof input.TypeName === "string" ? input.TypeName : null,
        status: "pending",
        conversation_id: null,
        created_step: null,
        started_at_ms: null,
        seq: ++this.subagentSeq,
      });
      return;
    }
    if (!existing || existing.status !== "pending" || update.sessionUpdate !== "tool_call_update") return;
    // Item 9.6: a row starts when the invoke_subagent card completes ("created", not "done").
    if (update.status === "completed") {
      existing.status = "running";
      existing.started_at_ms = Date.now();
      this.emitBackgroundWorkNotice();
    } else if (update.status === "failed") {
      this.subagents = this.subagents.filter((row) => row !== existing);
    }
  }

  // The subagent's conversationId is only in the main transcript ("Created the following
  // subagent"), at the step the PostToolUse hook names; the hook's Role and Prompt pick the row.
  mapCreatedSubagent(record) {
    const records = this.readTranscript();
    const conversationId = Number.isInteger(record.step_idx) ? agyCreatedSubagentId(records, record.step_idx) : null;
    if (!conversationId) {
      // agy can run the hook before it writes the "Created" record (seen with two parallel
      // subagents on the VM, 2026-11-09): retry on the next spool ticks.
      if (!this.pendingCreations.some((entry) => entry.record.step_idx === record.step_idx)) {
        this.pendingCreations.push({ record, until_ms: Date.now() + AGY_CREATED_RECORD_WAIT_MS });
      }
      return false;
    }
    if (this.subagents.some((row) => row.conversation_id === conversationId)) return true;
    const args = record.tool_args || {};
    let row = this.subagents.find((entry) =>
      !entry.conversation_id && entry.role === args.Role && entry.prompt === args.Prompt);
    if (!row) {
      // Started inside a background wake: ACP sent no card, so the hook creates the row.
      row = { task_id: `agy-subagent-${conversationId}`, role: args.Role ?? null, prompt: args.Prompt ?? null,
        type_name: null, status: "running", started_at_ms: Date.now(), seq: ++this.subagentSeq };
      this.subagents.push(row);
    }
    row.conversation_id = conversationId;
    row.created_step = record.step_idx;
    if (row.status === "pending") {
      row.status = "running";
      row.started_at_ms = Date.now();
    }
    this.emitBackgroundWorkNotice();
    return true;
  }

  retryPendingCreations() {
    if (!this.pendingCreations.length) return;
    const now = Date.now();
    const pending = this.pendingCreations.splice(0);
    for (const entry of pending) {
      if (now > entry.until_ms) continue;
      // mapCreatedSubagent queues the record again while the "Created" record is still missing.
      this.mapCreatedSubagent(entry.record);
    }
    this.scanSubagents();
  }

  scanSubagents() {
    const tracked = this.subagents.filter((row) => row.conversation_id && row.status === "running");
    if (!tracked.length) return;
    const ends = agySubagentEnds(this.readTranscript(), tracked);
    let changed = false;
    for (const row of tracked) {
      const end = ends.get(row.conversation_id);
      if (!end) continue;
      changed = true;
      if (end.kind === "killed") {
        // Item 9.6: a subagent agy stopped (asked in the Chat) stays marked about 6 s.
        row.status = "stopped";
        row.stopped_at_ms = Date.now();
      } else {
        row.status = "ended";
      }
    }
    if (changed) this.emitBackgroundWorkNotice();
  }

  // Item 9.2–9.4: the answer is read from the transcript after the wake's main-Agent Stop and shown
  // as agy's own message (P388): saved in the Chat, unread, notification and Telegram, no callback.
  finishWake(wake) {
    this.wake = null;
    const answer = agyWakeAnswer(this.readTranscript(), wake.initialNumSteps);
    const turnId = wake.id;
    const emit = (event) => this.emit("event", this.ownEvent(event, turnId));
    const reportedTasks = [];
    if (answer) {
      for (const tool of answer.tools) {
        const card = { call_id: tool.id, tool_call_id: tool.id, name: tool.name, tool_name: tool.name };
        emit({ ...card, type: "tool.call", input: tool.input, tool_input: tool.input, status: "completed" });
        emit({ ...card, type: "tool.result", output: tool.output || "", content: tool.output || "", status: "completed", is_error: false });
      }
      emit({ type: "message.assistant", text: answer.text });
      this.shownWakeAnswers += 1;
      for (const conversationId of answer.reporters) {
        const row = this.subagents.find((entry) => entry.conversation_id === conversationId);
        if (row && !row.task_id.startsWith("agy-subagent-")) reportedTasks.push(row.task_id);
      }
    }
    this.scanSubagents();
    emit({
      type: "turn.completed",
      provider: AGY_PROVIDER_ID,
      status: "completed",
      stop_reason: "background_wake",
      usage: null,
      claude_initiated_origin: "agy-background-wake",
      ...(answer ? {} : noticeBody(AGY_WAKE_ANSWER_UNREADABLE)),
      ...(reportedTasks.length ? { claude_task_tool_use_ids: reportedTasks } : {}),
    });
    this.emitBackgroundWorkNotice();
    this.drainPromptQueue();
  }

  // P388 contract: a background wake (agy's own turn) holds the next user message.
  blocksNextMessage() {
    return Boolean(this.wake);
  }

  // Items 9.7 and 9.8 (Owner 2026-11-09): agy has no client method to stop a subagent, so agy rows
  // have no x (no stopBackgroundTask) and there is no Stop all.

  getClaudeBackgroundWork(nowMs = Date.now()) {
    const lingerMs = this.options.stoppedRowLingerMs ?? AGY_STOPPED_ROW_LINGER_MS;
    const tasks = this.subagents
      .filter((row) => row.status === "running" ||
        (row.status === "stopped" && nowMs - row.stopped_at_ms <= lingerMs))
      .sort((a, b) => a.seq - b.seq)
      .map((row) => ({
        task_id: row.task_id,
        kind: "agent",
        description: row.role || null,
        started_at: Number.isFinite(row.started_at_ms) ? new Date(row.started_at_ms).toISOString() : null,
        status: row.status,
        ...(row.status === "stopped" ? { stopped_at: new Date(row.stopped_at_ms).toISOString() } : {}),
        detail: { subagent_type: null, tool_uses: null, current: null, task: row.prompt || null },
      }));
    const active = this.activePromptState && !this.activePromptState.completed;
    return {
      schema: "oysterun.claude_background_work.v1",
      // Known limit 6: no x and no Stop all for agy; users ask agy in the Chat to stop a subagent.
      stop_mode: "none",
      replying: Boolean(active) || Boolean(this.wake),
      still_working: tasks.some((task) => task.status === "running"),
      blocks_next_message: this.blocksNextMessage(),
      tasks,
    };
  }

  emitBackgroundWorkNotice() {
    if (!this.alive) return;
    const work = this.getClaudeBackgroundWork();
    this.emit("event", {
      type: "session.notice",
      provider: AGY_PROVIDER_ID,
      subtype: "claude.background_work",
      payload: {
        still_working: work.still_working,
        blocks_next_message: work.blocks_next_message,
        tasks: work.tasks,
      },
    });
  }

  cleanUpHookSpool() {
    if (this.hookSpoolTimer) clearInterval(this.hookSpoolTimer);
    this.hookSpoolTimer = null;
    if (this.hookSpoolPath) rmSync(this.hookSpoolPath, { force: true });
    this.hookSpoolPath = null;
  }

  stop() {
    if (!this.proc || !this.alive || this.stopping) return;
    // Read the tree before agy exits: its orphans lose the parent link.
    const descendants = Number.isInteger(this.proc.pid) ? listDescendantPids(this.proc.pid, this.options) : [];
    this.stopping = true;
    if (this.activePromptState && !this.activePromptState.completed && this.providerSessionId) {
      this.activePromptState.cancelRequested = true;
      this.activePromptState.completed = true;
      this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
      const finalMessage = this.activePromptState.assembler.flush();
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
    // agy stops its subagents with its process (known limit 3).
    this.cleanUpHookSpool();
    this.subagents = [];
    this.wake = null;
    this.alive = false;
    this.ready = false;
    this.rpc?.close();
    if (!this.readinessSettled) {
      const error = new Error("agy ACP provider exited before readiness");
      error.code = "agy_acp_provider_early_exit";
      this.rejectReadiness(error);
    }
    if (earlyExit) {
      const error = new Error("agy ACP provider exited before Session completion");
      error.code = "agy_acp_provider_early_exit";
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
      provider: AGY_PROVIDER_ID,
      error: normalized,
      error_scope: normalized.error_scope,
      rate_limited: normalized.rate_limited === true,
      authentication_failed: normalized.authentication_failed === true,
      context,
    });
  }
}

function agyModelUnavailableError(model) {
  const error = new Error(`agy does not currently provide model ${model}`);
  error.code = "agy_model_unavailable";
  error.provider = AGY_PROVIDER_ID;
  error.model = model;
  return error;
}

function agyReasoningEffortUnavailableError(model, effort) {
  const error = new Error(`agy does not offer thinking level ${effort}${model ? ` for model ${model}` : ""}`);
  error.code = "agy_reasoning_effort_unavailable";
  error.provider = AGY_PROVIDER_ID;
  error.model = model || null;
  error.reasoning_effort = effort;
  return error;
}

export class AgyAcpAdapter {
  constructor(options = {}) {
    this.options = { ...options };
    this.providerId = AGY_PROVIDER_ID;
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
      : this.options.command || "agy";
  }

  startSession(options = {}) {
    const command = options.command || this.getConfiguredCommand();
    const resumeOwnerId = normalizeResumeIdentity(options.resumeSessionId);
    if (resumeOwnerId && this.providerOwners.has(resumeOwnerId)) {
      const error = new Error("This agy conversation already has a live Oysterun Session owner.");
      error.code = "agy_resume_owner_conflict";
      throw error;
    }
    const key = options.sessionId || "";
    if (resumeOwnerId) this.providerOwners.set(resumeOwnerId, key);
    const session = new AgyAcpSession({ ...this.options, ...options, command });
    const sessionKey = options.sessionId || session.id;
    this.sessions.set(sessionKey, session);
    session.on("event", (event) => {
      if (event?.type !== "session.ready" || !event.provider_resume_id) return;
      const currentOwner = this.providerOwners.get(event.provider_resume_id);
      if (currentOwner && currentOwner !== sessionKey) {
        const error = new Error("This agy conversation already has a live Oysterun Session owner.");
        error.code = "agy_resume_owner_conflict";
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
