import { createHash } from "crypto";
import { realpathSync } from "fs";
import { TelegramBotApiAdapter } from "./telegram-adapter.mjs";
import {
  TELEGRAM_IMAGE_FALLBACK,
  TelegramMediaContractError,
  sanitizeTelegramMediaFilename,
  telegramMediaSha256,
  validateTelegramImageBytes,
} from "./telegram-media.mjs";
import {
  COMPLETE_MESSAGE_PROVIDER_COMPLETION_COMPLETED_STATE,
  COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE,
  isSuccessfulProviderCompletionStatus,
} from "./provider-completion-notification-contract.mjs";

const DEFAULT_POLL_INTERVAL_MS = 2500;
const DEFAULT_LONG_POLL_TIMEOUT_SECONDS = 25;
const DEFAULT_TYPING_INTERVAL_MS = 4000;
const DEFAULT_OUTBOUND_TURN_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_TRANSCRIPT_LIMIT = 50;
/**
 * P809 (Owner spec #7): Extract only the trailing digits of the numeric Telegram bot ID
 * BEFORE the colon (e.g. "123456789:SECRET" -> "6789"). Never expose anything after ":".
 */
export function extractTelegramBotIdEnding(botToken, maxDigits = 4) {
  if (typeof botToken !== "string") return null;
  const trimmed = botToken.trim();
  const colonIndex = trimmed.indexOf(":");
  if (colonIndex <= 0) return null;
  const botIdPart = trimmed.slice(0, colonIndex).trim();
  if (!/^\d+$/.test(botIdPart)) return null;
  const digits = Math.max(1, Number.isInteger(maxDigits) ? maxDigits : 4);
  return botIdPart.slice(-digits);
}

const TELEGRAM_POLL_CONFLICT_REASON =
  "telegram_poll_conflict_other_consumer";
const TELEGRAM_AGENT_FOLDER_OWNER_REASON =
  "agent_folder_owned_by_another_session";
const TELEGRAM_BOT_IDENTITY_OWNER_REASON =
  "bot_identity_owned_by_another_session";
const TELEGRAM_OWNERSHIP_CLAIM_LOST_REASON =
  "telegram_ownership_claim_lost_during_startup";
