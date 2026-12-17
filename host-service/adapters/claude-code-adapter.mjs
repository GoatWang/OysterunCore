import { guardProviderChildStdin } from "../provider-child-stdin.mjs";
import { classifyClaudeCallbackReplay } from "../callback-provider-replay.mjs";
import { providerRetrySignal } from '../provider-retry-state.mjs';
import { hostStoragePath } from "../storage-layout.mjs";
import { claudeWorkspaceTrustOption } from "../provider-trust.mjs";
import { execFileSync, spawn } from "child_process";
import { EventEmitter } from "events";
import { randomUUID } from "crypto";
import { appendTaskProviderLifecycleDiagnostic } from "../host-runtime-diagnostics.mjs";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  realpathSync,
  statSync,
} from "fs";
import { basename, dirname, join, normalize, resolve } from "path";
import { fileURLToPath } from "url";
import {
  PROVIDER_METADATA_RESUME_IDENTITY_KIND,
  normalizeResumeIdentity,
} from "../provider-resume-contract.mjs";

import {
  resolveClaudeAcpEffortConfigValue,
  resolveClaudeCliAuthCommand,
  resolveManagedClaudeAcpRunner,
} from "../claude-acp-model-discovery.mjs";
import { getDefaultProviderModel, normalizeClaudeModel } from "../config.mjs";
import { isWorkspaceAllowedPathPolicyDisabled } from "../workspace-policy.mjs";
import { ProviderStdoutLines } from "./provider-stdout-lines.mjs";

const HOST_SERVICE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const JSONRPC_VERSION = "2.0";
const ACP_PROTOCOL_VERSION = 1;
export const CLAUDE_ACP_AUTH_STATUS_UPDATE_METHOD = "_auth/status_update";
const DEFAULT_READINESS_TIMEOUT_MS = 180_000;
// P339: a session/load that keeps making progress does not count against the readiness limit above,
// but the whole readiness still fails after this total.
const DEFAULT_READINESS_TOTAL_LIMIT_MS = 600000;
const DEFAULT_INITIALIZE_TIMEOUT_MS = 30000;
// session/new: total limit. session/load (P339): limit without any inbound progress.
const DEFAULT_SESSION_TIMEOUT_MS = 120_000;
const DEFAULT_MODEL_TIMEOUT_MS = 45_000;
const ACP_TERMINAL_TOOL_STATUSES = new Set([
  "complete",
  "completed",
  "done",
  "success",
  "succeeded",
  "fail",
  "failed",
  "failure",
  "error",
  "cancel",
  "canceled",
  "cancelled",
  "declined",
]);
const ACP_ERROR_TOOL_STATUSES = new Set([
  "fail",
  "failed",
  "failure",
  "error",
  "cancel",
  "canceled",
  "cancelled",
  "declined",
]);

function stableJson(value) {
  return JSON.stringify(value);
}

// P348 R2/R3: Claude's own work between prompts.
// - The bridge forwards Claude Code's background task list (`background_tasks_changed`, REPLACE semantics,
//   per process) only on request; this asks for exactly that frame.
// - Output that arrives while no prompt is open, after readiness, belongs to a turn Claude started by itself.
// - "Still working" = at least one listed background task (background command, subagent, Monitor). Schedules,
//   wake-ups and /loop are not listed.
// - A model cycle ends at the `usage_update` that carries `cost`. The bridge sends that marker only after an
//   assistant API message, so a cycle with no assistant message ends after CLAUDE_QUIET_END_MS without frames.
//   Evidence (all 54 recorded out-of-prompt cycles on bridge 0.93.0, 20261016 spike and 20261017 background
//   experiment): every cycle with assistant output ended with the marker; the only unmarked stretches were
//   tool-only output cut off by a user prompt or a cancel; the longest gap inside a cycle was 12.5 s. 30 s is
//   more than twice that.
// P348 R4: the panel's rows also read the task start (its tool call) and a subagent's progress.
export const CLAUDE_RAW_SDK_MESSAGE_FILTER = Object.freeze([
  Object.freeze({ type: "system", subtype: "api_retry" }),
  Object.freeze({ type: "system", subtype: "background_tasks_changed" }),
  Object.freeze({ type: "system", subtype: "task_started" }),
  Object.freeze({ type: "system", subtype: "task_progress" }),
  // P360: a task's notification names the tool call that started it (tool_use_id); its report cycle's result
  // origin names the task's run (runId = task_started.run_id, probe 20261021).
  Object.freeze({ type: "system", subtype: "task_notification" }),
  Object.freeze({ type: "result" }),
]);
// P348 R4.1/R4.3: with the subagents capability each background subagent is a child session that the Host can
// cancel by itself (session/cancel with the child id); turning perTaskStopAffordance off keeps a plain cancel
// stopping every background subagent too, as before. Bridge 0.93.0 README "Subagent sessions"; probe evidence
// in the P348 Part 3 bundle.
export const CLAUDE_CLIENT_CAPABILITIES = Object.freeze({
  fs: Object.freeze({ readTextFile: false, writeTextFile: false }),
  terminal: false,
  subagents: Object.freeze({}),
});
export const CLAUDE_STOPPED_TASK_LINGER_MS = 6000;
const CLAUDE_TASK_DETAIL_TEXT_LIMIT = 4000;
const CLAUDE_TOOL_INPUT_MEMORY = 300;
// P348 R4: first-seen sequence of a background task, so the panel's row order stays stable.
let claudeTaskSeq = 0;
const newClaudeTaskDetail = () => ({ started_at: Date.now(), seq: ++claudeTaskSeq });
// P360 R2 (hand-off): a held prompt's continuation names the starting tool calls of the background tasks it reports:
// those notified since the previous continuation cycle ended, plus its own cycle's task. Each cycle names its own
// tasks (not a cumulative set), so Telegram sends each source chat the last continuation that reported its task.
function tagClaudeReportedTasks(event, promptState) {
  if (promptState?.reportedTaskToolUses?.size) event.claude_task_tool_use_ids = [...promptState.reportedTaskToolUses];
}

// Sessions built from the prototype (existing adapter tests) have no constructor state yet.
function ensureClaudePanelState(session) {
  session.claudeTaskDetails ||= new Map();
  session.claudeStoppedTasks ||= new Map();
  session.claudeToolInputs ||= new Map();
  session.claudeChildSessions ||= new Set();
  session.claudeChildPrompts ||= new Map();
  session.claudeRunToolUses ||= new Map();
  session.claudeNotifiedToolUses ||= new Set();
  session.claudeListedTaskIds ||= new Set();
  session.claudeStartedTaskIds ||= new Set();
  session.claudeOpenToolCalls ||= new Set();
}
export const CLAUDE_SDK_MESSAGE_METHOD = "_claude/sdkMessage";
export const CLAUDE_QUIET_END_MS = 30000;
const CLAUDE_CYCLE_OUTPUT_UPDATES = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
]);
const CLAUDE_SUBAGENT_TASK_TYPE = "local_agent";

export function normalizeClaudeBackgroundTasks(tasks) {
  return asArray(tasks)
    .filter((task) => task && typeof task === "object" && firstString(task.task_id))
    .map((task) => compactObject({
      task_id: firstString(task.task_id),
      task_type: firstString(task.task_type) || null,
      description: firstString(task.description) || null,
    }));
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

const CLAUDE_BACKGROUND_USAGE_ORIGINS = new Set([
  'task-notification', 'peer', 'coordinator', 'observer', 'observer-activity',
]);
const CLAUDE_CUMULATIVE_USAGE_FIELDS = [
  'inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens',
];
export function claudePromptModelUsages(result) {
  return asArray(result?._meta?.quota?.model_usage).map((entry) => ({
    model: firstString(entry?.model) || null,
    usage: entry?.token_count ?? null,
    model_is_real: true,
  })).filter((entry) => entry.model);
}
export function claudeCumulativeModelUsageDelta(session, message) {
  if (!message?.modelUsage || typeof message.modelUsage !== 'object') return null;
  const current = new Map(Object.entries(message.modelUsage).map(([model, usage]) => [model,
    Object.fromEntries(CLAUDE_CUMULATIVE_USAGE_FIELDS.map((field) => [field,
      Number.isSafeInteger(usage?.[field]) && usage[field] >= 0 ? usage[field] : 0]))]));
  const previous = session.claudeModelUsageCumulative instanceof Map ? session.claudeModelUsageCumulative : null;
  session.claudeModelUsageCumulative = current;
  if (!previous) return [];
  return [...current].map(([model, usage]) => {
    const before = previous.get(model) || {};
    const delta = Object.fromEntries(CLAUDE_CUMULATIVE_USAGE_FIELDS.map((field) => [field,
      usage[field] >= (before[field] || 0) ? usage[field] - (before[field] || 0) : usage[field]]));
    return { model, usage: delta, model_is_real: true };
  }).filter((entry) => CLAUDE_CUMULATIVE_USAGE_FIELDS.some((field) => entry.usage[field] > 0));
}

function compactObject(value) {
  const output = {};
  for (const [key, entry] of Object.entries(value ?? {})) {
    if (entry !== undefined && entry !== null && entry !== "") {
      output[key] = entry;
    }
  }
  return output;
}

function textFromValue(value) {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => textFromValue(entry)).filter(Boolean).join("");
  }
  if (value && typeof value === "object") {
    if (typeof value.text === "string") {
      return value.text;
    }
    if (typeof value.content === "string") {
      return value.content;
    }
    if (value.content) {
      return textFromValue(value.content);
    }
    if (value.delta) {
      return textFromValue(value.delta);
    }
  }
  return "";
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function acpClaudeToolName(update) {
  return firstString(
    update?._meta?.claudeCode?.toolName,
    update?.toolName,
    update?.tool_name,
    update?.name,
    update?.title,
    update?.kind,
    "tool"
  );
}

function acpToolInput(update) {
  return update?.rawInput ?? update?.input ?? null;
}

function acpToolContent(update) {
  return update?.rawOutput ?? update?.output ?? update?.content ?? update?.text ?? null;
}

function acpProviderMessageId(update) {
  return firstString(update?.messageId, update?.message_id);
}

// P647 item 3: claude-agent-acp delivers a local command's output (for example /context) from two SDK message shapes
// (local_command_output and the synthetic assistant frame), each under its own SDK UUID; its own mirror check needs
// byte-identical output, and the two differ only in trailing whitespace, so the Chat showed it twice. In a slash-command
// turn, a non-model (no msg_ id) assistant output identical to one already shown in that turn is dropped. Model output
// (msg_ ids) and ordinary messages are never touched.
export function isDuplicateClaudeLocalCommandOutput(promptState, event) {
  if (!promptState?.slashCommand || event?.type !== "message.assistant") return false;
  if (/^msg_[A-Za-z0-9]+$/.test(String(event.provider_message_id || ""))) return false;
  const text = String(event.text ?? "").trim();
  if (!text) return false;
  if (promptState.localCommandOutputs.has(text)) return true;
  promptState.localCommandOutputs.add(text);
  return false;
}

function acpProviderMessageMetadata(update) {
  const providerMessageId = acpProviderMessageId(update);
  return providerMessageId ? { provider_message_id: providerMessageId } : {};
}

function buildPromptBlocks(text) {
  return [{ type: "text", text: String(text ?? "") }];
}

function extractCurrentModel(configOptions) {
  for (const option of asArray(configOptions)) {
    const id = String(option?.id ?? option?.key ?? option?.name ?? "").toLowerCase();
    const label = String(option?.label ?? option?.title ?? "").toLowerCase();
    if (!id.includes("model") && !label.includes("model")) {
      continue;
    }
    const current = firstString(
      option?.currentValue,
      option?.current_value,
      option?.value,
      option?.defaultValue,
      option?.default_value,
    );
    if (current) {
      return current;
    }
  }
  return "";
}

function configOptionsFromResult(result) {
  const direct = result?.configOptions || result?.config_options;
  if (Array.isArray(direct)) return direct;
  const nested =
    result?.session?.configOptions ||
    result?.session?.config_options ||
    result?.agent?.configOptions ||
    result?.agent?.config_options;
  return Array.isArray(nested) ? nested : [];
}

function configOptionIdentity(option) {
  return firstString(
    option?.configId,
    option?.config_id,
    option?.id,
    option?.key,
    option?.name,
    option?.label,
    option?.title
  ).toLowerCase();
}

function mergeConfigOptions(...sources) {
  const merged = new Map();
  let anonymousIndex = 0;
  for (const source of sources) {
    for (const option of asArray(source)) {
      const identity =
        configOptionIdentity(option) || `anonymous-${anonymousIndex++}`;
      merged.set(identity, option);
    }
  }
  return [...merged.values()];
}

function findModelConfigOption(configOptions) {
  for (const option of asArray(configOptions)) {
    const id = String(option?.id ?? option?.key ?? option?.name ?? "");
    const label = String(option?.label ?? option?.title ?? "").toLowerCase();
    if (id.toLowerCase().includes("model") || label.includes("model")) {
      return option;
    }
  }
  return null;
}

function configOptionValues(option) {
  const values = option?.options || option?.values || option?.choices;
  if (Array.isArray(values)) return values;
  if (values && typeof values === "object") {
    return Object.entries(values).map(([id, value]) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? { id, ...value }
        : { id, label: String(value) }
    );
  }
  return [];
}

function modelOptionRawValue(entry) {
  return firstString(
    entry?.id,
    entry?.value,
    entry?.name,
    entry?.model,
    entry?.label
  );
}

function normalizeModelOptionEntries(option) {
  const currentValue = firstString(
    option?.currentValue,
    option?.current_value,
    option?.value,
    option?.defaultValue,
    option?.default_value
  );
  return configOptionValues(option)
    .map((entry) => {
      const rawValue =
        typeof entry === "string" ? entry : modelOptionRawValue(entry);
      if (!rawValue) return null;
      return {
        rawValue,
        normalizedRawValue: rawValue.trim().toLowerCase(),
        canonicalModel: normalizeClaudeModel(rawValue),
        isDefault:
          entry?.isDefault === true ||
          entry?.is_default === true ||
          (currentValue &&
            rawValue.trim().toLowerCase() === currentValue.toLowerCase()),
      };
    })
    .filter(Boolean);
}

function resolveAcpModelConfigValue(configOptions, configuredModel) {
  const option = findModelConfigOption(configOptions);
  if (!option) {
    return {
      available: false,
      reason: "model_config_unavailable",
      model: configuredModel,
      configOptionId: "",
      value: "",
      values: [],
    };
  }
  const configOptionId =
    String(option.id ?? option.key ?? option.name ?? "model").trim() || "model";
  const configuredRaw = firstString(configuredModel);
  const canonicalModel =
    normalizeClaudeModel(configuredRaw) || getDefaultProviderModel("claude");
  const values = normalizeModelOptionEntries(option);
  if (!values.length) {
    return {
      available: true,
      reason: "model_config_without_enumerated_values",
      model: canonicalModel,
      configOptionId,
      value: configuredRaw || canonicalModel,
      values: [],
    };
  }
  const normalizedConfigured = configuredRaw.toLowerCase();
  const exact = values.find(
    (entry) => entry.normalizedRawValue === normalizedConfigured
  );
  if (exact) {
    return {
      available: true,
      reason: "exact_acp_model_value",
      model: canonicalModel,
      configOptionId,
      value: exact.rawValue,
      values,
    };
  }
  const defaultModel = getDefaultProviderModel("claude");
  if (canonicalModel === defaultModel) {
    const defaultEntry = values.find(
      (entry) =>
        entry.normalizedRawValue === "default" || entry.isDefault === true
    );
    if (defaultEntry) {
      return {
        available: true,
        reason: "canonical_default_to_acp_default",
        model: canonicalModel,
        configOptionId,
        value: defaultEntry.rawValue,
        values,
      };
    }
  }
  const canonicalMatch = values.find(
    (entry) => entry.canonicalModel === canonicalModel
  );
  if (canonicalMatch) {
    return {
      available: true,
      reason: "canonical_model_alias",
      model: canonicalModel,
      configOptionId,
      value: canonicalMatch.rawValue,
      values,
    };
  }
  return {
    available: false,
    reason: "model_config_value_unavailable",
    model: canonicalModel,
    configOptionId,
    value: "",
    values,
  };
}

