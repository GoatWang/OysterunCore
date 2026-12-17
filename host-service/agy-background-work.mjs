import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// P423 stage 2c (proposal 20261027_5 "第二階段需求" items 8 and 9): agy hooks tell
// the Host when the main Agent wakes after a subagent reports and when it has
// finished writing; the answer is read from agy's transcript file.

export const OYSTERUN_AGY_HOOK_GROUP = "oysterun";
export const OYSTERUN_AGY_HOOK_SPOOL_ENV = "OYSTERUN_AGY_HOOK_SPOOL";
// PreToolUse is never registered: an empty result there is read as a denial.
export const OYSTERUN_AGY_HOOK_EVENTS = Object.freeze([
  "SessionStart",
  "PreInvocation",
  "PostInvocation",
  "Stop",
  "PostToolUse",
]);
const TOOL_EVENTS = new Set(["PostToolUse"]);
const HOOK_TIMEOUT_SECONDS = 10;
export const AGY_HOOK_SCRIPT_PATH = fileURLToPath(new URL("./agy-hook.mjs", import.meta.url));

export function agyHooksPath(homeDir = homedir()) {
  return join(homeDir, ".gemini", "config", "hooks.json");
}

export const OYSTERUN_AGY_HOOK_NODE_ENV = "OYSTERUN_AGY_HOOK_NODE";
export const OYSTERUN_AGY_HOOK_SCRIPT_ENV = "OYSTERUN_AGY_HOOK_SCRIPT";

// P720: hooks.json is one file per user account, shared by every Host on the
// computer, so the group names no Host. agy runs each command through a shell;
// the agy started by a Host carries that Host's node and hook script in its
// environment (AgyAcpSession.setUpHooks). An agy without them, such as the
// user's own terminal, gets {} at once.
export function buildOysterunAgyHookGroup() {
  const entry = (event) => ({
    type: "command",
    command: `[ -n "$${OYSTERUN_AGY_HOOK_SCRIPT_ENV}" ] && exec "$${OYSTERUN_AGY_HOOK_NODE_ENV}" "$${OYSTERUN_AGY_HOOK_SCRIPT_ENV}" ${event}; echo '{}'`,
    timeout: HOOK_TIMEOUT_SECONDS,
  });
  return Object.fromEntries(
    OYSTERUN_AGY_HOOK_EVENTS.map((event) => [
      event,
      TOOL_EVENTS.has(event) ? [{ matcher: ".*", hooks: [entry(event)] }] : [entry(event)],
    ])
  );
}