const MAX_TELEGRAM_OUTBOUND_LENGTH = 3500;
const MAX_TELEGRAM_MESSAGE_LENGTH = 4096;
const MAX_TELEGRAM_IMAGE_CAPTION_LENGTH = 1024;
const MAX_TELEGRAM_ALBUM_ITEMS = 10;
const DEFAULT_ALBUM_AGGREGATION_WINDOW_MS = 1500;
// Listener start retries after a transient failure: 30 s, 1 min, 2 min, 5 min,
// then every 5 min until it starts, Telegram is disabled, its settings change
// or the Session stops.
export const TELEGRAM_START_RETRY_DELAYS_MS = Object.freeze([30_000, 60_000, 120_000, 300_000]);
const TELEGRAM_START_REMINDER_AFTER_FAILED_RETRIES = 3;
const TELEGRAM_MANUAL_REFRESH_REASON = "session_status_telegram_config_refresh";
const TELEGRAM_START_RETRY_REASON = "telegram_start_retry";
// Only these start a pending outage's attempt at once; other refreshes (for
// example a Chat binding becoming ready) keep the retry schedule.
const TELEGRAM_IMMEDIATE_START_REASONS = new Set([
  TELEGRAM_START_RETRY_REASON,
  TELEGRAM_MANUAL_REFRESH_REASON,
  "session_profile_config_persisted",
  "session_profile_config_runtime_only",
]);
const TELEGRAM_NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "EHOSTUNREACH",
  "ENETUNREACH", "EPIPE", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT",
]);
const TELEGRAM_CODE_BLOCK_REG = /```(?:[^\n]*)\n?([\s\S]*?)```/g;
const TELEGRAM_INLINE_CODE_REG = /`([^`\n]+)`/g;
const TELEGRAM_MARKDOWN_LINK_REG = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const TELEGRAM_BARE_URL_REG = /https?:\/\/[^\s<>\u0000]+/gi;
const TELEGRAM_MESSAGE_EFFECTS = Object.freeze({
  CONFETTI: "5046509860389126442",
  THUMBS_UP: "5107584321108051014",
  THUMBS_DOWN: "5104858069142078462",
});

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function isTelegramPollConflictError(err) {
  return /conflict:\s*terminated by other getupdates request/i.test(
    normalizeString(err?.message || err)
  );
}

// Transient failures (network, Telegram 5xx, 429) retry; setting failures
// (rejected token, bot in use, external poll conflict) never retry.
export function classifyTelegramStartFailure(err) {
  if (isTelegramPollConflictError(err)) {
    return { reason_class: "external_poll_conflict", retryable: false, http_status: 409 };
  }
  const status = Number.isInteger(err?.telegramHttpStatus) ? err.telegramHttpStatus : null;
  if (status === 429) {
    return {
      reason_class: "telegram_rate_limited",
      retryable: true,
      http_status: 429,
      retry_after_seconds: Number(err.telegramRetryAfterSeconds) > 0 ? Number(err.telegramRetryAfterSeconds) : null,
    };
  }
  if (status !== null && status >= 500 && status <= 599) {
    return { reason_class: "telegram_server_error", retryable: true, http_status: status };
  }
  if (status === 401 || status === 404) {
    return { reason_class: "bot_token_rejected", retryable: false, http_status: status };
  }
  const code = normalizeString(err?.code || err?.cause?.code);
  if (
    status === null &&
    (err instanceof TypeError || ["AbortError", "TimeoutError"].includes(err?.name) ||
      TELEGRAM_NETWORK_ERROR_CODES.has(code))
  ) {
    return { reason_class: "telegram_unreachable", retryable: true, http_status: null };
  }
  return { reason_class: "telegram_start_failed", retryable: false, http_status: status };
}

function stableHash(value) {
  return createHash("sha256").update(String(value || "")).digest("hex");
}

function telegramOwnershipError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function redactedTelegramDiagnostic(value, maxLength = 500) {
  return normalizeString(value)
    .replace(
      /https:\/\/api\.telegram\.org\/(?:file\/)?bot[^/\s]+\//gi,
      "[redacted-telegram-url]/"
    )
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, "[redacted-telegram-token]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, maxLength);
}

function normalizeUsername(value) {
  const normalized = normalizeString(value).replace(/^@+/, "").toLowerCase();
  return normalized || "";
}

function normalizeAllowedUserEntry(value) {
  const normalized = normalizeString(value);
  if (!normalized) return "";
  if (normalized === ".") return ".";
  return normalized.replace(/^@+/, "").toLowerCase();
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function numericUpdateId(update) {
  const value = Number(update?.update_id);
  return Number.isSafeInteger(value) ? value : null;
}

function resolveTelegramMessage(update) {
  return update?.message || update?.edited_message || null;
}

function resolveTelegramCallback(update) {
  return update?.callback_query || null;
}

function normalizeTelegramChatId(chat) {
  if (chat?.id === undefined || chat?.id === null) return "";
  return String(chat.id);
}

function isTelegramOriginChatType(value) {
  return value === "private" || value === "group" || value === "supergroup";
}

function normalizeTelegramFrom(message) {
  const from = message?.from || {};
  return {
    id: from.id === undefined || from.id === null ? "" : String(from.id),
    username: normalizeUsername(from.username),
    isBot: from.is_bot === true,
  };
}

function normalizeTelegramFileCandidate(candidate, index, kind) {
  const fileId = normalizeString(candidate?.file_id);
  const fileUniqueId = normalizeString(candidate?.file_unique_id);
  if (!fileId || !fileUniqueId) return null;
  const fileSize = Number(candidate?.file_size);
  const width = Number(candidate?.width);
  const height = Number(candidate?.height);
  return {
    kind,
    fileId,
    fileUniqueId,
    fileSize: Number.isSafeInteger(fileSize) && fileSize >= 0 ? fileSize : null,
    width: Number.isSafeInteger(width) && width > 0 ? width : null,
    height: Number.isSafeInteger(height) && height > 0 ? height : null,
    filename: normalizeString(candidate?.file_name),
    declaredMimetype: normalizeString(candidate?.mime_type),
    sourceIndex: index,
  };
}

function compareTelegramMediaQuality(left, right) {
  const sizeDelta = (right.fileSize ?? -1) - (left.fileSize ?? -1);
  if (sizeDelta !== 0) return sizeDelta;
  const pixelDelta =
    (right.width ?? 0) * (right.height ?? 0) -
    (left.width ?? 0) * (left.height ?? 0);
  if (pixelDelta !== 0) return pixelDelta;
  return right.sourceIndex - left.sourceIndex;
}

function normalizeTelegramMedia(message) {
  const photos = Array.isArray(message?.photo)
    ? message.photo
        .map((candidate, index) =>
          normalizeTelegramFileCandidate(candidate, index, "photo")
        )
        .filter(Boolean)
    : [];
  if (photos.length > 0) {
    const selected = [...photos].sort(compareTelegramMediaQuality)[0];
    return {
      kind: "photo",
      selected,
      candidates: photos,
      candidateCount: photos.length,
    };
  }
  const document = normalizeTelegramFileCandidate(message?.document, 0, "document");
  return document
    ? { kind: "document", selected: document, candidates: [document], candidateCount: 1 }
    : null;
}

function normalizeTelegramMessage(update) {
  const message = resolveTelegramMessage(update);
  const text = normalizeString(message?.text || message?.caption);
  const media = normalizeTelegramMedia(message);
  const chat = message?.chat || {};
  const updateId = numericUpdateId(update);
  if (!message || updateId === null || (!text && !media)) return null;
  return {
    updateId,
    messageId:
      message.message_id === undefined || message.message_id === null
        ? null
        : String(message.message_id),
    chatId: normalizeTelegramChatId(chat),
    chatType: normalizeString(chat.type) || "private",
    chatMemberCount:
      Number.isInteger(chat.member_count)
        ? chat.member_count
        : Number.isInteger(chat.members_count)
        ? chat.members_count
        : null,
    from: normalizeTelegramFrom(message),
    text,
    caption: normalizeString(message?.caption),
    media,
    mediaGroupId: normalizeString(message?.media_group_id),
    replyTo: message.reply_to_message || null,
  };
}

function normalizeTelegramCallback(update) {
  const callback = resolveTelegramCallback(update);
  const callbackMessage = callback?.message || {};
  const chat = callbackMessage?.chat || {};
  const updateId = numericUpdateId(update);
  const data = normalizeString(callback?.data);
  if (!callback || updateId === null || !data) return null;
  return {
    updateId,
    callbackId:
      callback.id === undefined || callback.id === null
        ? ""
        : String(callback.id),
    messageId:
      callbackMessage.message_id === undefined ||
      callbackMessage.message_id === null
        ? null
        : String(callbackMessage.message_id),
    chatId: normalizeTelegramChatId(chat),
    chatType: normalizeString(chat.type) || "private",
    from: normalizeTelegramFrom(callback),
    data,
  };
}

function isReplyToBot(message, botIdentity) {
  const replyFrom = message?.replyTo?.from || null;
  if (!replyFrom) return false;
  const botId = botIdentity?.id === undefined ? "" : String(botIdentity.id);
  const replyId =
    replyFrom.id === undefined || replyFrom.id === null
      ? ""
      : String(replyFrom.id);
  if (botId && replyId && botId === replyId) return true;
  const botUsername = normalizeUsername(botIdentity?.username);
  const replyUsername = normalizeUsername(replyFrom.username);
  return Boolean(botUsername && replyUsername && botUsername === replyUsername);
}

function textMentionsBot(text, botIdentity) {
  const username = normalizeUsername(botIdentity?.username);
  if (!username) return false;
  return new RegExp(`(^|\\s)@${username}(?=\\b|\\s|$)`, "i").test(text);
}

function textHasBotCommandAddress(text, botIdentity) {
  const username = normalizeUsername(botIdentity?.username);
  if (!username) return false;
  return new RegExp(`^/[A-Za-z0-9_]+@${username}(?=\\b|\\s|$)`, "i").test(
    text
  );
}

function stripTelegramBotAddressing(text, botIdentity) {
  const username = normalizeUsername(botIdentity?.username);
  let normalized = normalizeString(text);
  if (!username) return normalized;
  normalized = normalized.replace(
    new RegExp(`^(/[A-Za-z0-9_]+)@${username}(?=\\b|\\s|$)`, "i"),
    "$1"
  );
  normalized = normalized.replace(
    new RegExp(`(^|\\s)@${username}(?=\\b|\\s|$)`, "gi"),
    " "
  );
  return normalized.replace(/\s+/g, " ").trim();
}

function passesGroupGate(message, botIdentity) {
  if (message.chatType === "private") {
    return { passed: true, reason: "private_chat" };
  }
  if (message.chatType !== "group" && message.chatType !== "supergroup") {
    return { passed: false, reason: "unsupported_chat_type" };
  }
  if (isReplyToBot(message, botIdentity)) {
    return { passed: true, reason: "reply_to_bot" };
  }
  if (textHasBotCommandAddress(message.text, botIdentity)) {
    return { passed: true, reason: "command_addressed_to_bot" };
  }
  if (textMentionsBot(message.text, botIdentity)) {
    return { passed: true, reason: "mention_addressed_to_bot" };
  }
  if (message.chatMemberCount === 2) {
    return { passed: true, reason: "two_member_group" };
  }
  return { passed: false, reason: "group_addressing_missing" };
}

function passesAllowedUsersGate(message, allowedUsers) {
  const entries = Array.isArray(allowedUsers)
    ? allowedUsers.map(normalizeAllowedUserEntry).filter(Boolean)
    : [];
  if (entries.includes(".")) return { passed: true, reason: "allow_all" };
  const fromId = normalizeAllowedUserEntry(message.from.id);
  const fromUsername = normalizeAllowedUserEntry(message.from.username);
  const matched = entries.some(
    (entry) => entry === fromId || (fromUsername && entry === fromUsername)
  );
  return {
    passed: matched,
    reason: matched ? "allowed_user_match" : "telegram_user_not_allowed",
  };
}

function classifyTelegramInput(text) {
  const normalized = normalizeString(text);
  if (normalized.startsWith("!!")) {
    return {
      kind: "interrupt_then_chat",
      text: normalized.slice(2).trim(),
    };
  }
  // P475 (Owner 2026-11-08): a message starting with `![` is Markdown, never a command.
  if (normalized.startsWith("!") && !normalized.startsWith("![")) {
    return {
      kind: "terminal_command",
      text: normalized.slice(1).trim(),
    };
  }
  if (normalized.startsWith("/")) {
    return {
      kind: "slash_command",
      text: normalized,
    };
  }
  return {
    kind: "chat",
    text: normalized,
  };
}

function truncateOutboundText(text) {
  const normalized = normalizeString(text);
  if (normalized.length <= MAX_TELEGRAM_OUTBOUND_LENGTH) return normalized;
  return `${normalized.slice(0, MAX_TELEGRAM_OUTBOUND_LENGTH - 20)}\n[truncated]`;
}

function escapeTelegramHtml(text) {
  return String(text || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeTelegramHtmlAttribute(text) {
  return escapeTelegramHtml(text).replaceAll('"', "&quot;");
}

function splitTelegramUrlTrailingPunctuation(value) {
  let url = String(value || "");
  let trailing = "";
  while (/[.,!?;:]$/.test(url)) {
    trailing = `${url.slice(-1)}${trailing}`;
    url = url.slice(0, -1);
  }
  const peelUnmatchedClosing = (opening, closing) => {
    while (url.endsWith(closing)) {
      const openingCount = url.split(opening).length - 1;
      const closingCount = url.split(closing).length - 1;
      if (closingCount <= openingCount) break;
      trailing = `${closing}${trailing}`;
      url = url.slice(0, -1);
    }
  };
  peelUnmatchedClosing("(", ")");
  peelUnmatchedClosing("[", "]");
  return { url, trailing };
}

function convertMarkdownToTelegramHtml(text) {
  let source = normalizeString(text);
  if (!source) return "";
  const protectedHtml = [];
  const protectHtml = (html) => {
    const placeholder = `\u0000TG${protectedHtml.length}\u0000`;
    protectedHtml.push(html);
    return placeholder;
  };
  source = source.replace(TELEGRAM_CODE_BLOCK_REG, (_match, code) =>
    protectHtml(`<pre><code>${escapeTelegramHtml(code.trim())}</code></pre>`)
  );
  source = source.replace(TELEGRAM_INLINE_CODE_REG, (_match, code) =>
    protectHtml(`<code>${escapeTelegramHtml(code)}</code>`)
  );
  source = source.replace(
    TELEGRAM_MARKDOWN_LINK_REG,
    (_match, label, href) =>
      protectHtml(
        `<a href="${escapeTelegramHtmlAttribute(href)}">${escapeTelegramHtml(
          label
        )}</a>`
      )
  );
  source = source.replace(TELEGRAM_BARE_URL_REG, (candidate) => {
    const { url, trailing } = splitTelegramUrlTrailingPunctuation(candidate);
    if (!url) return candidate;
    return `${protectHtml(escapeTelegramHtml(url))}${trailing}`;
  });
  let html = escapeTelegramHtml(source);
  html = html.replace(/^######\s+(.+)$/gm, "<b>$1</b>");
  html = html.replace(/^#####\s+(.+)$/gm, "<b>$1</b>");
  html = html.replace(/^####\s+(.+)$/gm, "<b>$1</b>");
  html = html.replace(/^###\s+(.+)$/gm, "<b>$1</b>");
  html = html.replace(/^##\s+(.+)$/gm, "<b>$1</b>");
  html = html.replace(/^#\s+(.+)$/gm, "<b>$1</b>");
  html = html.replace(/\*\*([^*\n][\s\S]*?[^*\n])\*\*/g, "<b>$1</b>");
  html = html.replace(/__([^_\n][\s\S]*?[^_\n])__/g, "<b>$1</b>");
  html = html.replace(/(^|[^\*])\*([^*\n]+)\*/g, "$1<i>$2</i>");
  html = html.replace(
    /(^|[\s(])_([^_\n]+?)_(?=$|[\s.,;:!?)\]])/gm,
    "$1<i>$2</i>"
  );
  html = html.replace(/^&gt;\s?(.+)$/gm, "<blockquote>$1</blockquote>");
  protectedHtml.forEach((protectedValue, index) => {
    html = html.replaceAll(`\u0000TG${index}\u0000`, protectedValue);
  });
  return html;
}

function collectTelegramProtectedSourceRanges(text) {
  const ranges = [];
  const overlapsExistingRange = (start, end) =>
    ranges.some((range) => start < range.end && end > range.start);
  const collect = (pattern) => {
    const matcher = new RegExp(pattern.source, pattern.flags);
    let match;
    while ((match = matcher.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (!overlapsExistingRange(start, end)) ranges.push({ start, end });
      if (match[0].length === 0) matcher.lastIndex += 1;
    }
  };
  collect(TELEGRAM_CODE_BLOCK_REG);
  collect(TELEGRAM_INLINE_CODE_REG);
  collect(TELEGRAM_MARKDOWN_LINK_REG);
  collect(TELEGRAM_BARE_URL_REG);
  return ranges.sort((left, right) => left.start - right.start || left.end - right.end);
}

function adjustTelegramSplitForProtectedRange(text, splitAt) {
  const containingRange = collectTelegramProtectedSourceRanges(text).find(
    (range) => range.start < splitAt && splitAt < range.end
  );
  if (!containingRange) return splitAt;
  if (containingRange.start > 0) return containingRange.start;
  if (containingRange.end <= MAX_TELEGRAM_MESSAGE_LENGTH) {
    return containingRange.end;
  }
  return splitAt;
}

function splitTelegramText(text) {
  const normalized = normalizeString(text);
  if (!normalized) return [];
  const chunks = [];
  let remaining = normalized;
  while (remaining.length > MAX_TELEGRAM_OUTBOUND_LENGTH) {
    let splitAt = remaining.lastIndexOf("\n", MAX_TELEGRAM_OUTBOUND_LENGTH);
    if (splitAt < MAX_TELEGRAM_OUTBOUND_LENGTH * 0.5) {
      splitAt = remaining.lastIndexOf(" ", MAX_TELEGRAM_OUTBOUND_LENGTH);
    }
    if (splitAt < 1) splitAt = MAX_TELEGRAM_OUTBOUND_LENGTH;
    splitAt = adjustTelegramSplitForProtectedRange(remaining, splitAt);
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function telegramEffectFor(chatType, effectName) {
  if (chatType !== "private") return null;
  return TELEGRAM_MESSAGE_EFFECTS[effectName] || null;
}

function formatToolName(value) {
  const name = normalizeString(value);
  return name || "Tool";
}

function formatToolEmoji(toolName) {
  const normalized = normalizeString(toolName).toLowerCase();
  if (normalized === "read") return "📖";
  if (normalized.includes("read image")) return "👀";
  if (normalized === "write") return "📝";
  if (normalized === "edit" || normalized === "multiedit") return "✏️";
  if (normalized === "bash") return "▶️";
  if (normalized === "glob" || normalized === "websearch") return "🔍";
  if (normalized === "grep") return "🔎";
  if (normalized === "webfetch") return "🌐";
  if (normalized === "task") return "🎯";
  if (normalized === "todowrite") return "📋";
  if (normalized === "skill") return "💭";
  if (normalized.startsWith("mcp__")) return "🔧";
  return "🔧";
}

function matrixMessageEventId(message) {
  return (
    normalizeString(message?.matrix_event_id) ||
    normalizeString(message?.message_id) ||
    normalizeString(message?.event_id) ||
    normalizeString(message?.id)
  );
}

function isToolTranscriptMessage(message) {
  if (isAssistantTranscriptMessage(message) || isHiddenInternalTranscriptMessage(message)) {
    return false;
  }
  const semanticType = normalizeString(message?.semantic_type);
  const messageType = normalizeString(message?.message_type);
  return (
    semanticType.startsWith("tool.") ||
    messageType === "tool" ||
    Array.isArray(message?.tool_events)
  );
}

function isAssistantTranscriptMessage(message) {
  return (
    message?.role === "assistant" ||
    normalizeString(message?.semantic_type) === "message.assistant"
  );
}

function messageSeq(message) {
  const numeric = Number(message?.seq);
  return Number.isSafeInteger(numeric) && numeric >= 1 ? numeric : null;
}

function transcriptMessageSourceUserEventId(message) {
  return normalizeString(
    message?.source_user_event_id ||
      message?.routec_matrix_delivery?.source_user_event_id
  );
}

function transcriptMessageTargetUserEventId(message) {
  return normalizeString(
    message?.target_user_event_id ||
      message?.target_event_id ||
      message?.routec_matrix_delivery?.target_user_event_id
  );
}

function transcriptMessageProviderTurnId(message) {
  return normalizeString(
    message?.provider_turn_id ||
      message?.provider_completion_turn_id ||
      message?.routec_matrix_delivery?.provider_turn_id
  );
}

function transcriptMessageTerminalExecId(message) {
  return normalizeString(
    message?.terminal_exec_id ||
      message?.exec_id ||
      message?.routec_matrix_delivery?.terminal_exec_id
  );
}

function isTerminalResultTranscriptMessage(message) {
  return normalizeString(message?.semantic_type) === "terminal.command.result";
}

function isProviderCompletionTranscriptMessage(message) {
  const semanticType = normalizeString(message?.semantic_type);
  const messageType = normalizeString(message?.message_type);
  const completionStatus = normalizeString(message?.provider_completion_status);
  const completionState = normalizeString(message?.provider_completion_state);
  const completionMarker = normalizeString(message?.provider_completion_marker);
  return (
    semanticType === "turn.completed" ||
    semanticType === "provider.completed" ||
    completionStatus !== "" ||
    completionState === "turn_completed" ||
    ((semanticType === "session_lifecycle" ||
      semanticType === "session.lifecycle" ||
      messageType === "session_lifecycle") &&
      completionMarker !== "")
  );
}

function providerCompletionOutcome(message) {
  if (!isProviderCompletionTranscriptMessage(message)) return null;
  const state = normalizeString(message?.provider_completion_state);
  const status = normalizeString(message?.provider_completion_status);
  const successful =
    state === COMPLETE_MESSAGE_PROVIDER_COMPLETION_COMPLETED_STATE &&
    message?.provider_completion_success === true &&
    isSuccessfulProviderCompletionStatus(status);
  return {
    successful,
    state: state || null,
    status: status || null,
    matrixEventId: matrixMessageEventId(message),
    seq: messageSeq(message),
    message,
  };
}

function outboundTurnRuntimeStatus(turn) {
  if (!turn) return null;
  const assistant = turn.latestAssistantMessage;
  const completion = turn.completion;
  return {
    source_user_event_id_hash: turn.sourceUserEventId
      ? stableHash(turn.sourceUserEventId).slice(0, 16)
      : null,
    provider_turn_id_hash: turn.providerTurnId
      ? stableHash(turn.providerTurnId).slice(0, 16)
      : null,
    delivered_assistant_message_count:
      turn.deliveredAssistantMessageCount || 0,
    latest_assistant_message_seq: assistant?.seq ?? null,
    latest_assistant_message_event_id_hash: assistant?.matrixEventId
      ? stableHash(assistant.matrixEventId).slice(0, 16)
      : null,
    completion_seq: completion?.seq ?? null,
    completion_event_id_hash: completion?.matrixEventId
      ? stableHash(completion.matrixEventId).slice(0, 16)
      : null,
    completion_successful:
      typeof completion?.successful === "boolean"
        ? completion.successful
        : null,
    token_redacted: true,
    allowed_users_redacted: true,
    chat_id_redacted: true,
  };
}

function serializeOutboundTurn(turn) {
  if (!turn) return null;
  const assistant = turn.latestAssistantMessage
    ? {
        matrixEventId: turn.latestAssistantMessage.matrixEventId || null,
        seq: turn.latestAssistantMessage.seq ?? null,
        sourceUserEventId:
          turn.latestAssistantMessage.sourceUserEventId || null,
        providerTurnId: turn.latestAssistantMessage.providerTurnId || null,
        completionState: turn.latestAssistantMessage.completionState || null,
        text: null,
        media: [],
        message: null,
      }
    : null;
  const completion = turn.completion
    ? {
        successful: turn.completion.successful === true,
        state: turn.completion.state || null,
        status: turn.completion.status || null,
        matrixEventId: turn.completion.matrixEventId || null,
        seq: turn.completion.seq ?? null,
        message: null,
      }
    : null;
  return {
    source_user_event_id: turn.sourceUserEventId,
    client_request_id: turn.clientRequestId,
    user_event_seq: turn.userEventSeq,
    provider_turn_id: turn.providerTurnId,
    latest_assistant_message: assistant,
    delivered_assistant_message_keys: [
      ...(turn.deliveredAssistantMessageKeys || []),
    ],
    delivered_assistant_message_count: turn.deliveredAssistantMessageCount || 0,
    completion,
    started_at_ms: turn.startedAtMs,
    origin_route: serializeTelegramOriginRoute(turn.originRoute),
  };
}

function serializeTelegramOriginRoute(route) {
  if (!route) return null;
  return {
    schema: "oysterun.telegram_origin_route.v1",
    session_id: route.sessionId,
    agent_folder_identity_hash: route.agentFolderIdentityHash,
    bot_identity_hash: route.botIdentityHash,
    chat_id: route.chatId,
    chat_type: route.chatType,
    update_id: route.updateId,
    message_id: route.messageId,
    source_user_event_id: route.sourceUserEventId,
    client_request_id: route.clientRequestId,
    token_redacted: true,
    allowed_users_redacted: true,
  };
}

// P360: bounded per Session; a report names prompts from the same Session, normally recent ones.
const TELEGRAM_PROMPT_ORIGIN_ROUTE_LIMIT = 200;

function rememberPromptOriginRoute(state, originRoute) {
  state.promptOriginRoutes.delete(originRoute.sourceUserEventId);
  state.promptOriginRoutes.set(originRoute.sourceUserEventId, originRoute);
  while (state.promptOriginRoutes.size > TELEGRAM_PROMPT_ORIGIN_ROUTE_LIMIT) {
    state.promptOriginRoutes.delete(state.promptOriginRoutes.keys().next().value);
  }
}

function restorePromptOriginRoutes(values, restoredTurns, identity) {
  const routes = new Map();
  const state = { promptOriginRoutes: routes };
  for (const value of Array.isArray(values) ? values : []) {
    const route = hydrateTelegramOriginRoute(value, identity);
    if (route) rememberPromptOriginRoute(state, route);
  }
  for (const turn of restoredTurns.values()) {
    if (turn?.originRoute) rememberPromptOriginRoute(state, turn.originRoute);
  }
  return routes;
}

// The distinct Telegram chats of the prompts named by an own turn's completion row.
function claudeTaskSourceRoutes(state, message) {
  const ids = Array.isArray(message?.claude_task_source_user_event_ids)
    ? message.claude_task_source_user_event_ids
    : [];
  const byChat = new Map();
  for (const id of ids) {
    const route = state.promptOriginRoutes.get(String(id));
    if (route && !byChat.has(route.chatId)) byChat.set(route.chatId, route);
  }
  return [...byChat.values()];
}

function hasClaudeTaskSources(message) {
  return Array.isArray(message?.claude_task_source_user_event_ids) && message.claude_task_source_user_event_ids.length > 0;
}

// P360 R2: a held turn's continuations each name the sources of the tasks they report. Each Telegram source chat gets
// the last continuation that reported one of its tasks, once; a chat whose tasks no continuation reported gets nothing.
function claudeTaskReportsByChat(state, continuations) {
  const byChat = new Map();
  for (const message of continuations) {
    for (const route of claudeTaskSourceRoutes(state, message)) byChat.set(route.chatId, { route, message });
  }
  return byChat;
}

function hydrateTelegramOriginRoute(value, identity) {
  if (!value || typeof value !== "object") return null;
  const chatId = normalizeString(value.chat_id);
  const chatType = normalizeString(value.chat_type);
  const sourceUserEventId = normalizeString(value.source_user_event_id);
  const clientRequestId = normalizeString(value.client_request_id);
  if (
    value.schema !== "oysterun.telegram_origin_route.v1" ||
    normalizeString(value.session_id) !== identity.sessionId ||
    normalizeString(value.agent_folder_identity_hash) !==
      identity.agentFolderIdentityHash ||
    normalizeString(value.bot_identity_hash) !== identity.botIdentityHash ||
    !chatId ||
    !isTelegramOriginChatType(chatType) ||
    !sourceUserEventId ||
    !clientRequestId
  ) {
    return null;
  }
  return Object.freeze({
    sessionId: identity.sessionId,
    agentFolderIdentityHash: identity.agentFolderIdentityHash,
    botIdentityHash: identity.botIdentityHash,
    chatId,
    chatType,
    updateId: Number.isSafeInteger(Number(value.update_id))
      ? Number(value.update_id)
      : null,
    messageId: normalizeString(value.message_id) || null,
    sourceUserEventId,
    clientRequestId,
  });
}

function hydrateOutboundTurn(value, identity) {
  if (!value || typeof value !== "object") return null;
  const sourceUserEventId = normalizeString(value.source_user_event_id);
  const clientRequestId = normalizeString(value.client_request_id);
  const originRoute = hydrateTelegramOriginRoute(value.origin_route, identity);
  if (!sourceUserEventId || !clientRequestId || !originRoute) return null;
  if (
    originRoute.sourceUserEventId !== sourceUserEventId ||
    originRoute.clientRequestId !== clientRequestId
  ) {
    return null;
  }
  return {
    sourceUserEventId,
    clientRequestId,
    userEventSeq: Number.isSafeInteger(Number(value.user_event_seq))
      ? Number(value.user_event_seq)
      : null,
    providerTurnId: normalizeString(value.provider_turn_id) || null,
    latestAssistantMessage: value.latest_assistant_message || null,
    deliveredAssistantMessageKeys: new Set(
      Array.isArray(value.delivered_assistant_message_keys)
        ? value.delivered_assistant_message_keys.map(String)
        : []
    ),
    deliveredAssistantMessageCount:
      Number(value.delivered_assistant_message_count) || 0,
    completion: value.completion || null,
    startedAtMs: Number(value.started_at_ms) || Date.now(),
    originRoute,
    toolOverview: { messageId: null, entries: new Map() },
    typingIndicator: {
      active: false,
      timer: null,
      fatalError: null,
    },
  };
}

function isHiddenInternalTranscriptMessage(message) {
  const semanticType = normalizeString(message?.semantic_type);
  return (
    semanticType === "turn.completed" ||
    semanticType === "provider.completed" ||
    semanticType === "session.lifecycle" ||
    semanticType === "session_lifecycle" ||
    semanticType === "message.thinking" ||
    semanticType.startsWith("debug.") ||
    semanticType.startsWith("proof.") ||
    semanticType === "thinking.reasoning"
  );
}

function isFatalTelegramChatError(err) {
  const message = normalizeString(err?.message || err).toLowerCase();
  return (
    message.includes("chat not found") ||
    message.includes("bot was blocked") ||
    message.includes("forbidden: bot was blocked") ||
    message.includes("forbidden: user is deactivated")
  );
}

function buildToolStatus(message) {
  const semanticType = normalizeString(message?.semantic_type);
  const toolName = formatToolName(
    message?.tool_name ||
      message?.toolName ||
      message?.name ||
      message?.tool?.name ||
      message?.tool_summary ||
      semanticType.replace(/^tool\./, "")
  );
  const key =
    normalizeString(message?.tool_call_id) ||
    normalizeString(message?.toolCallId) ||
    normalizeString(message?.call_id) ||
    normalizeString(message?.id) ||
    matrixMessageEventId(message) ||
    stableHash(`${toolName}:${message?.seq || ""}`);
  const completed =
    semanticType === "tool.result" ||
    semanticType === "tool.completed" ||
    message?.status === "completed" ||
    message?.complete === true;
  return {
    key,
    toolName,
    emoji: formatToolEmoji(toolName),
    completed,
  };
}

function formatOutboundTranscriptMessage(message, sendToolMessages) {
  if (isHiddenInternalTranscriptMessage(message)) return null;
  const semanticType = normalizeString(message?.semantic_type);
  const messageType = normalizeString(message?.message_type);
  const text = normalizeString(message?.text || message?.content);
  if (!text && !normalizeString(message?.tool_summary)) return null;

  if (isToolTranscriptMessage(message)) {
    if (sendToolMessages !== true) return null;
    const summary =
      normalizeString(message?.tool_summary) ||
      text ||
      `${semanticType || "tool"} activity`;
    return {
      text: truncateOutboundText(summary),
      final: false,
      kind: "tool_summary",
    };
  }

  if (message?.role === "assistant" || semanticType === "message.assistant") {
    return {
      text: truncateOutboundText(text),
      final:
        message?.final === true ||
        message?.lifecycle === "final" ||
        message?.semantic_lifecycle === "final",
      kind: "assistant_message",
    };
  }

  return null;
}

function sanitizeRuntimeConfig(config = {}) {
  const allowedUsers = Array.isArray(config.allowedUsers)
    ? config.allowedUsers.map((entry) => String(entry))
    : [];
  const botToken = typeof config.botToken === "string" ? config.botToken : "";
  return {
    enabled: config.enabled === true,
    sendToolMessages: config.sendToolMessages === true,
    botToken,
    allowedUsers,
    botTokenConfigured:
      config.botTokenConfigured === true || normalizeString(botToken) !== "",
    allowedUsersConfigured:
      config.allowedUsersConfigured === true || allowedUsers.length > 0,
    allowedUsersAllowAll:
      config.allowedUsersAllowAll === true || allowedUsers.includes("."),
    allowedUsersCount: Number.isInteger(config.allowedUsersCount)
      ? config.allowedUsersCount
      : allowedUsers.length,
  };
}

function inboundMediaIdentity(sessionId, message) {
  const selected = message?.media?.selected;
  if (!selected?.fileUniqueId) {
    throw new TelegramMediaContractError(
      "metadata_invalid",
      "Telegram media requires file_unique_id"
    );
  }
  return `inbound:${stableHash(
    JSON.stringify({
      session_id: sessionId,
      update_id: message.updateId,
      chat_id: message.chatId,
      message_id: message.messageId,
      file_unique_id: selected.fileUniqueId,
      media_group_id: message.mediaGroupId || null,
    })
  )}`;
}

function albumIdentity(sessionId, message) {
  if (!message?.mediaGroupId) return null;
  return `album:${stableHash(
    JSON.stringify({
      session_id: sessionId,
      chat_id: message.chatId,
      media_group_id: message.mediaGroupId,
    })
  )}`;
}

function outboundMediaIdentity(sessionId, message) {
  const eventId = matrixMessageEventId(message);
  if (!eventId) {
    throw new TelegramMediaContractError(
      "metadata_invalid",
      "Telegram outbound image requires canonical Matrix event id"
    );
  }
  return `outbound:${stableHash(`${sessionId}:${eventId}`)}`;
}

function mediaFailureCode(error, stage = "") {
  if (error instanceof TelegramMediaContractError) return error.code;
  const message = normalizeString(error?.message || error).toLowerCase();
  if (message.includes("media_too_large")) return "media_too_large";
  if (stage === "get_file") {
    return message.includes("file_path") || message.includes("metadata")
      ? "metadata_invalid"
      : "download_failed_transient";
  }
  if (stage === "download") return "download_failed_transient";
  if (stage === "image_validation") return "image_validation_failed";
  if (stage === "matrix_media_store" || message.includes("matrix media")) {
    return "matrix_media_persist_failed";
  }
  if (stage === "matrix_event_append") return "matrix_event_append_failed";
  if (stage === "provider_dispatch") return "provider_dispatch_failed";
  if (stage === "telegram_send") {
    return /\b(429|500|502|503|504)\b|timeout|temporar|network|fetch/.test(message)
      ? "telegram_send_failed_transient"
      : "telegram_send_failed_terminal";
  }
  if (message.includes("download")) return "download_failed_transient";
  return "download_failed_terminal";
}

function boundedMediaFailureText(code) {
  if (code === "media_too_large") {
    return "This image exceeds the allowed Oysterun media size.";
  }
  if (code === "unsupported_media" || code === "image_validation_failed") {
    return "This Telegram attachment is not a supported static image.";
  }
  return "Oysterun could not safely import this image. Please try again.";
}

function imageMediaEntries(message) {
  return (Array.isArray(message?.media) ? message.media : []).filter(
    (entry) =>
      entry?.is_image === true ||
      normalizeString(entry?.mimetype || entry?.mime_type).startsWith("image/")
  );
}

export class TelegramBridgeManager {
  constructor({
    adapter = new TelegramBotApiAdapter(),
    getSession = () => null,
    getBinding = () => null,
    commitMatrixUserMessage,
    commitMatrixMediaMessage = null,
    storeMatrixMedia = null,
    resolveMatrixMedia = null,
    deliverMatrixUserEvent,
    interruptSession = async () => null,
    runTerminalCommand = async () => null,
    routeSlashCommand = null,
    selectAdapter = null,
    readTranscriptMessagesAfter = async () => ({ messages: [], sync: {} }),
    readLatestCommittedSeq = async () => ({ latest_committed_seq: 0 }),
    transactionStore = null,
    getMediaMaxBytes = () => 25 * 1024 * 1024,
    albumAggregationWindowMs = DEFAULT_ALBUM_AGGREGATION_WINDOW_MS,
    logger = console,
    autoStartPolling = true,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    longPollTimeoutSeconds = DEFAULT_LONG_POLL_TIMEOUT_SECONDS,
    outboundTurnTimeoutMs = DEFAULT_OUTBOUND_TURN_TIMEOUT_MS,
    setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout,
    startRetryDelaysMs = TELEGRAM_START_RETRY_DELAYS_MS,
    onStartFailureChange = null,
    onFolderOwnerChange = null,
    onOwnershipChange = null,
    // P343 (reverse case): the live Host Session ids, to tell the other Sessions in a folder about its owner.
    listSessionIds = () => [],
    now = () => Date.now(),
  } = {}) {
    if (!commitMatrixUserMessage) {
      throw new Error("TelegramBridgeManager requires commitMatrixUserMessage");
    }
    if (!deliverMatrixUserEvent) {
      throw new Error("TelegramBridgeManager requires deliverMatrixUserEvent");
    }
    this.adapter = adapter;
    this.getSession = getSession;
    this.getBinding = getBinding;
    this.commitMatrixUserMessage = commitMatrixUserMessage;
    this.commitMatrixMediaMessage = commitMatrixMediaMessage;
    this.storeMatrixMedia = storeMatrixMedia;
    this.resolveMatrixMedia = resolveMatrixMedia;
    this.deliverMatrixUserEvent = deliverMatrixUserEvent;
    this.interruptSession = interruptSession;
    this.runTerminalCommand = runTerminalCommand;
    this.routeSlashCommand = routeSlashCommand;
    this.selectAdapter =
      typeof selectAdapter === "function" ? selectAdapter : null;
    this.readTranscriptMessagesAfter = readTranscriptMessagesAfter;
    this.readLatestCommittedSeq = readLatestCommittedSeq;
    this.transactionStore = transactionStore;
    this.getMediaMaxBytes = getMediaMaxBytes;
    this.albumAggregationWindowMs = Math.max(
      Number(albumAggregationWindowMs) || 0,
      0
    );
    this.logger = logger || {};
    this.autoStartPolling = autoStartPolling === true;
    this.pollIntervalMs = Math.max(Number(pollIntervalMs) || DEFAULT_POLL_INTERVAL_MS, 250);
    this.longPollTimeoutSeconds = Math.max(
      Math.floor(
        Number(longPollTimeoutSeconds) || DEFAULT_LONG_POLL_TIMEOUT_SECONDS
      ),
      1
    );
    this.outboundTurnTimeoutMs = Math.max(
      Number(outboundTurnTimeoutMs) || DEFAULT_OUTBOUND_TURN_TIMEOUT_MS,
      DEFAULT_TYPING_INTERVAL_MS
    );
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.listeners = new Map();
    this.disabledSessions = new Map();
    this.conflictRecoveryTimers = new Map();
    this.ownershipClaims = new Map();
    this.agentFolderOwners = new Map();
    this.botIdentityOwners = new Map();
    this.startRetryDelaysMs = startRetryDelaysMs.map((delay) => Math.max(Number(delay) || 0, 0));
    this.onStartFailureChange =
      typeof onStartFailureChange === "function" ? onStartFailureChange : null;
    // P343: a Session's "folder Telegram is used by another Session" state changed.
    this.onOwnershipChange = onOwnershipChange;
    this.onFolderOwnerChange =
      typeof onFolderOwnerChange === "function" ? onFolderOwnerChange : null;
    this.listSessionIds = typeof listSessionIds === "function" ? listSessionIds : () => [];
    this.now = now;
    this.startFailures = new Map();
  }

  buildOwnershipIdentity(session, config) {
    const folder = normalizeString(session?.cwd);
    if (!folder) {
      throw telegramOwnershipError(
        "telegram_agent_folder_missing",
        "Telegram listener requires a session agent folder"
      );
    }
    let canonicalAgentFolder;
    try {
      canonicalAgentFolder = realpathSync(folder);
    } catch {
      throw telegramOwnershipError(
        "telegram_agent_folder_unreadable",
        "Telegram listener session agent folder is missing or unreadable"
      );
    }
    const botIdentityFingerprint = stableHash(config.botToken);
    return {
      canonicalAgentFolder,
      agentFolderIdentityHash: stableHash(canonicalAgentFolder).slice(0, 16),
      botIdentityFingerprint,
      botIdentityHash: botIdentityFingerprint.slice(0, 16),
    };
  }

  // P343 (reverse case): the canonical agent folder of a Session, or null when it has none or it is unreadable.
  canonicalAgentFolderOf(sessionId) {
    const folder = normalizeString(this.getSession(sessionId)?.cwd);
    if (!folder) return null;
    try {
      return realpathSync(folder);
    } catch {
      return null;
    }
  }

  // P343 (reverse case): for a Session that is not using or trying Telegram itself, the other Session that holds
  // (or is claiming) its folder's Telegram. Display only: it claims and starts nothing.
  folderOwnerForIdleSession(sessionId) {
    if (this.listeners.has(sessionId) || this.disabledSessions.has(sessionId)) return null;
    if (this.ownershipClaims.get(sessionId)?.cancelled === false) return null;
    const canonicalAgentFolder = this.canonicalAgentFolderOf(sessionId);
    const claim = canonicalAgentFolder ? this.agentFolderOwners.get(canonicalAgentFolder) : null;
    return claim && claim.cancelled !== true && claim.sessionId !== sessionId ? claim.sessionId : null;
  }

  // P343 (reverse case): the folder's owner changed; the other Sessions in that folder refresh their Profile.
  notifyFolderPeers(canonicalAgentFolder, ownerSessionId) {
    if (!canonicalAgentFolder || !this.onFolderOwnerChange) return;
    for (const sessionId of this.listSessionIds()) {
      if (sessionId === ownerSessionId) continue;
      if (this.canonicalAgentFolderOf(sessionId) === canonicalAgentFolder) this.onFolderOwnerChange(sessionId);
    }
  }

  ownershipConflict(sessionId, ownership) {
    const folderClaim = this.agentFolderOwners.get(
      ownership.canonicalAgentFolder
    );
    if (folderClaim && folderClaim.sessionId !== sessionId) {
      return {
        reason: TELEGRAM_AGENT_FOLDER_OWNER_REASON,
        ownerKind: "agent_folder",
        ownerSessionId: folderClaim.sessionId,
      };
    }
    const botClaim = this.botIdentityOwners.get(
      ownership.botIdentityFingerprint
    );
    if (botClaim && botClaim.sessionId !== sessionId) {
      return {
        reason: TELEGRAM_BOT_IDENTITY_OWNER_REASON,
        ownerKind: "bot_identity",
        ownerSessionId: botClaim.sessionId,
      };
    }
    return null;
  }

  reserveOwnershipClaim({
    sessionId,
    ownership,
    effectiveKey,
    reason,
    adapterKind,
  }) {
    const claim = {
      sessionId,
      canonicalAgentFolder: ownership.canonicalAgentFolder,
      agentFolderIdentityHash: ownership.agentFolderIdentityHash,
      botIdentityFingerprint: ownership.botIdentityFingerprint,
      botIdentityHash: ownership.botIdentityHash,
      effectiveKey,
      reason,
      adapterKind,
      status: "pending",
      cancelled: false,
    };
    this.ownershipClaims.set(sessionId, claim);
    this.agentFolderOwners.set(claim.canonicalAgentFolder, claim);
    this.botIdentityOwners.set(claim.botIdentityFingerprint, claim);
    this.onOwnershipChange?.(this.snapshotHostRestartState(), sessionId);
    return claim;
  }

  releaseOwnershipClaim(sessionId, expectedClaim = null) {
    const claim = this.ownershipClaims.get(sessionId);
    if (!claim || (expectedClaim && claim !== expectedClaim)) return false;
    claim.cancelled = true;
    if (this.agentFolderOwners.get(claim.canonicalAgentFolder) === claim) {
      this.agentFolderOwners.delete(claim.canonicalAgentFolder);
    }
    if (this.botIdentityOwners.get(claim.botIdentityFingerprint) === claim) {
      this.botIdentityOwners.delete(claim.botIdentityFingerprint);
    }
    this.ownershipClaims.delete(sessionId);
    this.onOwnershipChange?.(this.snapshotHostRestartState(), sessionId);
    return true;
  }

  // P343 (Case Design U3): a start that fails after its claim was recorded releases the claim; the other Sessions in
  // the folder may have shown it as the pending owner, so they re-read and unlock.
  releaseFailedStartClaim(sessionId, claim) {
    const ownedFolder = this.agentFolderOwners.get(claim.canonicalAgentFolder) === claim
      ? claim.canonicalAgentFolder
      : null;
    this.releaseOwnershipClaim(sessionId, claim);
    this.notifyFolderPeers(ownedFolder, sessionId);
  }

  assertOwnershipClaimCurrent(claim) {
    if (
      !claim ||
      claim.cancelled === true ||
      this.ownershipClaims.get(claim.sessionId) !== claim ||
      this.agentFolderOwners.get(claim.canonicalAgentFolder) !== claim ||
      this.botIdentityOwners.get(claim.botIdentityFingerprint) !== claim
    ) {
      throw telegramOwnershipError(
        TELEGRAM_OWNERSHIP_CLAIM_LOST_REASON,
        "Telegram listener ownership claim was lost during startup"
      );
    }
  }

  snapshotHostRestartState() {
    const owners = [...this.ownershipClaims.values()]
      .filter((claim) => claim.cancelled !== true)
      .map((claim) => ({
        session_id: claim.sessionId,
        ownership_status: claim.status === "active" ? "active" : "pending",
        ownership_kind: "agent_folder_and_bot_identity",
        adapter_kind:
          claim.adapterKind === "mock" ? "mock" : "real",
        agent_folder_identity_hash: claim.agentFolderIdentityHash,
        bot_identity_hash: claim.botIdentityHash,
        token_redacted: true,
        allowed_users_redacted: true,
      }));
    return {
      schema: "oysterun.telegram_listener_ownership_restart.v1",
      owners,
      active_owner_session_ids: owners
        .filter((entry) => entry.ownership_status === "active")
        .map((entry) => entry.session_id),
      pending_owner_session_ids: owners
        .filter((entry) => entry.ownership_status === "pending")
        .map((entry) => entry.session_id),
      prompt_replay: false,
      terminal_command_replay: false,
      raw_credentials_serialized: false,
    };
  }

  resolveAdapterForSession(session, config) {
    const adapter = this.selectAdapter
      ? this.selectAdapter({ session, config, defaultAdapter: this.adapter })
      : this.adapter;
    if (!adapter || typeof adapter.getBotIdentity !== "function") {
      throw new Error("Telegram bridge adapter is not available");
    }
    return adapter;
  }

  persistSessionState(state) {
    if (!this.transactionStore || !state?.sessionId || !state.persistenceIdentity) {
      return null;
    }
    return this.transactionStore.putSession(state.sessionId, {
      schema: "oysterun.telegram_bridge_media_session.v2",
      session_id: state.sessionId,
      ...state.persistenceIdentity,
      update_offset: state.updateOffset,
      latest_transcript_seq: state.latestTranscriptSeq,
      no_echo_event_ids: [...state.noEchoEventIds].slice(-100),
      known_chats: [...state.knownChats.values()].map((chat) => ({
        chat_id: chat.chatId,
        chat_type: chat.chatType,
        last_update_id: chat.lastUpdateId,
      })),
      outbound_turns: [...state.outboundTurns.values()].map(serializeOutboundTurn),
      // P360: the Telegram route of each recent Telegram prompt, by its Matrix user event.
      prompt_origin_routes: [...state.promptOriginRoutes.values()].map(serializeTelegramOriginRoute),
      terminal_origin_routes: [...state.terminalOriginRoutes.entries()].map(
        ([terminalExecId, originRoute]) => ({
          terminal_exec_id: terminalExecId,
          origin_route: serializeTelegramOriginRoute(originRoute),
        })
      ),
      pending_terminal_commands: [...state.pendingTerminalCommands.entries()].map(
        ([token, pending]) => ({
          token,
          command: pending.command,
          message_id: pending.messageId,
          origin_route: serializeTelegramOriginRoute(pending.originRoute),
        })
      ),
      updated_at: new Date().toISOString(),
      token_redacted: true,
      allowed_users_redacted: true,
    });
  }

  runtimeStatus(sessionId) {
    const state = this.listeners.get(sessionId);
    if (!state) {
      const disabled = this.disabledSessions.get(sessionId);
      if (disabled) {
        const conflict = disabled.reason === TELEGRAM_POLL_CONFLICT_REASON;
        return {
          status: conflict
            ? "telegram_listener_conflict"
            : "telegram_listener_disabled",
          listening: false,
          disabled: true,
          disabled_reason: disabled.reason,
          owner_session_id: disabled.ownerSessionId,
          owner_kind: disabled.ownerKind || null,
          listener_count: this.listeners.size,
          start_failure: this.startFailureStatus(sessionId),
          token_redacted: true,
          allowed_users_redacted: true,
        };
      }
      const pendingClaim = this.ownershipClaims.get(sessionId);
      if (pendingClaim && pendingClaim.cancelled !== true) {
        return {
          status: "telegram_listener_starting",
          listening: false,
          pending: true,
          session_id: sessionId,
          listener_count: this.listeners.size,
          agent_folder_identity_hash: pendingClaim.agentFolderIdentityHash,
          bot_identity_hash: pendingClaim.botIdentityHash,
          start_failure: this.startFailureStatus(sessionId),
          token_redacted: true,
          allowed_users_redacted: true,
        };
      }
      const folderOwnerSessionId = this.folderOwnerForIdleSession(sessionId);
      if (folderOwnerSessionId) {
        return {
          status: "telegram_listener_disabled",
          listening: false,
          disabled: true,
          disabled_reason: TELEGRAM_AGENT_FOLDER_OWNER_REASON,
          owner_session_id: folderOwnerSessionId,
          owner_kind: "agent_folder",
          display_only: true,
          listener_count: this.listeners.size,
          start_failure: this.startFailureStatus(sessionId),
          token_redacted: true,
          allowed_users_redacted: true,
        };
      }
      return {
        status: "telegram_listener_inactive",
        listening: false,
        listener_count: this.listeners.size,
        start_failure: this.startFailureStatus(sessionId),
      };
    }
    if (state.pollFailure?.reason === TELEGRAM_POLL_CONFLICT_REASON) {
      return {
        status: "telegram_listener_conflict",
        listening: false,
        disabled: true,
        disabled_reason: TELEGRAM_POLL_CONFLICT_REASON,
        listener_count: this.listeners.size,
        session_id: state.sessionId,
        agent_id: state.agentId,
        adapter_kind: state.adapterKind,
        agent_folder_identity_hash: state.agentFolderIdentityHash,
        bot_identity_hash: state.botIdentityHash,
        bot_username_configured: Boolean(state.botIdentity?.username),
        ...this.multiChatRuntimeStatus(state),
        allowed_users_allow_all: state.allowedUsers.includes("."),
        allowed_users_count: state.allowedUsers.length,
        send_tool_messages: state.sendToolMessages === true,
        latest_transcript_seq: state.latestTranscriptSeq,
        outbound_turn_active: state.outboundTurns.size > 0,
        outbound_turn_count: state.outboundTurns.size,
        outbound_turn: outboundTurnRuntimeStatus(state.currentOutboundTurn),
        last_outbound_delivery: state.lastOutboundDelivery || null,
        last_outbound_finalization: state.lastOutboundFinalization || null,
        last_outbound_scan: state.lastOutboundScan || null,
        token_redacted: true,
        allowed_users_redacted: true,
      };
    }
    return {
      status: "telegram_listener_active",
      listening: true,
      listener_count: this.listeners.size,
      session_id: state.sessionId,
      agent_id: state.agentId,
      adapter_kind: state.adapterKind,
      agent_folder_identity_hash: state.agentFolderIdentityHash,
      bot_identity_hash: state.botIdentityHash,
      bot_username_configured: Boolean(state.botIdentity?.username),
      ...this.multiChatRuntimeStatus(state),
      allowed_users_allow_all: state.allowedUsers.includes("."),
      allowed_users_count: state.allowedUsers.length,
      send_tool_messages: state.sendToolMessages === true,
      latest_transcript_seq: state.latestTranscriptSeq,
      outbound_turn_active: state.outboundTurns.size > 0,
      outbound_turn_count: state.outboundTurns.size,
      outbound_turn: outboundTurnRuntimeStatus(state.currentOutboundTurn),
      last_outbound_delivery: state.lastOutboundDelivery || null,
      last_outbound_finalization: state.lastOutboundFinalization || null,
      last_outbound_scan: state.lastOutboundScan || null,
      token_redacted: true,
      allowed_users_redacted: true,
    };
  }

  multiChatRuntimeStatus(state) {
    const chatTypes = [...new Set(
      [...state.knownChats.values()].map((chat) => chat.chatType)
    )].sort();
    return {
      multi_chat_capable: true,
      known_chat_count: state.knownChats.size,
      known_chat_types: chatTypes,
      pending_origin_route_count: state.outboundTurns.size,
      bound_chat: state.knownChats.size > 0,
      bound_chat_type:
        chatTypes.length === 0
          ? null
          : chatTypes.length === 1
          ? chatTypes[0]
          : "multiple",
      bound_chat_hash: null,
      chat_id_redacted: true,
    };
  }

  rememberKnownChat(state, source) {
    const chatId = normalizeString(source?.chatId);
    const chatType = normalizeString(source?.chatType);
    if (!chatId || !isTelegramOriginChatType(chatType)) {
      throw new Error("Telegram origin requires chat identity and type");
    }
    const known = Object.freeze({
      chatId,
      chatType,
      lastUpdateId: Number.isSafeInteger(Number(source?.updateId))
        ? Number(source.updateId)
        : null,
    });
    state.knownChats.set(chatId, known);
    return known;
  }

  createOriginRoute(
    state,
    source,
    { sourceUserEventId, clientRequestId }
  ) {
    const chat = this.rememberKnownChat(state, source);
    const eventId = normalizeString(sourceUserEventId);
    const requestId = normalizeString(clientRequestId);
    if (!eventId || !requestId) {
      throw new Error(
        "Telegram origin route requires Matrix source event and request identities"
      );
    }
    return Object.freeze({
      sessionId: state.sessionId,
      agentFolderIdentityHash: state.agentFolderIdentityHash,
      botIdentityHash: state.botIdentityHash,
      chatId: chat.chatId,
      chatType: chat.chatType,
      updateId: Number.isSafeInteger(Number(source?.updateId))
        ? Number(source.updateId)
        : null,
      messageId: normalizeString(source?.messageId) || null,
      sourceUserEventId: eventId,
      clientRequestId: requestId,
    });
  }

  assertOriginEventAvailable(state, originRoute) {
    const existing = state.outboundTurns.get(originRoute.sourceUserEventId);
    if (
      existing &&
      (existing.originRoute.chatId !== originRoute.chatId ||
        existing.originRoute.botIdentityHash !== originRoute.botIdentityHash)
    ) {
      throw new Error(
        "Telegram Matrix source event is already owned by another origin route"
      );
    }
  }

  syncOutboundCompatibilityState(state) {
    const turns = [...state.outboundTurns.values()];
    state.outboundTurnActive = turns.length > 0;
    state.currentOutboundTurn = turns.at(-1) || null;
    state.toolOverview = state.currentOutboundTurn?.toolOverview || {
      messageId: null,
      entries: new Map(),
    };
    const activeTyping = turns.findLast(
      (turn) => turn.typingIndicator?.active === true
    );
    state.typingIndicator = activeTyping?.typingIndicator ||
      state.currentOutboundTurn?.typingIndicator || {
        active: false,
        timer: null,
        fatalError: null,
      };
  }

  outboundTurnForMessage(state, message) {
    const sourceUserEventId = transcriptMessageSourceUserEventId(message);
    if (sourceUserEventId && state.outboundTurns.has(sourceUserEventId)) {
      return state.outboundTurns.get(sourceUserEventId);
    }
    const targetUserEventId = transcriptMessageTargetUserEventId(message);
    if (targetUserEventId && state.outboundTurns.has(targetUserEventId)) {
      return state.outboundTurns.get(targetUserEventId);
    }
    const eventId = matrixMessageEventId(message);
    if (eventId && state.outboundTurns.has(eventId)) {
      return state.outboundTurns.get(eventId);
    }
    const providerTurnId = transcriptMessageProviderTurnId(message);
    if (providerTurnId) {
      const matched = [...state.outboundTurns.values()].filter(
        (turn) => turn.providerTurnId === providerTurnId
      );
      if (matched.length === 1) return matched[0];
    }
    return null;
  }

  async ensureSession(session, reason = "session_refresh") {
    if (!session?.id) {
      return { status: "telegram_session_missing", listening: false };
    }
    const config = sanitizeRuntimeConfig(session.telegramConfig || {});
    const binding = this.getBinding(session.id);
    const eligibility = this.sessionEligibility(session, config, binding);
    if (!eligibility.eligible) {
      this.stopSession(session.id, eligibility.reason);
      return {
        status: "telegram_listener_not_started",
        reason: eligibility.reason,
        listening: false,
      };
    }
    this.clearConflictRecoveryTimer(session.id);
    const adapter = this.resolveAdapterForSession(session, config);
    const adapterKind = adapter?.kind || "unknown";
    const ownership = this.buildOwnershipIdentity(session, config);

    const effectiveKey = stableHash(
      JSON.stringify({
        sessionId: session.id,
        bindingRoom: binding.matrix_room_id,
        agentFolderIdentityHash: ownership.agentFolderIdentityHash,
        botIdentityHash: ownership.botIdentityHash,
        allowedUsers: config.allowedUsers,
        sendToolMessages: config.sendToolMessages,
        adapterKind,
      })
    );
    const existing = this.listeners.get(session.id);
    if (existing?.effectiveKey === effectiveKey) {
      existing.session = session;
      existing.binding = binding;
      existing.reason = reason;
      return {
        status: "telegram_listener_already_active",
        listening: true,
        session_id: session.id,
      };
    }
    const pendingClaim = this.ownershipClaims.get(session.id);
    if (
      pendingClaim?.cancelled !== true &&
      pendingClaim?.effectiveKey === effectiveKey
    ) {
      return {
        status: "telegram_listener_start_pending",
        listening: false,
        pending: true,
        session_id: session.id,
        token_redacted: true,
        allowed_users_redacted: true,
      };
    }
    const scheduledRetry = this.startFailures.get(session.id);
    if (
      scheduledRetry?.timer &&
      scheduledRetry.effectiveKey === effectiveKey &&
      !TELEGRAM_IMMEDIATE_START_REASONS.has(reason)
    ) {
      return {
        status: "telegram_listener_retry_scheduled",
        listening: false,
        session_id: session.id,
        next_retry_at: scheduledRetry.nextRetryAt,
        token_redacted: true,
        allowed_users_redacted: true,
      };
    }
    this.stopSession(session.id, "telegram_effective_config_changed");
    const conflict = this.ownershipConflict(session.id, ownership);
    if (conflict) {
      const disabled = {
        reason: conflict.reason,
        ownerKind: conflict.ownerKind,
        ownerSessionId: conflict.ownerSessionId,
      };
      this.disabledSessions.set(session.id, disabled);
      if (disabled.reason === TELEGRAM_AGENT_FOLDER_OWNER_REASON) {
        // P343: another Session in this folder already uses Telegram. That is not a listener
        // failure, so it never raises the Chat reminder; the Profile names the owner instead.
        this.clearStartFailure(session.id);
        this.onFolderOwnerChange?.(session.id);
      } else {
        this.recordStartFailure(session, {
          effectiveKey,
          reason,
          classification: { reason_class: "bot_in_use", retryable: false, http_status: null },
          botToken: config.botToken,
        });
      }
      return {
        status: "telegram_listener_disabled",
        reason: disabled.reason,
        listening: false,
        disabled: true,
        owner_kind: disabled.ownerKind,
        session_id: session.id,
        owner_session_id: disabled.ownerSessionId,
        listener_count: this.listeners.size,
        token_redacted: true,
        allowed_users_redacted: true,
      };
    }
    this.disabledSessions.delete(session.id);
    const claim = this.reserveOwnershipClaim({
      sessionId: session.id,
      ownership,
      effectiveKey,
      reason,
      adapterKind,
    });
    let botIdentity;
    let latestSeqResult;
    try {
      botIdentity = await adapter.getBotIdentity({
        botToken: config.botToken,
      });
      this.assertOwnershipClaimCurrent(claim);
      latestSeqResult = await this.readLatestCommittedSeq({ binding });
      this.assertOwnershipClaimCurrent(claim);
    } catch (err) {
      this.releaseFailedStartClaim(session.id, claim);
      this.recordStartFailure(session, {
        effectiveKey,
        reason,
        classification: classifyTelegramStartFailure(err),
        botToken: config.botToken,
      });
      throw err;
    }
    const persistenceIdentity = {
      matrix_room_id_hash: stableHash(binding.matrix_room_id).slice(0, 16),
      bot_identity_hash: stableHash(config.botToken).slice(0, 16),
    };
    const storedSession = this.transactionStore?.getSession(session.id) || null;
    const restoredSession =
      storedSession?.matrix_room_id_hash === persistenceIdentity.matrix_room_id_hash &&
      storedSession?.bot_identity_hash === persistenceIdentity.bot_identity_hash
        ? storedSession
        : null;
    const routeIdentity = {
      sessionId: session.id,
      agentFolderIdentityHash: ownership.agentFolderIdentityHash,
      botIdentityHash: ownership.botIdentityHash,
    };
    const knownChats = new Map();
    for (const chat of Array.isArray(restoredSession?.known_chats)
      ? restoredSession.known_chats
      : []) {
      const chatId = normalizeString(chat?.chat_id);
      const chatType = normalizeString(chat?.chat_type);
      if (!chatId || !isTelegramOriginChatType(chatType)) continue;
      knownChats.set(chatId, {
        chatId,
        chatType,
        lastUpdateId: Number.isSafeInteger(Number(chat.last_update_id))
          ? Number(chat.last_update_id)
          : null,
      });
    }
    const legacyChatId = normalizeString(restoredSession?.chat_binding?.chat_id);
    const legacyChatType =
      normalizeString(restoredSession?.chat_binding?.chat_type) || "private";
    const legacyChat =
      legacyChatId && isTelegramOriginChatType(legacyChatType)
      ? {
          chatId: legacyChatId,
          chatType: legacyChatType,
          lastUpdateId: Number.isSafeInteger(
            Number(restoredSession?.chat_binding?.bound_at_update_id)
          )
            ? Number(restoredSession.chat_binding.bound_at_update_id)
            : null,
        }
      : null;
    if (legacyChat && !knownChats.has(legacyChat.chatId)) {
      knownChats.set(legacyChat.chatId, legacyChat);
    }
    const serializedTurns = Array.isArray(restoredSession?.outbound_turns)
      ? restoredSession.outbound_turns
      : [];
    if (serializedTurns.length === 0 && restoredSession?.outbound_turn) {
      const legacyTurn = restoredSession.outbound_turn;
      if (legacyChat) {
        serializedTurns.push({
          ...legacyTurn,
          origin_route: {
            schema: "oysterun.telegram_origin_route.v1",
            session_id: routeIdentity.sessionId,
            agent_folder_identity_hash: routeIdentity.agentFolderIdentityHash,
            bot_identity_hash: routeIdentity.botIdentityHash,
            chat_id: legacyChat.chatId,
            chat_type: legacyChat.chatType,
            update_id: legacyChat.lastUpdateId,
            message_id: null,
            source_user_event_id: legacyTurn.source_user_event_id,
            client_request_id: legacyTurn.client_request_id,
          },
        });
      }
    }
    const restoredTurns = new Map();
    for (const serializedTurn of serializedTurns) {
      const turn = hydrateOutboundTurn(serializedTurn, routeIdentity);
      if (turn && !restoredTurns.has(turn.sourceUserEventId)) {
        restoredTurns.set(turn.sourceUserEventId, turn);
      }
    }
    const pendingTerminalCommands = new Map();
    for (const pending of Array.isArray(restoredSession?.pending_terminal_commands)
      ? restoredSession.pending_terminal_commands
      : []) {
      const token = normalizeString(pending?.token);
      const command = normalizeString(pending?.command);
      const originRoute = hydrateTelegramOriginRoute(
        pending?.origin_route,
        routeIdentity
      );
      if (token && command && originRoute) {
        pendingTerminalCommands.set(token, {
          command,
          messageId: Number.isSafeInteger(Number(pending.message_id))
            ? Number(pending.message_id)
            : null,
          originRoute,
        });
      }
    }
    const terminalOriginRoutes = new Map();
    for (const serializedRoute of Array.isArray(
      restoredSession?.terminal_origin_routes
    )
      ? restoredSession.terminal_origin_routes
      : []) {
      const terminalExecId = normalizeString(serializedRoute?.terminal_exec_id);
      const originRoute = hydrateTelegramOriginRoute(
        serializedRoute?.origin_route,
        routeIdentity
      );
      if (terminalExecId && originRoute) {
        terminalOriginRoutes.set(terminalExecId, originRoute);
      }
    }
    const restoredTurn = [...restoredTurns.values()].at(-1) || null;
    const state = {
      session,
      sessionId: session.id,
      agentId: session.agentId || null,
      binding,
      reason,
      effectiveKey,
      adapter,
      // A stop ends this listener's waiting long poll at once (stopSession aborts it).
      pollAbort: new AbortController(),
      adapterKind,
      agentFolderIdentityHash: ownership.agentFolderIdentityHash,
      botIdentityHash: ownership.botIdentityHash,
      botToken: config.botToken,
      allowedUsers: [...config.allowedUsers],
      sendToolMessages: config.sendToolMessages === true,
      botIdentity,
      persistenceIdentity,
      updateOffset: Number.isSafeInteger(Number(restoredSession?.update_offset))
        ? Number(restoredSession.update_offset)
        : null,
      latestTranscriptSeq:
        Number.isSafeInteger(Number(restoredSession?.latest_transcript_seq))
          ? Number(restoredSession.latest_transcript_seq)
          : Number(latestSeqResult?.latest_committed_seq) > 0
          ? Number(latestSeqResult.latest_committed_seq)
          : 0,
      noEchoEventIds: new Set(
        Array.isArray(restoredSession?.no_echo_event_ids)
          ? restoredSession.no_echo_event_ids.map(String)
          : []
      ),
      knownChats,
      outboundTurns: restoredTurns,
      // P360: Claude's own turns go to the Telegram chats of the prompts that started the reported tasks.
      promptOriginRoutes: restorePromptOriginRoutes(restoredSession?.prompt_origin_routes, restoredTurns, routeIdentity),
      claudeInitiatedTurns: new Map(),
      untrackedTaskReports: new Map(),
      outboundTurnActive: restoredTurns.size > 0,
      currentOutboundTurn: restoredTurn,
      toolOverview: {
        messageId: null,
        entries: new Map(),
      },
      typingIndicator: restoredTurn?.typingIndicator || {
        active: false,
        timer: null,
        fatalError: null,
      },
      pendingTerminalCommands,
      terminalOriginRoutes,
      timer: null,
      stopped: false,
      processing: false,
      flushingOutbound: false,
      pollFailure: null,
      lastOutboundDelivery: null,
      lastOutboundFinalization: null,
      lastOutboundScan: null,
      albumTimers: new Map(),
    };
    try {
      if (!Number.isSafeInteger(state.updateOffset) || state.updateOffset < 1) {
        await this.primeUpdateOffset(state);
      }
      this.assertOwnershipClaimCurrent(claim);
    } catch (err) {
      this.releaseFailedStartClaim(session.id, claim);
      if (isTelegramPollConflictError(err)) {
        const disabled = {
          reason: TELEGRAM_POLL_CONFLICT_REASON,
          ownerKind: "external_consumer",
          ownerSessionId: null,
        };
        this.disabledSessions.set(session.id, disabled);
        this.logWarn(
          "Telegram listener conflict; another Oysterun host/session/stack is polling this bot token",
          err
        );
        this.schedulePollConflictRecovery(session);
        this.recordStartFailure(session, {
          effectiveKey,
          reason,
          classification: classifyTelegramStartFailure(err),
          botToken: config.botToken,
        });
        return {
          status: "telegram_listener_conflict",
          reason: disabled.reason,
          listening: false,
          disabled: true,
          session_id: session.id,
          listener_count: this.listeners.size,
          token_redacted: true,
          allowed_users_redacted: true,
        };
      }
      this.recordStartFailure(session, {
        effectiveKey,
        reason,
        classification: classifyTelegramStartFailure(err),
        botToken: config.botToken,
      });
      throw err;
    }
    this.listeners.set(session.id, state);
    claim.status = "active";
    this.onOwnershipChange?.(this.snapshotHostRestartState(), session.id);
    this.clearStartFailure(session.id);
    this.persistSessionState(state);
    this.notifyFolderPeers(claim.canonicalAgentFolder, session.id);
    if (this.autoStartPolling && state.adapterKind !== "mock") {
      this.schedulePoll(state, 0);
    }
    return {
      status: "telegram_listener_started",
      listening: true,
      session_id: session.id,
      adapter_kind: state.adapterKind,
      bot_username_configured: Boolean(botIdentity?.username),
    };
  }

  sessionEligibility(session, config, binding) {
    if (session.alive === false) {
      return { eligible: false, reason: "session_not_alive" };
    }
    if (config.enabled !== true) {
      return { eligible: false, reason: "telegram_disabled" };
    }
    if (!config.botTokenConfigured || !normalizeString(config.botToken)) {
      return { eligible: false, reason: "telegram_bot_token_missing" };
    }
    if (!config.allowedUsersConfigured || config.allowedUsers.length === 0) {
      return { eligible: false, reason: "telegram_allowed_users_missing" };
    }
    if (!binding?.matrix_room_id) {
      return { eligible: false, reason: "missing_routec_matrix_binding" };
    }
    return { eligible: true, reason: "eligible" };
  }

  schedulePoll(state, delayMs = this.pollIntervalMs) {
    if (!state || state.stopped || this.autoStartPolling !== true) return;
    if (state.timer) return;
    state.timer = this.setTimeoutFn(() => {
      state.timer = null;
      void this.pollSession(state.sessionId)
        .catch((err) => this.logWarn("Telegram bridge poll failed", err))
        .finally(() => {
          if (!state.stopped && this.listeners.get(state.sessionId) === state) {
            this.schedulePoll(state, this.pollIntervalMs);
          }
        });
    }, Math.max(Number(delayMs) || 0, 0));
    if (typeof state.timer?.unref === "function") state.timer.unref();
  }

  schedulePollConflictRecovery(session, delayMs = this.pollIntervalMs) {
    const sessionId = normalizeString(session?.id);
    if (!sessionId || this.autoStartPolling !== true) return;
    if (this.conflictRecoveryTimers.has(sessionId)) return;
    const timer = this.setTimeoutFn(() => {
      this.conflictRecoveryTimers.delete(sessionId);
      const currentSession = this.getSession(sessionId) || session;
      void this.ensureSession(
        currentSession,
        "telegram_poll_conflict_recovery"
      ).catch((err) => {
        this.logWarn("Telegram listener conflict recovery failed", err);
      });
    }, Math.max(Number(delayMs) || this.pollIntervalMs, 250));
    if (typeof timer?.unref === "function") timer.unref();
    this.conflictRecoveryTimers.set(sessionId, timer);
  }

  recordStartFailure(session, { effectiveKey, reason, classification, botToken }) {
    const sessionId = session.id;
    const previous = this.startFailures.get(sessionId);
    const sameOutage = previous?.effectiveKey === effectiveKey;
    if (previous?.timer) this.clearTimeoutFn(previous.timer);
    const nowMs = this.now();
    const failureCount = sameOutage ? previous.failureCount + 1 : 1;
    // Refresh retries at once and restarts the interval sequence.
    const delayIndex =
      sameOutage && reason !== TELEGRAM_MANUAL_REFRESH_REASON ? previous.delayIndex + 1 : 0;
    const botIdEnding =
      classification?.reason_class === "external_poll_conflict"
        ? extractTelegramBotIdEnding(botToken) || (sameOutage ? previous.botIdEnding || null : null)
        : null;
    const failure = {
      effectiveKey,
      outageId: sameOutage
        ? previous.outageId
        : stableHash(`${sessionId}:${effectiveKey}:${nowMs}`).slice(0, 16),
      outageStartedAt: sameOutage ? previous.outageStartedAt : new Date(nowMs).toISOString(),
      lastFailedAt: new Date(nowMs).toISOString(),
      failureCount,
      delayIndex,
      classification,
      botIdEnding,
      nextRetryAt: null,
      timer: null,
    };
    if (classification.retryable && this.autoStartPolling) {
      const scheduled = this.startRetryDelaysMs[
        Math.min(delayIndex, this.startRetryDelaysMs.length - 1)
      ];
      const delayMs = Math.max(scheduled, (classification.retry_after_seconds || 0) * 1000);
      failure.nextRetryAt = new Date(nowMs + delayMs).toISOString();
      failure.timer = this.setTimeoutFn(() => {
        failure.timer = null;
        if (this.startFailures.get(sessionId) !== failure) return;
        const currentSession = this.getSession(sessionId) || session;
        void this.ensureSession(currentSession, TELEGRAM_START_RETRY_REASON).catch((err) => {
          this.logWarn("Telegram listener start retry failed", err);
        });
      }, delayMs);
      if (typeof failure.timer?.unref === "function") failure.timer.unref();
    }
    this.startFailures.set(sessionId, failure);
    this.onStartFailureChange?.(sessionId);
    return failure;
  }

  clearStartFailure(sessionId) {
    const failure = this.startFailures.get(sessionId);
    if (!failure) return;
    if (failure.timer) this.clearTimeoutFn(failure.timer);
    this.startFailures.delete(sessionId);
    this.onStartFailureChange?.(sessionId);
  }

  // Runtime projection: reason class, retry schedule and counts only; never the
  // token, chat ids or allowed users.
  startFailureStatus(sessionId) {
    const failure = this.startFailures.get(sessionId);
    if (!failure) return null;
    const { classification } = failure;
    const failedRetries = failure.failureCount - 1;
    return {
      reason_class: classification.reason_class,
      retryable: classification.retryable === true,
      http_status: classification.http_status ?? null,
      retry_after_seconds: classification.retry_after_seconds ?? null,
      outage_id: failure.outageId,
      outage_started_at: failure.outageStartedAt,
      last_failed_at: failure.lastFailedAt,
      failure_count: failure.failureCount,
      failed_retry_count: failedRetries,
      next_retry_at: failure.nextRetryAt,
      next_retry_number: failure.nextRetryAt ? failedRetries + 1 : null,
      reminder_due: classification.retryable
        ? failedRetries >= TELEGRAM_START_REMINDER_AFTER_FAILED_RETRIES
        : true,
      ...(failure.botIdEnding ? { bot_id_ending: failure.botIdEnding } : {}),
    };
  }

  // P343: the Sessions whose folder Telegram this Session uses (each blocked by the folder rule).
  sessionsBlockedByFolderOwner(ownerSessionId) {
    return [...this.disabledSessions.entries()]
      .filter(([, disabled]) =>
        disabled.reason === TELEGRAM_AGENT_FOLDER_OWNER_REASON && disabled.ownerSessionId === ownerSessionId
      )
      .map(([sessionId]) => sessionId);
  }

  // P343: the Session that uses this Session's folder Telegram, while that blocks this one.
  folderOwnerSessionId(sessionId) {
    const disabled = this.disabledSessions.get(sessionId);
    if (disabled) {
      return disabled.reason === TELEGRAM_AGENT_FOLDER_OWNER_REASON ? disabled.ownerSessionId || null : null;
    }
    return this.folderOwnerForIdleSession(sessionId);
  }

  // The once-per-outage Chat reminder input for the Session collection.
  listenerAlert(sessionId) {
    const status = this.startFailureStatus(sessionId);
    if (!status?.reminder_due) return null;
    const alert = {
      outage_id: status.outage_id,
      reason_class: status.reason_class,
      retryable: status.retryable,
      outage_started_at: status.outage_started_at,
    };
    if (
      status.reason_class === "external_poll_conflict" &&
      status.bot_id_ending &&
      /^\d+$/.test(status.bot_id_ending)
    ) {
      alert.bot_id_ending = status.bot_id_ending;
    }
    return alert;
  }

  clearConflictRecoveryTimer(sessionId) {
    const normalizedSessionId = normalizeString(sessionId);
    if (!normalizedSessionId) return;
    const timer = this.conflictRecoveryTimers.get(normalizedSessionId);
    if (!timer) return;
    this.clearTimeoutFn(timer);
    this.conflictRecoveryTimers.delete(normalizedSessionId);
  }

  markPollFailure(state, reason, err) {
    const message = redactedTelegramDiagnostic(err?.message || err);
    const previousReason = state.pollFailure?.reason || "";
    state.pollFailure = {
      reason,
      message,
      at: new Date().toISOString(),
    };
    if (previousReason !== reason) {
      this.logWarn(
        reason === TELEGRAM_POLL_CONFLICT_REASON
          ? "Telegram listener conflict; another Oysterun host/session/stack is polling this bot token"
          : "Telegram bridge poll failed",
        err
      );
    }
  }

  clearPollFailure(state, reason) {
    if (!state.pollFailure) return;
    state.pollFailure = null;
    if (reason) {
      this.logInfo?.(`Telegram listener recovered after ${reason}`);
    }
  }

  stopSession(sessionId, reason = "telegram_listener_stop") {
    const state = this.listeners.get(sessionId);
    const failure = this.startFailures.get(sessionId);
    if (failure?.timer) {
      this.clearTimeoutFn(failure.timer);
      failure.timer = null;
    }
    // ensureSession stops a stale listener before each start attempt; only a
    // real stop (disabled, Session stop, settings removed) ends the outage.
    if (reason !== "telegram_effective_config_changed") this.clearStartFailure(sessionId);
    this.disabledSessions.delete(sessionId);
    this.clearConflictRecoveryTimer(sessionId);
    const releasedClaim = this.ownershipClaims.get(sessionId);
    const ownedFolder = releasedClaim && this.agentFolderOwners.get(releasedClaim.canonicalAgentFolder) === releasedClaim
      ? releasedClaim.canonicalAgentFolder
      : null;
    this.releaseOwnershipClaim(sessionId);
    this.notifyFolderPeers(ownedFolder, sessionId);
    if (!state) {
      return { status: "telegram_listener_not_active", session_id: sessionId };
    }
    state.stopped = true;
    state.pollAbort?.abort();
    this.persistSessionState(state);
    if (state.timer) {
      this.clearTimeoutFn(state.timer);
      state.timer = null;
    }
    for (const timer of state.albumTimers?.values?.() || []) {
      this.clearTimeoutFn(timer);
    }
    state.albumTimers?.clear?.();
    for (const turn of state.outboundTurns.values()) {
      this.stopTypingIndicator(state, turn, "telegram_listener_stop");
    }
    this.listeners.delete(sessionId);
    for (const [disabledSessionId, disabled] of this.disabledSessions) {
      if (disabled.ownerSessionId === sessionId) {
        this.disabledSessions.delete(disabledSessionId);
        if (disabled.reason === TELEGRAM_AGENT_FOLDER_OWNER_REASON) {
          this.onFolderOwnerChange?.(disabledSessionId);
        }
      }
    }
    return {
      status: "telegram_listener_stopped",
      session_id: sessionId,
      reason,
      token_redacted: true,
      allowed_users_redacted: true,
    };
  }

  async primeUpdateOffset(state) {
    const updates = await state.adapter.getUpdates({
      botToken: state.botToken,
      offset: null,
      timeoutSeconds: 0,
      limit: 100,
    });
    const maxUpdateId = updates.reduce((max, update) => {
      const updateId = numericUpdateId(update);
      return updateId === null ? max : Math.max(max, updateId);
    }, 0);
    state.updateOffset = maxUpdateId > 0 ? maxUpdateId + 1 : 1;
    return {
      status: "telegram_backlog_skipped",
      next_update_offset: state.updateOffset,
      skipped_count: updates.length,
    };
  }

  async pollSession(sessionId, options = {}) {
    const state = this.listeners.get(sessionId);
    if (!state || state.stopped) {
      return { status: "telegram_listener_not_active", processed: 0 };
    }
    if (state.processing) {
      return { status: "telegram_listener_busy", processed: 0 };
    }
    state.processing = true;
    try {
      const timeoutSeconds =
        Number.isFinite(Number(options?.timeoutSeconds)) &&
        Number(options.timeoutSeconds) >= 0
          ? Number(options.timeoutSeconds)
          : this.longPollTimeoutSeconds;
      let updates;
      // A listener stopped while its poll waited (Telegram turned off, the Session stopped) handles nothing more.
      // Its updates are not acknowledged: Telegram delivers them when Telegram is turned on again.
      const stopped = () => state.stopped === true || this.listeners.get(sessionId) !== state;
      const stoppedResult = () => ({ status: "telegram_listener_stopped", processed: 0, next_update_offset: state.updateOffset });
      try {
        updates = await state.adapter.getUpdates({
          botToken: state.botToken,
          offset: state.updateOffset,
          timeoutSeconds,
          limit: 100,
          signal: state.pollAbort?.signal || null,
        });
        if (stopped()) return stoppedResult();
        this.clearPollFailure(state, TELEGRAM_POLL_CONFLICT_REASON);
      } catch (err) {
        if (stopped()) return stoppedResult();
        if (isTelegramPollConflictError(err)) {
          this.markPollFailure(state, TELEGRAM_POLL_CONFLICT_REASON, err);
          return {
            status: "telegram_poll_conflict",
            reason: TELEGRAM_POLL_CONFLICT_REASON,
            processed: 0,
            next_update_offset: state.updateOffset,
            token_redacted: true,
            allowed_users_redacted: true,
          };
        }
        throw err;
      }
      let processed = 0;
      for (const update of updates) {
        const updateId = numericUpdateId(update);
        if (updateId === null) continue;
        if (updateId < state.updateOffset) continue;
        if (stopped()) return { ...stoppedResult(), processed };
        await this.handleUpdate(state, update);
        state.updateOffset = updateId + 1;
        this.persistSessionState(state);
        processed += 1;
      }
      await this.flushPendingMediaAlbums(sessionId);
      await this.flushOutboundTranscript(sessionId);
      return {
        status: "telegram_poll_complete",
        processed,
        next_update_offset: state.updateOffset,
      };
    } finally {
      state.processing = false;
    }
  }

  async handleUpdate(state, update) {
    const callback = normalizeTelegramCallback(update);
    if (callback) {
      return this.handleCallbackUpdate(state, callback);
    }
    const message = normalizeTelegramMessage(update);
    if (!message) {
      return { status: "telegram_update_ignored", reason: "no_text_message" };
    }
    if (message.from.isBot) {
      return { status: "telegram_update_ignored", reason: "bot_echo" };
    }
    const botId = state.botIdentity?.id === undefined ? "" : String(state.botIdentity.id);
    if (botId && message.from.id && botId === message.from.id) {
      return { status: "telegram_update_ignored", reason: "bot_echo" };
    }
    const groupGate = passesGroupGate(message, state.botIdentity);
    if (!groupGate.passed) {
      return {
        status: "telegram_update_ignored",
        reason: groupGate.reason,
      };
    }
    const allowedGate = passesAllowedUsersGate(message, state.allowedUsers);
    if (!allowedGate.passed) {
      return {
        status: "telegram_update_rejected",
        reason: allowedGate.reason,
      };
    }
    this.rememberKnownChat(state, message);
    this.persistSessionState(state);
    if (message.media) {
      if (message.mediaGroupId) {
        return this.collectInboundMediaAlbum(state, message);
      }
      return this.commitAndDeliverMedia(state, [message], {
        caption: stripTelegramBotAddressing(message.caption, state.botIdentity),
      });
    }
    const routedText = stripTelegramBotAddressing(message.text, state.botIdentity);
    const command = classifyTelegramInput(routedText);
    if (!command.text && command.kind !== "interrupt_then_chat") {
      return {
        status: "telegram_update_ignored",
        reason: "empty_routed_text",
      };
    }
    if (command.kind === "interrupt_then_chat") {
      await this.interruptSession({
        session: state.session,
        sessionId: state.sessionId,
        source: "telegram",
        telegramOrigin: {
          chatId: message.chatId,
          chatType: message.chatType,
          updateId: message.updateId,
          messageId: message.messageId,
        },
      });
      if (!command.text) {
        return {
          status: "telegram_interrupt_only",
          command_kind: command.kind,
        };
      }
      return this.commitAndDeliver(state, message, command.text, {
        commandKind: command.kind,
      });
    }
    if (command.kind === "terminal_command") {
      return this.sendTerminalCommandConfirmation(state, message, command.text);
    }
    if (command.kind === "slash_command" && this.routeSlashCommand) {
      return this.routeSlashCommand({
        session: state.session,
        sessionId: state.sessionId,
        text: command.text,
        source: "telegram",
        telegramOrigin: {
          chatId: message.chatId,
          chatType: message.chatType,
          updateId: message.updateId,
          messageId: message.messageId,
        },
      });
    }
    return this.commitAndDeliver(state, message, command.text, {
      commandKind: command.kind,
    });
  }

  async handleCallbackUpdate(state, callback) {
    if (callback.from.isBot) {
      return { status: "telegram_update_ignored", reason: "bot_echo" };
    }
    const allowedGate = passesAllowedUsersGate(callback, state.allowedUsers);
    if (!allowedGate.passed) {
      return {
        status: "telegram_callback_rejected",
        reason: allowedGate.reason,
      };
    }
    const [action, token] = callback.data.split(":", 2);
    if (
      action !== "telegram_terminal_run" &&
      action !== "telegram_terminal_cancel"
    ) {
      return { status: "telegram_callback_ignored", reason: "unknown_callback" };
    }
    const pending = state.pendingTerminalCommands.get(token);
    if (!pending) {
      return {
        status: "telegram_callback_ignored",
        reason: "terminal_confirmation_not_found",
      };
    }
    if (pending.originRoute.chatId !== callback.chatId) {
      return {
        status: "telegram_callback_ignored",
        reason: "telegram_callback_origin_mismatch",
      };
    }
    if (action === "telegram_terminal_cancel") {
      await state.adapter.answerCallbackQuery({
        botToken: state.botToken,
        callbackQueryId: callback.callbackId,
        text: "Cancelled.",
      });
      state.pendingTerminalCommands.delete(token);
      this.persistSessionState(state);
      await this.editTelegramText(state, {
        originRoute: pending.originRoute,
        messageId: pending.messageId || callback.messageId,
        text: "🚫 Terminal command cancelled.",
        kind: "terminal_confirmation",
      });
      return {
        status: "telegram_terminal_command_cancelled",
        command_kind: "terminal_command",
      };
    }
    await state.adapter.answerCallbackQuery({
      botToken: state.botToken,
      callbackQueryId: callback.callbackId,
      text: "Running…",
    });
    const result = await this.runTerminalCommand({
      session: state.session,
      sessionId: state.sessionId,
      command: pending.command,
      source: "telegram",
      telegramOrigin: pending.originRoute,
    });
    const terminalExecId = normalizeString(
      result?.terminal_exec_id || result?.exec_id
    );
    if (!terminalExecId) {
      throw new Error(
        "Telegram terminal command start requires an exact terminal_exec_id"
      );
    }
    const existingOriginRoute = state.terminalOriginRoutes.get(terminalExecId);
    if (
      existingOriginRoute &&
      (existingOriginRoute.sessionId !== pending.originRoute.sessionId ||
        existingOriginRoute.chatId !== pending.originRoute.chatId ||
        existingOriginRoute.sourceUserEventId !==
          pending.originRoute.sourceUserEventId)
    ) {
      throw new Error(
        "Telegram terminal execution is already owned by another origin route"
      );
    }
    state.terminalOriginRoutes.set(terminalExecId, pending.originRoute);
    state.pendingTerminalCommands.delete(token);
    this.persistSessionState(state);
    await this.editTelegramText(state, {
      originRoute: pending.originRoute,
      messageId: pending.messageId || callback.messageId,
      text: `✅ Terminal command started:\n\`${pending.command}\``,
      kind: "terminal_confirmation",
    });
    return {
      status: "telegram_terminal_command_started",
      command_kind: "terminal_command",
      terminal_command: result,
      token_redacted: true,
      allowed_users_redacted: true,
    };
  }

  async sendTerminalCommandConfirmation(state, message, command) {
    const normalizedCommand = normalizeString(command);
    if (!normalizedCommand) {
      return {
        status: "telegram_update_ignored",
        reason: "empty_terminal_command",
      };
    }
    const token = stableHash(
      `${state.sessionId}:${message.chatId}:${message.messageId}:${message.updateId}:${normalizedCommand}`
    ).slice(0, 24);
    const replyMarkup = {
      inline_keyboard: [
        [
          {
            text: "Run",
            callback_data: `telegram_terminal_run:${token}`,
          },
          {
            text: "Cancel",
            callback_data: `telegram_terminal_cancel:${token}`,
          },
        ],
      ],
    };
    const controlIdentity = `telegram-control-${token}`;
    const originRoute = this.createOriginRoute(state, message, {
      sourceUserEventId: controlIdentity,
      clientRequestId: controlIdentity,
    });
    const sent = await this.sendTelegramText(state, {
      originRoute,
      text: `▶️ Run terminal command?\n\`${normalizedCommand}\``,
      kind: "terminal_confirmation",
      replyMarkup,
    });
    state.pendingTerminalCommands.set(token, {
      command: normalizedCommand,
      messageId: sent[0]?.message_id || null,
      originRoute,
    });
    this.persistSessionState(state);
    return {
      status: "telegram_terminal_command_confirmation_sent",
      command_kind: "terminal_command",
      confirmation_token_redacted: true,
    };
  }

  requireMediaAuthority() {
    if (!this.transactionStore) {
      throw new Error("Telegram media requires a durable transaction store");
    }
    if (
      typeof this.storeMatrixMedia !== "function" ||
      typeof this.commitMatrixMediaMessage !== "function"
    ) {
      throw new Error("Telegram media requires Host Matrix media authority");
    }
  }

  async collectInboundMediaAlbum(state, message) {
    this.requireMediaAuthority();
    const identity = albumIdentity(state.sessionId, message);
    if (!identity) {
      throw new TelegramMediaContractError(
        "metadata_invalid",
        "Telegram album requires media_group_id"
      );
    }
    const now = Date.now();
    if (normalizeString(message.caption).length > MAX_TELEGRAM_IMAGE_CAPTION_LENGTH) {
      return this.rejectInboundMedia(state, identity, "metadata_invalid", {
        albumIdentity: identity,
        originSource: message,
      });
    }
    const existing = this.transactionStore.getAlbum(identity);
    if (existing?.state === "terminal") {
      return { status: "duplicate_terminal", transaction_id: identity };
    }
    const itemIdentity = inboundMediaIdentity(state.sessionId, message);
    const items = Array.isArray(existing?.items) ? [...existing.items] : [];
    if (!items.some((item) => item.identity === itemIdentity)) {
      if (items.length >= MAX_TELEGRAM_ALBUM_ITEMS) {
        return this.rejectInboundMedia(state, identity, "unsupported_media", {
          albumIdentity: identity,
          originSource: message,
        });
      }
      items.push({
        identity: itemIdentity,
        updateId: message.updateId,
        messageId: message.messageId,
        chatId: message.chatId,
        chatType: message.chatType,
        caption: message.caption,
        mediaGroupId: message.mediaGroupId,
        media: message.media,
      });
    }
    items.sort((left, right) => {
      const messageDelta = Number(left.messageId) - Number(right.messageId);
      return Number.isFinite(messageDelta) && messageDelta !== 0
        ? messageDelta
        : Number(left.updateId) - Number(right.updateId);
    });
    const album = this.transactionStore.putAlbum(identity, {
      schema: "oysterun.telegram_media_album.v1",
      state: "collecting",
      session_id: state.sessionId,
      matrix_room_id_hash: stableHash(state.binding.matrix_room_id).slice(0, 16),
      chat_id: message.chatId,
      chat_id_hash: stableHash(message.chatId).slice(0, 16),
      media_group_id_hash: stableHash(message.mediaGroupId).slice(0, 16),
      item_count: items.length,
      items,
      caption:
        items.map((item) => normalizeString(item.caption)).find(Boolean) || "",
      due_at_ms: now + this.albumAggregationWindowMs,
      updated_at: new Date().toISOString(),
      token_redacted: true,
    });
    if (this.albumAggregationWindowMs > 0 && !state.albumTimers.has(identity)) {
      const timer = this.setTimeoutFn(() => {
        state.albumTimers.delete(identity);
        void this.flushPendingMediaAlbums(state.sessionId).catch((error) =>
          this.logWarn("Telegram media album flush failed", error)
        );
      }, this.albumAggregationWindowMs);
      if (typeof timer?.unref === "function") timer.unref();
      state.albumTimers.set(identity, timer);
    }
    return {
      status: "telegram_media_album_collected",
      transaction_id: identity,
      item_count: album.item_count,
      token_redacted: true,
      allowed_users_redacted: true,
    };
  }

  async flushPendingMediaAlbums(sessionId, { force = false } = {}) {
    const state = this.listeners.get(sessionId);
    if (!state || state.stopped || !this.transactionStore) {
      return { status: "telegram_media_album_flush_not_ready", flushed: 0 };
    }
    const albums = this.transactionStore
      .listAlbumsForSession(sessionId)
      .filter(
        (album) =>
          album.state === "collecting" &&
          (force === true || Number(album.due_at_ms) <= Date.now())
      );
    let flushed = 0;
    const results = [];
    for (const album of albums) {
      const timer = state.albumTimers.get(album.identity);
      if (timer) this.clearTimeoutFn(timer);
      state.albumTimers.delete(album.identity);
      const result = await this.commitAndDeliverMedia(state, album.items, {
        caption: album.caption,
        transactionIdentity: album.identity,
      });
      this.transactionStore.putAlbum(album.identity, {
        ...album,
        state: "terminal",
        terminal_status: result.status,
        terminal_reason: result.reason || null,
        completed_at: new Date().toISOString(),
      });
      flushed += 1;
      results.push(result);
    }
    return {
      status: "telegram_media_album_flush_complete",
      flushed,
      results,
    };
  }

  async rejectInboundMedia(
    state,
    transactionIdentity,
    reason,
    {
      transaction = null,
      albumIdentity: rejectedAlbumIdentity = null,
      originSource = null,
    } = {}
  ) {
    const current = transaction || this.transactionStore?.getInbound(transactionIdentity) || {};
    const next = {
      ...current,
      schema: "oysterun.telegram_media_inbound_transaction.v1",
      state: "terminal_rejected",
      outcome: reason,
      notice_state: current.notice_state || "sending",
      completed_at: new Date().toISOString(),
      token_redacted: true,
      allowed_users_redacted: true,
    };
    if (this.transactionStore) this.transactionStore.putInbound(transactionIdentity, next);
    if (next.notice_state === "sending" && state && originSource) {
      const controlIdentity = `telegram-media-${stableHash(
        transactionIdentity
      ).slice(0, 32)}`;
      const originRoute = this.createOriginRoute(state, originSource, {
        sourceUserEventId: controlIdentity,
        clientRequestId: controlIdentity,
      });
      try {
        await this.sendTelegramText(state, {
          originRoute,
          text: boundedMediaFailureText(reason),
          kind: "media_rejection",
        });
        next.notice_state = "sent";
      } catch {
        next.notice_state = "ambiguous";
      }
      if (this.transactionStore) this.transactionStore.putInbound(transactionIdentity, next);
    }
    if (rejectedAlbumIdentity && this.transactionStore) {
      const album = this.transactionStore.getAlbum(rejectedAlbumIdentity);
      if (album) {
        this.transactionStore.putAlbum(rejectedAlbumIdentity, {
          ...album,
          state: "terminal",
          terminal_status: "telegram_media_rejected",
          terminal_reason: reason,
          completed_at: new Date().toISOString(),
        });
      }
    }
    return {
      status: "telegram_media_rejected",
      reason,
      transaction_id: transactionIdentity,
      token_redacted: true,
      allowed_users_redacted: true,
    };
  }

  async commitAndDeliverMedia(
    state,
    messages,
    { caption = "", transactionIdentity = null } = {}
  ) {
    this.requireMediaAuthority();
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_TELEGRAM_ALBUM_ITEMS) {
      throw new TelegramMediaContractError(
        "metadata_invalid",
        "Telegram media transaction requires 1-10 ordered items"
      );
    }
    const maxBytes = Number(this.getMediaMaxBytes());
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new Error("Telegram media authority returned invalid size limit");
    }
    const boundedMessages = messages.map((message) => {
      const candidates = Array.isArray(message?.media?.candidates)
        ? message.media.candidates
        : [message?.media?.selected].filter(Boolean);
      const selected = [...candidates]
        .filter(
          (candidate) =>
            !Number.isSafeInteger(candidate.fileSize) ||
            candidate.fileSize <= maxBytes
        )
        .sort(compareTelegramMediaQuality)[0];
      return selected
        ? { ...message, media: { ...message.media, selected } }
        : null;
    });
    const identity =
      transactionIdentity || inboundMediaIdentity(state.sessionId, boundedMessages[0] || messages[0]);
    const existing = this.transactionStore.getInbound(identity);
    if (existing?.state === "provider_delivered") {
      return { status: "duplicate_terminal", transaction_id: identity };
    }
    if (existing?.state === "terminal_rejected") {
      return {
        status: "duplicate_terminal",
        reason: existing.outcome || "duplicate_terminal",
        transaction_id: identity,
      };
    }
    if (existing?.state === "ambiguous_partial_commit") {
      return {
        status: "telegram_media_rejected",
        reason: "ambiguous_partial_commit",
        transaction_id: identity,
      };
    }
    if (boundedMessages.some((message) => message === null)) {
      return this.rejectInboundMedia(state, identity, "media_too_large", {
        transaction: existing,
        originSource: messages[0],
      });
    }
    const boundedCaption = normalizeString(caption) || TELEGRAM_IMAGE_FALLBACK;
    if (boundedCaption.length > MAX_TELEGRAM_IMAGE_CAPTION_LENGTH) {
      return this.rejectInboundMedia(state, identity, "metadata_invalid", {
        transaction: existing,
        originSource: messages[0],
      });
    }
    const ordered = [...boundedMessages].sort((left, right) => {
      const messageDelta = Number(left.messageId) - Number(right.messageId);
      return Number.isFinite(messageDelta) && messageDelta !== 0
        ? messageDelta
        : Number(left.updateId) - Number(right.updateId);
    });
    for (const message of ordered) {
      const size = message?.media?.selected?.fileSize;
      if (Number.isSafeInteger(size) && size > maxBytes) {
        return this.rejectInboundMedia(state, identity, "media_too_large", {
          transaction: existing,
          originSource: message,
        });
      }
    }
    let transaction =
      existing?.state === "media_persisted" || existing?.state === "matrix_committed"
        ? existing
        : this.transactionStore.putInbound(identity, {
            ...(existing || {}),
            schema: "oysterun.telegram_media_inbound_transaction.v1",
            state: "authorized",
            session_id: state.sessionId,
            matrix_room_id_hash: stableHash(state.binding.matrix_room_id).slice(0, 16),
            chat_id_hash: stableHash(ordered[0].chatId).slice(0, 16),
            update_ids: ordered.map((message) => message.updateId),
            message_ids: ordered.map((message) => message.messageId),
            file_unique_id_hashes: ordered.map((message) =>
              stableHash(message.media.selected.fileUniqueId).slice(0, 16)
            ),
            media_group_id_hash: ordered[0].mediaGroupId
              ? stableHash(ordered[0].mediaGroupId).slice(0, 16)
              : null,
            caption: boundedCaption,
            caption_present: Boolean(normalizeString(caption)),
            caption_hash: telegramMediaSha256(boundedCaption),
            max_bytes: maxBytes,
            attachments: Array.isArray(existing?.attachments)
              ? existing.attachments
              : [],
            token_redacted: true,
            allowed_users_redacted: true,
            authorized_before_download: true,
            updated_at: new Date().toISOString(),
          });
    let stage = "authorized";
    try {
      const uploads = [...transaction.attachments];
      for (let index = uploads.length; index < ordered.length; index += 1) {
        const message = ordered[index];
        const selected = message.media.selected;
        stage = "get_file";
        const file = await state.adapter.getFile({
          botToken: state.botToken,
          fileId: selected.fileId,
        });
        if (
          normalizeString(file?.file_unique_id) &&
          normalizeString(file.file_unique_id) !== selected.fileUniqueId
        ) {
          throw new TelegramMediaContractError(
            "metadata_invalid",
            "Telegram file_unique_id changed during getFile"
          );
        }
        if (Number.isSafeInteger(Number(file?.file_size)) && Number(file.file_size) > maxBytes) {
          throw new TelegramMediaContractError("media_too_large", "Telegram file metadata exceeds limit");
        }
        stage = "download";
        const downloaded = await state.adapter.downloadFile({
          botToken: state.botToken,
          filePath: file.file_path,
          maxBytes,
        });
        stage = "image_validation";
        const image = validateTelegramImageBytes(downloaded.buffer, { maxBytes });
        const hintedName =
          selected.filename || normalizeString(file.file_path).split("/").at(-1) || `telegram-image-${index + 1}`;
        let filename = sanitizeTelegramMediaFilename(hintedName, `telegram-image-${index + 1}${image.extension}`);
        if (!filename.toLowerCase().endsWith(image.extension)) filename += image.extension;
        const idempotencyKey = `telegram-${stableHash(
          `${identity}:${index}:${selected.fileUniqueId}`
        ).slice(0, 40)}`;
        stage = "matrix_media_store";
        const stored = await this.storeMatrixMedia({
          session: state.session,
          binding: state.binding,
          buffer: downloaded.buffer,
          filename,
          mimetype: image.mimetype,
          idempotencyKey,
          telegram: {
            transaction_id: identity,
            attachment_index: index,
            file_unique_id_hash: stableHash(selected.fileUniqueId).slice(0, 16),
            token_redacted: true,
          },
        });
        const upload = {
          attachment_index: index,
          index,
          content_uri: normalizeString(stored?.content_uri || stored?.entry?.content_uri),
          saved_path: normalizeString(stored?.saved_path || stored?.entry?.saved_path),
          filename: normalizeString(stored?.filename || stored?.entry?.filename) || filename,
          mimetype: normalizeString(stored?.mimetype || stored?.entry?.mimetype) || image.mimetype,
          byte_size: Number(stored?.byte_size || stored?.entry?.byte_size || image.byte_size),
          sha256: normalizeString(stored?.sha256 || stored?.entry?.sha256) || image.sha256,
          width: image.width,
          height: image.height,
          is_image: true,
        };
        if (!upload.content_uri || !upload.saved_path) {
          throw new TelegramMediaContractError(
            "matrix_media_persist_failed",
            "Host media store did not return canonical mapping"
          );
        }
        uploads.push(upload);
        transaction = this.transactionStore.putInbound(identity, {
          ...transaction,
          state: "media_persisted",
          attachments: uploads,
          updated_at: new Date().toISOString(),
        });
      }
      const clientRequestId = `telegram_media_${stableHash(identity).slice(0, 32)}`;
      const telegramProof = {
        source: "telegram",
        update_ids: transaction.update_ids,
        message_ids: transaction.message_ids,
        chat_id_hash: transaction.chat_id_hash,
        file_unique_id_hashes: transaction.file_unique_id_hashes,
        media_group_id_hash: transaction.media_group_id_hash,
        token_redacted: true,
        allowed_users_redacted: true,
      };
      let committed = null;
      if (transaction.state !== "matrix_committed") {
        stage = "matrix_event_append";
        committed = await this.commitMatrixMediaMessage({
          session: state.session,
          binding: state.binding,
          uploads: transaction.attachments,
          caption: boundedCaption,
          clientRequestId,
          telegram: telegramProof,
        });
        const committedEventId = normalizeString(
          committed?.event_id || committed?.matrix_event_id
        );
        if (!committedEventId) {
          throw new TelegramMediaContractError(
            "matrix_event_append_failed",
            "Telegram Matrix media commit returned no event id"
          );
        }
        const committedProviderText = normalizeString(committed?.provider_text);
        if (!committedProviderText) {
          throw new TelegramMediaContractError(
            "provider_dispatch_failed",
            "Telegram Matrix media commit returned no provider text"
          );
        }
        transaction = this.transactionStore.putInbound(identity, {
          ...transaction,
          state: "matrix_committed",
          event_id: committedEventId,
          txn_id: normalizeString(committed?.txn_id) || clientRequestId,
          matrix_user_id:
            normalizeString(committed?.matrix_user_id) ||
            state.binding.matrix_user_id,
          provider_text: committedProviderText,
          updated_at: new Date().toISOString(),
        });
      }
      const eventId = normalizeString(transaction.event_id);
      const providerText = normalizeString(transaction.provider_text);
      if (!eventId || !providerText) {
        throw new TelegramMediaContractError(
          "ambiguous_partial_commit",
          "Durable Telegram Matrix commit state is incomplete",
          { ambiguous: true }
        );
      }
      state.noEchoEventIds.add(eventId);
      if (!providerText) {
        throw new TelegramMediaContractError(
          "provider_dispatch_failed",
          "Telegram Matrix media commit returned no provider text"
        );
      }
      stage = "provider_dispatch";
      const originRoute = this.createOriginRoute(state, ordered[0], {
        sourceUserEventId: eventId,
        clientRequestId,
      });
      this.assertOriginEventAvailable(state, originRoute);
      const providerDelivery = await this.deliverMatrixUserEvent({
        session: state.session,
        binding: state.binding,
        eventId,
        txnId: transaction.txn_id,
        matrixUserId: transaction.matrix_user_id || state.binding.matrix_user_id,
        text: boundedCaption,
        providerText,
        nickname: "Telegram",
        telegram: telegramProof,
      });
      this.transactionStore.putInbound(identity, {
        ...transaction,
        state: "provider_delivered",
        provider_delivery_state: normalizeString(providerDelivery?.state) || "delivered",
        completed_at: new Date().toISOString(),
      });
      const turn = this.startOutboundTurn(state, {
        sourceUserEventId: eventId,
        clientRequestId,
        originRoute,
      });
      await this.startTypingIndicator(state, turn);
      return {
        status: "telegram_matrix_media_event_delivered",
        event_id: eventId,
        txn_id: transaction.txn_id,
        attachment_count: transaction.attachments.length,
        provider_delivery: providerDelivery,
        transaction_id: identity,
        token_redacted: true,
        allowed_users_redacted: true,
      };
    } catch (error) {
      const reason = mediaFailureCode(error, stage);
      if (transaction?.state === "matrix_committed") {
        let ambiguous = this.transactionStore.putInbound(identity, {
          ...transaction,
          state: "ambiguous_partial_commit",
          outcome: reason,
          notice_state: transaction.notice_state || "sending",
          failed_at: new Date().toISOString(),
        });
        if (ambiguous.notice_state === "sending") {
          const controlIdentity = `telegram-media-${stableHash(identity).slice(
            0,
            32
          )}`;
          const originRoute = this.createOriginRoute(state, ordered[0], {
            sourceUserEventId: controlIdentity,
            clientRequestId: controlIdentity,
          });
          try {
            await this.sendTelegramText(state, {
              originRoute,
              text: boundedMediaFailureText("ambiguous_partial_commit"),
              kind: "media_ambiguous_failure",
            });
            ambiguous = { ...ambiguous, notice_state: "sent" };
          } catch {
            ambiguous = { ...ambiguous, notice_state: "ambiguous" };
          }
          this.transactionStore.putInbound(identity, ambiguous);
        }
        return {
          status: "telegram_media_rejected",
          reason: "ambiguous_partial_commit",
          transaction_id: identity,
          token_redacted: true,
          allowed_users_redacted: true,
        };
      }
      return this.rejectInboundMedia(state, identity, reason, {
        transaction,
        originSource: ordered[0],
      });
    }
  }

  async commitAndDeliver(state, message, text, { commandKind = "chat" } = {}) {
    const clientRequestId = `telegram_${stableHash(
      `${state.sessionId}:${message.chatId}:${message.messageId}:${message.updateId}`
    ).slice(0, 32)}`;
    const telegramProof = {
      source: "telegram",
      update_id: message.updateId,
      message_id: message.messageId,
      chat_id_hash: stableHash(message.chatId).slice(0, 16),
      from_id_hash: stableHash(message.from.id).slice(0, 16),
      command_kind: commandKind,
      token_redacted: true,
      allowed_users_redacted: true,
    };
    const committed = await this.commitMatrixUserMessage({
      session: state.session,
      binding: state.binding,
      text,
      nickname: "Telegram",
      clientRequestId,
      telegram: telegramProof,
    });
    const eventId =
      normalizeString(committed?.event_id) ||
      normalizeString(committed?.matrix_event_id);
    if (!eventId) {
      throw new Error("Telegram Matrix user event commit did not return event_id");
    }
    const originRoute = this.createOriginRoute(state, message, {
      sourceUserEventId: eventId,
      clientRequestId,
    });
    this.assertOriginEventAvailable(state, originRoute);
    state.noEchoEventIds.add(eventId);
    const providerDelivery = await this.deliverMatrixUserEvent({
      session: state.session,
      binding: state.binding,
      eventId,
      txnId: committed?.txn_id || clientRequestId,
      matrixUserId: committed?.matrix_user_id || state.binding?.matrix_user_id,
      text,
      providerText: text,
      nickname: "Telegram",
      telegram: telegramProof,
    });
    const turn = this.startOutboundTurn(state, {
      sourceUserEventId: eventId,
      clientRequestId,
      originRoute,
    });
    await this.startTypingIndicator(state, turn);
    return {
      status: "telegram_matrix_user_event_delivered",
      command_kind: commandKind,
      event_id: eventId,
      txn_id: committed?.txn_id || clientRequestId,
      provider_delivery: providerDelivery,
      token_redacted: true,
      allowed_users_redacted: true,
    };
  }

  startOutboundTurn(
    state,
    { sourceUserEventId, clientRequestId, originRoute }
  ) {
    if (
      !originRoute ||
      originRoute.sourceUserEventId !== sourceUserEventId ||
      originRoute.clientRequestId !== clientRequestId
    ) {
      throw new Error("Telegram outbound turn requires its exact origin route");
    }
    const existing = state.outboundTurns.get(sourceUserEventId);
    if (existing) {
      if (
        existing.originRoute.chatId !== originRoute.chatId ||
        existing.originRoute.botIdentityHash !== originRoute.botIdentityHash
      ) {
        throw new Error(
          "Telegram outbound turn identity conflicts with its persisted origin"
        );
      }
      this.syncOutboundCompatibilityState(state);
      return existing;
    }
    const turn = {
      sourceUserEventId,
      clientRequestId,
      userEventSeq: null,
      providerTurnId: null,
      latestAssistantMessage: null,
      deliveredAssistantMessageKeys: new Set(),
      deliveredAssistantMessageCount: 0,
      completion: null,
      startedAtMs: Date.now(),
      originRoute,
      toolOverview: { messageId: null, entries: new Map() },
      typingIndicator: { active: false, timer: null, fatalError: null },
    };
    state.outboundTurns.set(sourceUserEventId, turn);
    rememberPromptOriginRoute(state, originRoute);
    this.syncOutboundCompatibilityState(state);
    this.persistSessionState(state);
    return turn;
  }

  clearOutboundTurn(state, turn) {
    if (turn) state.outboundTurns.delete(turn.sourceUserEventId);
    this.syncOutboundCompatibilityState(state);
    this.persistSessionState(state);
  }

  recordOutboundFinalization(state, turn, {
    outcome,
    assistant = null,
    completion = null,
    error = null,
  } = {}) {
    state.lastOutboundFinalization = {
      outcome: normalizeString(outcome) || "unknown",
      latest_assistant_message_seq: assistant?.seq ?? null,
      latest_assistant_message_event_id_hash: assistant?.matrixEventId
        ? stableHash(assistant.matrixEventId).slice(0, 16)
        : null,
      delivered_assistant_message_count:
        turn?.deliveredAssistantMessageCount || 0,
      completion_seq: completion?.seq ?? null,
      completion_event_id_hash: completion?.matrixEventId
        ? stableHash(completion.matrixEventId).slice(0, 16)
        : null,
      provider_turn_id_hash: turn?.providerTurnId
        ? stableHash(turn.providerTurnId).slice(0, 16)
        : null,
      error: redactedTelegramDiagnostic(error, 240) || null,
      at: new Date().toISOString(),
      token_redacted: true,
      allowed_users_redacted: true,
      chat_id_redacted: true,
    };
  }

  recordOutboundDelivery(state, status) {
    if (!state || !status || typeof status !== "object") return;
    const message = status.message || {};
    state.lastOutboundDelivery = {
      status: normalizeString(status.status) || "unknown",
      kind: normalizeString(status.kind) || null,
      sent_count: Number.isSafeInteger(Number(status.sentCount))
        ? Number(status.sentCount)
        : 0,
      seq: messageSeq(message),
      event_id_hash: matrixMessageEventId(message)
        ? stableHash(matrixMessageEventId(message)).slice(0, 16)
        : null,
      source_user_event_id_hash: transcriptMessageSourceUserEventId(message)
        ? stableHash(transcriptMessageSourceUserEventId(message)).slice(0, 16)
        : null,
      provider_turn_id_hash: transcriptMessageProviderTurnId(message)
        ? stableHash(transcriptMessageProviderTurnId(message)).slice(0, 16)
        : null,
      error: redactedTelegramDiagnostic(status.error, 240) || null,
      at: new Date().toISOString(),
      token_redacted: true,
      allowed_users_redacted: true,
      chat_id_redacted: true,
    };
    if (state.lastOutboundDelivery.status === "failed") {
      this.logWarn(
        `Telegram outbound ${state.lastOutboundDelivery.kind || "message"} failed`,
        state.lastOutboundDelivery.error || "unknown error"
      );
    } else {
      this.logInfo(
        `Telegram outbound ${state.lastOutboundDelivery.kind || "message"} sent sent_count=${state.lastOutboundDelivery.sent_count}`
      );
    }
  }

  noteOutboundTurnUserEvent(turn, message) {
    if (!turn) return;
    const eventId = matrixMessageEventId(message);
    if (eventId !== turn.sourceUserEventId) return;
    const seq = messageSeq(message);
    if (seq !== null) turn.userEventSeq = seq;
  }

  adoptOutboundTurnProviderId(turn, message) {
    if (!turn || turn.providerTurnId) return;
    const providerTurnId = transcriptMessageProviderTurnId(message);
    if (providerTurnId) turn.providerTurnId = providerTurnId;
  }

  rememberAssistantMessage(turn, message) {
    const text = normalizeString(message?.text || message?.content);
    const media = imageMediaEntries(message);
    if (!turn || (!text && media.length === 0)) return null;
    const completionState = normalizeString(
      message?.provider_completion_state
    );
    if (
      completionState &&
      completionState !== COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE
    ) {
      return turn.latestAssistantMessage;
    }
    const seq = messageSeq(message);
    if (
      turn.latestAssistantMessage?.seq !== null &&
      turn.latestAssistantMessage?.seq !== undefined &&
      seq !== null &&
      seq <= turn.latestAssistantMessage.seq
    ) {
      return turn.latestAssistantMessage;
    }
    turn.latestAssistantMessage = {
      matrixEventId: matrixMessageEventId(message),
      seq,
      text,
      media,
      sourceUserEventId: transcriptMessageSourceUserEventId(message),
      providerTurnId: transcriptMessageProviderTurnId(message),
      completionState: completionState || null,
      message,
    };
    return turn.latestAssistantMessage;
  }

  assistantMessageDeliveryKey(message) {
    const eventId = matrixMessageEventId(message);
    if (eventId) return `event:${eventId}`;
    const seq = messageSeq(message);
    if (seq !== null) return `seq:${seq}`;
    throw new Error(
      "Telegram assistant transcript message requires matrix event id or seq"
    );
  }

  rememberOutboundTurnCompletion(turn, message) {
    const completion = providerCompletionOutcome(message);
    if (!turn || !completion) return null;
    if (
      turn.completion?.seq !== null &&
      turn.completion?.seq !== undefined &&
      completion.seq !== null &&
      completion.seq <= turn.completion.seq
    ) {
      return turn.completion;
    }
    turn.completion = completion;
    return completion;
  }

  isOutboundTurnMessage(turn, message) {
    if (!turn) return true;
    const seq = messageSeq(message);
    if (turn.userEventSeq !== null && seq !== null && seq <= turn.userEventSeq) {
      return false;
    }
    const sourceUserEventId = transcriptMessageSourceUserEventId(message);
    if (sourceUserEventId && sourceUserEventId === turn.sourceUserEventId) {
      return true;
    }
    const targetUserEventId = transcriptMessageTargetUserEventId(message);
    if (targetUserEventId && targetUserEventId === turn.sourceUserEventId) {
      return true;
    }
    const providerTurnId = transcriptMessageProviderTurnId(message);
    if (
      providerTurnId &&
      turn.providerTurnId &&
      providerTurnId === turn.providerTurnId
    ) {
      return true;
    }
    if (turn.userEventSeq === null) return false;
    if (sourceUserEventId || targetUserEventId || providerTurnId) return false;
    return seq === null || seq > turn.userEventSeq;
  }

  outboundTurnTimedOut(turn) {
    const startedAtMs = Number(turn?.startedAtMs);
    return (
      Number.isFinite(startedAtMs) &&
      Date.now() - startedAtMs > this.outboundTurnTimeoutMs
    );
  }

  expireOutboundTurn(state, turn) {
    this.stopTypingIndicator(state, turn, "telegram_outbound_turn_timeout");
    this.clearOutboundTurn(state, turn);
    if (typeof this.logger?.warn === "function") {
      this.logger.warn(
        `[telegram-bridge] outbound turn timed out: ${JSON.stringify({
          session_id: state.sessionId,
          source_user_event_id: turn?.sourceUserEventId || null,
          provider_turn_id: turn?.providerTurnId || null,
          latest_transcript_seq: state.latestTranscriptSeq,
          token_redacted: true,
          allowed_users_redacted: true,
        })}`
      );
    }
  }

  async clearOutboundPresentation(state, turn) {
    if (turn.toolOverview.messageId) {
      await this.deleteTelegramMessage(state, {
        originRoute: turn.originRoute,
        messageId: turn.toolOverview.messageId,
        kind: "tool_overview",
      });
      turn.toolOverview.messageId = null;
    }
  }

  async finalizeOutboundTurnFromCompletion(state, turn) {
    const completion = turn?.completion;
    if (!turn || !state.outboundTurns.has(turn.sourceUserEventId) || !completion) {
      return { sent: 0, finalized: false };
    }
    let sentAtFinalization = 0;

    this.stopTypingIndicator(
      state,
      turn,
      completion.successful
        ? "provider_completion_seen"
        : "provider_completion_not_successful"
    );

    if (!completion.successful) {
      await this.clearOutboundPresentation(state, turn);
      this.recordOutboundFinalization(state, turn, {
        outcome: "provider_turn_not_successful",
        assistant: turn.latestAssistantMessage,
        completion,
      });
      this.clearOutboundTurn(state, turn);
      return { sent: 0, finalized: true };
    }

    const heldContinuation = turn.latestAssistantMessage?.message;
    const latestHeld = heldContinuation?.claude_background_continuation === true;
    // P360 R2 (open prompt): another prompt's report may be held inside this turn even when the turn ends with
    // its own (already sent) answer.
    if (latestHeld || turn.sourcedContinuations?.size) {
      // P360 R2/R7: a report of another prompt's task folded into this turn goes to that task's source chats (none
      // for the web Chat), each the last continuation that reported its task; this turn's own chat gets one only
      // when this turn's prompt started a reported task. An untagged last continuation (this turn's own work) goes
      // to this turn's chat, as before.
      const reports = claudeTaskReportsByChat(state, turn.sourcedContinuations?.values() || []);
      if (latestHeld && !hasClaudeTaskSources(heldContinuation)) {
        reports.set(turn.originRoute.chatId, { route: turn.originRoute, message: heldContinuation });
      }
      for (const { route, message } of reports.values()) {
        if (route.chatId === turn.originRoute.chatId) {
          const delivery = await this.processAssistantTranscriptMessage(state, turn, message);
          sentAtFinalization += delivery.sent;
        } else {
          sentAtFinalization += await this.sendClaudeTaskReport(state, route, message);
        }
      }
    }
    await this.clearOutboundPresentation(state, turn);
    this.recordOutboundFinalization(state, turn, {
      outcome:
        turn.deliveredAssistantMessageCount > 0
          ? "provider_turn_completed_after_assistant_delivery"
          : "provider_turn_completed_without_assistant_message",
      assistant: turn.latestAssistantMessage,
      completion,
    });
    this.clearOutboundTurn(state, turn);
    return { sent: sentAtFinalization, finalized: true };
  }

  // P360 (replaces P348 R3.3/Q8): a turn Claude started by itself sends its all-done message, when it completes
  // successfully, once to each distinct Telegram chat whose prompt started a task the turn reported. A task
  // started from the web Chat, a schedule, wake-up or /loop fire, or a task without a recorded source has no
  // Telegram chat: nothing is sent. There is no fallback to any other chat.
  // P360 R2: a turn the bridge does not track (a web Chat prompt) that holds a report of a Telegram prompt's task
  // sends, when the turn completes successfully, each source chat the last continuation that reported its task.
  async processUntrackedTaskReportMessage(state, message) {
    const turnId = transcriptMessageProviderTurnId(message);
    if (!turnId) return { sent: 0 };
    if (isProviderCompletionTranscriptMessage(message)) {
      const continuations = state.untrackedTaskReports.get(turnId);
      state.untrackedTaskReports.delete(turnId);
      if (!continuations || !providerCompletionOutcome(message)?.successful) return { sent: 0 };
      let sent = 0;
      for (const { route, message: report } of claudeTaskReportsByChat(state, continuations.values()).values()) {
        sent += await this.sendClaudeTaskReport(state, route, report);
      }
      return { sent };
    }
    if (isAssistantTranscriptMessage(message) && hasClaudeTaskSources(message) &&
        message?.claude_background_continuation === true) {
      if (!state.untrackedTaskReports.has(turnId)) state.untrackedTaskReports.set(turnId, new Map());
      state.untrackedTaskReports.get(turnId).set(this.assistantMessageDeliveryKey(message), message);
    }
    return { sent: 0 };
  }

  async sendClaudeTaskReport(state, originRoute, message) {
    const text = normalizeString(message?.text || message?.content);
    if (!text) return 0;
    const sent = await this.sendTelegramText(state, { originRoute, text, final: true, kind: "claude_task_report" });
    this.recordOutboundDelivery(state, { status: "sent", kind: "claude_task_report", sentCount: sent.length, message });
    return sent.length;
  }

  async processClaudeInitiatedTranscriptMessage(state, message) {
    const turnId = transcriptMessageProviderTurnId(message);
    if (!turnId) return { sent: 0 };
    if (isProviderCompletionTranscriptMessage(message)) {
      const latest = state.claudeInitiatedTurns.get(turnId);
      state.claudeInitiatedTurns.delete(turnId);
      const outcome = providerCompletionOutcome(message);
      const text = normalizeString(latest?.text || latest?.content);
      const routes = claudeTaskSourceRoutes(state, message);
      if (!outcome?.successful || !text || routes.length === 0) return { sent: 0 };
      let sentCount = 0;
      for (const originRoute of routes) {
        const sent = await this.sendTelegramText(state, {
          originRoute,
          text,
          final: true,
          kind: "claude_initiated_message",
        });
        sentCount += sent.length;
      }
      this.recordOutboundDelivery(state, {
        status: "sent",
        kind: "claude_initiated_message",
        sentCount,
        message: latest,
      });
      return { sent: sentCount };
    }
    if (isAssistantTranscriptMessage(message) && !isHiddenInternalTranscriptMessage(message)) {
      state.claudeInitiatedTurns.set(turnId, message);
    }
    return { sent: 0 };
  }

  async flushOutboundTranscript(sessionId, { waitForIdle = false, throughSeq = Infinity } = {}) {
    const state = this.listeners.get(sessionId);
    if (
      !state ||
      state.stopped ||
      (state.outboundTurns.size === 0 &&
        state.terminalOriginRoutes.size === 0 &&
        state.promptOriginRoutes.size === 0)
    ) {
      return { status: "telegram_outbound_not_ready", sent: 0 };
    }
    if (state.flushingOutbound) {
      if (waitForIdle) {
        await new Promise((resolve) => (state.outboundIdleWaiters ||= []).push(resolve));
        return this.flushOutboundTranscript(sessionId, { waitForIdle, throughSeq });
      }
      return { status: "telegram_outbound_flush_busy", sent: 0 };
    }
    state.flushingOutbound = true;
    try {
      let totalSent = 0;
      for (;;) {
        const beforeSeq = state.latestTranscriptSeq;
        const result = await this.readTranscriptMessagesAfter({
          binding: state.binding,
          afterSeq: state.latestTranscriptSeq,
          limit: DEFAULT_TRANSCRIPT_LIMIT,
        });
        const messages = (Array.isArray(result?.messages) ? result.messages : [])
          .filter(message => throughSeq === Infinity || Number(message.seq) <= throughSeq);
        let sent = 0;
        const completedTurns = new Set();
        const scan = {
          status: "telegram_outbound_flush_scan",
          after_seq: state.latestTranscriptSeq,
          message_count: messages.length,
          sent_count: 0,
          skipped_echo_count: 0,
          skipped_inactive_turn_count: 0,
          skipped_not_current_turn_count: 0,
          assistant_seen_count: 0,
          assistant_sent_count: 0,
          tool_seen_count: 0,
          terminal_result_seen_count: 0,
          terminal_result_sent_count: 0,
          terminal_result_unmatched_count: 0,
          completion_seen: false,
          completion_successful: null,
          finalization_outcome: null,
          at: new Date().toISOString(),
        };
        for (const message of messages) {
          const previousLatestTranscriptSeq = state.latestTranscriptSeq;
          const eventId = matrixMessageEventId(message);
          if (eventId && state.noEchoEventIds.has(eventId)) {
            const echoTurn = this.outboundTurnForMessage(state, message);
            if (echoTurn) this.noteOutboundTurnUserEvent(echoTurn, message);
            state.latestTranscriptSeq = Math.max(
              state.latestTranscriptSeq,
              Number(message.seq) || state.latestTranscriptSeq
            );
            scan.skipped_echo_count += 1;
            continue;
          }
          state.latestTranscriptSeq = Math.max(
            state.latestTranscriptSeq,
            Number(message.seq) || state.latestTranscriptSeq
          );
          if (isTerminalResultTranscriptMessage(message)) {
            scan.terminal_result_seen_count += 1;
            const terminalExecId = transcriptMessageTerminalExecId(message);
            const originRoute = terminalExecId
              ? state.terminalOriginRoutes.get(terminalExecId)
              : null;
            if (!originRoute) {
              scan.terminal_result_unmatched_count += 1;
              continue;
            }
            const text = normalizeString(message?.text || message?.content);
            if (!text) {
              state.latestTranscriptSeq = previousLatestTranscriptSeq;
              throw new Error(
                "Telegram terminal result requires committed transcript text"
              );
            }
            try {
              const terminalDelivery = await this.sendTelegramText(state, {
                originRoute,
                text,
                final: true,
                kind: "terminal_command_result",
              });
              state.terminalOriginRoutes.delete(terminalExecId);
              sent += terminalDelivery.length;
              scan.terminal_result_sent_count += terminalDelivery.length;
              this.persistSessionState(state);
            } catch (err) {
              state.latestTranscriptSeq = previousLatestTranscriptSeq;
              throw err;
            }
            continue;
          }
          if (message?.claude_initiated === true) {
            const claudeDelivery = await this.processClaudeInitiatedTranscriptMessage(state, message);
            sent += claudeDelivery.sent;
            scan.assistant_sent_count += claudeDelivery.sent;
            continue;
          }
          // P360 R2: a turn this bridge does not track (a web Chat prompt) may hold a report of a Telegram prompt's task.
          if (!(state.outboundTurns.size && this.outboundTurnForMessage(state, message))) {
            const reportDelivery = await this.processUntrackedTaskReportMessage(state, message);
            sent += reportDelivery.sent;
            scan.assistant_sent_count += reportDelivery.sent;
          }
          if (state.outboundTurns.size === 0) {
            scan.skipped_inactive_turn_count += 1;
            continue;
          }
          const turn = this.outboundTurnForMessage(state, message);
          if (!turn || !this.isOutboundTurnMessage(turn, message)) {
            scan.skipped_not_current_turn_count += 1;
            continue;
          }
          this.adoptOutboundTurnProviderId(turn, message);
          if (isProviderCompletionTranscriptMessage(message)) {
            scan.completion_seen = true;
            const completion = this.rememberOutboundTurnCompletion(
              turn,
              message
            );
            scan.completion_successful = completion?.successful ?? null;
            if (completion) completedTurns.add(turn);
            continue;
          }
          if (isHiddenInternalTranscriptMessage(message)) continue;
          if (isToolTranscriptMessage(message)) {
            scan.tool_seen_count += 1;
            if (state.sendToolMessages === true) {
              await this.updateToolOverview(state, turn, message);
              sent += 1;
            }
            continue;
          }
          if (isAssistantTranscriptMessage(message)) {
            scan.assistant_seen_count += 1;
            this.rememberAssistantMessage(turn, message);
            // P348 Q8: output that continues the turn while Claude's background work runs is held; only the
            // all-done message is sent, at completion.
            if (message?.claude_background_continuation === true) {
              if (hasClaudeTaskSources(message)) {
                (turn.sourcedContinuations ||= new Map()).set(this.assistantMessageDeliveryKey(message), message);
              }
              continue;
            }
            const assistantDelivery = await this.processAssistantTranscriptMessage(
              state,
              turn,
              message
            );
            sent += assistantDelivery.sent;
            scan.assistant_sent_count += assistantDelivery.sent;
          }
        }
        for (const turn of completedTurns) {
          const finalization = await this.finalizeOutboundTurnFromCompletion(
            state,
            turn
          );
          sent += finalization.sent;
          scan.finalization_outcome =
            state.lastOutboundFinalization?.outcome || null;
        }
        if (Number(result?.sync?.next_after_seq) > state.latestTranscriptSeq) {
          state.latestTranscriptSeq = Math.max(state.latestTranscriptSeq, Math.min(throughSeq, Number(result.sync.next_after_seq)));
        }
        scan.sent_count = sent;
        scan.latest_transcript_seq = state.latestTranscriptSeq;
        state.lastOutboundScan = scan;
        this.persistSessionState(state);
        totalSent += sent;
        // Only a fixed hand-off snapshot may span pages. New output never moves
        // the cutoff; ordinary polling keeps its single-page behavior.
        if (Number.isFinite(throughSeq) && state.latestTranscriptSeq < throughSeq &&
            state.latestTranscriptSeq > beforeSeq && messages.length > 0) continue;
        return {
          status: "telegram_outbound_flush_complete",
          sent: totalSent,
          latest_transcript_seq: state.latestTranscriptSeq,
        };
      }
    } finally {
      state.flushingOutbound = false;
      for (const resolve of state.outboundIdleWaiters || []) resolve();
      state.outboundIdleWaiters = [];
    }
  }

  async processAssistantTranscriptMessage(state, turn, message) {
    if (message === undefined) {
      message = turn;
      turn = this.outboundTurnForMessage(state, message);
    }
    const media = imageMediaEntries(message);
    const transcriptText = normalizeString(message?.text || message?.content);
    const text =
      media.length > 0 &&
      media.every((entry) => entry.telegram_caption_present === false)
        ? ""
        : transcriptText;
    if (!text && media.length === 0) return { sent: 0 };
    if (!turn) return { sent: 0 };
    const deliveryKey = this.assistantMessageDeliveryKey(message);
    if (turn.deliveredAssistantMessageKeys.has(deliveryKey)) {
      return { sent: 0 };
    }
    if (media.length > 0) {
      return this.processAssistantMediaMessage(state, turn, message, {
        deliveryKey,
        media,
        text,
      });
    }
    try {
      const sent = await this.sendTelegramText(state, {
        originRoute: turn.originRoute,
        text,
        final: false,
        kind: "assistant_message",
      });
      turn.deliveredAssistantMessageKeys.add(deliveryKey);
      turn.deliveredAssistantMessageCount += 1;
      this.persistSessionState(state);
      this.recordOutboundDelivery(state, {
        status: "sent",
        kind: "assistant_message",
        sentCount: sent.length,
        message,
      });
      return { sent: sent.length };
    } catch (err) {
      this.recordOutboundDelivery(state, {
        status: "failed",
        kind: "assistant_message",
        sentCount: 0,
        message,
        error: err?.message || String(err),
      });
      throw err;
    }
  }

  async processAssistantMediaMessage(
    state,
    turn,
    message,
    { deliveryKey, media, text }
  ) {
    if (!this.transactionStore || typeof this.resolveMatrixMedia !== "function") {
      throw new Error("Telegram outbound media requires durable Matrix media authority");
    }
    if (media.length > MAX_TELEGRAM_ALBUM_ITEMS) {
      throw new TelegramMediaContractError(
        "unsupported_media",
        "Telegram outbound album exceeds 10 images"
      );
    }
    const identity = outboundMediaIdentity(state.sessionId, message);
    const existing = this.transactionStore.getOutbound(identity);
    if (existing?.state === "sent") {
      turn.deliveredAssistantMessageKeys.add(deliveryKey);
      this.persistSessionState(state);
      return { sent: 0 };
    }
    if (existing?.state === "terminal_failed") {
      this.recordOutboundDelivery(state, {
        status: "failed",
        kind: "assistant_image",
        sentCount: 0,
        message,
        error: existing.outcome || "telegram_send_failed_terminal",
      });
      return { sent: 0, failed: true };
    }
    if (
      existing?.state === "sending" ||
      existing?.state === "media_sent" ||
      existing?.state === "ambiguous_partial_commit"
    ) {
      this.recordOutboundDelivery(state, {
        status: "failed",
        kind: "assistant_image",
        sentCount: 0,
        message,
        error: "ambiguous_partial_commit",
      });
      return { sent: 0, ambiguous: true };
    }
    const maxBytes = Number(this.getMediaMaxBytes());
    const transaction = {
      schema: "oysterun.telegram_media_outbound_transaction.v1",
      state: "resolving",
      session_id: state.sessionId,
      matrix_event_id_hash: stableHash(matrixMessageEventId(message)).slice(0, 16),
      chat_id_hash: stableHash(turn.originRoute.chatId).slice(0, 16),
      attachment_count: media.length,
      caption_present: Boolean(text),
      caption_hash: text ? telegramMediaSha256(text) : null,
      token_redacted: true,
      allowed_users_redacted: true,
      filesystem_paths_exposed: false,
      started_at: new Date().toISOString(),
    };
    this.transactionStore.putOutbound(identity, transaction);
    let stage = "matrix_media_resolve";
    try {
      const resolved = [];
      for (const [index, attachment] of media.entries()) {
        const contentUri = normalizeString(
          attachment.content_uri || attachment.url
        );
        if (!contentUri?.startsWith("mxc://")) {
          throw new TelegramMediaContractError(
            "metadata_invalid",
            "Telegram outbound image requires Host-owned mxc content_uri"
          );
        }
        const item = await this.resolveMatrixMedia({
          session: state.session,
          binding: state.binding,
          contentUri,
          attachment,
        });
        stage = "image_validation";
        const image = validateTelegramImageBytes(item?.buffer, { maxBytes });
        stage = "matrix_media_resolve";
        resolved.push({
          buffer: item.buffer,
          filename: sanitizeTelegramMediaFilename(
            item.filename || attachment.filename,
            `assistant-image-${index + 1}${image.extension}`
          ),
          contentType: image.mimetype,
        });
      }
      const oversizedCaption = text.length > MAX_TELEGRAM_IMAGE_CAPTION_LENGTH;
      const mediaCaption = text && !oversizedCaption ? text : null;
      let telegramMessages;
      stage = "telegram_send";
      this.transactionStore.putOutbound(identity, {
        ...transaction,
        state: "sending",
        send_started_at: new Date().toISOString(),
      });
      if (resolved.length === 1) {
        const sent = await state.adapter.sendPhoto({
          botToken: state.botToken,
          chatId: turn.originRoute.chatId,
          ...resolved[0],
          caption: mediaCaption,
          kind: "assistant_image",
        });
        if (sent?.message_id === undefined || sent?.message_id === null) {
          throw new TelegramMediaContractError(
            "ambiguous_partial_commit",
            "Telegram sendPhoto returned no message identity",
            { ambiguous: true }
          );
        }
        telegramMessages = [sent];
      } else {
        telegramMessages = await state.adapter.sendMediaGroup({
          botToken: state.botToken,
          chatId: turn.originRoute.chatId,
          media: resolved,
          caption: mediaCaption,
          kind: "assistant_album",
        });
        if (
          !Array.isArray(telegramMessages) ||
          telegramMessages.length !== resolved.length ||
          telegramMessages.some(
            (entry) => entry?.message_id === undefined || entry?.message_id === null
          )
        ) {
          throw new TelegramMediaContractError(
            "ambiguous_partial_commit",
            "Telegram sendMediaGroup returned incomplete message identities",
            { ambiguous: true }
          );
        }
      }
      this.transactionStore.putOutbound(identity, {
        ...transaction,
        state: "media_sent",
        telegram_message_id_hashes: telegramMessages.map((entry) =>
          stableHash(entry?.message_id).slice(0, 16)
        ),
        media_sent_at: new Date().toISOString(),
      });
      let textSentCount = 0;
      if (oversizedCaption) {
        const sentText = await this.sendTelegramText(state, {
          originRoute: turn.originRoute,
          text,
          final: false,
          kind: "assistant_message_after_image",
        });
        textSentCount = sentText.length;
      }
      const sentCount = telegramMessages.length + textSentCount;
      this.transactionStore.putOutbound(identity, {
        ...transaction,
        state: "sent",
        telegram_message_id_hashes: telegramMessages.map((entry) =>
          stableHash(entry?.message_id).slice(0, 16)
        ),
        text_delivery_count: textSentCount,
        completed_at: new Date().toISOString(),
      });
      turn.deliveredAssistantMessageKeys.add(deliveryKey);
      turn.deliveredAssistantMessageCount += 1;
      this.persistSessionState(state);
      this.recordOutboundDelivery(state, {
        status: "sent",
        kind: resolved.length === 1 ? "assistant_image" : "assistant_album",
        sentCount,
        message,
      });
      return { sent: sentCount };
    } catch (error) {
      const outcome =
        stage === "matrix_media_resolve"
          ? "matrix_media_persist_failed"
          : mediaFailureCode(error, stage);
      const ambiguous = stage === "telegram_send";
      this.transactionStore.putOutbound(identity, {
        ...transaction,
        state: ambiguous ? "ambiguous_partial_commit" : "terminal_failed",
        outcome,
        failed_at: new Date().toISOString(),
      });
      this.recordOutboundDelivery(state, {
        status: "failed",
        kind: media.length === 1 ? "assistant_image" : "assistant_album",
        sentCount: 0,
        message,
        error: outcome,
      });
      throw error;
    }
  }

  async startTypingIndicator(state, turn) {
    if (
      !state ||
      state.stopped ||
      !turn ||
      !state.outboundTurns.has(turn.sourceUserEventId) ||
      typeof state.adapter?.sendChatAction !== "function"
    ) {
      return { status: "telegram_typing_indicator_not_started" };
    }
    if (turn.typingIndicator?.active === true) {
      return { status: "telegram_typing_indicator_already_active" };
    }
    turn.typingIndicator = {
      active: true,
      timer: null,
      fatalError: null,
    };
    this.syncOutboundCompatibilityState(state);
    await this.sendTypingAction(state, turn);
    this.scheduleTypingIndicator(state, turn);
    return { status: "telegram_typing_indicator_started" };
  }

  scheduleTypingIndicator(state, turn) {
    if (!turn?.typingIndicator?.active || turn.typingIndicator.timer) return;
    if (state.stopped || !state.outboundTurns.has(turn.sourceUserEventId)) {
      this.stopTypingIndicator(state, turn, "telegram_outbound_inactive");
      return;
    }
    turn.typingIndicator.timer = this.setTimeoutFn(() => {
      turn.typingIndicator.timer = null;
      void this.tickTypingIndicator(state, turn).catch((err) => {
        this.logWarn("Telegram typing indicator tick failed", err);
        if (
          !state.stopped &&
          state.outboundTurns.has(turn.sourceUserEventId) &&
          turn.typingIndicator?.active
        ) {
          this.scheduleTypingIndicator(state, turn);
        }
      });
    }, DEFAULT_TYPING_INTERVAL_MS);
    if (typeof turn.typingIndicator.timer?.unref === "function") {
      turn.typingIndicator.timer.unref();
    }
  }

  async tickTypingIndicator(state, turn) {
    if (state.stopped || !state.outboundTurns.has(turn.sourceUserEventId)) {
      this.stopTypingIndicator(state, turn, "telegram_outbound_inactive");
      return;
    }
    if (this.outboundTurnTimedOut(turn)) {
      this.expireOutboundTurn(state, turn);
      return;
    }
    await this.flushOutboundTranscript(state.sessionId);
    if (state.stopped || !state.outboundTurns.has(turn.sourceUserEventId)) {
      this.stopTypingIndicator(state, turn, "telegram_outbound_inactive");
      return;
    }
    await this.sendTypingAction(state, turn);
    this.scheduleTypingIndicator(state, turn);
  }

  async sendTypingAction(state, turn) {
    try {
      await state.adapter.sendChatAction({
        botToken: state.botToken,
        chatId: turn.originRoute.chatId,
        action: "typing",
        kind: "assistant_typing",
      });
      return { status: "telegram_typing_indicator_sent" };
    } catch (err) {
      if (isFatalTelegramChatError(err)) {
        if (turn.typingIndicator) {
          turn.typingIndicator.fatalError = err?.message || String(err);
        }
        this.stopTypingIndicator(
          state,
          turn,
          "telegram_typing_fatal_chat_error"
        );
        return { status: "telegram_typing_indicator_stopped_fatal" };
      }
      this.logWarn("Telegram typing indicator failed", err);
      return { status: "telegram_typing_indicator_failed_nonfatal" };
    }
  }

  stopTypingIndicator(
    state,
    turn,
    reason = "telegram_typing_indicator_stop"
  ) {
    if (!turn?.typingIndicator) return;
    if (turn.typingIndicator.timer) {
      this.clearTimeoutFn(turn.typingIndicator.timer);
      turn.typingIndicator.timer = null;
    }
    turn.typingIndicator.active = false;
    turn.typingIndicator.stopReason = reason;
    this.syncOutboundCompatibilityState(state);
  }

  renderToolOverview(turn) {
    const entries = Array.from(turn.toolOverview.entries.values());
    if (!entries.length) return "";
    const done = entries.filter((entry) => entry.completed).length;
    const lines = ["⚙️ <b>Tools</b>"];
    for (const entry of entries) {
      const escapedName = escapeTelegramHtml(entry.toolName);
      lines.push(
        entry.completed
          ? `✓ ${escapedName}`
          : `${entry.emoji} ${escapedName}...`
      );
    }
    lines.push(`${done}/${entries.length} complete`);
    return lines.join("\n");
  }

  async updateToolOverview(state, turn, message) {
    const status = buildToolStatus(message);
    const existing = turn.toolOverview.entries.get(status.key);
    turn.toolOverview.entries.set(status.key, {
      ...(existing || {}),
      ...status,
      completed: status.completed || existing?.completed === true,
    });
    const text = this.renderToolOverview(turn);
    if (!text) return null;
    if (turn.toolOverview.messageId) {
      return this.editTelegramText(state, {
        originRoute: turn.originRoute,
        messageId: turn.toolOverview.messageId,
        text,
        kind: "tool_overview",
        alreadyHtml: true,
      });
    }
    const sent = await this.sendTelegramText(state, {
      originRoute: turn.originRoute,
      text,
      kind: "tool_overview",
      alreadyHtml: true,
    });
    turn.toolOverview.messageId = sent[0]?.message_id || null;
    return sent;
  }

  async sendTelegramText(
    state,
    {
      originRoute,
      text,
      final = false,
      kind = "message",
      replyMarkup = null,
      messageEffectId = null,
      alreadyHtml = false,
    } = {}
  ) {
    if (!originRoute || originRoute.sessionId !== state.sessionId) {
      throw new Error("Telegram text delivery requires an exact origin route");
    }
    const chunks = splitTelegramText(text);
    const sent = [];
    for (const chunk of chunks) {
      const htmlText = alreadyHtml ? chunk : convertMarkdownToTelegramHtml(chunk);
      try {
        sent.push(
          await state.adapter.sendMessage({
            botToken: state.botToken,
            chatId: originRoute.chatId,
            text: htmlText,
            final,
            parseMode: "HTML",
            replyMarkup,
            messageEffectId,
            kind,
          })
        );
      } catch (err) {
        sent.push(
          await state.adapter.sendMessage({
            botToken: state.botToken,
            chatId: originRoute.chatId,
            text: chunk,
            final,
            replyMarkup,
            messageEffectId,
            kind,
          })
        );
      }
    }
    return sent;
  }

  async editTelegramText(
    state,
    {
      originRoute,
      messageId,
      text,
      kind = "message",
      replyMarkup = null,
      alreadyHtml = false,
    } = {}
  ) {
    const normalizedMessageId = Number(messageId);
    if (!Number.isSafeInteger(normalizedMessageId)) {
      return this.sendTelegramText(state, {
        originRoute,
        text,
        kind,
        replyMarkup,
        alreadyHtml,
      });
    }
    const chunk = splitTelegramText(text)[0] || "";
    const htmlText = alreadyHtml ? chunk : convertMarkdownToTelegramHtml(chunk);
    if (typeof state.adapter.editMessageText !== "function") {
      return this.sendTelegramText(state, {
        originRoute,
        text: chunk,
        kind,
        replyMarkup,
        alreadyHtml,
      });
    }
    try {
      return await state.adapter.editMessageText({
        botToken: state.botToken,
        chatId: originRoute.chatId,
        messageId: normalizedMessageId,
        text: htmlText,
        parseMode: "HTML",
        replyMarkup,
        kind,
      });
    } catch (err) {
      return state.adapter.editMessageText({
        botToken: state.botToken,
        chatId: originRoute.chatId,
        messageId: normalizedMessageId,
        text: chunk,
        replyMarkup,
        kind,
      });
    }
  }

  async deleteTelegramMessage(
    state,
    { originRoute, messageId, kind = "message" } = {}
  ) {
    const normalizedMessageId = Number(messageId);
    if (
      !Number.isSafeInteger(normalizedMessageId) ||
      typeof state.adapter.deleteMessage !== "function"
    ) {
      return false;
    }
    return state.adapter.deleteMessage({
      botToken: state.botToken,
      chatId: originRoute.chatId,
      messageId: normalizedMessageId,
      kind,
    });
  }

  logWarn(message, err) {
    if (typeof this.logger?.warn === "function") {
      this.logger.warn(
        `[telegram-bridge] ${redactedTelegramDiagnostic(
          message,
          240
        )}: ${redactedTelegramDiagnostic(err?.message || err, 500)}`
      );
    }
  }

  logInfo(message) {
    if (typeof this.logger?.info === "function") {
      this.logger.info(`[telegram-bridge] ${message}`);
    }
  }
}

export function createTelegramBridgeManager(options = {}) {
  return new TelegramBridgeManager(options);
}

export const telegramBridgeTestHooks = Object.freeze({
  normalizeTelegramMessage,
  normalizeTelegramCallback,
  stripTelegramBotAddressing,
  passesGroupGate,
  passesAllowedUsersGate,
  classifyTelegramInput,
  formatOutboundTranscriptMessage,
  convertMarkdownToTelegramHtml,
  splitTelegramText,
  formatToolEmoji,
  isHiddenInternalTranscriptMessage,
  redactedTelegramDiagnostic,
});