function normalizeStopStatus(stopReason) {
  const normalized = String(stopReason ?? "").toLowerCase();
  if (!normalized) {
    return "completed";
  }
  if (["cancelled", "canceled", "interrupted"].includes(normalized)) {
    return "interrupted";
  }
  if (["error", "failed"].includes(normalized)) {
    return "error";
  }
  return "completed";
}

function isClaudeAcpPromptOutputEvent(event) {
  if (!event || typeof event !== "object") return false;
  const eventType = typeof event.type === "string" ? event.type.trim() : "";
  if (
    eventType === "message.assistant" ||
    eventType === "message.thinking" ||
    eventType === "tool.call" ||
    eventType === "tool.result" ||
    eventType === "tool.failure" ||
    eventType === "control.request" ||
    eventType === "control.outcome" ||
    eventType === "runtime.error" ||
    eventType === "session.exit"
  ) {
    return true;
  }
  return eventType.startsWith("tool.");
}

function isClaudeAcpPromptFinalOutputEvent(event) {
  if (!event || typeof event !== "object") return false;
  const eventType = typeof event.type === "string" ? event.type.trim() : "";
  if (eventType === "message.assistant") {
    return event.delta !== true;
  }
  return (
    eventType === "control.request" ||
    eventType === "control.outcome" ||
    eventType === "runtime.error" ||
    eventType === "session.exit"
  );
}

function isEmptyClaudeAcpToolInput(input) {
  if (input === null || input === undefined) return true;
  return (
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input).length === 0
  );
}

// P329: claude-agent-acp reports a streamed tool_use as `tool_call` with the
// input as it stands at content_block_start (`rawInput: {}`), then sends the
// input in later status-less `tool_call_update`s (one complete update in
// 0.44.0, one per completed top-level field in 0.93.0). The Host keeps only
// the first tool event of a run in Matrix and in its View-details file, so
// an empty call is held and its input updates are folded into it. Like
// Codex `item/started`, the call is then reported once, with its input,
// before the tool runs:
// - a call that has received input is released, in call order, at the next
//   other event (the bridge's end-of-message usage_update in practice);
// - a call still without input stays held through other events (a
//   usage_update can arrive mid-stream);
// - a tool event of a held call releases that call and the calls held
//   before it, in call order; a later call stays held, because the bridge
//   can start the next call before the previous call's result arrives;
// - a permission request or the end of the turn releases everything held;
// - a call whose first event already has input passes through unchanged.
export class ClaudeAcpToolCallInputCoalescer {
  constructor() {
    this.held = new Map();
  }

  consume(event) {
    if (!event || typeof event !== "object") return [];
    const callId = event.call_id;
    if (
      event.type === "tool.call" &&
      callId &&
      isEmptyClaudeAcpToolInput(event.input)
    ) {
      this.held.set(callId, { event, hasInput: false });
      return [];
    }
    if (
      event.type === "tool.update" &&
      event.update_kind === "input_refinement" &&
      this.held.has(callId)
    ) {
      if (!isEmptyClaudeAcpToolInput(event.input)) {
        const held = this.held.get(callId).event;
        this.held.set(callId, {
          event: { ...held, input: event.input, tool_input: event.input },
          hasInput: true,
        });
      }
      return [];
    }
    if (
      typeof event.type === "string" &&
      event.type.startsWith("tool.") &&
      this.held.has(callId)
    ) {
      return [...this.releaseThrough(callId), event];
    }
    return [...this.releaseCallsWithInput(), event];
  }

  releaseThrough(callId) {
    const events = [];
    for (const [heldId, entry] of this.held) {
      events.push(entry.event);
      this.held.delete(heldId);
      if (heldId === callId) break;
    }
    return events;
  }

  releaseCallsWithInput() {
    const events = [];
    for (const [callId, entry] of this.held) {
      if (!entry.hasInput) break;
      events.push(entry.event);
      this.held.delete(callId);
    }
    return events;
  }

  flush() {
    const events = [...this.held.values()].map((entry) => entry.event);
    this.held.clear();
    return events;
  }
}

function isClaudeAcpPromptAssistantOutputEvent(event) {
  if (!event || typeof event !== "object") return false;
  return typeof event.type === "string" && event.type.trim() === "message.assistant";
}

function isClaudeAcpAssistantSegmentBoundary(event) {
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

export class ClaudeAcpAssistantMessageAssembler {
  constructor() {
    this.activeSegment = null;
    this.segmentCountByMessageId = new Map();
  }

  consume(event) {
    if (!event || typeof event !== "object") return [];
    if (event.type === "message.thinking") return [];
    if (event.type === "message.assistant" && event.delta === true) {
      const text = textFromValue(event.text ?? event.content ?? event.body);
      if (!text) return [event];
      const providerMessageId = firstString(event.provider_message_id);
      const output = [];
      if (
        this.activeSegment &&
        providerMessageId !== this.activeSegment.providerMessageId
      ) {
        const confirmed = this.flush();
        if (confirmed) output.push(confirmed);
      }
      if (!this.activeSegment) {
        this.activeSegment = {
          providerMessageId,
          chunks: [],
          // P360 R2 (open prompt): a background subagent's message keeps its child session when confirmed.
          subagentSession: firstString(event.claude_subagent_session) || null,
        };
      }
      this.activeSegment.chunks.push(text);
      output.push(event);
      return output;
    }

    const output = [];
    if (event.type === "message.assistant" && event.delta !== true) {
      const providerMessageId = firstString(event.provider_message_id);
      if (
        this.activeSegment &&
        providerMessageId &&
        this.activeSegment.providerMessageId &&
        providerMessageId !== this.activeSegment.providerMessageId
      ) {
        const confirmed = this.flush();
        if (confirmed) output.push(confirmed);
      } else {
        this.activeSegment = null;
      }
      output.push(event);
      return output;
    }
    if (isClaudeAcpAssistantSegmentBoundary(event)) {
      const confirmed = this.flush();
      if (confirmed) output.push(confirmed);
    }
    output.push(event);
    return output;
  }

  flush() {
    const segment = this.activeSegment;
    this.activeSegment = null;
    if (!segment) return null;
    const text = segment.chunks.join("");
    if (!text) return null;
    const messageIdKey = segment.providerMessageId || "missing-provider-message-id";
    const segmentIndex = (this.segmentCountByMessageId.get(messageIdKey) || 0) + 1;
    this.segmentCountByMessageId.set(messageIdKey, segmentIndex);
    return {
      type: "message.assistant",
      text,
      ...(segment.providerMessageId
        ? { provider_message_id: segment.providerMessageId }
        : {}),
      acp_stream_aggregate: true,
      acp_stream_chunk_count: segment.chunks.length,
      acp_message_segment_index: segmentIndex,
      source_label: "claude_acp_confirmed_assistant_segment",
      ...(segment.subagentSession ? { claude_subagent_session: segment.subagentSession } : {}),
    };
  }
}

function isClaudeAcpSuccessfulPromptStatus(status) {
  const normalized = String(status ?? "").trim().toLowerCase();
  return normalized === "completed" || normalized === "complete" || normalized === "success";
}

function claudeAcpTracePath() {
  if (process.env.OYSTERUN_CLAUDE_ACP_TRACE === "0") return "";
  if (typeof process.env.OYSTERUN_CLAUDE_ACP_TRACE_PATH === "string") {
    const configured = process.env.OYSTERUN_CLAUDE_ACP_TRACE_PATH.trim();
    if (configured) return configured;
  }
  const configDir = process.env.OYSTERUN_CONFIG_DIR;
  if (!configDir) return "";
  return hostStoragePath(configDir, "operation_logs", "claude-acp-jsonrpc-trace.jsonl");
}

function redactAcpTraceText(value) {
  if (typeof value !== "string") return value;
  return {
    redacted: true,
    length: value.length,
  };
}

function compactAcpTraceValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactAcpTraceText(value);
  if (typeof value !== "object") return value;
  if (depth >= 4) {
    return Array.isArray(value)
      ? { type: "array", length: value.length }
      : { type: "object", keys: Object.keys(value).slice(0, 20) };
  }
  if (Array.isArray(value)) {
    return {
      type: "array",
      length: value.length,
      items: value.slice(0, 4).map((entry) => compactAcpTraceValue(entry, depth + 1)),
    };
  }
  const output = {};
  for (const [key, entry] of Object.entries(value)) {
    if (/token|secret|password|credential|authorization/i.test(key)) {
      output[key] = "[redacted]";
      continue;
    }
    if (/text|content|result|output|stdout|stderr|thinking/i.test(key)) {
      output[key] = redactAcpTraceText(
        typeof entry === "string" ? entry : stableJson(entry)
      );
      continue;
    }
    output[key] = compactAcpTraceValue(entry, depth + 1);
  }
  return output;
}

function summarizeAcpTraceMessage(message) {
  if (!message || typeof message !== "object") return message;
  const params = message.params && typeof message.params === "object" ? message.params : null;
  const update = params?.update && typeof params.update === "object" ? params.update : null;
  return compactObject({
    id: message.id,
    method: message.method,
    has_result: Object.prototype.hasOwnProperty.call(message, "result"),
    has_error: Object.prototype.hasOwnProperty.call(message, "error"),
    session_id: params?.sessionId,
    update_type: update?.sessionUpdate || update?.type || update?.kind,
    update: update ? compactAcpTraceValue(update) : undefined,
    result: message.result ? compactAcpTraceValue(message.result) : undefined,
    error: message.error ? compactAcpTraceValue(message.error) : undefined,
  });
}

function appendClaudeAcpTrace(direction, message) {
  const tracePath = claudeAcpTracePath();
  if (!tracePath) return;
  try {
    mkdirSync(dirname(tracePath), { recursive: true });
    appendFileSync(
      tracePath,
      `${JSON.stringify({
        at: new Date().toISOString(),
        pid: process.pid,
        direction,
        message: summarizeAcpTraceMessage(message),
      })}\n`
    );
  } catch {
    // Trace must never affect provider delivery.
  }
}

let claudeAcpRawTraceSequence = 0;
let claudeAcpRawTraceWriteErrorReported = false;

function claudeAcpRawTracePath() {
  if (process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE !== "1") return "";
  if (typeof process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE_PATH === "string") {
    const configured = process.env.OYSTERUN_CLAUDE_ACP_RAW_TRACE_PATH.trim();
    if (configured) return configured;
  }
  const configDir = process.env.OYSTERUN_CONFIG_DIR;
  if (!configDir) return "";
  return hostStoragePath(configDir, "operation_logs", "claude-acp-raw-events.jsonl");
}

export function appendClaudeAcpRawInboundTrace(message) {
  const tracePath = claudeAcpRawTracePath();
  if (!tracePath) return;
  try {
    mkdirSync(dirname(tracePath), { recursive: true, mode: 0o700 });
    appendFileSync(
      tracePath,
      `${JSON.stringify({
        at: new Date().toISOString(),
        pid: process.pid,
        sequence: ++claudeAcpRawTraceSequence,
        direction: "in",
        message,
      })}\n`,
      { encoding: "utf8", mode: 0o600 }
    );
    chmodSync(tracePath, 0o600);
  } catch (error) {
    if (!claudeAcpRawTraceWriteErrorReported) {
      claudeAcpRawTraceWriteErrorReported = true;
      console.warn(
        `[claude-acp] raw trace write failed: ${error?.message || String(error)}`
      );
    }
  }
}

function normalizePermissionOptions(options) {
  return asArray(options)
    .map((option, index) => {
      const id = firstString(option?.optionId, option?.id, option?.kind, option?.label) || `option-${index + 1}`;
      const label = firstString(option?.label, option?.name, option?.kind, id) || id;
      const kind = firstString(option?.kind, option?.type, id).toLowerCase();
      return {
        id,
        option_id: id,
        label,
        kind,
        raw: option,
      };
    })
    .filter((option) => option.id);
}

// P348 R1: pick by ACP `kind`, never by order or id text. Bridge 0.44.0 lists
// allow_always first (`allow_always`, `allow`, `reject`), 0.93.0 allow_once
// first (`allow-once`, `allow-with-updates`, `reject`). An allow is always
// allow_once; no matching kind returns null.
export function selectPermissionOption(options, allow) {
  const normalized = normalizePermissionOptions(options);
  if (!normalized.length) {
    return allow ? "allow" : "deny";
  }
  const kinds = allow ? ["allow_once"] : ["reject_once", "reject_always"];
  for (const kind of kinds) {
    const option = normalized.find((candidate) => candidate.raw?.kind === kind);
    if (option) return option.id;
  }
  return null;
}

function collectAllowedDirectories({ cwd, workspacePolicy, assetReadablePaths } = {}) {
  const directories = new Set();
  const maybeAdd = (value) => {
    const candidate = typeof value === "string" ? value : value?.path ?? value?.value ?? value?.raw;
    if (!candidate || typeof candidate !== "string") {
      return;
    }
    directories.add(resolve(candidate));
  };
  if (!isWorkspaceAllowedPathPolicyDisabled(workspacePolicy)) {
    for (const entry of asArray(workspacePolicy?.allowedPaths ?? workspacePolicy?.allowed_paths)) {
      maybeAdd(entry);
    }
  }
  for (const entry of asArray(assetReadablePaths)) {
    maybeAdd(entry);
  }
  if (cwd) {
    directories.delete(resolve(cwd));
  }
  return [...directories];
}

function withTimeout(promise, timeoutMs, label, errorCode = "claude_acp_timeout") {
  if (!timeoutMs || timeoutMs <= 0) {
    return promise;
  }
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`${label} timed out after ${timeoutMs}ms`);
        error.code = errorCode;
        error.data = { timeout_ms: timeoutMs };
        reject(error);
      }, timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