function writeAtomically(path, text, mode) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.oysterun-${process.pid}-${Date.now()}.tmp`;
  writeFileSync(temporary, text, { mode });
  renameSync(temporary, path);
}

// Adds or updates only the Oysterun group; every other group is kept as is. A
// file that is not a JSON object is never rewritten.
export function installOysterunAgyHooks({ homeDir = homedir(), group = buildOysterunAgyHookGroup() } = {}) {
  const path = agyHooksPath(homeDir);
  let current = {};
  let mode = 0o600;
  if (existsSync(path)) {
    mode = statSync(path).mode & 0o777;
    try {
      current = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return { installed: false, reason: "hooks_json_unreadable", path };
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return { installed: false, reason: "hooks_json_unreadable", path };
    }
  }
  if (JSON.stringify(current[OYSTERUN_AGY_HOOK_GROUP]) === JSON.stringify(group)) {
    return { installed: true, changed: false, path };
  }
  writeAtomically(path, `${JSON.stringify({ ...current, [OYSTERUN_AGY_HOOK_GROUP]: group }, null, 2)}\n`, mode);
  return { installed: true, changed: true, path };
}

export function removeOysterunAgyHooks({ homeDir = homedir() } = {}) {
  const path = agyHooksPath(homeDir);
  if (!existsSync(path)) return { removed: false, reason: "no_hooks_json", path };
  let current;
  try {
    current = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { removed: false, reason: "hooks_json_unreadable", path };
  }
  if (!current || typeof current !== "object" || Array.isArray(current) || !(OYSTERUN_AGY_HOOK_GROUP in current)) {
    return { removed: false, reason: "no_oysterun_group", path };
  }
  const { [OYSTERUN_AGY_HOOK_GROUP]: _removed, ...rest } = current;
  if (Object.keys(rest).length === 0) {
    rmSync(path);
    return { removed: true, deleted_file: true, path };
  }
  writeAtomically(path, `${JSON.stringify(rest, null, 2)}\n`, statSync(path).mode & 0o777);
  return { removed: true, deleted_file: false, path };
}

// agy's transcript_full.jsonl is not a documented format (known limit 5).
// Unreadable lines or files return null so the caller shows the plain notice.
export function readAgyTranscript(path) {
  if (typeof path !== "string" || !path) return null;
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const records = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      return null;
    }
    if (!record || typeof record !== "object" || !Number.isInteger(record.step_index)) return null;
    records.push(record);
  }
  return records;
}

const contentOf = (record) => (typeof record?.content === "string" ? record.content : "");

// The subagent a step created: `Created the following subagent: {"conversationId": ...}`.
export function agyCreatedSubagentId(records, stepIndex) {
  const record = (records || []).find((entry) => entry.step_index === stepIndex);
  const match = /Created the following subagent:\s*\{[\s\S]*?"conversationId":\s*"([0-9a-f-]{8,})"/.exec(contentOf(record));
  return match ? match[1] : null;
}

// How each known subagent ended, from the main Agent's transcript.
export function agySubagentEnds(records, subagents) {
  const ends = new Map();
  for (const record of records || []) {
    const content = contentOf(record);
    for (const subagent of subagents) {
      if (!subagent.conversation_id || ends.has(subagent.conversation_id)) continue;
      if (record.step_index <= (subagent.created_step ?? -1)) continue;
      if (record.type === "SYSTEM_MESSAGE" && content.includes(`sender=${subagent.conversation_id}`)) {
        ends.set(subagent.conversation_id, { kind: "reported", step_index: record.step_index });
      } else if (content.includes(`Subagent ${subagent.conversation_id} has gone idle`)) {
        ends.set(subagent.conversation_id, { kind: "idle", step_index: record.step_index });
      } else if (/Successfully killed \d+ subagent/.test(content)) {
        // agy's manage_subagents kill, when the user asks agy in the Chat to stop a subagent.
        const roles = /Killed roles:\s*(.+)$/m.exec(content)?.[1]?.split(",").map((role) => role.trim()) || [];
        if (subagent.role && roles.includes(subagent.role)) {
          ends.set(subagent.conversation_id, { kind: "killed", step_index: record.step_index });
        }
      }
    }
  }
  return ends;
}

// A background wake: from the wake's first PreInvocation (initialNumSteps),
// the subagent reports (SYSTEM_MESSAGE) and then the main Agent's responses.
// Returns null when the transcript has no answer for this wake.
export function agyWakeAnswer(records, initialNumSteps) {
  if (!Array.isArray(records) || !Number.isInteger(initialNumSteps)) return null;
  const steps = records.filter((record) => record.step_index >= initialNumSteps);
  const firstReport = steps.findIndex((record) => record.type === "SYSTEM_MESSAGE");
  if (firstReport < 0) return null;
  const reporters = [];
  const texts = [];
  const tools = [];
  for (const record of steps.slice(firstReport)) {
    if (record.type === "SYSTEM_MESSAGE") {
      const sender = /sender=([0-9a-f-]{8,})/.exec(contentOf(record))?.[1];
      if (sender && !reporters.includes(sender)) reporters.push(sender);
      continue;
    }
    if (record.type === "PLANNER_RESPONSE") {
      if (contentOf(record).trim()) texts.push(contentOf(record));
      (Array.isArray(record.tool_calls) ? record.tool_calls : []).forEach((call, index) => {
        tools.push({ id: `agy-transcript-${record.step_index}-${index}`, step_index: record.step_index, name: String(call?.name || "tool"), input: call?.args ?? null, output: null });
      });
      continue;
    }
    if (record.type === "GENERIC") {
      const pending = tools.find((tool) => tool.output === null && tool.step_index < record.step_index);
      if (pending) pending.output = contentOf(record);
    }
  }
  const text = texts.join("\n\n");
  if (!text.trim()) return null;
  return { text, tools, reporters };
}
