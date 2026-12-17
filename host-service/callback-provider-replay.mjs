import { createHash } from "node:crypto";

export const CALLBACK_RESTART_PREFIX = "（Host 重啟後重送）";
const digest = (text) => createHash("sha256").update(text).digest("hex");
const textOf = (content) => typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((part) => part?.type === "text")
    .map((part) => part.text || "").join("")
  : content?.type === "text" ? content.text || "" : "";
const callbackText = (text) => (text.startsWith("[Oysterun Complete message]\n") ||
  text.startsWith(`${CALLBACK_RESTART_PREFIX}\n[Oysterun Complete message]\n`)) &&
  /^Callback ID: \S+$/m.test(text);
const unknown = (reason) => ({ status: "unknown", reason });

// ACP's Claude replay omits stop_reason. Read the same SDK conversation chain
// without a limit, including system boundaries, to distinguish final answers
// from streamed blocks and tool results. Never infer absence across compaction.
export function classifyClaudeCallbackReplay(messages, text, { sessionId, complete = false } = {}) {
  if (!complete || !Array.isArray(messages)) return unknown("claude_history_unavailable");
  let found = null;
  let current = null;
  let restricted = false;
  for (const row of messages) {
    if (row.session_id && row.session_id !== sessionId) return unknown("claude_history_identity_mismatch");
    if (row.parent_tool_use_id) continue;
    const content = row.message?.content;
    const value = textOf(content);
    if (row.type === "system" || row.isCompactSummary === true ||
        /This session is being continued from a previous conversation|The conversation so far has been compacted/.test(value)) {
      restricted = true;
      if (current && !current.completed) current.incompleteRange = true;
    }
    if (row.type === "user" && !(Array.isArray(content) && content.some((part) => part?.type === "tool_result"))) {
      current = value === text ? { turnId: row.uuid, completed: false } : null;
      if (current) found = current;
    } else if (current && row.type === "assistant" && row.message?.stop_reason === "end_turn" &&
        row.message?.model !== "<synthetic>" && value.trim() && row.isApiErrorMessage !== true) {
      current.completed = true;
    }
  }
  if (found?.completed) return { status: "accepted_completed", turnId: found.turnId };
  if (found && !found.incompleteRange) return { status: "accepted_unanswered", turnId: found.turnId };
  if (found || restricted || !messages.length) return unknown("claude_history_range_incomplete");
  return { status: "not_accepted" };
}

// Only callback hashes and terminal facts survive replay, never tool output or
// whole messages. The ordered root replay segment binds a terminal marker to
// its preceding user prompt; another prompt ends that segment.
export class GrokCallbackReplay {
  constructor(sessionId) {
    this.sessionId = sessionId;
    this.callbacks = new Map();
    this.current = null;
    this.complete = false;
    this.restricted = false;
    this.firstPromptIndex = null;
    this.lastPromptIndex = null;
  }

  consume(message) {
    if (this.complete || message.params?.sessionId !== this.sessionId) return;
    const update = message.params?.update;
    if (!update) return;
    const kind = update.sessionUpdate;
    if (/compact|rewind|truncate/.test(kind || "")) {
      this.restricted = true;
      if (this.current) this.current.incompleteRange = true;
    }
    if (message.method === "session/update" && kind === "user_message_chunk") {
      const text = textOf(update.content);
      const index = update._meta?.promptIndex;
      if (this.firstPromptIndex === null) this.firstPromptIndex = Number.isInteger(index) ? index : -1;
      if (!Number.isInteger(index) || (this.lastPromptIndex !== null && index !== this.lastPromptIndex + 1)) {
        this.restricted = true;
        if (this.current) this.current.incompleteRange = true;
      }
      this.lastPromptIndex = index;
      this.current = callbackText(text) ? { completed: false, hasText: false, promptIndex: index } : null;
      if (this.current) this.callbacks.set(digest(text), this.current);
    } else if (this.current && message.method === "session/update" && kind === "agent_message_chunk") {
      this.current.hasText ||= Boolean(textOf(update.content).trim());
    } else if (this.current && message.method === "_x.ai/session/update" && kind === "turn_completed") {
      this.current.turnId = update.prompt_id;
      this.current.completed = Boolean(update.prompt_id && update.stop_reason === "end_turn" &&
        !update.error_kind && (this.current.hasText || update.agent_result?.trim()));
      this.current = null;
    }
  }

  finish() { this.complete = true; }

  classify(text) {
    if (!this.complete) return unknown("grok_replay_not_finished");
    const match = this.callbacks.get(digest(text));
    if (match?.completed) return { status: "accepted_completed", turnId: match.turnId };
    if (match && !match.incompleteRange) return { status: "accepted_unanswered", turnId: match.turnId || null };
    if (match || this.restricted || this.firstPromptIndex !== 0) return unknown("grok_replay_range_incomplete");
    return { status: "not_accepted" };
  }
}
