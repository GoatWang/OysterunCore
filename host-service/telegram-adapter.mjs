import { createHash } from "node:crypto";

const TELEGRAM_API_BASE_URL = "https://api.telegram.org";
const DEFAULT_TELEGRAM_LONG_POLL_TIMEOUT_SECONDS = 25;
const TELEGRAM_MEDIA_GROUP_MAX_ITEMS = 10;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function requireBotToken(botToken) {
  const token = normalizeString(botToken);
  if (!token) {
    throw new Error("Telegram bot token is required");
  }
  return token;
}

function telegramApiUrl(botToken, method) {
  return `${TELEGRAM_API_BASE_URL}/bot${encodeURIComponent(
    requireBotToken(botToken)
  )}/${method}`;
}

function stableHash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function validateTelegramFilePath(filePath) {
  const normalized = normalizeString(filePath);
  if (
    !normalized ||
    normalized.length > 512 ||
    normalized.startsWith("/") ||
    normalized.includes("\\") ||
    normalized.split("/").some((segment) => !segment || segment === "." || segment === "..") ||
    !/^[A-Za-z0-9_./-]+$/.test(normalized)
  ) {
    throw new Error("Telegram file_path is invalid");
  }
  return normalized;
}

function telegramFileDownloadUrl(botToken, filePath) {
  const safePath = validateTelegramFilePath(filePath)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${TELEGRAM_API_BASE_URL}/file/bot${encodeURIComponent(
    requireBotToken(botToken)
  )}/${safePath}`;
}

async function readBoundedResponseBuffer(response, maxBytes) {
  const limit = Number(maxBytes);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("Telegram download requires a positive maxBytes limit");
  }
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    throw new Error("Telegram media_too_large before download");
  }
  if (!response.ok || !response.body) {
    throw new Error(`Telegram media download failed with HTTP ${response.status}`);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) {
      try {
        await response.body.cancel?.();
      } catch {
        // Best-effort stream cancellation; the bounded failure remains authoritative.
      }
      throw new Error("Telegram media_too_large during download");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}

async function readTelegramJsonResponse(response, method) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok || body?.ok !== true) {
    const description =
      normalizeString(body?.description) || `Telegram ${method} failed`;
    const error = new Error(description);
    // The HTTP status and retry_after decide whether a listener start retries.
    error.telegramHttpStatus = Number.isInteger(response.status) ? response.status : null;
    const retryAfter = Number(body?.parameters?.retry_after);
    error.telegramRetryAfterSeconds =
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null;
    throw error;
  }
  return body.result;
}

export class TelegramBotApiAdapter {
  constructor({ fetchImpl = globalThis.fetch } = {}) {
    if (typeof fetchImpl !== "function") {
      throw new Error("TelegramBotApiAdapter requires fetch");
    }
    this.kind = "real";
    this.fetchImpl = fetchImpl;
  }

  async getBotIdentity({ botToken }) {
    const response = await this.fetchImpl(telegramApiUrl(botToken, "getMe"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const result = await readTelegramJsonResponse(response, "getMe");
    return {
      id: result?.id === undefined ? null : String(result.id),
      username: normalizeString(result?.username),
    };
  }

  async getUpdates({
    botToken,
    offset = null,
    timeoutSeconds = DEFAULT_TELEGRAM_LONG_POLL_TIMEOUT_SECONDS,
    limit = 100,
    signal = null,
  }) {
    const body = {
      timeout: Math.max(0, Number(timeoutSeconds) || 0),
      limit: Math.min(Math.max(Number(limit) || 100, 1), 100),
      allowed_updates: ["message", "callback_query"],
    };
    if (Number.isInteger(offset) && offset > 0) {
      body.offset = offset;
    }
    const response = await this.fetchImpl(
      telegramApiUrl(botToken, "getUpdates"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      }
    );
    const result = await readTelegramJsonResponse(response, "getUpdates");
    return Array.isArray(result) ? result : [];
  }

  async answerCallbackQuery({ botToken, callbackQueryId, text = null }) {
    const callbackId = normalizeString(callbackQueryId);
    if (!callbackId) {
      throw new Error("Telegram answerCallbackQuery requires callbackQueryId");
    }
    const body = { callback_query_id: callbackId };
    const answerText = normalizeString(text);
    if (answerText) body.text = answerText;
    const response = await this.fetchImpl(
      telegramApiUrl(botToken, "answerCallbackQuery"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    return readTelegramJsonResponse(response, "answerCallbackQuery");
  }

  async sendMessage({
    botToken,
    chatId,
    text,
    replyToMessageId = null,
    parseMode = null,
    replyMarkup = null,
    messageEffectId = null,
  }) {
    const chat = normalizeString(chatId);
    const bodyText = normalizeString(text);
    if (!chat || !bodyText) {
      throw new Error("Telegram sendMessage requires chatId and text");
    }
    const body = {
      chat_id: chat,
      text: bodyText,
      disable_web_page_preview: true,
    };
    if (replyToMessageId !== null && replyToMessageId !== undefined) {
      body.reply_to_message_id = replyToMessageId;
    }
    const parseModeValue = normalizeString(parseMode);
    if (parseModeValue) body.parse_mode = parseModeValue;
    if (replyMarkup && typeof replyMarkup === "object") {
      body.reply_markup = replyMarkup;
    }
    const effect = normalizeString(messageEffectId);
    if (effect) body.message_effect_id = effect;
    const response = await this.fetchImpl(
      telegramApiUrl(botToken, "sendMessage"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    return readTelegramJsonResponse(response, "sendMessage");
  }

  async getFile({ botToken, fileId }) {
    const id = normalizeString(fileId);
    if (!id) throw new Error("Telegram getFile requires fileId");
    const response = await this.fetchImpl(telegramApiUrl(botToken, "getFile"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_id: id }),
    });
    const result = await readTelegramJsonResponse(response, "getFile");
    return {
      file_id: normalizeString(result?.file_id) || id,
      file_unique_id: normalizeString(result?.file_unique_id),
      file_size: Number.isSafeInteger(Number(result?.file_size))
        ? Number(result.file_size)
        : null,
      file_path: validateTelegramFilePath(result?.file_path),
    };
  }

  async downloadFile({ botToken, filePath, maxBytes, signal = null }) {
    let response;
    try {
      response = await this.fetchImpl(telegramFileDownloadUrl(botToken, filePath), {
        method: "GET",
        signal,
      });
      const buffer = await readBoundedResponseBuffer(response, maxBytes);
      return {
        buffer,
        content_type: normalizeString(response.headers?.get?.("content-type")),
        byte_size: buffer.length,
        file_path_hash: stableHash(validateTelegramFilePath(filePath)).slice(0, 16),
      };
    } catch (error) {
      const message = String(error?.message || error)
        .replace(/https:\/\/api\.telegram\.org\/file\/bot[^/\s]+\//gi, "[redacted-telegram-file-url]/")
        .replace(/\b\d{8,12}:[A-Za-z0-9_-]{20,}\b/g, "[redacted-telegram-token]");
      throw new Error(message);
    }
  }

  async sendPhoto({
    botToken,
    chatId,
    buffer,
    filename,
    contentType,
    caption = null,
    replyToMessageId = null,
  }) {
    const chat = normalizeString(chatId);
    if (!chat || !Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error("Telegram sendPhoto requires chatId and image bytes");
    }
    const form = new FormData();
    form.set("chat_id", chat);
    form.set(
      "photo",
      new Blob([buffer], { type: normalizeString(contentType) || "application/octet-stream" }),
      normalizeString(filename) || "image"
    );
    const captionText = normalizeString(caption);
    if (captionText) form.set("caption", captionText);
    if (replyToMessageId !== null && replyToMessageId !== undefined) {
      form.set("reply_to_message_id", String(replyToMessageId));
    }
    const response = await this.fetchImpl(telegramApiUrl(botToken, "sendPhoto"), {
      method: "POST",
      body: form,
    });
    return readTelegramJsonResponse(response, "sendPhoto");
  }

  async sendMediaGroup({ botToken, chatId, media, caption = null }) {
    const chat = normalizeString(chatId);
    if (!chat || !Array.isArray(media) || media.length < 2 || media.length > TELEGRAM_MEDIA_GROUP_MAX_ITEMS) {
      throw new Error("Telegram sendMediaGroup requires chatId and 2-10 images");
    }
    const form = new FormData();
    form.set("chat_id", chat);
    const telegramMedia = media.map((entry, index) => {
      if (!Buffer.isBuffer(entry?.buffer) || entry.buffer.length === 0) {
        throw new Error("Telegram sendMediaGroup requires image bytes");
      }
      const field = `media_${index}`;
      form.set(
        field,
        new Blob([entry.buffer], {
          type: normalizeString(entry.contentType) || "application/octet-stream",
        }),
        normalizeString(entry.filename) || `image-${index + 1}`
      );
      return {
        type: "photo",
        media: `attach://${field}`,
        ...(index === 0 && normalizeString(caption)
          ? { caption: normalizeString(caption) }
          : {}),
      };
    });
    form.set("media", JSON.stringify(telegramMedia));
    const response = await this.fetchImpl(
      telegramApiUrl(botToken, "sendMediaGroup"),
      { method: "POST", body: form }
    );
    const result = await readTelegramJsonResponse(response, "sendMediaGroup");
    return Array.isArray(result) ? result : [];
  }

  async editMessageText({
    botToken,
    chatId,
    messageId,
    text,
    parseMode = null,
    replyMarkup = null,
  }) {
    const chat = normalizeString(chatId);
    const resolvedMessageId = Number(messageId);
    const bodyText = normalizeString(text);
    if (!chat || !Number.isSafeInteger(resolvedMessageId) || !bodyText) {
      throw new Error("Telegram editMessageText requires chatId, messageId, and text");
    }
    const body = {
      chat_id: chat,
      message_id: resolvedMessageId,
      text: bodyText,
      disable_web_page_preview: true,
    };
    const parseModeValue = normalizeString(parseMode);
    if (parseModeValue) body.parse_mode = parseModeValue;
    if (replyMarkup && typeof replyMarkup === "object") {
      body.reply_markup = replyMarkup;
    }
    const response = await this.fetchImpl(
      telegramApiUrl(botToken, "editMessageText"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    return readTelegramJsonResponse(response, "editMessageText");
  }

  async deleteMessage({ botToken, chatId, messageId }) {
    const chat = normalizeString(chatId);
    const resolvedMessageId = Number(messageId);
    if (!chat || !Number.isSafeInteger(resolvedMessageId)) {
      throw new Error("Telegram deleteMessage requires chatId and messageId");
    }
    const response = await this.fetchImpl(
      telegramApiUrl(botToken, "deleteMessage"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chat,
          message_id: resolvedMessageId,
        }),
      }
    );
    return readTelegramJsonResponse(response, "deleteMessage");
  }

  async sendChatAction({ botToken, chatId, action }) {
    const chat = normalizeString(chatId);
    const actionName = normalizeString(action);
    if (!chat || !actionName) {
      throw new Error("Telegram sendChatAction requires chatId and action");
    }
    const response = await this.fetchImpl(
      telegramApiUrl(botToken, "sendChatAction"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chat,
          action: actionName,
        }),
      }
    );
    return readTelegramJsonResponse(response, "sendChatAction");
  }
}

