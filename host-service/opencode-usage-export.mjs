import { spawn } from "node:child_process";
import { compareOpencodeVersions } from "./opencode-version.mjs";

// P486 QU1-A (Owner 2026-11-13): OpenCode's ACP turn usage covers only the
// last model call, so token usage comes from OpenCode's own per-call records
// (`opencode export <sessionId>`, main Session and subagent Sessions), one row
// per assistant message ID. The export is a CLI output, not a documented API:
// every record is checked field by field, and a mismatch is never guessed
// around. The caller then records the ACP numbers as partial and the Host log
// gets one `[opencode-usage] export_format_mismatch` line naming the OpenCode
// version and the fields (proposal "用量讀取的防護", layer 1).

const DEFAULT_EXPORT_TIMEOUT_MS = 15_000;
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isText = (value) => typeof value === "string" && value.length > 0;

// P644: OpenCode 2.x replaced `opencode export` with `opencode session export`
// and a new record format (messages[].type, model.{id,providerID}, content[] with
// the `subagent` tool). "v2" for OpenCode 2.0.0 and later, "v1" before.
export function opencodeExportFormat(version) {
  try {
    return compareOpencodeVersions(version, "2.0.0") >= 0 ? "v2" : "v1";
  } catch {
    return "v1";
  }
}

export class OpencodeExportError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "OpencodeExportError";
    this.code = code;
    this.details = details;
  }
}

// Field check of one export. Returns the list of fields that are missing or
// of the wrong type; an empty list means every record can be read.
export function checkOpencodeExportShape(exported) {
  const mismatches = [];
  if (!exported || typeof exported !== "object") return ["export"];
  if (!isText(exported.info?.id)) mismatches.push("info.id");
  if (!Array.isArray(exported.messages)) {
    mismatches.push("messages");
    return mismatches;
  }
  exported.messages.forEach((message, index) => {
    const info = message?.info;
    if (!info || typeof info !== "object") {
      mismatches.push(`messages[${index}].info`);
      return;
    }
    if (info.role !== "assistant") return;
    const at = (field) => `messages[${index}].info.${field}`;
    if (!isText(info.id)) mismatches.push(at("id"));
    if (!isText(info.modelID)) mismatches.push(at("modelID"));
    if (!isText(info.providerID)) mismatches.push(at("providerID"));
    if (!isCount(info.time?.created)) mismatches.push(at("time.created"));
    const tokens = info.tokens;
    for (const field of ["input", "output", "reasoning"]) {
      if (!isCount(tokens?.[field])) mismatches.push(at(`tokens.${field}`));
    }
    for (const field of ["read", "write"]) {
      if (!isCount(tokens?.cache?.[field])) mismatches.push(at(`tokens.cache.${field}`));
    }
    if (!Array.isArray(message.parts)) mismatches.push(`messages[${index}].parts`);
  });
  return mismatches;
}

// P644: the 2.x field check (OpenCode 2.3.2 record format).
export function checkOpencode2ExportShape(exported) {
  const mismatches = [];
  if (!exported || typeof exported !== "object") return ["export"];
  if (!isText(exported.info?.id)) mismatches.push("info.id");
  if (!Array.isArray(exported.messages)) {
    mismatches.push("messages");
    return mismatches;
  }
  exported.messages.forEach((message, index) => {
    const at = (field) => `messages[${index}].${field}`;
    if (!isText(message?.type)) {
      mismatches.push(at("type"));
      return;
    }
    if (message.type !== "assistant") return;
    if (!isText(message.id)) mismatches.push(at("id"));
    if (!isText(message.model?.id)) mismatches.push(at("model.id"));
    if (!isText(message.model?.providerID)) mismatches.push(at("model.providerID"));
    if (!isCount(message.time?.created)) mismatches.push(at("time.created"));
    const tokens = message.tokens;
    for (const field of ["input", "output", "reasoning"]) {
      if (!isCount(tokens?.[field])) mismatches.push(at(`tokens.${field}`));
    }
    for (const field of ["read", "write"]) {
      if (!isCount(tokens?.cache?.[field])) mismatches.push(at(`tokens.cache.${field}`));
    }
    if (!Array.isArray(message.content)) mismatches.push(at("content"));
  });
  return mismatches;
}