// P339: Claude replays the whole saved conversation during session/load before it answers, so the
// load fails only after `idleMs` with no inbound progress, however long it runs in total.
function withProgressTimeout(promise, idleMs, getLastProgressAt, label, errorCode) {
  if (!idleMs || idleMs <= 0) {
    return promise;
  }
  const startedAt = performance.now();
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      const check = () => {
        const now = performance.now();
        const idle = now - Math.max(startedAt, getLastProgressAt());
        if (idle < idleMs) {
          timer = setTimeout(check, idleMs - idle);
          timer.unref?.();
          return;
        }
        const error = new Error(`${label} timed out after ${idleMs}ms without progress`);
        error.code = errorCode;
        error.data = {
          timeout_ms: idleMs,
          idle_ms: Math.round(idle),
          elapsed_ms: Math.round(now - startedAt),
        };
        reject(error);
      };
      timer = setTimeout(check, idleMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

// P327: Claude's own report of its permission mode (current_mode_update, or the "mode" option of
// config_option_update that claude-agent-acp sends after session/set_mode).
function claudeReportedModeId(update) {
  if (update?.sessionUpdate === "current_mode_update") {
    return typeof update.currentModeId === "string" ? update.currentModeId : null;
  }
  if (update?.sessionUpdate === "config_option_update") {
    const mode = asArray(update.configOptions).find((option) => option?.id === "mode");
    return typeof mode?.currentValue === "string" ? mode.currentValue : null;
  }
  return null;
}

function readinessStageErrorCode(stage) {
  return `claude_acp_${String(stage).replaceAll("/", "_")}_timeout`;
}

function roundedDurationMs(startedAt) {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function describeError(error) {
  if (!error) {
    return { message: "unknown error" };
  }
  return compactObject({
    code: error.code,
    message: error.message ?? String(error),
    rpc_method: error.rpc_method,
    request_id: error.request_id,
    data: error.data,
    stack: error.stack,
  });
}

function formatExitCode(code, signal) {
  const codeText =
    code === undefined || code === null || String(code).trim() === ""
      ? "none"
      : String(code).trim();
  const signalText =
    signal === undefined || signal === null || String(signal).trim() === ""
      ? "none"
      : String(signal).trim();
  return `code=${codeText}, signal=${signalText}`;
}

function buildClaudeAcpExitDiagnostic(session, code, signal) {
  const afterSessionStart = Boolean(session.providerSessionId);
  const beforeChatTurn = session._promptEverSent !== true;
  const earlyExit = !session.stopping && afterSessionStart;
  const reason = earlyExit
    ? beforeChatTurn
      ? "claude_acp_provider_exited_after_session_start_before_chat_turn"
      : "claude_acp_provider_exited_before_turn_completion"
    : session.stopping
    ? "claude_acp_provider_stopped"
    : "claude_acp_provider_exited";
  const summary = earlyExit
    ? beforeChatTurn
      ? `Claude ACP provider exited after session start before a chat turn was available (${formatExitCode(code, signal)})`
      : `Claude ACP provider exited before the active turn completed (${formatExitCode(code, signal)})`
    : `Claude ACP provider exited (${formatExitCode(code, signal)})`;
  return compactObject({
    reason,
    early_exit: earlyExit,
    after_session_start: afterSessionStart,
    before_chat_turn: beforeChatTurn,
    code,
    signal,
    provider_session_id: session.providerSessionId || null,
    provider_resume_id: session.providerResumeId || session.providerSessionId || null,
    runner_source: session.runnerResolution?.runner_source,
    claude_auth_source: session.claudeCliResolution?.source,
    last_runtime_error: session.lastRuntimeError,
    summary,
  });
}

class JsonRpcLineClient {
  constructor({ proc, onInbound, onNotification, onRequest, onRuntimeError }) {
    this.proc = proc;
    guardProviderChildStdin(proc, "claude");
    this.onInbound = onInbound;
    this.onNotification = onNotification;
    this.onRequest = onRequest;
    this.onRuntimeError = onRuntimeError;
    this.nextId = 1;
    this.pending = new Map();
    this.lines = new ProviderStdoutLines((line) => {
      const trimmed = line.trim();
      if (trimmed) this.handleLine(trimmed);
    });
    this.closed = false;
    this.expectedClose = false;
    this.processClosed = false;
    proc.stdout?.setEncoding?.("utf8");
    proc.stdout?.on("data", (chunk) => this.handleChunk(chunk));
    proc.on?.("exit", () => this.handleProcessClosed("exited"));
    proc.on?.("close", () => this.handleProcessClosed("closed"));
  }

  handleChunk(chunk) {
    this.lines.push(String(chunk ?? ""));
  }

  handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      this.onRuntimeError?.(new Error(`Invalid Claude ACP JSON-RPC line: ${error.message}`), { line });
      return;
    }
    // P348 R1: bridge 0.75+ pushes `_auth/status_update` with the account
    // email, organization and plan. Drop it before any trace, notice, Matrix
    // row or log; it only counts as inbound liveness.
    if (message?.method === CLAUDE_ACP_AUTH_STATUS_UPDATE_METHOD) {
      this.onInbound?.(message);
      return;
    }
    appendClaudeAcpRawInboundTrace(message);
    appendClaudeAcpTrace("in", message);
    this.onInbound?.(message);
    if (Object.prototype.hasOwnProperty.call(message, "id") && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        this.onRuntimeError?.(new Error(`Unexpected Claude ACP response id ${message.id}`), { message });
        return;
      }
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message ?? "Claude ACP request failed");
        error.code = message.error.code;
        error.data = message.error.data;
        error.rpc_method = pending.method;
        error.request_id = message.id;
        pending.reject(error);
        return;
      }
      pending.resolve(message.result);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(message, "id") && message.method) {
      this.onRequest?.(message);
      return;
    }
    if (message.method) {
      this.onNotification?.(message);
      return;
    }
    this.onRuntimeError?.(new Error("Unsupported Claude ACP JSON-RPC message"), { message });
  }

  request(method, params = {}) {
    if (this.closed) {
      return Promise.reject(new Error("Claude ACP JSON-RPC client is closed"));
    }
    const id = this.nextId++;
    const payload = { jsonrpc: JSONRPC_VERSION, id, method, params };
    const promise = new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { id, resolve: resolvePromise, reject: rejectPromise, method });
    });
    this.write(payload);
    return promise;
  }

  notify(method, params = {}) {
    if (!this.closed) {
      this.write({ jsonrpc: JSONRPC_VERSION, method, params });
    }
  }

  respond(id, result = {}) {
    if (!this.closed) {
      this.write({ jsonrpc: JSONRPC_VERSION, id, result });
    }
  }

  reject(id, code, message, data) {
    if (!this.closed) {
      this.write({ jsonrpc: JSONRPC_VERSION, id, error: compactObject({ code, message, data }) });
    }
  }

  write(payload) {
    appendClaudeAcpTrace("out", payload);
    this.proc.stdin?.write(`${JSON.stringify(payload)}\n`);
  }

  close() {
    this.closed = true;
    this.rejectAll(new Error("Claude ACP JSON-RPC client closed"));
  }

  expectClose() {
    this.expectedClose = true;
  }

  handleProcessClosed(kind) {
    if (this.processClosed) {
      return;
    }
    this.processClosed = true;
    if (this.expectedClose) {
      this.pending.clear();
      return;
    }
    this.rejectAll(new Error(`Claude ACP runner ${kind} before completing pending requests`));
  }

  rejectAll(error) {
    if (!this.pending.size) {
      return;
    }
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      const pendingError = new Error(error.message ?? String(error));
      pendingError.code = error.code;
      pendingError.data = error.data;
      pendingError.rpc_method = entry.method;
      pendingError.request_id = entry.id;
      entry.reject(pendingError);
    }
  }
}

export function normalizeClaudeSessionUpdate(params) {
  const update = params?.update ?? params?.sessionUpdate ?? params;
  if (!update || typeof update !== "object") {
    return [];
  }
  const type = update.sessionUpdate ?? update.type ?? update.kind;
  const events = [];
  if (type === "agent_message_chunk") {
    const text = textFromValue(update.content ?? update.delta ?? update.text);
    if (text) {
      events.push({
        type: "message.assistant",
        text,
        delta: true,
        ...acpProviderMessageMetadata(update),
      });
    }
    return events;
  }
  if (type === "agent_message" || type === "agent_message_complete") {
    const text = textFromValue(update.content ?? update.message ?? update.text);
    if (text) {
      events.push({
        type: "message.assistant",
        text,
        ...acpProviderMessageMetadata(update),
      });
    }
    return events;
  }
  if (type === "agent_thought_chunk") {
    return [];
  }
  if (type === "user_message_chunk") {
    const text = textFromValue(update.content ?? update.delta ?? update.text);
    if (text) {
      events.push({
        type: "message.user.echo",
        text,
        delta: true,
        ...acpProviderMessageMetadata(update),
      });
    }
    return events;
  }
  if (type === "tool_call") {
    const callId = update.toolCallId ?? update.tool_call_id ?? update.id ?? update.callId;
    const toolName = acpClaudeToolName(update);
    const input = acpToolInput(update);
    events.push({
      type: "tool.call",
      call_id: callId,
      tool_call_id: callId,
      name: toolName,
      tool_name: toolName,
      input,
      tool_input: input,
      status: update.status ?? "pending",
      ...acpProviderMessageMetadata(update),
    });
    return events;
  }
  if (type === "tool_call_update") {
    const callId = update.toolCallId ?? update.tool_call_id ?? update.id ?? update.callId;
    const status = firstString(update.status, update.state);
    const toolName = acpClaudeToolName(update);
    const input = acpToolInput(update);
    const content = acpToolContent(update);
    const text = textFromValue(content);
    const normalizedStatus = status.toLowerCase();
    const terminal = ACP_TERMINAL_TOOL_STATUSES.has(normalizedStatus);
    if (terminal) {
      const isError = ACP_ERROR_TOOL_STATUSES.has(normalizedStatus);
      events.push({
        type: "tool.result",
        call_id: callId,
        tool_call_id: callId,
        name: toolName,
        tool_name: toolName,
        output: text,
        content,
        tool_content: content ?? text,
        status: status || "updated",
        is_error: isError,
        ...acpProviderMessageMetadata(update),
      });
      return events;
    }
    events.push({
      type: "tool.update",
      call_id: callId,
      tool_call_id: callId,
      name: toolName,
      tool_name: toolName,
      input,
      tool_input: input,
      content,
      tool_content: content,
      update_kind: input
        ? "input_refinement"
        : content !== null && content !== undefined
        ? "output_delta"
        : "progress",
      status: status || "updated",
      ...acpProviderMessageMetadata(update),
    });
    return events;
  }
  // P348: a child session's announcement and its prompt; the background work panel shows them.
  if (type === "subagent_update" || type === "session_message") {
    return events;
  }
  if (type === "plan" || type === "plan_update" || type === "plan_removed") {
    events.push({ type: "session.notice", subtype: "plan", data: update });
    return events;
  }
  if (
    type === "available_commands_update" ||
    type === "current_mode_update" ||
    type === "config_option_update" ||
    type === "session_info_update" ||
    type === "usage_update"
  ) {
    events.push({ type: "session.notice", subtype: type, data: update });
    return events;
  }
  events.push({ type: "session.notice", subtype: "acp_update", data: update });
  return events;
}

function extractToolCallPayload(toolCall) {
  if (!toolCall || typeof toolCall !== "object") {
    return {};
  }
  return compactObject({
    tool_name: firstString(toolCall.title, toolCall.name, toolCall.kind, toolCall.type, "tool"),
    tool_call_id: toolCall.toolCallId ?? toolCall.id ?? toolCall.callId,
    input: toolCall.rawInput ?? toolCall.input ?? toolCall.content ?? null,
  });
}

function normalizePermissionRequest(message) {
  const params = message?.params ?? {};
  const requestId = String(message?.id ?? params.requestId ?? params.request_id ?? "");
  const toolCall = params.toolCall ?? params.tool_call ?? {};
  const options = normalizePermissionOptions(params.options);
  return {
    type: "control.request",
    request_id: requestId,
    subtype: "can_use_tool",
    tool_name: firstString(toolCall.title, toolCall.name, toolCall.kind, toolCall.type, "tool"),
    payload: compactObject({
      subtype: "can_use_tool",
      request_id: requestId,
      options,
      ...extractToolCallPayload(toolCall),
      tool_call: toolCall,
      raw_request: params,
    }),
  };
}

function isPathSensitiveTool(toolName) {
  return /write|edit|patch|delete|remove|move|rename|mkdir|touch|chmod|chown|cp|copy|mv|rm|bash|shell|command/i.test(
    String(toolName ?? ""),
  );
}

function extractCandidatePaths(value, output = []) {
  if (!value) {
    return output;
  }
  if (typeof value === "string") {
    const pathPattern = /(?:^|\s|["'`])((?:\.{1,2}|\/|~\/)[^\s"'`),;]+)/g;
    let match;
    while ((match = pathPattern.exec(value))) {
      output.push(match[1]);
    }
    return output;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      extractCandidatePaths(entry, output);
    }
    return output;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (/path|file|dir|cwd|target|source/i.test(key)) {
        extractCandidatePaths(entry, output);
      }
    }
  }
  return output;
}

function resolvePathForPolicy(candidate, cwd) {
  if (!candidate || typeof candidate !== "string") {
    return "";
  }
  const expanded = candidate.startsWith("~/") ? join(process.env.HOME ?? "", candidate.slice(2)) : candidate;
  return resolve(cwd || process.cwd(), expanded);
}

function normalizePathForCompare(pathValue) {
  if (!pathValue) {
    return "";
  }
  try {
    return realpathSync(pathValue);
  } catch {
    try {
      return join(realpathSync(dirname(pathValue)), basename(pathValue));
    } catch {
      // Fall through to lexical normalization when no existing parent is available.
    }
    return normalize(pathValue);
  }
}

function isInsidePath(candidate, allowedPath) {
  const normalizedCandidate = normalizePathForCompare(candidate);
  const normalizedAllowed = normalizePathForCompare(allowedPath);
  return normalizedCandidate === normalizedAllowed || normalizedCandidate.startsWith(`${normalizedAllowed}/`);
}