export class TelegramMockAdapter {
  constructor({
    botIdentity = { id: "9001", username: "oysterun_test_bot" },
  } = {}) {
    this.kind = "mock";
    this.botIdentity = {
      id: botIdentity?.id === undefined ? "9001" : String(botIdentity.id),
      username: normalizeString(botIdentity?.username) || "oysterun_test_bot",
    };
    this.updates = [];
    this.operations = [];
    this.nextMessageId = 1;
    this.filesById = new Map();
    this.filesByPath = new Map();
  }

  registerFile({ fileId, filePath, buffer, fileUniqueId = null, contentType = null }) {
    const id = normalizeString(fileId);
    const path = validateTelegramFilePath(filePath);
    if (!id || !Buffer.isBuffer(buffer)) {
      throw new Error("Mock Telegram file requires fileId and Buffer bytes");
    }
    const record = {
      file_id: id,
      file_unique_id: normalizeString(fileUniqueId),
      file_path: path,
      file_size: buffer.length,
      content_type: normalizeString(contentType),
      buffer: Buffer.from(buffer),
    };
    this.filesById.set(id, record);
    this.filesByPath.set(path, record);
  }

  queueUpdate(update) {
    if (!update || typeof update !== "object") {
      throw new Error("Mock Telegram update must be an object");
    }
    this.updates.push(JSON.parse(JSON.stringify(update)));
  }