export function opencode2ExportCalls(exported, { sinceMs = 0 } = {}) {
  const sessionId = exported.info.id;
  return exported.messages
    .filter((message) => message.type === "assistant" && message.time.created >= sinceMs)
    .map((message) => ({
      id: message.id,
      session_id: sessionId,
      created_ms: message.time.created,
      completed: isCount(message.time?.completed),
      model: `${message.model.providerID}/${message.model.id}`,
      usage: opencodeCallUsage(message.tokens),
    }))
    .sort((a, b) => a.created_ms - b.created_ms);
}

// Subagent Sessions started by `subagent` tool calls of this Session (2.x).
export function opencode2ExportChildSessionIds(exported, { sinceMs = 0 } = {}) {
  const ids = [];
  for (const message of exported.messages) {
    if (message.type !== "assistant" || message.time.created < sinceMs) continue;
    for (const part of message.content) {
      const childId = part?.type === "tool" && part.name === "subagent" ? part.state?.metadata?.sessionID : null;
      if (isText(childId) && !ids.includes(childId)) ids.push(childId);
    }
  }
  return ids;
}

// One usage payload per assistant message (one model call). OpenCode's input
// excludes cached input and its output excludes reasoning; Oysterun's output
// category includes reasoning (the same rule as the ACP fallback below).
export function opencodeCallUsage(tokens) {
  const reasoning = tokens.reasoning;
  return {
    inputTokens: tokens.input,
    cachedReadTokens: tokens.cache.read,
    cachedWriteTokens: tokens.cache.write,
    outputTokens: tokens.output + reasoning,
    thoughtTokens: reasoning,
    totalTokens: tokens.input + tokens.cache.read + tokens.cache.write + tokens.output + reasoning,
  };
}

// The calls of one exported Session, oldest first. `sinceMs` keeps calls of an
// earlier turn out (a Host restart forgets which calls were recorded).
export function opencodeExportCalls(exported, { sinceMs = 0 } = {}) {
  const sessionId = exported.info.id;
  return exported.messages
    .filter((message) => message.info.role === "assistant" && message.info.time.created >= sinceMs)
    .map((message) => ({
      id: message.info.id,
      session_id: sessionId,
      created_ms: message.info.time.created,
      completed: isCount(message.info.time?.completed),
      model: `${message.info.providerID}/${message.info.modelID}`,
      usage: opencodeCallUsage(message.info.tokens),
    }))
    .sort((a, b) => a.created_ms - b.created_ms);
}

// Subagent Sessions started by `task` tool calls of this Session.
export function opencodeExportChildSessionIds(exported, { sinceMs = 0 } = {}) {
  const ids = [];
  for (const message of exported.messages) {
    if (message.info.role !== "assistant" || message.info.time.created < sinceMs) continue;
    for (const part of message.parts) {
      const childId = part?.type === "tool" && part.tool === "task" ? part.state?.metadata?.sessionId : null;
      if (isText(childId) && !ids.includes(childId)) ids.push(childId);
    }
  }
  return ids;
}

// The ACP PromptResponse.usage of the turn's last call, with OpenCode's rules:
// cache fields are omitted when 0 and thoughtTokens are outside outputTokens.
// Used only when the export cannot be read; the caller marks it partial.
export function opencodeAcpUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const read = isCount(usage.cachedReadTokens) ? usage.cachedReadTokens : 0;
  const write = isCount(usage.cachedWriteTokens) ? usage.cachedWriteTokens : 0;
  const thought = isCount(usage.thoughtTokens) ? usage.thoughtTokens : 0;
  if (!isCount(usage.inputTokens) || !isCount(usage.outputTokens)) return null;
  return {
    inputTokens: usage.inputTokens,
    cachedReadTokens: read,
    cachedWriteTokens: write,
    outputTokens: usage.outputTokens + thought,
    thoughtTokens: thought,
    ...(isCount(usage.totalTokens) ? { totalTokens: usage.totalTokens } : {}),
  };
}