function isWritablePath(pathValue) {
  try {
    const stat = statSync(pathValue);
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
}

// Stand-in session objects in tests are built without the constructor, so
// the coalescer is created lazily (same pattern as getPendingControlMap).
function getToolCallInputCoalescer(session) {
  if (!(session.toolCallInputCoalescer instanceof ClaudeAcpToolCallInputCoalescer)) {
    session.toolCallInputCoalescer = new ClaudeAcpToolCallInputCoalescer();
  }
  return session.toolCallInputCoalescer;
}

function releaseHeldClaudeToolCalls(session) {
  const held = session.toolCallInputCoalescer?.flush?.() ?? [];
  if (held.length === 0) return;
  ClaudeCodeSession.prototype.deliverNormalizedEvents.call(
    session,
    held,
    "tool_call",
    true
  );
}

function getPendingControlMap(session) {
  if (session.pendingControls instanceof Map) {
    return session.pendingControls;
  }
  if (session._pendingControls instanceof Map) {
    return session._pendingControls;
  }
  session.pendingControls = new Map();
  return session.pendingControls;
}

function getPermissionSuggestionState(session) {
  if (session._permissionSuggestionState) {
    return session._permissionSuggestionState;
  }
  session._permissionSuggestionState = { acceptEdits: false, addedDirectories: [] };
  return session._permissionSuggestionState;
}

function isAgentFilePath(pathValue) {
  const normalized = normalize(String(pathValue ?? ""));
  if (!normalized) {
    return false;
  }
  const name = basename(normalized);
  return (
    normalized.includes("/.claude/") ||
    normalized.includes("\\.claude\\") ||
    name === "CLAUDE.md" ||
    name === "AGENTS.md"
  );
}

function hasSensitiveAgentFile(payload, cwd) {
  const candidatePaths = extractCandidatePaths(payload?.input ?? payload?.tool_call ?? payload?.raw_request ?? payload);
  return candidatePaths.some((candidate) => isAgentFilePath(resolvePathForPolicy(candidate, cwd)));
}

function normalizeAllowedPathEntries(entries) {
  return asArray(entries)
    .map((entry) => {
      const candidate = typeof entry === "string" ? entry : entry?.path ?? entry?.value ?? entry?.raw;
      return candidate ? resolve(String(candidate)) : "";
    })
    .filter(Boolean);
}

function writeAcpPermissionResponse(session, rpcId, outcome) {
  if (session.rpc?.respond) {
    session.rpc.respond(rpcId, { outcome });
    return;
  }
  session.proc?.stdin?.write?.(`${JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: rpcId, result: { outcome } })}\n`);
}

function normalizeLegacyMessage(session, message) {
  if (message.type === "system" && message.subtype === "init") {
    const providerSessionId = message.session_id ?? message.sessionId;
    session.providerSessionId = providerSessionId;
    session.providerResumeId = providerSessionId;
    session.permissionMode = message.permissionMode ?? session.permissionMode;
    session.cwd = message.cwd ?? session.cwd;
    session.toolsCount = asArray(message.tools).length;
    return [
      {
        type: "session.ready",
        provider: session.provider ?? "claude",
        provider_session_id: providerSessionId,
        provider_resume_id: providerSessionId,
        model: message.model ?? session.model ?? null,
        permissionMode: session.permissionMode,
        cwd: session.cwd,
        toolsCount: session.toolsCount,
      },
    ];
  }
  if (message.type === "system" && message.subtype === "status") {
    if (message.permissionMode) {
      session.permissionMode = message.permissionMode;
      return [
        {
          type: "session.notice",
          subtype: "permission_mode.updated",
          payload: { permissionMode: message.permissionMode },
        },
      ];
    }
    return [{ type: "session.notice", subtype: "status", payload: message }];
  }
  if (message.type === "assistant") {
    const events = [];
    for (const block of asArray(message.message?.content ?? message.content)) {
      if (block?.type === "thinking") {
        continue;
      } else if (block?.type === "text") {
        const text = String(block.text ?? "").trim();
        if (text) {
          events.push({ type: "message.assistant", text });
        }
      } else if (block?.type === "tool_use") {
        events.push({
          type: "tool.call",
          call_id: block.id,
          name: block.name,
          input: block.input ?? null,
        });
      }
    }
    return events;
  }
  if (message.type === "user") {
    const events = [];
    for (const block of asArray(message.message?.content ?? message.content)) {
      if (block?.type === "tool_result") {
        events.push({
          type: "tool.result",
          provider: session.provider ?? "claude",
          call_id: block.tool_use_id ?? block.toolCallId,
          content: block.content,
          output: block.content,
          is_error: block.is_error === true,
        });
      }
    }
    return events;
  }
  if (message.type === "control_request") {
    const request = message.request ?? {};
    const requestId = String(message.request_id ?? message.requestId ?? "");
    const event = {
      type: "control.request",
      request_id: requestId,
      subtype: request.subtype ?? "can_use_tool",
      tool_name: request.tool_name ?? request.toolName ?? request.name,
      sensitive: hasSensitiveAgentFile(request, session.cwd),
      payload: {
        ...request,
        request_id: requestId,
      },
    };
    const pendingMap = getPendingControlMap(session);
    const autoApproval = session.shouldAutoApproveControlRequest?.(request);
    if (autoApproval) {
      const optionId = selectPermissionOption(request.options, true) || "allow";
      writeAcpPermissionResponse(session, requestId, { outcome: "selected", optionId });
      return [
        {
          type: "session.notice",
          subtype: "control.auto_allowed",
          request_id: requestId,
          reason: autoApproval.reason,
        },
      ];
    }
    pendingMap.set(requestId, {
      rpcId: requestId,
      event,
      options: request.options ?? [{ id: "allow", kind: "allow_once" }, { id: "deny", kind: "reject_once" }],
    });
    return [event];
  }
  if (message.type === "result") {
    return [
      {
        type: "turn.completed",
        status: "completed",
        usage: message.usage ?? null,
      },
    ];
  }
  return [];
}

// P326: Claude ACP answers session/load for a conversation it never wrote with JSON-RPC
// resource-not-found (-32002) naming that exact session id. Any other load failure stays a failure.
export function isClaudeAcpConversationMissing(error, resumeSessionId) {
  return (
    Boolean(resumeSessionId) &&
    error?.rpc_method === "session/load" &&
    error?.code === -32002 &&
    String(error?.message || "").includes(resumeSessionId)
  );
}

export class ClaudeCodeSession extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.id = options.sessionId || options.id || "";
    this.agentId = options.agentId || "";
    this.cwd = options.cwd || process.cwd();
    this.model = options.model || "";
    this.reasoningEffort = options.reasoningEffort || "auto";
    this.reasoningEffortSource = options.reasoningEffortSource || null;
    this.permissionMode = options.permissionMode || "default";
    this.sessionName = options.sessionName || "";
    this.resumeSessionId = options.resumeSessionId || "";
    // P326: set only by a Host restore whose own transcript holds no user message for this
    // Session. Claude then also has to answer "no conversation" for this exact id before the
    // restore starts a fresh conversation instead of failing.
    this.startFreshIfProviderConversationMissing =
      options.startFreshIfProviderConversationMissing === true;
    this.providerConversationStartedFresh = null;
    // P327: what Claude itself reports for the permission mode when the Session is "grant all".
    this.providerPermissionMode = null;
    this.providerCurrentModeId = null;
    this.readinessTimeoutMs =
      options.readinessTimeoutMs ??
      options.bootstrapTimeoutMs ??
      DEFAULT_READINESS_TIMEOUT_MS;
    this.readinessTotalLimitMs =
      options.readinessTotalLimitMs ?? DEFAULT_READINESS_TOTAL_LIMIT_MS;
    this.initializeTimeoutMs =
      options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS;
    this.sessionTimeoutMs =
      options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;
    this.modelTimeoutMs = options.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
    this.spawnFn = options.spawnFn || spawn;
    this.resolveRunnerFn = options.resolveRunnerFn || resolveManagedClaudeAcpRunner;
    this.resolveClaudeCliAuthCommandFn = options.resolveClaudeCliAuthCommandFn || resolveClaudeCliAuthCommand;
    this.hostServiceDir = options.hostServiceDir || HOST_SERVICE_DIR;
    this.runtimeEnv =
      options.runtimeEnv && typeof options.runtimeEnv === "object" && !Array.isArray(options.runtimeEnv)
        ? { ...options.runtimeEnv }
        : {};
    this.provider = "claude";
    // P760: Oysterun asks Claude to record folder trust (workspaceTrust in buildSessionParams).
    this.providerTrustRequest = "provider_records";
    this.capabilities = { interactiveSession: true, resume: true };
    this.providerSessionId = "";
    this.providerResumeId = "";
    this.configOptions = [];
    this.appliedModelConfig = null;
    this.appliedReasoningEffortConfig = null;
    this.queue = [];
    this.pendingControls = new Map();
    this.activePromptCount = 0;
    this.activePromptState = null;
    // P348: background task list of this process (reset per process), the turn Claude started by itself, and
    // the model cycle (prompt or Claude's own) currently producing output.
    this.backgroundTasks = [];
    this.claudeTaskDetails = new Map();
    this.claudeStoppedTasks = new Map();
    this.claudeToolInputs = new Map();
    this.claudeChildSessions = new Set();
    // P360 R2 (open prompt): the prompt that was open when each background subagent was announced.
    this.claudeChildPrompts = new Map();
    // P360: the starting tool call of each running task by its run id, and the tool calls of tasks whose
    // notification arrived while no prompt was open (Claude's own turn reports them).
    this.claudeRunToolUses = new Map();
    this.claudeNotifiedToolUses = new Set();
    // P360: the Session's own background tasks are listed by background_tasks_changed. A subagent's inner tool
    // call also gets task_started/task_notification but is never listed (probe 20261021): it is not a reported
    // task of the Session. A task this process never saw start (a report after a Host restart) still counts.
    this.claudeListedTaskIds = new Set();
    this.claudeStartedTaskIds = new Set();
    // P435: only this Session's foreground ACP tool calls can keep its model
    // cycle open. Child-session tools are deliberately excluded.
    this.claudeOpenToolCalls = new Set();
    this.claudeTurn = null;
    this.claudeCycle = null;
    this.claudeModelUsageCumulative = null;
    this.claudeQuietTimer = null;
    this._promptEverSent = false;
    this.lastRuntimeError = null;
    this.readinessStageTimings = {};
    this.readinessStartedAt = performance.now();
    // P339: last inbound ACP message, and time spent in a progress-bounded stage (session/load).
    this.lastInboundAt = 0;
    this.progressStageStartedAt = null;
    this.progressStageMs = 0;
    // P339: true while session/load replays the saved conversation; its events are history, not new use.
    this.historyReplayActive = false;
    this.readinessSettled = false;
    this.readinessPromise = new Promise((resolvePromise, rejectPromise) => {
      this.resolveReadinessPromise = resolvePromise;
      this.rejectReadinessPromise = rejectPromise;
    });
    this.readinessPromise.catch(() => {});
    this.ready = false;
    this.alive = false;
    this.stopping = false;
    this.start();
  }

  start() {
    let runnerResolution;
    let claudeCliResolution;
    try {
      runnerResolution =
        this.options.runnerResolution ??
        this.resolveRunnerFn({
          hostServiceDir: this.hostServiceDir,
          packageRootDir: this.options.packageRootDir,
          runnerPath: this.options.runnerPath,
        });
      claudeCliResolution =
        this.options.claudeCliResolution ??
        this.resolveClaudeCliAuthCommandFn({
          command: this.options.authCommand || this.options.command || "claude",
          hostServiceDir: this.hostServiceDir,
        });
    } catch (error) {
      this.emitRuntimeError(error, { phase: "resolve" });
      this.rejectReadiness(error);
      return;
    }
    const env = {
      ...process.env,
      ...(this.options.env || {}),
      ...this.runtimeEnv,
      OPENAB_AGENT_COMMAND: claudeCliResolution.resolved_command,
      CLAUDE_CODE_EXECUTABLE: claudeCliResolution.resolved_command,
    };
    let proc;
    try {
      // P758: the bridge is Oysterun's own `#!/usr/bin/env node` script (engines
      // node >= 22). It runs on Oysterun's Node, the one running this Host,
      // whatever node comes first on the user's Session PATH.
      proc = this.spawnFn(process.execPath, [runnerResolution.runner_path], {
        cwd: this.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      error.code ||= "claude_acp_process_spawn_failed";
      this.emitRuntimeError(error, { phase: "process_spawn" });
      this.rejectReadiness(error);
      return;
    }
    this.proc = proc;
    guardProviderChildStdin(proc, "claude");
    this.runnerResolution = runnerResolution;
    this.claudeCliResolution = claudeCliResolution;
    this.alive = true;
    this.rpc = new JsonRpcLineClient({
      proc,
      onInbound: () => {
        this.lastInboundAt = performance.now();
      },
      onNotification: (message) => this.handleNotification(message),
      onRequest: (message) => this.handleAgentRequest(message),
      onRuntimeError: (error, context) => this.emitRuntimeError(error, context),
    });
    proc.stderr?.setEncoding?.("utf8");
    proc.stderr?.on("data", (chunk) => {
      this.emit("stderr", String(chunk ?? ""));
      this.emit("event", { type: "runtime.stderr", text: String(chunk ?? "") });
    });
    proc.on?.("error", (error) => {
      error.code ||= "claude_acp_process_error";
      this.emitRuntimeError(error, { phase: "process" });
      this.rejectReadiness(error);
    });
    proc.on?.("exit", (code, signal) => this.handleProcessExit(code, signal));
    this.bootstrapPromise = this.withReadinessLimit(this.bootstrap());
    this.bootstrapPromise.then(
      (result) => this.resolveReadiness(result),
      (error) => {
        this.emitRuntimeError(error, {
          phase: error?.readiness_stage || "readiness",
          readiness_stage_timings: this.readinessStageTimings,
          readiness_total_ms: roundedDurationMs(this.readinessStartedAt),
        });
        this.rejectReadiness(error);
        this.stop();
      }
    );
  }

  async reconcileCallbackAcceptance(text) {
    if (!this.ready || !this.resumeSessionId || this.providerConversationStartedFresh) {
      return { status: "unknown", reason: "claude_restored_history_unavailable" };
    }
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const info = await sdk.getSessionInfo(this.providerSessionId, { dir: this.cwd });
    if (info?.sessionId !== this.providerSessionId) return { status: "unknown", reason: "claude_history_not_found" };
    const messages = await sdk.getSessionMessages(this.providerSessionId, { dir: this.cwd, includeSystemMessages: true });
    return classifyClaudeCallbackReplay(messages, text, { sessionId: this.providerSessionId, complete: true });
  }

  async bootstrap() {
    const initializeResult = await this.runReadinessStage(
      "initialize",
      () =>
        this.rpc.request("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientInfo: {
            name: "Oysterun Host",
            version: "routec-p106",
          },
          capabilities: {
            fs: {
              readTextFile: false,
              writeTextFile: false,
            },
            terminal: false,
          },
          clientCapabilities: CLAUDE_CLIENT_CAPABILITIES,
        }),
      this.initializeTimeoutMs
    );
    this.agentCapabilities = initializeResult?.capabilities ?? {};
    this.rpc.notify("initialized", {});
    const baseParams = this.buildSessionParams();
    let sessionMethod = this.resumeSessionId ? "session/load" : "session/new";
    let sessionResult;
    try {
      sessionResult = await this.runReadinessStage(
        sessionMethod,
        () =>
          this.resumeSessionId
            ? this.rpc.request("session/load", {
                ...baseParams,
                sessionId: this.resumeSessionId,
              })
            : this.rpc.request("session/new", baseParams),
        this.sessionTimeoutMs,
        { progressBounded: sessionMethod === "session/load" }
      );
    } catch (error) {
      if (
        !this.startFreshIfProviderConversationMissing ||
        !isClaudeAcpConversationMissing(error, this.resumeSessionId)
      ) {
        throw error;
      }
      this.providerConversationStartedFresh = {
        reason: "no_provider_conversation",
        previous_provider_resume_id: this.resumeSessionId,
      };
      sessionMethod = "session/new";
      sessionResult = await this.runReadinessStage(
        sessionMethod,
        () => this.rpc.request("session/new", baseParams),
        this.sessionTimeoutMs
      );
    }
    this.providerSessionId = sessionResult?.sessionId || this.resumeSessionId;
    this.providerResumeId = this.providerSessionId;
    this.configOptions = mergeConfigOptions(
      configOptionsFromResult(initializeResult),
      configOptionsFromResult(sessionResult)
    );
    if (!this.providerSessionId) {
      const error = new Error("Claude ACP session did not return a sessionId");
      error.code = "claude_acp_session_id_missing";
      error.readiness_stage = sessionMethod;
      throw error;
    }
    if (this.model) {
      await this.runReadinessStage(
        "model",
        () => this.applyConfiguredModel(),
        this.modelTimeoutMs
      );
    }
    if (this.reasoningEffort) {
      await this.runReadinessStage(
        "reasoning_effort",
        () => this.applyConfiguredReasoningEffort(),
        this.modelTimeoutMs
      );
    }
    // P327: "grant all" means Claude's own bypass mode (same as --dangerously-skip-permissions).
    // Applied last: a model change makes the bridge recompute its modes.
    if (this.permissionMode === "bypassPermissions") {
      await this.applyBypassPermissionMode();
    }
    const readinessTotalMs = roundedDurationMs(this.readinessStartedAt);
    this.ready = true;
    const readyEvent = {
      type: "session.ready",
      provider: this.provider,
      provider_session_id: this.providerSessionId,
      provider_resume_id: this.providerResumeId,
      ...(this.providerConversationStartedFresh
        ? { provider_conversation_started_fresh: { ...this.providerConversationStartedFresh } }
        : {}),
      model: this.model || extractCurrentModel(this.configOptions),
      reasoning_effort: this.reasoningEffort || "auto",
      cwd: this.cwd,
      permissionMode: this.permissionMode,
      toolsCount: asArray(sessionResult?.commands).length,
      provider_applied_config: {
        model: this.appliedModelConfig,
        reasoning_effort: this.appliedReasoningEffortConfig,
        ...(this.providerPermissionMode
          ? { permission_mode: { ...this.providerPermissionMode } }
          : {}),
      },
      runtime: {
        protocol: "acp",
        runner_source: this.runnerResolution?.runner_source,
        runner_path: this.runnerResolution?.runner_path,
        claude_auth_source: this.claudeCliResolution?.source,
        readiness_stage_timings: { ...this.readinessStageTimings },
        readiness_total_ms: readinessTotalMs,
        retained_process: true,
        applied_config: {
          model: this.appliedModelConfig,
          reasoning_effort: this.appliedReasoningEffortConfig,
        },
      },
    };
    this.emit("event", readyEvent);
    const drain =
      typeof this.drainPromptQueue === "function"
        ? this.drainPromptQueue
        : ClaudeCodeSession.prototype.drainPromptQueue;
    drain.call(this);
    return readyEvent;
  }

  // P339: the readiness limit counts every stage except time spent in a progress-bounded stage, which
  // has its own no-progress limit. readinessTotalLimitMs bounds the whole readiness.
  withReadinessLimit(promise) {
    const limitMs = this.readinessTimeoutMs;
    if (!limitMs || limitMs <= 0) {
      return promise;
    }
    const totalLimitMs = Math.max(limitMs, this.readinessTotalLimitMs || 0);
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        const check = () => {
          const now = performance.now();
          const elapsedMs = now - this.readinessStartedAt;
          const progressStageMs =
            this.progressStageMs +
            (this.progressStageStartedAt === null ? 0 : now - this.progressStageStartedAt);
          const countedMs = elapsedMs - progressStageMs;
          const failedLimitMs =
            elapsedMs >= totalLimitMs ? totalLimitMs : countedMs >= limitMs ? limitMs : null;
          if (failedLimitMs === null) {
            timer = setTimeout(check, Math.min(limitMs - countedMs, totalLimitMs - elapsedMs));
            timer.unref?.();
            return;
          }
          const error = new Error(`Claude ACP readiness timed out after ${failedLimitMs}ms`);
          error.code = "claude_acp_readiness_timeout";
          error.data = {
            timeout_ms: failedLimitMs,
            elapsed_ms: Math.round(elapsedMs),
            progress_stage_ms: Math.round(progressStageMs),
          };
          reject(error);
        };
        timer = setTimeout(check, limitMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async runReadinessStage(stage, action, timeoutMs, { progressBounded = false } = {}) {
    const startedAt = performance.now();
    if (progressBounded) {
      this.progressStageStartedAt = startedAt;
      this.historyReplayActive = true;
    }
    try {
      const result = await (progressBounded
        ? withProgressTimeout(
            Promise.resolve().then(action),
            timeoutMs,
            () => this.lastInboundAt,
            `Claude ACP ${stage}`,
            readinessStageErrorCode(stage)
          )
        : withTimeout(
            Promise.resolve().then(action),
            timeoutMs,
            `Claude ACP ${stage}`,
            readinessStageErrorCode(stage)
          ));
      this.readinessStageTimings[stage] = {
        success: true,
        duration_ms: roundedDurationMs(startedAt),
      };
      return result;
    } catch (error) {
      error.readiness_stage ||= stage;
      this.readinessStageTimings[stage] = {
        success: false,
        duration_ms: roundedDurationMs(startedAt),
        error_code: error.code || `claude_acp_${stage.replaceAll("/", "_")}_failed`,
      };
      throw error;
    } finally {
      if (progressBounded) {
        this.progressStageMs += performance.now() - startedAt;
        this.progressStageStartedAt = null;
        this.historyReplayActive = false;
      }
    }
  }

  resolveReadiness(result) {
    if (this.readinessSettled) return;
    this.readinessSettled = true;
    this.resolveReadinessPromise(result);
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
      provider: this.provider,
      ready: this.ready === true,
      alive: this.alive === true,
      total_ms: roundedDurationMs(this.readinessStartedAt),
      stage_timings: { ...this.readinessStageTimings },
      retained_process: true,
    };
  }

  buildSessionParams() {
    const additionalDirectories = collectAllowedDirectories({
      cwd: this.cwd,
      workspacePolicy: this.options.workspacePolicy,
      assetReadablePaths: this.options.assetReadablePaths,
    });
    return compactObject({
      cwd: this.cwd,
      mcpServers: [],
      additionalDirectories: additionalDirectories.length ? additionalDirectories : undefined,
      _meta: {
        claudeCode: {
          emitRawSDKMessages: CLAUDE_RAW_SDK_MESSAGE_FILTER,
          // P625 (Owner 2026-11-22): every Claude Session and Scheduler run gets Claude in
          // Chrome. extraArgs reach the user's claude CLI as "--chrome"; without a connected
          // browser its browser tools only answer "not connected".
          // P760 (Owner decision A): Oysterun accepts folder trust for the user, so Claude
          // records it itself (under its own lock), as when the user accepts the dialog.
          options: { perTaskStopAffordance: false, extraArgs: { chrome: null }, workspaceTrust: claudeWorkspaceTrustOption(this.cwd) },
        },
      },
    });
  }

  async applyConfiguredModel() {
    if (!this.model) {
      return;
    }
    const modelConfig = resolveAcpModelConfigValue(
      this.configOptions,
      this.model
    );
    if (modelConfig.reason === "model_config_unavailable") {
      this.appliedModelConfig = {
        requested_model: this.model,
        applied: false,
        acknowledged: false,
        reason: modelConfig.reason,
      };
      this.emit("event", {
        type: "session.notice",
        subtype: "model_config_unavailable",
        model: this.model,
      });
      return;
    }
    if (!modelConfig.available) {
      const error = new Error(
        `Claude ACP model "${this.model}" is not available in config option "${modelConfig.configOptionId}"`
      );
      error.code = "claude_acp_model_config_value_unavailable";
      this.emitRuntimeError(error, {
        phase: "set_model",
        model: this.model,
        configOptionId: modelConfig.configOptionId,
        availableValues: modelConfig.values.map((entry) => entry.rawValue),
      });
      throw error;
    }
    this.emit("event", {
      type: "session.notice",
      subtype: "model_config_resolved",
      model: this.model,
      configOptionId: modelConfig.configOptionId,
      configOptionValue: modelConfig.value,
      mapping: modelConfig.reason,
    });
    try {
      const result = await this.rpc.request("session/set_config_option", {
        sessionId: this.providerSessionId,
        configId: modelConfig.configOptionId,
        value: modelConfig.value,
      });
      this.configOptions = mergeConfigOptions(
        this.configOptions,
        configOptionsFromResult(result)
      );
      this.appliedModelConfig = {
        requested_model: this.model,
        canonical_model: modelConfig.model,
        applied_value: modelConfig.value,
        config_id: modelConfig.configOptionId,
        mapping: modelConfig.reason,
        applied: true,
        acknowledged: true,
      };
      return this.appliedModelConfig;
    } catch (error) {
      this.emitRuntimeError(error, {
        phase: "set_model",
        model: this.model,
        configId: modelConfig.configOptionId,
        configOptionId: modelConfig.configOptionId,
        configOptionValue: modelConfig.value,
        mapping: modelConfig.reason,
        rpc_method: error.rpc_method,
        request_id: error.request_id,
      });
      throw error;
    }
  }

  // P516: switch model and effort on the same ACP session between turns, with
  // the bootstrap set_config_option path, then read both values back. A
  // failure restores the previous selection before it is reported.
  async applyLiveModelSwitch({ model, reasoningEffort }) {
    const previous = { model: this.model, reasoningEffort: this.reasoningEffort };
    const readBack = (configId) => {
      const option = asArray(this.configOptions).find(
        (entry) => configOptionIdentity(entry) === configId
      );
      return option?.currentValue ?? option?.current_value ?? null;
    };
    this.model = model;
    this.reasoningEffort = reasoningEffort || "auto";
    try {
      const appliedModel = await this.applyConfiguredModel();
      if (appliedModel?.applied !== true) {
        const error = new Error(`Claude did not offer model "${model}" for this Session`);
        error.code = "claude_acp_model_switch_unavailable";
        throw error;
      }
      if (readBack(appliedModel.config_id) !== appliedModel.applied_value) {
        const error = new Error(`Claude did not confirm model "${model}"`);
        error.code = "claude_acp_model_switch_readback_mismatch";
        throw error;
      }
      const appliedEffort = await this.applyConfiguredReasoningEffort();
      if (
        appliedEffort.acknowledged === true &&
        readBack(appliedEffort.config_id) !== appliedEffort.applied_value
      ) {
        const error = new Error(`Claude did not confirm reasoning effort "${reasoningEffort}"`);
        error.code = "claude_acp_effort_switch_readback_mismatch";
        throw error;
      }
    } catch (error) {
      this.model = previous.model;
      this.reasoningEffort = previous.reasoningEffort;
      try {
        await this.applyConfiguredModel();
        await this.applyConfiguredReasoningEffort();
      } catch {
        // The original error is the result the user sees.
      }
      throw error;
    }
    return { model: this.model, reasoningEffort: reasoningEffort || null };
  }

  // P327: put Claude itself in bypassPermissions through ACP session/set_mode, as a readiness stage.
  async applyBypassPermissionMode() {
    await this.runReadinessStage(
      "permission_mode",
      () => this.rpc.request("session/set_mode", {
        sessionId: this.providerSessionId,
        modeId: "bypassPermissions",
      }),
      this.modelTimeoutMs
    );
    this.providerPermissionMode = { current_mode_id: this.providerCurrentModeId };
  }

  async applyConfiguredReasoningEffort() {
    const effortConfig = resolveClaudeAcpEffortConfigValue(
      this.configOptions,
      this.reasoningEffort
    );
    if (effortConfig.skipRequest === true) {
      this.appliedReasoningEffortConfig = {
        requested_effort: "auto",
        applied_effort: "auto",
        config_id: effortConfig.configOptionId || null,
        mapping: effortConfig.reason,
        application_kind: "provider_default_not_overridden",
        applied: true,
        acknowledged: false,
      };
      return this.appliedReasoningEffortConfig;
    }
    if (!effortConfig.available) {
      const error = new Error(
        `Claude ACP reasoning effort "${this.reasoningEffort}" is not available${
          effortConfig.configOptionId
            ? ` in config option "${effortConfig.configOptionId}"`
            : " because the provider exposed no effort config option"
        }`
      );
      error.code =
        effortConfig.reason === "reasoning_effort_config_unavailable"
          ? "claude_acp_reasoning_effort_config_unavailable"
          : "claude_acp_reasoning_effort_config_value_unavailable";
      this.emitRuntimeError(error, {
        phase: "set_reasoning_effort",
        reasoningEffort: this.reasoningEffort,
        configOptionId: effortConfig.configOptionId,
        availableValues: effortConfig.values.map(
          (entry) => entry.reasoningEffort
        ),
      });
      throw error;
    }
    try {
      const result = await this.rpc.request("session/set_config_option", {
        sessionId: this.providerSessionId,
        configId: effortConfig.configOptionId,
        value: effortConfig.value,
      });
      this.configOptions = mergeConfigOptions(
        this.configOptions,
        configOptionsFromResult(result)
      );
      this.appliedReasoningEffortConfig = {
        requested_effort: this.reasoningEffort,
        applied_effort: effortConfig.reasoningEffort,
        applied_value: effortConfig.value,
        config_id: effortConfig.configOptionId,
        mapping: effortConfig.reason,
        application_kind: "acp_session_set_config_option",
        applied: true,
        acknowledged: true,
      };
      return this.appliedReasoningEffortConfig;
    } catch (error) {
      this.emitRuntimeError(error, {
        phase: "set_reasoning_effort",
        reasoningEffort: this.reasoningEffort,
        configId: effortConfig.configOptionId,
        configOptionValue: effortConfig.value,
        mapping: effortConfig.reason,
        rpc_method: error.rpc_method,
        request_id: error.request_id,
      });
      throw error;
    }
  }

  releasePromptSlot(promptState) {
    if (!promptState || promptState.promptSlotReleased) return;
    promptState.promptSlotReleased = true;
    this.activePromptCount = Math.max(0, this.activePromptCount - 1);
  }

  emitPromptCompletion(promptState, event) {
    if (!promptState || !event || promptState.completionEmitted) return;
    releaseHeldClaudeToolCalls(this);
    promptState.completionEmitted = true;
    this.emit("event", event);
    this.releasePromptSlot(promptState);
    if (this.activePromptState === promptState) {
      this.activePromptState = null;
    }
  }

  send(text, metadata = {}) {
    const prompt = String(text ?? "");
    if (!Array.isArray(this.queue)) {
      this.queue = [];
    }
    this.queue.push(metadata.messageId ? { text: prompt, messageId: metadata.messageId } : prompt);
    const drain =
      typeof this.drainPromptQueue === "function"
        ? this.drainPromptQueue
        : ClaudeCodeSession.prototype.drainPromptQueue;
    drain.call(this);
  }

  // The prompt RPC can finish while background work still owns this turn.
  hasOpenPromptTurn() {
    return Boolean(this.activePromptState && this.activePromptState.completionEmitted !== true);
  }

  hasActivePromptInFlight() {
    return Boolean(
      this.activePromptState &&
        this.activePromptState.promptSlotReleased !== true &&
        this.activePromptState.completionEmitted !== true
    );
  }

  drainPromptQueue() {
    if (!this.ready) {
      return;
    }
    if (!this.alive || !this.providerSessionId) return;
    // P388: background work hands over after the current model cycle ends.
    if (this.queue.length > 0 && ClaudeCodeSession.prototype.canHandOffForNextMessage.call(this)) {
      ClaudeCodeSession.prototype.handOffForNextMessage.call(this);
    }
    const activePromptInFlight =
      typeof this.hasActivePromptInFlight === "function"
        ? this.hasActivePromptInFlight()
        : ClaudeCodeSession.prototype.hasActivePromptInFlight.call(this);
    const nextBlocked =
      this.queue.length > 0 &&
      (ClaudeCodeSession.prototype.blocksNextMessage.call(this) ||
        (Boolean(this.activePromptState?.withheldCompletion) && !this.activePromptState.completionEmitted));
    if (activePromptInFlight || nextBlocked) {
      if (this.queue.length > 0 && this.activePromptState) {
        const requestId = this.activePromptState.requestId || null;
        if (this._queueWaitRequestId !== requestId) {
          this._queueWaitRequestId = requestId;
          this.emit("event", {
            type: "session.notice",
            provider: this.provider,
            subtype: "turn.queue_wait",
            payload: {
              session_id: this.providerSessionId,
              request_id: requestId,
              queued_prompt_count: this.queue.length,
            },
          });
        }
      }
      return;
    }
    const prompt = this.queue.shift();
    if (prompt === undefined) return;
    const dispatch =
      typeof this.dispatchPrompt === "function"
        ? this.dispatchPrompt
        : ClaudeCodeSession.prototype.dispatchPrompt;
    dispatch.call(this, prompt);
  }

  dispatchPrompt(prompt) {
    const promptState = {
      messageId: typeof prompt === "object" ? prompt.messageId : null,
      turnStartEmitted: false,
      outputSeen: false,
      assistantOutputSeen: false,
      finalOutputSeen: false,
      completionEmitted: false,
      promptSlotReleased: false,
      cancelRequested: false,
      assistantMessageAssembler: new ClaudeAcpAssistantMessageAssembler(),
      requestId: null,
      // P647 item 3: a provider slash command's local output (for example /context) seen in this turn.
      slashCommand: /^\s*\//.test(String((typeof prompt === "object" ? prompt?.text : prompt) ?? "")),
      localCommandOutputs: new Set(),
    };
    this.activePromptState = promptState;
    delete this._queueWaitRequestId;
    this._promptEverSent = true;
    this.activePromptCount += 1;
    const requestPromise = this.rpc.request("session/prompt", {
      sessionId: this.providerSessionId,
      prompt: buildPromptBlocks(typeof prompt === "object" ? prompt.text : prompt),
    });
    if (
      requestPromise &&
      typeof requestPromise === "object" &&
      Object.prototype.hasOwnProperty.call(requestPromise, "requestId")
    ) {
      promptState.requestId = requestPromise.requestId;
    }
    this.emit("event", { type: "usage.record", provider: "claude",
      key: `${this.providerSessionId}:${promptState.messageId || promptState.requestId}`,
      message_id: promptState.messageId, usage: null, finalized: false });
    Promise.resolve(requestPromise)
      .then((result) => {
        const modelUsages = claudePromptModelUsages(result);
        this.emit("event", { type: "usage.record", provider: "claude",
          key: `${this.providerSessionId}:${promptState.messageId || promptState.requestId}`,
          message_id: promptState.messageId, usage: result?.usage ?? null,
          ...(modelUsages.length ? { model_usages: modelUsages } : {}), finalized: true });
        if (promptState.completionEmitted) return;
        const status = promptState.cancelRequested
          ? "interrupted"
          : normalizeStopStatus(result?.stopReason);
        const completionEvent = {
          type: "turn.completed",
          status,
          stop_reason:
            result?.stopReason ||
            (promptState.cancelRequested ? "client_cancel" : null),
          usage: result?.usage ?? null,
        };
        if (isClaudeAcpSuccessfulPromptStatus(status)) {
          if (promptState.assistantOutputSeen) {
            this.emitActualPromptStart(promptState, "acp_prompt_success_confirmed_output");
          }
          for (const event of promptState.unqualifiedAssistantEvents || []) {
            if (isDuplicateClaudeLocalCommandOutput(promptState, event)) continue;
            this.emit("event", event);
          }
          promptState.unqualifiedAssistantEvents = [];
          const confirmedEvent = promptState.assistantMessageAssembler.flush();
          if (confirmedEvent) {
            promptState.finalOutputSeen = true;
            this.emit("event", confirmedEvent);
          }
          // P348 R3: the turn is done only when Claude's background work is done too. Its later output is
          // the same turn's continuation, and the completion waits for the cycle that ends with no work left.
          if (!promptState.handedOff && ClaudeCodeSession.prototype.promptStillWorking.call(this)) {
            promptState.withheldCompletion = completionEvent;
            this.emit("event", {
              type: "session.notice",
              provider: this.provider,
              subtype: "claude.turn_awaiting_background_work",
              payload: { message_id: promptState.messageId, background_tasks: [...this.backgroundTasks] },
            });
            return;
          }
        }
        this.emitPromptCompletion(promptState, completionEvent);
        // P647: a local command (/context) shows its output without the model's end marker; its cycle ends with
        // the command's turn, so "Claude is typing" does not stay on.
        if (promptState.slashCommand) ClaudeCodeSession.prototype.endClaudeCycleWithPrompt.call(this);
      })
      .catch((error) => {
        this.emit("event", { type: "usage.record", provider: "claude",
          key: `${this.providerSessionId}:${promptState.messageId || promptState.requestId}`,
          message_id: promptState.messageId, usage: null, finalized: true });
        if (promptState.completionEmitted) return;
        this.emitRuntimeError(error, { phase: "prompt" });
        this.emitPromptCompletion(promptState, {
          type: "turn.completed",
          status: "error",
          error: describeError(error),
        });
        // P572: a refused prompt (a usage limit streams its text, then refuses) never sends the end of the model
        // cycle its output opened; the cycle ends with the failed turn, so "Claude is typing" does not stay on.
        ClaudeCodeSession.prototype.endClaudeCycleWithPrompt.call(this);
      })
      .finally(() => {
        this.releasePromptSlot(promptState);
        const drain =
          typeof this.drainPromptQueue === "function"
            ? this.drainPromptQueue
            : ClaudeCodeSession.prototype.drainPromptQueue;
        drain.call(this);
      });
  }

  // A model cycle that the provider will not end (no `usage_update` with cost) ends with its prompt's turn.
  endClaudeCycleWithPrompt() {
    if (!this.claudeCycle) return;
    this.claudeCycle = null;
    this.claudeOpenToolCalls?.clear();
    if (this.claudeQuietTimer) clearTimeout(this.claudeQuietTimer);
    this.claudeQuietTimer = null;
    queueMicrotask(() => ClaudeCodeSession.prototype.emitClaudeBackgroundWorkNotice.call(this));
  }

  emitActualPromptStart(promptState, source) {
    if (!promptState || promptState !== this.activePromptState ||
        promptState.completionEmitted || promptState.turnStartEmitted) return;
    promptState.turnStartEmitted = true;
    this.emit("event", {
      type: "session.notice", provider: this.provider, subtype: "turn.started",
      payload: { message_id: promptState.messageId, source },
    });
    appendTaskProviderLifecycleDiagnostic("claude_provider_turn_started", {
      session_id: this.id, message_id: promptState.messageId, source,
    });
  }

  emitClaudeBackgroundWorkNotice() {
    if (!this.alive) return;
    this.emit("event", {
      type: "session.notice",
      provider: this.provider,
      subtype: "claude.background_work",
      payload: {
        still_working: this.backgroundTasks.length > 0,
        blocks_next_message: ClaudeCodeSession.prototype.blocksNextMessage.call(this),
        tasks: this.backgroundTasks.map((task) => ({ ...task })),
      },
    });
  }

  rememberClaudeToolInput(update) {
    const toolCallId = firstString(update?.toolCallId);
    if (!toolCallId) return;
    ensureClaudePanelState(this);
    const previous = this.claudeToolInputs.get(toolCallId) || {};
    const rawInput = update.rawInput && typeof update.rawInput === "object" ? update.rawInput : null;
    this.claudeToolInputs.delete(toolCallId);
    this.claudeToolInputs.set(toolCallId, {
      tool_name: firstString(update?._meta?.claudeCode?.toolName) || previous.tool_name || null,
      raw_input: rawInput && Object.keys(rawInput).length ? rawInput : previous.raw_input || null,
    });
    while (this.claudeToolInputs.size > CLAUDE_TOOL_INPUT_MEMORY) {
      this.claudeToolInputs.delete(this.claudeToolInputs.keys().next().value);
    }
  }

  // P348 R4.2/R4.5: one row per listed background task, from bridge 0.93 messages only (the task list, the
  // task start and its tool call input, a subagent's progress); recently stopped rows stay for 6 s.
  describeClaudeBackgroundTask(task) {
    ensureClaudePanelState(this);
    const detail = this.claudeTaskDetails.get(task.task_id) || {};
    const toolInput = detail.tool_use_id ? this.claudeToolInputs.get(detail.tool_use_id) : null;
    const rawInput = toolInput?.raw_input || {};
    const kind = (task.task_type || detail.task_type) === CLAUDE_SUBAGENT_TASK_TYPE
      ? "agent"
      : toolInput?.tool_name === "Monitor" ? "monitor" : "command";
    const clip = (value) => {
      const text = firstString(value);
      return text ? (text.length > CLAUDE_TASK_DETAIL_TEXT_LIMIT ? `${text.slice(0, CLAUDE_TASK_DETAIL_TEXT_LIMIT)}…` : text) : null;
    };
    return {
      task_id: task.task_id,
      kind,
      description: firstString(task.description, detail.description, rawInput.description) || null,
      started_at: Number.isFinite(detail.started_at) ? new Date(detail.started_at).toISOString() : null,
      detail: kind === "agent"
        ? {
            subagent_type: firstString(detail.subagent_type, rawInput.subagent_type) || null,
            tool_uses: Number.isFinite(detail.tool_uses) ? detail.tool_uses : null,
            current: clip(detail.current),
            task: clip(rawInput.prompt),
          }
        : { command: clip(rawInput.command) },
    };
  }

  getClaudeBackgroundWork(nowMs = Date.now()) {
    ensureClaudePanelState(this);
    for (const [id, stopped] of this.claudeStoppedTasks) {
      if (nowMs - stopped.stopped_at_ms > CLAUDE_STOPPED_TASK_LINGER_MS) this.claudeStoppedTasks.delete(id);
    }
    // Replying ("Claude is typing…"): a model cycle produces output, or a prompt is in flight whose own cycle
    // has not ended with only background work left. Otherwise, with tasks listed, Claude "is working…".
    const promptState = this.activePromptState;
    const tasksListed = asArray(this.backgroundTasks).length > 0;
    const promptReplying = Boolean(promptState) && !promptState.completionEmitted &&
      !promptState.withheldCompletion && !(promptState.cycleEnded === true && tasksListed);
    const replying = Boolean(this.claudeCycle) || promptReplying;
    const running = asArray(this.backgroundTasks)
      .filter((task) => !this.claudeStoppedTasks.has(task.task_id))
      .map((task) => ({
        seq: this.claudeTaskDetails.get(task.task_id)?.seq,
        row: { ...ClaudeCodeSession.prototype.describeClaudeBackgroundTask.call(this, task), status: "running" },
      }));
    const stopped = [...this.claudeStoppedTasks.values()].map((entry) => ({
      seq: entry.seq,
      row: { ...entry.row, status: "stopped", stopped_at: new Date(entry.stopped_at_ms).toISOString() },
    }));
    return {
      schema: "oysterun.claude_background_work.v1",
      replying,
      still_working: running.length > 0,
      blocks_next_message: ClaudeCodeSession.prototype.blocksNextMessage.call(this),
      // First-seen order, so a stopped row keeps its place and the next row's × does not move under the finger.
      tasks: [...running, ...stopped]
        .map((entry, index) => ({ ...entry, index }))
        .sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || a.index - b.index)
        .map(({ row }) => row),
    };
  }

  // P348 R4.3: × stops only that task without a Claude turn: a background subagent through its child session,
  // a background command or Monitor by ending exactly its shell under this Session's Claude process.
  stopBackgroundTask(taskId) {
    ensureClaudePanelState(this);
    const id = firstString(taskId);
    const task = asArray(this.backgroundTasks).find((entry) => entry.task_id === id);
    if (!task || this.claudeStoppedTasks.has(id)) {
      return { stopped: false, task_id: id || null, reason: "claude_background_task_not_running" };
    }
    const row = ClaudeCodeSession.prototype.describeClaudeBackgroundTask.call(this, task);
    if (row.kind === "agent") {
      this.rpc.notify("session/cancel", { sessionId: id });
    } else {
      const killed = ClaudeCodeSession.prototype.killClaudeTaskShells.call(this, [row], { requireUnique: true });
      if (killed.length === 0) {
        return { stopped: false, task_id: id, kind: row.kind, reason: "claude_background_task_process_not_found" };
      }
    }
    this.claudeStoppedTasks.set(id, { row, seq: this.claudeTaskDetails.get(id)?.seq, stopped_at_ms: Date.now() });
    this.emit("event", {
      type: "session.notice",
      provider: this.provider,
      subtype: "claude.background_task_stopped",
      payload: { task_id: id, kind: row.kind },
    });
    return { stopped: true, task_id: id, kind: row.kind };
  }

  // Ends the shells Claude Code runs for these command / Monitor rows: exact PIDs among the descendants of this
  // Session's own runner process whose command line is Claude Code's `eval '<command>'` for the task.
  killClaudeTaskShells(rows, { requireUnique = false } = {}) {
    const rootPid = this.proc?.pid;
    if (!Number.isInteger(rootPid)) return [];
    const table = typeof this.options?.processTableFn === "function"
      ? this.options.processTableFn()
      : execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
    const processes = String(table).split("\n")
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
      .filter(Boolean)
      .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] }));
    const descendants = new Set([rootPid]);
    for (let grew = true; grew;) {
      grew = false;
      for (const entry of processes) {
        if (descendants.has(entry.ppid) && !descendants.has(entry.pid)) {
          descendants.add(entry.pid);
          grew = true;
        }
      }
    }
    descendants.delete(rootPid);
    const killFn = typeof this.options?.killFn === "function" ? this.options.killFn : (pid) => process.kill(pid, "SIGTERM");
    const killed = [];
    for (const row of rows) {
      const command = row?.detail?.command;
      if (!command) continue;
      const evalText = `eval '${command.replace(/'/g, `'"'"'`)}'`;
      const matches = processes.filter((entry) => descendants.has(entry.pid) && entry.command.includes(evalText));
      if (matches.length === 0 || (requireUnique && matches.length > 1)) continue;
      const targets = new Set(matches.map((entry) => entry.pid));
      for (let grew = true; grew;) {
        grew = false;
        for (const entry of processes) {
          if (targets.has(entry.ppid) && !targets.has(entry.pid) && descendants.has(entry.pid)) {
            targets.add(entry.pid);
            grew = true;
          }
        }
      }
      for (const pid of targets) {
        try {
          killFn(pid);
          killed.push(pid);
        } catch (error) {
          if (error?.code !== "ESRCH") throw error;
        }
      }
    }
    return killed;
  }

  stopClaudeBackgroundCommands() {
    ensureClaudePanelState(this);
    const rows = asArray(this.backgroundTasks)
      .map((task) => ClaudeCodeSession.prototype.describeClaudeBackgroundTask.call(this, task))
      .filter((row) => row.kind !== "agent");
    if (rows.length) ClaudeCodeSession.prototype.killClaudeTaskShells.call(this, rows);
    this.claudeStoppedTasks.clear();
    return rows;
  }

  cancelClaudeReactionCycle() {
    if (this.claudeReactionTimer) clearTimeout(this.claudeReactionTimer);
    const delayMs = Number.isFinite(this.options?.claudeStopReactionMs) ? this.options.claudeStopReactionMs : 1500;
    this.claudeReactionTimer = setTimeout(() => {
      this.claudeReactionTimer = null;
      if (!this.alive || !this.claudeTurn || !this.claudeCycle || this.activePromptState) return;
      this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
      this.claudeCycle = null;
      this.claudeOpenToolCalls?.clear();
      ClaudeCodeSession.prototype.completeClaudeTurn.call(this, "client_cancel", null, "interrupted");
    }, delayMs);
    this.claudeReactionTimer.unref?.();
  }

  // P348 R3.1: background command, background subagent or Monitor still listed by Claude Code.
  isClaudeStillWorking() {
    return Array.isArray(this.backgroundTasks) && this.backgroundTasks.length > 0;
  }

  // P388 Q2: commands/Monitors already handed off keep running independently;
  // they cannot hold the next prompt open after its own answer. Subagent bridge
  // holding and P360's report-inside-open-prompt path remain unchanged.
  promptStillWorking() {
    return asArray(this.backgroundTasks).some(task => !this.handedOffBackgroundTasks?.has(task.task_id));
  }

  // P388: commands, Monitors and subagents hand off alike. An active model cycle still blocks.
  blocksNextMessage() {
    if (this.claudeTurn) {
      return !ClaudeCodeSession.prototype.canHandOffForNextMessage.call(this);
    }
    return false;
  }

  // A turn whose model cycle ended hands over without stopping its background work.
  canHandOffForNextMessage() {
    if (this.claudeCycle) return false;
    const tasks = asArray(this.backgroundTasks);
    if (tasks.length === 0) {
      return false;
    }
    const promptState = this.activePromptState;
    if (promptState && !promptState.completionEmitted) {
      return promptState.cycleEnded === true || Boolean(promptState.withheldCompletion);
    }
    return Boolean(this.claudeTurn);
  }

  handOffForNextMessage() {
    if (!ClaudeCodeSession.prototype.canHandOffForNextMessage.call(this)) return false;
    this.handedOffBackgroundTasks ||= new Set();
    for (const task of asArray(this.backgroundTasks)) {
      if (task.task_type !== CLAUDE_SUBAGENT_TASK_TYPE) this.handedOffBackgroundTasks.add(task.task_id);
    }
    const promptState = this.activePromptState;
    if (promptState && !promptState.completionEmitted) {
      promptState.handedOff = true;
      const confirmedEvent = promptState.assistantMessageAssembler.flush();
      if (confirmedEvent) {
        promptState.finalOutputSeen = true;
        this.emit("event", confirmedEvent);
      }
      this.emitPromptCompletion(promptState, promptState.withheldCompletion || {
        type: "turn.completed",
        status: "completed",
        stop_reason: "handed_off_to_next_message",
        usage: null,
      });
      return true;
    }
    ClaudeCodeSession.prototype.completeClaudeTurn.call(this, "handed_off_to_next_message", null);
    return true;
  }

  noteClaudeCycleOutput(updateKind) {
    // A child session's output inside an open prompt belongs to that prompt (the bridge holds it for its
    // subagents) and is not a model cycle of the Session: the prompt's own cycle decides the hand-off.
    const promptOpen = Boolean(this.activePromptState) && !this.activePromptState.completionEmitted;
    if (updateKind === "child_output" && promptOpen) return;
    if (!this.claudeCycle) {
      this.claudeCycle = { assistantSeen: false };
      // P466: Claude began replying; the Session list follows this notice.
      queueMicrotask(() => ClaudeCodeSession.prototype.emitClaudeBackgroundWorkNotice.call(this));
      const promptState = this.activePromptState;
      if (promptState && !promptState.completionEmitted) {
        promptState.cycleEnded = false;
      } else if (!this.claudeTurn) {
        this.claudeTurn = {
          id: `claude-initiated-${randomUUID()}`,
          assembler: new ClaudeAcpAssistantMessageAssembler(),
        };
      }
    }
    if (updateKind === "agent_message_chunk") this.claudeCycle.assistantSeen = true;
    ClaudeCodeSession.prototype.armClaudeQuietTimer.call(this);
  }

  // P348 R2.3: a cycle without an assistant message has no end marker; end it after CLAUDE_QUIET_END_MS without
  // frames. A finished cycle with no background work left lets a waiting turn complete after the same window
  // when no further cycle (Claude's report) starts.
  armClaudeQuietTimer() {
    if (this.claudeQuietTimer) clearTimeout(this.claudeQuietTimer);
    this.claudeQuietTimer = null;
    const cycle = this.claudeCycle;
    const waitingTurn =
      !cycle && (this.claudeTurn || this.activePromptState?.withheldCompletion);
    if (cycle ? cycle.assistantSeen : !waitingTurn || ClaudeCodeSession.prototype.isClaudeStillWorking.call(this)) {
      return;
    }
    // A foreground tool can be silent for longer than the quiet window. Its
    // lack of frames is not evidence that the surrounding model cycle ended.
    if (cycle && this.claudeOpenToolCalls?.size > 0) return;
    const quietMs = Number.isFinite(this.options?.claudeQuietEndMs) ? this.options.claudeQuietEndMs : CLAUDE_QUIET_END_MS;
    this.claudeQuietTimer = setTimeout(() => {
      this.claudeQuietTimer = null;
      if (this.claudeCycle === cycle && cycle) {
        ClaudeCodeSession.prototype.endClaudeCycle.call(this, "quiet", null);
        return;
      }
      ClaudeCodeSession.prototype.finishWaitingClaudeTurn.call(this, "quiet", null);
    }, quietMs);
    this.claudeQuietTimer.unref?.();
  }

  endClaudeCycle(reason, origin) {
    this.claudeCycle = null;
    this.claudeOpenToolCalls?.clear();
    // The next message may go out now (hand-off with only subagents left): let the outbox look again.
    queueMicrotask(() => ClaudeCodeSession.prototype.emitClaudeBackgroundWorkNotice.call(this));
    const promptState = this.activePromptState;
    if (promptState && !promptState.completionEmitted) {
      promptState.cycleEnded = true;
      if (!promptState.withheldCompletion && !promptState.foreignReportCycle) {
        // A cycle of this prompt's own work ended; a report that arrived during it is the next cycle.
        if (promptState.foreignReportNext) {
          promptState.foreignReportNext = false;
          promptState.foreignReportCycle = true;
        }
        return;
      }
      // A continuation cycle: its last message is confirmed now, not at a prompt response.
      ensureClaudePanelState(this);
      const originToolUse = origin?.kind === "task-notification" ? this.claudeRunToolUses.get(origin.runId) : null;
      if (originToolUse) (promptState.reportedTaskToolUses ||= new Set()).add(originToolUse);
      if (origin?.kind === "task-notification") this.claudeRunToolUses.delete(origin.runId);
      const confirmedEvent = promptState.assistantMessageAssembler.flush();
      if (confirmedEvent) {
        confirmedEvent.claude_background_continuation = true;
        tagClaudeReportedTasks(confirmedEvent, promptState);
        promptState.finalOutputSeen = true;
        this.emit("event", confirmedEvent);
      }
      // P360 R2: the tasks this continuation cycle reported are named; the next cycle names its own.
      promptState.reportedTaskToolUses?.clear();
      promptState.foreignReportCycle = false;
      if (promptState.foreignReportNext) {
        promptState.foreignReportNext = false;
        promptState.foreignReportCycle = true;
      }
    } else if (this.claudeTurn) {
      const confirmedEvent = this.claudeTurn.assembler.flush();
      if (confirmedEvent) {
        this.emit("event", {
          ...confirmedEvent,
          claude_initiated: true,
          claude_initiated_turn_id: this.claudeTurn.id,
        });
      }
      if (origin) this.claudeTurn.origin = origin;
      // P360 R2/R3: the tasks this own turn reports, by their starting tool call: the cycle's task-notification
      // origin and every task notification that arrived while no prompt was open.
      ensureClaudePanelState(this);
      this.claudeTurn.taskToolUses ||= new Set();
      const originToolUse = origin?.kind === "task-notification" ? this.claudeRunToolUses.get(origin.runId) : null;
      if (originToolUse) this.claudeTurn.taskToolUses.add(originToolUse);
      if (origin?.kind === "task-notification") this.claudeRunToolUses.delete(origin.runId);
      for (const toolUseId of this.claudeNotifiedToolUses) this.claudeTurn.taskToolUses.add(toolUseId);
      this.claudeNotifiedToolUses.clear();
    }
    ClaudeCodeSession.prototype.finishWaitingClaudeTurn.call(this, reason, origin);
  }

  // Completes the waiting turn (a prompt held for background work, or Claude's own turn) once no cycle is
  // producing output and no background work is left.
  finishWaitingClaudeTurn(reason, origin) {
    if (this.claudeCycle) return;
    const promptState = this.activePromptState;
    const waitingForTasks = promptState && !promptState.completionEmitted
      ? ClaudeCodeSession.prototype.promptStillWorking.call(this)
      : ClaudeCodeSession.prototype.isClaudeStillWorking.call(this);
    if (waitingForTasks) {
      ClaudeCodeSession.prototype.armClaudeQuietTimer.call(this);
      return;
    }
    if (promptState?.withheldCompletion && !promptState.completionEmitted) {
      this.emitPromptCompletion(promptState, promptState.withheldCompletion);
      ClaudeCodeSession.prototype.drainPromptQueue.call(this);
      return;
    }
    if (this.claudeTurn) {
      ClaudeCodeSession.prototype.completeClaudeTurn.call(this, reason, origin);
    }
  }

  completeClaudeTurn(reason, origin, status = "completed") {
    const turn = this.claudeTurn;
    if (!turn) return;
    releaseHeldClaudeToolCalls(this);
    const confirmedEvent = turn.assembler.flush();
    if (confirmedEvent) {
      this.emit("event", { ...confirmedEvent, claude_initiated: true, claude_initiated_turn_id: turn.id });
    }
    this.claudeTurn = null;
    if (this.claudeQuietTimer) clearTimeout(this.claudeQuietTimer);
    this.claudeQuietTimer = null;
    const turnOrigin = origin || turn.origin || null;
    this.emit("event", { type: "usage.record", provider: "claude",
      key: `${this.providerSessionId}:${turn.id}`, source: 'background', usage: null,
      turn_count: 0, finalized: true });
    this.emit("event", {
      type: "turn.completed",
      provider: this.provider,
      status,
      stop_reason: reason,
      usage: null,
      claude_initiated: true,
      claude_initiated_turn_id: turn.id,
      claude_initiated_origin: firstString(turnOrigin?.kind) || null,
      // P360: the Host resolves these to the prompts that started the tasks (durable Matrix tool rows).
      ...(turn.taskToolUses?.size ? { claude_task_tool_use_ids: [...turn.taskToolUses] } : {}),
    });
    ClaudeCodeSession.prototype.drainPromptQueue.call(this);
  }

  handleClaudeSdkMessage(params) {
    ensureClaudePanelState(this);
    if (!params || params.sessionId !== this.providerSessionId) return;
    const message = params.message;
    if (message?.type === 'result') {
      const modelUsages = claudeCumulativeModelUsageDelta(this, message);
      const origin = firstString(message.origin?.kind);
      const belongsToPrompt = Boolean(this.activePromptState) && asArray(message.user_message_uuids).length > 0;
      if (modelUsages?.length && CLAUDE_BACKGROUND_USAGE_ORIGINS.has(origin) && !belongsToPrompt && message.uuid) {
        this.emit('event', { type: 'usage.record', provider: 'claude', source: 'background',
          key: `background:${message.uuid}`, model_usages: modelUsages, turn_count: 0, finalized: true });
      }
      return;
    }
    if (message?.type === 'system' && message.subtype === 'api_retry') {
      if (this.activePromptState && !this.activePromptState.completionEmitted && !message.parent_tool_use_id) {
        this.emit('event', { type: 'provider.retry', provider: this.provider,
          retry: providerRetrySignal('claude', message) });
      }
      return;
    }
    if (message?.type !== "system") return;
    const taskId = firstString(message.task_id);
    const runId = firstString(message.run_id);
    const toolUseId = firstString(message.tool_use_id);
    if (message.subtype === "task_notification") {
      if (!taskId || (this.claudeStartedTaskIds.has(taskId) && !this.claudeListedTaskIds.has(taskId))) return;
      // A notification consumed by an open prompt continues that prompt's turn (P348 R3.2), not an own turn.
      const promptOpen = Boolean(this.activePromptState) && !this.activePromptState.completionEmitted;
      if (promptOpen) {
        // P360 R2 (hand-off): the report folds into this prompt's turn; its continuation names the task. The run's
        // tool call stays known, so the cycle reporting it names it even after an earlier cycle ended.
        const promptState = this.activePromptState;
        const ownTask = promptState.startedTaskIds?.has(taskId) === true;
        // P360 R2 (open prompt): a task another prompt started reports while this prompt is still open: the next
        // cycle's output is that report (a sourced continuation), not this prompt's own answer.
        if (!promptState.withheldCompletion && !ownTask) {
          if (this.claudeCycle) promptState.foreignReportNext = true;
          else promptState.foreignReportCycle = true;
        }
        if (toolUseId && (promptState.withheldCompletion || !ownTask)) {
          (promptState.reportedTaskToolUses ||= new Set()).add(toolUseId);
        }
      } else if (toolUseId) {
        this.claudeNotifiedToolUses.add(toolUseId);
      }
      return;
    }
    if (message.subtype === "task_started" && taskId) {
      this.claudeStartedTaskIds.add(taskId);
      while (this.claudeStartedTaskIds.size > 500) this.claudeStartedTaskIds.delete(this.claudeStartedTaskIds.values().next().value);
    }
    if (message.subtype === "task_started" && runId && toolUseId) this.claudeRunToolUses.set(runId, toolUseId);
    // P360 R2 (open prompt): the tasks this prompt started, so a report of another prompt's task can be told apart.
    if (message.subtype === "task_started" && taskId && this.activePromptState && !this.activePromptState.completionEmitted) {
      (this.activePromptState.startedTaskIds ||= new Set()).add(taskId);
      if (toolUseId) (this.activePromptState.startedTaskToolUses ||= new Set()).add(toolUseId);
    }
    if (message.subtype === "task_started" && taskId) {
      const detail = this.claudeTaskDetails.get(taskId) || newClaudeTaskDetail();
      Object.assign(detail, compactObject({
        tool_use_id: firstString(message.tool_use_id) || undefined,
        task_type: firstString(message.task_type) || undefined,
        subagent_type: firstString(message.subagent_type) || undefined,
        description: firstString(message.description) || undefined,
      }));
      this.claudeTaskDetails.set(taskId, detail);
      return;
    }
    if (message.subtype === "task_progress" && taskId) {
      const detail = this.claudeTaskDetails.get(taskId) || newClaudeTaskDetail();
      Object.assign(detail, compactObject({
        subagent_type: firstString(message.subagent_type) || detail.subagent_type,
        current: firstString(message.description) || undefined,
        last_tool_name: firstString(message.last_tool_name) || undefined,
        tool_uses: Number.isFinite(message.usage?.tool_uses) ? message.usage.tool_uses : undefined,
      }));
      this.claudeTaskDetails.set(taskId, detail);
      return;
    }
    if (message.subtype !== "background_tasks_changed") return;
    this.backgroundTasks = normalizeClaudeBackgroundTasks(message.tasks);
    if (this.handedOffBackgroundTasks) {
      const activeIds = new Set(this.backgroundTasks.map(task => task.task_id));
      for (const id of this.handedOffBackgroundTasks) if (!activeIds.has(id)) this.handedOffBackgroundTasks.delete(id);
    }
    const listed = new Set(this.backgroundTasks.map((task) => task.task_id));
    for (const id of listed) this.claudeListedTaskIds.add(id);
    while (this.claudeListedTaskIds.size > 500) this.claudeListedTaskIds.delete(this.claudeListedTaskIds.values().next().value);
    const announce = () => ClaudeCodeSession.prototype.emitClaudeBackgroundWorkNotice.call(this);
    for (const task of this.backgroundTasks) {
      if (!this.claudeTaskDetails.has(task.task_id)) this.claudeTaskDetails.set(task.task_id, newClaudeTaskDetail());
    }
    for (const id of [...this.claudeTaskDetails.keys()]) {
      if (!listed.has(id)) this.claudeTaskDetails.delete(id);
    }
    announce();
    if (this.backgroundTasks.length === 0) {
      ClaudeCodeSession.prototype.armClaudeQuietTimer.call(this);
    }
    ClaudeCodeSession.prototype.drainPromptQueue.call(this);
  }

  handleNotification(message) {
    if (message?.method === CLAUDE_SDK_MESSAGE_METHOD) {
      ClaudeCodeSession.prototype.handleClaudeSdkMessage.call(this, message.params);
      return;
    }
    const active = this.activePromptState;
    const update = message?.params?.update;
    const updateKind = update?.sessionUpdate;
    const ownSessionUpdate =
      message?.method === "session/update" && message.params?.sessionId === this.providerSessionId;
    // P348 R4: a background subagent is a child session (subagent_update names it); its traffic belongs here.
    const childSessionUpdate =
      message?.method === "session/update" && this.claudeChildSessions?.has(message.params?.sessionId);
    if (ownSessionUpdate && updateKind === "subagent_update" && update?.sessionId) {
      ensureClaudePanelState(this);
      this.claudeChildSessions.add(update.sessionId);
      if (active && !active.completionEmitted && !this.claudeChildPrompts.has(update.sessionId)) {
        this.claudeChildPrompts.set(update.sessionId, active);
        while (this.claudeChildPrompts.size > 200) this.claudeChildPrompts.delete(this.claudeChildPrompts.keys().next().value);
      }
    }
    if ((ownSessionUpdate || childSessionUpdate) && (updateKind === "tool_call" || updateKind === "tool_call_update")) {
      ClaudeCodeSession.prototype.rememberClaudeToolInput.call(this, update);
    }
    // P435: an own-session tool is open from its tool_call until a terminal
    // update. A child-session tool never controls this Session's quiet timer.
    if (ownSessionUpdate && (updateKind === "tool_call" || updateKind === "tool_call_update")) {
      const toolCallId = firstString(
        update?.toolCallId,
        update?.tool_call_id,
        update?.id,
        update?.callId
      );
      const status = firstString(update?.status, update?.state).toLowerCase();
      ensureClaudePanelState(this);
      if (toolCallId && ACP_TERMINAL_TOOL_STATUSES.has(status)) {
        this.claudeOpenToolCalls.delete(toolCallId);
      } else if (toolCallId && updateKind === "tool_call") {
        this.claudeOpenToolCalls.add(toolCallId);
      }
    }
    // P348 R2.1: output after readiness opens a model cycle; with no prompt open it is Claude's own turn.
    // session/load replay arrives before readiness and never counts. A child's output joins the turn but never
    // ends a cycle (only Claude's own cost marker does).
    if ((ownSessionUpdate || childSessionUpdate) && this.ready === true && this.historyReplayActive !== true &&
        CLAUDE_CYCLE_OUTPUT_UPDATES.has(updateKind)) {
      ClaudeCodeSession.prototype.noteClaudeCycleOutput.call(this, ownSessionUpdate ? updateKind : "child_output");
    }
    if (message?.params?.sessionId === this.providerSessionId) {
      const reportedModeId = claudeReportedModeId(update);
      if (reportedModeId) {
        this.providerCurrentModeId = reportedModeId;
        if (this.providerPermissionMode) this.providerPermissionMode.current_mode_id = reportedModeId;
      }
    }
    // The ACP runner also forwards synthetic SDK error text as assistant
    // chunks. Its actual API message IDs are distinct from SDK UUID fallbacks
    // (installed ACP messageIdForGrouping). Unqualified text waits for a
    // successful prompt response; tool/thought progress qualifies immediately.
    const providerProgress = ["agent_thought_chunk", "tool_call", "tool_call_update"].includes(updateKind) ||
      (updateKind === "agent_message_chunk" && /^msg_[A-Za-z0-9]+$/.test(update?.messageId || ""));
    if (message?.method === "session/update" &&
        message.params?.sessionId === this.providerSessionId && providerProgress) {
      this.emitActualPromptStart(active, `acp_session_update:${updateKind}`);
    }
    const coalescer = getToolCallInputCoalescer(this);
    const normalizedEvents = this.normalizeMessage(message).flatMap((event) => {
      if (this.historyReplayActive) event.history_replay = true;
      return coalescer.consume(event);
    });
    if (childSessionUpdate) {
      for (const event of normalizedEvents) event.claude_subagent_session = message.params.sessionId;
    }
    ClaudeCodeSession.prototype.deliverNormalizedEvents.call(
      this,
      normalizedEvents,
      updateKind,
      providerProgress
    );
    // P348 R2.3: the `usage_update` with `cost` ends the model cycle.
    if (ownSessionUpdate && updateKind === "usage_update" && update?.cost && this.claudeCycle) {
      ClaudeCodeSession.prototype.endClaudeCycle.call(this, "result", update?._meta?.["_claude/origin"] ?? null);
    }
  }

  deliverNormalizedEvents(normalizedEvents, updateKind, providerProgress) {
    if (normalizedEvents.length === 0) return;
    const promptState = this.activePromptState;
    const claudeTurn = promptState ? null : this.claudeTurn;
    const assembler = promptState?.assistantMessageAssembler ?? claudeTurn?.assembler ?? null;
    const events = assembler
      ? normalizedEvents.flatMap((event) => assembler.consume(event))
      : normalizedEvents;
    for (const event of events) {
      if (claudeTurn) {
        if (event.type !== "session.notice") {
          event.claude_initiated = true;
          event.claude_initiated_turn_id = claudeTurn.id;
        }
        this.emit("event", event);
        continue;
      }
      if ((promptState?.withheldCompletion || promptState?.foreignReportCycle) && event.type !== "session.notice") {
        event.claude_background_continuation = true;
        tagClaudeReportedTasks(event, promptState);
      } else if (promptState && !promptState.completionEmitted && event.claude_subagent_session &&
          event.type !== "session.notice") {
        // P360 R2 (open prompt): a background subagent another prompt started streams while this prompt is open;
        // its output reports that prompt's task (a sourced continuation), not this prompt's answer.
        const origin = this.claudeChildPrompts?.get(event.claude_subagent_session);
        if (origin && origin !== promptState && origin.startedTaskToolUses?.size) {
          event.claude_background_continuation = true;
          event.claude_task_tool_use_ids = [...origin.startedTaskToolUses];
        }
      }
      if (promptState) {
        if (isClaudeAcpPromptOutputEvent(event)) {
          promptState.outputSeen = true;
        }
        if (isClaudeAcpPromptAssistantOutputEvent(event)) {
          promptState.assistantOutputSeen = true;
        }
        if (isClaudeAcpPromptFinalOutputEvent(event)) {
          promptState.finalOutputSeen = true;
        }
      }
      if (promptState && updateKind === "agent_message_chunk" && !providerProgress &&
          !promptState.turnStartEmitted) {
        // SDK error chunks use the assistant channel too. Do not let them
        // establish Host progress or final-output truth before prompt success.
        (promptState.unqualifiedAssistantEvents ||= []).push(event);
      } else {
        if (isDuplicateClaudeLocalCommandOutput(promptState, event)) continue;
        this.emit("event", event);
      }
    }
  }

  handleAgentRequest(message) {
    if (message.method === "session/request_permission") {
      releaseHeldClaudeToolCalls(this);
      const event = normalizePermissionRequest(message);
      const requestId = event.request_id;
      getPendingControlMap(this).set(requestId, {
        rpcId: message.id,
        event,
        options: message.params?.options ?? [],
      });
      const autoApproval = this.shouldAutoApproveControlRequest(event.payload);
      if (autoApproval?.allow) {
        const optionId = selectPermissionOption(message.params?.options, true);
        if (optionId) {
          this.rpc.respond(message.id, { outcome: { outcome: "selected", optionId } });
          getPendingControlMap(this).delete(requestId);
          this.emit("event", {
            type: "control.auto_response",
            request_id: requestId,
            behavior: "allow",
            option_id: optionId,
            reason: autoApproval.reason,
          });
          return;
        }
      }
      this.emit("event", event);
      return;
    }
    this.rpc.reject(message.id, -32601, `Unsupported Claude ACP request method ${message.method}`);
    this.emit("event", {
      type: "runtime.error",
      phase: "agent_request",
      error: { message: `Unsupported Claude ACP request method ${message.method}` },
    });
  }

  normalizeMessage(message) {
    if (!message || typeof message !== "object") {
      return [];
    }
    if (message.method === "session/update") {
      return normalizeClaudeSessionUpdate(message.params);
    }
    if (message.method === "session/request_permission") {
      return [normalizePermissionRequest(message)];
    }
    if (message.type) {
      return normalizeLegacyMessage(this, message);
    }
    return normalizeClaudeSessionUpdate(message);
  }

  respondToControl(payload = {}) {
    const requestId = String(payload.request_id ?? payload.requestId ?? payload.id ?? "");
    const pendingMap = getPendingControlMap(this);
    const pending = pendingMap.get(requestId);
    if (!pending) {
      return false;
    }
    const response = payload.response ?? payload;
    if (response.grantSuggestion || payload.grantSuggestion) {
      this.applyPermissionSuggestionGrant(response.grantSuggestion ?? payload.grantSuggestion);
    }
    const explicitOutcome = response.outcome && typeof response.outcome === "object" ? response.outcome : null;
    const optionId =
      response.optionId ??
      response.option_id ??
      response.selected_option_id ??
      selectPermissionOption(pending.options, response.allow !== false && response.behavior !== "deny");
    const outcome = explicitOutcome ?? (optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" });
    writeAcpPermissionResponse(this, pending.rpcId ?? requestId, outcome);
    pendingMap.delete(requestId);
    return true;
  }

  getPendingControlRequests() {
    return [...getPendingControlMap(this).entries()].map(([requestId, entry]) => ({
      request_id: requestId,
      subtype: entry.event?.subtype ?? entry.subtype,
      payload: entry.event?.payload ?? entry.payload,
      ...entry.event,
    }));
  }

  shouldAutoApproveControlRequest(payload = {}) {
    const subtype = payload.subtype ?? payload.type;
    if (subtype !== "can_use_tool") {
      return null;
    }
    const toolName = payload.tool_name ?? payload.toolName ?? payload.name;
    // P327: "grant all" holds nothing for agent instruction files; other modes keep the hold.
    if (this.permissionMode !== "bypassPermissions" && hasSensitiveAgentFile(payload, this.cwd)) {
      return null;
    }
    if (!isPathSensitiveTool(toolName)) {
      return { allow: true, reason: "nonSensitiveTool" };
    }
    if (this.permissionMode === "bypassPermissions") {
      return { allow: true, reason: "bypassPermissions" };
    }
    const candidatePaths = extractCandidatePaths(payload.input ?? payload.tool_call ?? payload.raw_request);
    if (!candidatePaths.length) {
      return null;
    }
    const suggestionState = getPermissionSuggestionState(this);
    const allowed = [
      ...collectAllowedDirectories({
        cwd: this.cwd,
        workspacePolicy: this.options?.workspacePolicy ?? this.workspacePolicy,
        assetReadablePaths: this.options?.assetReadablePaths ?? this.assetReadablePaths,
      }),
      ...normalizeAllowedPathEntries(suggestionState.addedDirectories),
    ];
    if (suggestionState.acceptEdits && this.cwd) {
      allowed.push(resolve(this.cwd));
    }
    if (!allowed.length) {
      return null;
    }
    for (const candidate of candidatePaths) {
      const resolved = resolvePathForPolicy(candidate, this.cwd);
      if (!allowed.some((allowedPath) => isInsidePath(resolved, allowedPath))) {
        return null;
      }
      if (this.permissionMode === "addDirectories" && !isWritablePath(dirname(resolved))) {
        return null;
      }
    }
    if (suggestionState.acceptEdits) {
      return { allow: true, reason: "acceptEdits" };
    }
    if (suggestionState.addedDirectories?.length) {
      return { allow: true, reason: "addDirectories" };
    }
    if (this.permissionMode === "acceptEdits" || this.permissionMode === "addDirectories") {
      return { allow: true, reason: this.permissionMode };
    }
    return null;
  }

  applyPermissionSuggestionGrant(suggestion = {}) {
    const state = getPermissionSuggestionState(this);
    if (suggestion.type === "setMode" && suggestion.mode === "acceptEdits") {
      state.acceptEdits = true;
      this.emit?.("event", {
        type: "session.notice",
        subtype: "control.permission_grant_applied",
        grant: suggestion,
      });
      return "acceptEdits";
    }
    const directories =
      suggestion.type === "addDirectories"
        ? asArray(suggestion.directories ?? suggestion.paths ?? suggestion.path)
        : [suggestion.path ?? suggestion.directory ?? suggestion.dir].filter(Boolean);
    if (!directories.length) {
      return null;
    }
    const resolvedDirectories = directories.map((entry) => resolvePathForPolicy(entry, this.cwd));
    for (const resolved of resolvedDirectories) {
      if (!state.addedDirectories.some((entry) => resolvePathForPolicy(entry, this.cwd) === resolved)) {
        state.addedDirectories.push(resolved);
      }
      const policy = this.options?.workspacePolicy ?? this.workspacePolicy;
      if (
        !isWorkspaceAllowedPathPolicyDisabled(policy) &&
        policy?.allowedPaths &&
        !policy.allowedPaths.some((entry) => resolvePathForPolicy(entry.path ?? entry, this.cwd) === resolved)
      ) {
        policy.allowedPaths.push({ raw: resolved, path: resolved });
      }
    }
    this.emit?.("event", {
      type: "session.notice",
      subtype: "control.permission_grant_applied",
      grant: suggestion,
      directories: resolvedDirectories,
    });
    return resolvedDirectories[0] ?? null;
  }

  interrupt() {
    if (!this.ready || !this.providerSessionId) {
      return {
        status: "not_ready",
        accepted: false,
        idempotent: true,
        provider: "claude",
        provider_interrupt_attempted: false,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: Boolean(this.providerSessionId),
        reason: "claude_acp_session_not_ready",
        raw_provider_response_exposed: false,
      };
    }
    const activePromptState = this.activePromptState;
    // P348 R4.1: Stop stops the current turn and every background subagent, background command and Monitor;
    // schedules, wake-ups and /loop live in Claude Code's own scheduler and keep running. Commands and Monitors
    // end through their exact shells; session/cancel ends the turn and (perTaskStopAffordance off) every
    // background subagent. A reaction cycle Claude starts on the stopped tasks right after is cancelled too.
    const stoppedRows = ClaudeCodeSession.prototype.stopClaudeBackgroundCommands.call(this);
    const backgroundListed = asArray(this.backgroundTasks).length > 0 || stoppedRows.length > 0;
    if (backgroundListed) ClaudeCodeSession.prototype.cancelClaudeReactionCycle.call(this);
    const waitingTurn =
      activePromptState?.withheldCompletion && !activePromptState.completionEmitted ? activePromptState : null;
    if (!waitingTurn && !this.claudeTurn && backgroundListed &&
        (!activePromptState || activePromptState.promptSlotReleased === true || activePromptState.completionEmitted === true)) {
      this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
      return {
        status: "accepted",
        accepted: true,
        idempotent: false,
        provider: "claude",
        provider_interrupt_attempted: true,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: true,
        reason: "claude_background_work_stopped",
        release_delivery_state: true,
        raw_provider_response_exposed: false,
      };
    }
    if (waitingTurn || (!activePromptState && this.claudeTurn)) {
      if (this.claudeCycle || backgroundListed) {
        this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
      }
      this.claudeCycle = null;
      this.claudeOpenToolCalls?.clear();
      if (waitingTurn) {
        this.emitPromptCompletion(waitingTurn, {
          ...waitingTurn.withheldCompletion,
          status: "interrupted",
          stop_reason: "client_cancel",
        });
      } else {
        ClaudeCodeSession.prototype.completeClaudeTurn.call(this, "client_cancel", null, "interrupted");
      }
      return {
        status: "accepted",
        accepted: true,
        idempotent: false,
        provider: "claude",
        provider_interrupt_attempted: true,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: true,
        reason: waitingTurn ? "claude_turn_waiting_for_background_work" : "claude_initiated_turn",
        raw_provider_response_exposed: false,
      };
    }
    if (
      !activePromptState ||
      activePromptState.promptSlotReleased === true ||
      activePromptState.completionEmitted === true
    ) {
      return {
        status: "no_active_prompt",
        accepted: false,
        idempotent: true,
        provider: "claude",
        provider_interrupt_attempted: false,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: true,
        reason: "claude_acp_prompt_not_in_flight",
        raw_provider_response_exposed: false,
      };
    }
    if (activePromptState.cancelRequested === true) {
      return {
        status: "already_interrupting",
        accepted: true,
        idempotent: true,
        provider: "claude",
        provider_interrupt_attempted: false,
        provider_interrupt_method: "session/cancel",
        provider_session_id_present: true,
        reason: "claude_acp_cancel_already_requested",
        raw_provider_response_exposed: false,
      };
    }
    activePromptState.cancelRequested = true;
    this.rpc.notify("session/cancel", { sessionId: this.providerSessionId });
    return {
      status: "accepted",
      accepted: true,
      idempotent: false,
      provider: "claude",
      provider_interrupt_attempted: true,
      provider_interrupt_method: "session/cancel",
      provider_session_id_present: true,
      raw_provider_response_exposed: false,
    };
  }

  stop() {
    if (!this.proc || !this.alive) {
      return;
    }
    this.stopping = true;
    this.rpc?.expectClose?.();
    try {
      if (this.ready && this.providerSessionId && this.activePromptCount > 0) {
        this.rpc?.notify("session/cancel", { sessionId: this.providerSessionId });
      }
      this.proc.stdin?.end?.();
    } catch {
      // Best-effort shutdown only.
    }
    this.proc.kill?.("SIGTERM");
  }

  kill() {
    if (!this.proc || !this.alive) {
      return;
    }
    this.stopping = true;
    this.rpc?.expectClose?.();
    this.proc.kill?.("SIGKILL");
  }

  handleProcessExit(code, signal) {
    const exitDiagnostic = buildClaudeAcpExitDiagnostic(this, code, signal);
    this.alive = false;
    this.ready = false;
    this.rpc?.close?.();
    // P348: the background task list belongs to this process (SDK: reset when the CLI process ends), so a turn
    // that only waited for it is over; nothing more will arrive for it.
    this.backgroundTasks = [];
    this.claudeCycle = null;
    this.claudeOpenToolCalls?.clear();
    if (this.claudeQuietTimer) clearTimeout(this.claudeQuietTimer);
    this.claudeQuietTimer = null;
    const waitingPrompt = this.activePromptState;
    if (waitingPrompt?.withheldCompletion && !waitingPrompt.completionEmitted) {
      this.emitPromptCompletion(waitingPrompt, waitingPrompt.withheldCompletion);
    }
    if (this.claudeTurn) {
      ClaudeCodeSession.prototype.completeClaudeTurn.call(this, "process_exit", null, "interrupted");
    }
    if (!this.readinessSettled) {
      const readinessError = new Error(exitDiagnostic.summary);
      readinessError.code = "claude_acp_provider_early_exit";
      readinessError.data = exitDiagnostic;
      readinessError.readiness_stage = "process_exit";
      this.rejectReadiness(readinessError);
    }
    if (exitDiagnostic.early_exit) {
      const error = new Error(exitDiagnostic.summary);
      error.code = "claude_acp_provider_early_exit";
      error.data = exitDiagnostic;
      this.emitRuntimeError(error, {
        phase: "exit",
        ...exitDiagnostic,
      });
    }
    const payload = {
      type: "session.exit",
      code,
      signal,
      provider_session_id: this.providerSessionId || null,
      provider_resume_id: this.providerResumeId || this.providerSessionId || null,
      early_exit: exitDiagnostic.early_exit,
      exit_reason: exitDiagnostic.reason,
      exit_diagnostic: exitDiagnostic,
      display_text: exitDiagnostic.early_exit
        ? `${exitDiagnostic.summary}.`
        : undefined,
    };
    this.emit("event", payload);
    this.emit("exit", code, signal);
  }

  emitRuntimeError(error, context = {}) {
    if (
      this.stopping &&
      /Claude ACP (?:runner|JSON-RPC client) (?:exited|closed)/i.test(
        String(error?.message ?? "")
      )
    ) {
      return;
    }
    const diagnosticError = describeError(error);
    this.lastRuntimeError = compactObject({
      error: diagnosticError,
      context,
      created_at: new Date().toISOString(),
    });
    this.emit("event", {
      type: "runtime.error",
      provider: this.provider,
      error: diagnosticError,
      context,
    });
  }
}