  queueMessage({
    updateId,
    chatId,
    chatType = "private",
    text,
    fromId = "12345",
    username = "owner",
    messageId = null,
    replyToBot = false,
    memberCount = null,
  }) {
    const resolvedMessageId =
      messageId === null || messageId === undefined
        ? Number(updateId) || this.updates.length + 1
        : messageId;
    const message = {
      message_id: resolvedMessageId,
      chat: {
        id: chatId,
        type: chatType,
      },
      from: {
        id: fromId,
        username,
        is_bot: false,
      },
      text,
    };
    if (Number.isInteger(memberCount)) {
      message.chat.member_count = memberCount;
    }
    if (replyToBot) {
      message.reply_to_message = {
        message_id: resolvedMessageId - 1,
        from: {
          id: this.botIdentity.id,
          username: this.botIdentity.username,
          is_bot: true,
        },
      };
    }
    this.queueUpdate({
      update_id: updateId,
      message,
    });
  }

  queueCallback({
    updateId,
    callbackId = null,
    chatId,
    data,
    fromId = "12345",
    username = "owner",
    messageId = null,
  }) {
    const resolvedMessageId =
      messageId === null || messageId === undefined
        ? Number(updateId) || this.updates.length + 1
        : messageId;
    this.queueUpdate({
      update_id: updateId,
      callback_query: {
        id:
          callbackId === null || callbackId === undefined
            ? `callback-${updateId}`
            : String(callbackId),
        from: {
          id: fromId,
          username,
          is_bot: false,
        },
        message: {
          message_id: resolvedMessageId,
          chat: {
            id: chatId,
            type: "private",
          },
        },
        data,
      },
    });
  }