function parseExportStdout(stdout) {
  const start = stdout.indexOf("{");
  if (start < 0) throw new OpencodeExportError("opencode_export_not_json", "opencode export printed no JSON");
  try {
    return JSON.parse(stdout.slice(start));
  } catch {
    throw new OpencodeExportError("opencode_export_not_json", "opencode export printed invalid JSON");
  }
}

export function runOpencodeExport(command, sessionId, options = {}) {
  const args = options.format === "v2" ? ["session", "export", sessionId] : ["export", sessionId];
  return new Promise((resolvePromise, rejectPromise) => {
    let proc;
    try {
      proc = (options.spawnFn || spawn)(command, args, {
        cwd: options.cwd,
        env: { ...process.env, ...(options.env || {}), OPENCODE_DISABLE_AUTOUPDATE: "1" },
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      rejectPromise(new OpencodeExportError("opencode_export_spawn_failed", error.message));
      return;
    }
    let stdout = "";
    let bytes = 0;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      settle(rejectPromise, new OpencodeExportError("opencode_export_timeout", "opencode export timed out"));
    }, options.timeoutMs || DEFAULT_EXPORT_TIMEOUT_MS);
    timer.unref?.();
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_EXPORT_BYTES) {
        proc.kill("SIGKILL");
        settle(rejectPromise, new OpencodeExportError("opencode_export_too_large", "opencode export output is too large"));
        return;
      }
      stdout += chunk;
    });
    proc.on("error", (error) =>
      settle(rejectPromise, new OpencodeExportError("opencode_export_spawn_failed", error.message)));
    proc.on("exit", (code) => {
      if (code !== 0) {
        settle(rejectPromise, new OpencodeExportError("opencode_export_failed", `opencode export exited with ${code}`));
        return;
      }
      try {
        settle(resolvePromise, parseExportStdout(stdout));
      } catch (error) {
        settle(rejectPromise, error);
      }
    });
  });
}

// Reads the main Session and the subagent Sessions it started since sinceMs.
// Resolves { calls } or rejects with an OpencodeExportError whose
// details.mismatches lists the fields that failed the check.
export async function readOpencodeTurnCalls({ command, sessionId, sinceMs, childSessionIds = [], exportFn, format = "v1", ...options }) {
  const read = exportFn || ((id) => runOpencodeExport(command, id, { ...options, format }));
  const v2 = format === "v2";
  const checked = async (id) => {
    const exported = await read(id);
    const mismatches = (v2 ? checkOpencode2ExportShape : checkOpencodeExportShape)(exported);
    if (mismatches.length) {
      throw new OpencodeExportError("opencode_export_format_mismatch", "opencode export format changed", {
        session_id: id,
        opencode_version: typeof exported?.info?.version === "string" ? exported.info.version : null,
        mismatches: mismatches.slice(0, 20),
      });
    }
    return exported;
  };
  const main = await checked(sessionId);
  const childIds = v2 ? opencode2ExportChildSessionIds : opencodeExportChildSessionIds;
  const sessionCalls = v2 ? opencode2ExportCalls : opencodeExportCalls;
  const children = [...new Set([...childSessionIds, ...childIds(main, { sinceMs })])];
  const calls = sessionCalls(main, { sinceMs });
  for (const childId of children) {
    const child = await checked(childId);
    calls.push(...sessionCalls(child).map((call) => ({ ...call, subagent: true })));
  }
  return {
    calls,
    child_session_ids: children,
    opencode_version: typeof main.info?.version === "string" ? main.info.version : null,
    main_messages: main.messages,
  };
}