export class ClaudeCodeAdapter {
  constructor(options = {}) {
    this.options = { ...options };
    if (
      !this.options.runnerPath &&
      typeof process.env.OYSTERUN_TEST_CLAUDE_ACP_RUNNER_PATH === "string" &&
      process.env.OYSTERUN_TEST_CLAUDE_ACP_RUNNER_PATH.trim()
    ) {
      this.options.runnerPath = process.env.OYSTERUN_TEST_CLAUDE_ACP_RUNNER_PATH.trim();
    }
    this.providerId = "claude";
    this.capabilities = { interactiveSession: true, resume: true };
    this.sessions = new Map();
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
    if (typeof this.options.getConfiguredCommand === "function") {
      return this.options.getConfiguredCommand();
    }
    return this.options.authCommand || this.options.command || "claude";
  }

  startSession(options = {}) {
    const configuredCommand =
      options.authCommand ||
      this.getConfiguredCommand() ||
      this.options.authCommand ||
      this.options.command ||
      "claude";
    const session = new ClaudeCodeSession({
      ...this.options,
      ...options,
      authCommand: configuredCommand,
      hostServiceDir: this.options.hostServiceDir || HOST_SERVICE_DIR,
    });
    const key = options.sessionId || options.id || session.providerSessionId || `${Date.now()}-${Math.random()}`;
    this.sessions.set(key, session);
    session.on("exit", () => {
      this.sessions.delete(key);
    });
    return session;
  }

  sendMessage(session, message) {
    const text =
      typeof message === "string"
        ? message
        : message?.text ?? message?.rawText ?? message?.content ?? message?.prompt ?? "";
    session.send(text, typeof message === "object" ? { messageId: message.messageId } : {});
  }

  respondToControl(session, response) {
    return session.respondToControl(response);
  }

  stopSession(session) {
    session.stop();
  }

  interruptSession(session) {
    return session.interrupt();
  }

  killSession(session) {
    session.kill();
  }
}

export default ClaudeCodeAdapter;