  async getBotIdentity() {
    return { ...this.botIdentity };
  }

  async getUpdates({ offset = null, limit = 100 } = {}) {
    const minOffset = Number.isInteger(offset) && offset > 0 ? offset : 0;
    return this.updates
      .filter((update) => Number(update.update_id) >= minOffset)
      .slice(0, Math.min(Math.max(Number(limit) || 100, 1), 100))
      .map((update) => JSON.parse(JSON.stringify(update)));
  }

  async answerCallbackQuery({ callbackQueryId, text = null }) {
    const callbackId = normalizeString(callbackQueryId);
    if (!callbackId) {
      throw new Error("Mock Telegram answerCallbackQuery requires callbackQueryId");
    }
    this.operations.push({
      operation: "answerCallbackQuery",
      callback_query_id: callbackId,
      text: normalizeString(text),
      kind: "callback_answer",
    });
    return true;
  }

  async sendMessage({
    chatId,
    text,
    replyToMessageId = null,
    final = false,
    parseMode = null,
    replyMarkup = null,
    messageEffectId = null,
    kind = "message",
  }) {
    const record = {
      operation: "sendMessage",
      message_id: this.nextMessageId++,
      chat_id: chatId === undefined || chatId === null ? null : String(chatId),
      text: normalizeString(text) || "",
      reply_to_message_id: replyToMessageId,
      final: final === true,
      parse_mode: normalizeString(parseMode),
      reply_markup: replyMarkup ? JSON.parse(JSON.stringify(replyMarkup)) : null,
      message_effect_id: normalizeString(messageEffectId),
      kind: normalizeString(kind) || "message",
    };
    this.operations.push(record);
    return {
      message_id: record.message_id,
      chat: { id: record.chat_id },
      text: record.text,
    };
  }

  async getFile({ fileId }) {
    const id = normalizeString(fileId);
    const record = this.filesById.get(id);
    this.operations.push({ operation: "getFile", file_id: id });
    if (!record) throw new Error("Telegram getFile mock missing file");
    return {
      file_id: record.file_id,
      file_unique_id: record.file_unique_id,
      file_path: record.file_path,
      file_size: record.file_size,
    };
  }

  async downloadFile({ filePath, maxBytes }) {
    const path = validateTelegramFilePath(filePath);
    const record = this.filesByPath.get(path);
    if (!record) throw new Error("Telegram download mock missing file");
    if (record.buffer.length > Number(maxBytes)) {
      throw new Error("Telegram media_too_large during download");
    }
    this.operations.push({
      operation: "downloadFile",
      file_path_hash: stableHash(path).slice(0, 16),
      byte_size: record.buffer.length,
    });
    return {
      buffer: Buffer.from(record.buffer),
      content_type: record.content_type,
      byte_size: record.buffer.length,
      file_path_hash: stableHash(path).slice(0, 16),
    };
  }

  async sendPhoto({ chatId, buffer, filename, contentType, caption = null, kind = "assistant_image" }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error("Mock Telegram sendPhoto requires image bytes");
    }
    const record = {
      operation: "sendPhoto",
      message_id: this.nextMessageId++,
      chat_id: String(chatId),
      filename: normalizeString(filename) || "image",
      content_type: normalizeString(contentType),
      byte_size: buffer.length,
      sha256: stableHash(buffer),
      caption: normalizeString(caption),
      kind,
    };
    this.operations.push(record);
    return { message_id: record.message_id, chat: { id: record.chat_id } };
  }

  async sendMediaGroup({ chatId, media, caption = null, kind = "assistant_album" }) {
    if (!Array.isArray(media) || media.length < 2 || media.length > TELEGRAM_MEDIA_GROUP_MAX_ITEMS) {
      throw new Error("Mock Telegram sendMediaGroup requires 2-10 images");
    }
    const messageIds = media.map(() => this.nextMessageId++);
    const record = {
      operation: "sendMediaGroup",
      message_ids: messageIds,
      chat_id: String(chatId),
      media: media.map((entry) => ({
        filename: normalizeString(entry.filename) || "image",
        content_type: normalizeString(entry.contentType),
        byte_size: entry.buffer.length,
        sha256: stableHash(entry.buffer),
      })),
      caption: normalizeString(caption),
      kind,
    };
    this.operations.push(record);
    return messageIds.map((messageId) => ({ message_id: messageId, chat: { id: record.chat_id } }));
  }

  async editMessageText({
    chatId,
    messageId,
    text,
    parseMode = null,
    replyMarkup = null,
    kind = "message",
  }) {
    const record = {
      operation: "editMessageText",
      message_id: Number(messageId),
      chat_id: chatId === undefined || chatId === null ? null : String(chatId),
      text: normalizeString(text) || "",
      parse_mode: normalizeString(parseMode),
      reply_markup: replyMarkup ? JSON.parse(JSON.stringify(replyMarkup)) : null,
      kind: normalizeString(kind) || "message",
    };
    this.operations.push(record);
    return {
      message_id: record.message_id,
      chat: { id: record.chat_id },
      text: record.text,
    };
  }

  async deleteMessage({ chatId, messageId, kind = "message" }) {
    const record = {
      operation: "deleteMessage",
      message_id: Number(messageId),
      chat_id: chatId === undefined || chatId === null ? null : String(chatId),
      kind: normalizeString(kind) || "message",
    };
    this.operations.push(record);
    return true;
  }

  async sendChatAction({ chatId, action, kind = "assistant_typing" }) {
    const record = {
      operation: "sendChatAction",
      chat_id: chatId === undefined || chatId === null ? null : String(chatId),
      action: normalizeString(action) || "",
      kind: normalizeString(kind) || "assistant_typing",
    };
    this.operations.push(record);
    return true;
  }

  getSentMessages() {
    return this.operations.map((entry) => ({ ...entry }));
  }

  clear() {
    this.updates = [];
    this.operations = [];
    this.nextMessageId = 1;
    this.filesById.clear();
    this.filesByPath.clear();
  }
}

export function createTelegramBotApiAdapter(options = {}) {
  return new TelegramBotApiAdapter(options);
}

export function createTelegramMockAdapter(options = {}) {
  return new TelegramMockAdapter(options);
}
