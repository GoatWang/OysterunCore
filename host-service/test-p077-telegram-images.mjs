// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  TelegramBotApiAdapter,
  TelegramMockAdapter,
} from "./telegram-adapter.mjs";
import {
  createTelegramBridgeManager,
  telegramBridgeTestHooks,
} from "./telegram-bridge.mjs";
import {
  TelegramMediaTransactionStore,
  validateTelegramImageBytes,
} from "./telegram-media.mjs";
import {
  createRouteCMatrixMediaUpload,
  readRouteCMatrixMediaContentUri,
} from "./routec-matrix-media-store.mjs";
import { createRouteCMatrixFacade } from "./matrix-facade.mjs";
import { createRouteCMatrixRoomBinding } from "./matrix-room-binding.mjs";
import {
  ensureRouteCMatrixRoomStorage,
  handleRouteCMatrixStorageRequest,
} from "./routec-matrix-storage-adapter.mjs";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const SPOOFED = Buffer.from("not an image");
const testDir = dirname(fileURLToPath(import.meta.url));

const renderMessageContentSource = readFileSync(
  join(
    testDir,
    "../dev/client/web-chat/src/app/components/RenderMessageContent.tsx"
  ),
  "utf8"
);
assert.match(
  renderMessageContentSource,
  /const isOysterunRenderableMediaSemanticMessage\s*=\s*msgType === MsgType\.Image \|\| msgType === OYSTERUN_MULTI_MEDIA_MSGTYPE;/,
  "P077 semantic image and album events must remain eligible for the native media renderer"
);
assert.match(
  renderMessageContentSource,
  /if \(semanticPayload && !isOysterunRenderableMediaSemanticMessage\)/,
  "P077 semantic text rendering must not short-circuit image and album rendering"
);
assert(
  renderMessageContentSource.indexOf("if (msgType === MsgType.Image)") >
    renderMessageContentSource.indexOf(
      "if (semanticPayload && !isOysterunRenderableMediaSemanticMessage)"
    ) &&
    renderMessageContentSource.indexOf(
      "if (msgType === OYSTERUN_MULTI_MEDIA_MSGTYPE)"
    ) >
      renderMessageContentSource.indexOf(
        "if (semanticPayload && !isOysterunRenderableMediaSemanticMessage)"
      ),
  "P077 native image and album renderer branches must remain reachable after the semantic guard"
);

const pngProof = validateTelegramImageBytes(PNG);
assert.equal(pngProof.mimetype, "image/png");
assert.equal(pngProof.width, 1);
assert.equal(pngProof.height, 1);
assert.throws(
  () => validateTelegramImageBytes(SPOOFED),
  (error) => error?.code === "image_validation_failed"
);

function photoUpdate({
  updateId,
  messageId = updateId,
  caption,
  fileId = `photo-${updateId}`,
  uniqueId = `unique-${updateId}`,
  mediaGroupId = null,
  fromId = "owner",
} = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      chat: { id: "p077-chat", type: "private" },
      from: { id: fromId, username: fromId, is_bot: false },
      ...(caption === undefined ? {} : { caption }),
      ...(mediaGroupId ? { media_group_id: mediaGroupId } : {}),
      photo: [
        {
          file_id: `${fileId}-small`,
          file_unique_id: `${uniqueId}-small`,
          file_size: Math.max(1, PNG.length - 1),
          width: 1,
          height: 1,
        },
        {
          file_id: fileId,
          file_unique_id: uniqueId,
          file_size: PNG.length,
          width: 2,
          height: 2,
        },
      ],
    },
  };
}

function documentUpdate({ updateId, buffer = PNG, mimeType = "image/png" } = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: "p077-chat", type: "private" },
      from: { id: "owner", username: "owner", is_bot: false },
      document: {
        file_id: `document-${updateId}`,
        file_unique_id: `document-unique-${updateId}`,
        file_name: `document-${updateId}.png`,
        mime_type: mimeType,
        file_size: buffer.length,
      },
    },
  };
}

function createHarness({ allowedUsers = ["."], maxBytes = 1024 * 1024 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p077-"));
  const transactionPath = join(root, "telegram-media-transactions.json");
  const transactionStore = new TelegramMediaTransactionStore({
    filePath: transactionPath,
  });
  const adapter = new TelegramMockAdapter();
  const binding = {
    host_session_id: "p077-session",
    host_agent_id: "p077-agent",
    matrix_room_id: "!p077:oysterun.local",
    matrix_user_id: "@p077-owner:oysterun.local",
  };
  const session = {
    id: binding.host_session_id,
    agentId: binding.host_agent_id,
    cwd: root,
    provider: "fake",
    alive: true,
    telegramConfig: {
      enabled: true,
      botToken: "p077-test-token",
      allowedUsers,
    },
  };
  const stored = [];
  const committed = [];
  const delivered = [];
  const outboundMedia = new Map();
  let eventSequence = 0;
  let deliverFailure = null;
  const createManager = () => createTelegramBridgeManager({
      adapter,
      autoStartPolling: false,
      getSession: () => session,
      getBinding: () => binding,
      readLatestCommittedSeq: async () => ({ latest_committed_seq: 0 }),
      readTranscriptMessagesAfter: async () => ({ messages: [], sync: {} }),
      commitMatrixUserMessage: async ({ text, clientRequestId }) => ({
        event_id: `$text-${clientRequestId}`,
        txn_id: clientRequestId,
        matrix_user_id: binding.matrix_user_id,
        provider_text: text,
      }),
      commitMatrixMediaMessage: async ({ uploads, caption, clientRequestId }) => {
      const record = {
        uploads: structuredClone(uploads),
        caption,
        clientRequestId,
        event_id: `$media-${++eventSequence}`,
      };
      committed.push(record);
      for (const upload of uploads) outboundMedia.set(upload.content_uri, upload);
      return {
        event_id: record.event_id,
        txn_id: clientRequestId,
        matrix_user_id: binding.matrix_user_id,
        provider_text: `[Attached files]\n${uploads
          .map((upload) => upload.saved_path)
          .join("\n")}\n\nUser message:\n${caption}`,
      };
      },
      storeMatrixMedia: async ({ buffer, filename, mimetype, idempotencyKey }) => {
      const record = {
        content_uri: `mxc://oysterun.local/${idempotencyKey}`,
        saved_path: join(root, filename),
        filename,
        mimetype,
        byte_size: buffer.length,
        buffer: Buffer.from(buffer),
      };
      stored.push(record);
      return record;
      },
      resolveMatrixMedia: async ({ contentUri }) => {
      const upload = outboundMedia.get(contentUri);
      if (!upload) throw new Error("matrix_media_persist_failed");
      return {
        buffer: Buffer.from(upload.buffer),
        filename: upload.filename,
        mimetype: upload.mimetype,
      };
      },
      deliverMatrixUserEvent: async (event) => {
        if (deliverFailure) throw deliverFailure;
        delivered.push(event);
        return { delivered: true, message_id: `provider-${delivered.length}` };
      },
      transactionStore,
      getMediaMaxBytes: () => maxBytes,
      albumAggregationWindowMs: 0,
      logger: { log() {}, info() {}, warn() {} },
    });
  const manager = createManager();
  return {
    root,
    transactionPath,
    transactionStore,
    adapter,
    binding,
    session,
    stored,
    committed,
    delivered,
    outboundMedia,
    manager,
    createManager,
    failProviderDelivery(error = new Error("provider dispatch failed")) {
      deliverFailure = error;
    },
    restoreProviderDelivery() {
      deliverFailure = null;
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function start(harness) {
  await harness.manager.ensureSession(harness.session, "p077-test");
}

function startOutboundForChat(
  manager,
  state,
  { sourceUserEventId, clientRequestId, updateId }
) {
  const originRoute = manager.createOriginRoute(
    state,
    {
      chatId: "p077-chat",
      chatType: "private",
      updateId,
      messageId: String(updateId),
    },
    { sourceUserEventId, clientRequestId }
  );
  return manager.startOutboundTurn(state, {
    sourceUserEventId,
    clientRequestId,
    originRoute,
  });
}

{
  const h = createHarness();
  try {
    h.adapter.registerFile({ fileId: "photo-1", filePath: "photos/one.png", buffer: PNG });
    await start(h);
    const result = await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      photoUpdate({ updateId: 1, caption: "inspect this" })
    );
    assert.equal(result.status, "telegram_matrix_media_event_delivered");
    assert.equal(h.stored.length, 1);
    assert.equal(h.committed.length, 1);
    assert.equal(h.delivered.length, 1);
    assert.equal(h.committed[0].caption, "inspect this");
    assert.equal(
      h.adapter.operations.filter((entry) => entry.operation === "getFile").length,
      1
    );
    assert.equal(h.adapter.operations.find((entry) => entry.operation === "getFile").file_id, "photo-1");
    const replay = await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      photoUpdate({ updateId: 1, caption: "inspect this" })
    );
    assert.equal(replay.status, "duplicate_terminal");
    assert.equal(h.stored.length, 1);
    assert.equal(h.committed.length, 1);
    assert.equal(h.delivered.length, 1);
    assert.doesNotMatch(readFileSync(h.transactionPath, "utf8"), /p077-test-token/);
    assert.equal(statSync(h.transactionPath).mode & 0o777, 0o600);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    h.adapter.registerFile({ fileId: "photo-2", filePath: "photos/two.png", buffer: PNG });
    await start(h);
    await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      photoUpdate({ updateId: 2 })
    );
    assert.equal(h.committed[0].caption, "Please inspect the attached image.");
    assert.match(h.delivered[0].providerText, /Please inspect the attached image\./);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ allowedUsers: ["someone-else"] });
  try {
    await start(h);
    const result = await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      photoUpdate({ updateId: 3 })
    );
    assert.equal(result.reason, "telegram_user_not_allowed");
    assert.equal(h.adapter.operations.some((entry) => entry.operation === "getFile"), false);
    assert.equal(h.stored.length, 0);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    h.adapter.registerFile({ fileId: "document-4", filePath: "documents/four.png", buffer: PNG });
    h.adapter.registerFile({ fileId: "document-5", filePath: "documents/five.png", buffer: SPOOFED });
    await start(h);
    const accepted = await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      documentUpdate({ updateId: 4 })
    );
    assert.equal(accepted.status, "telegram_matrix_media_event_delivered");
    const rejected = await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      documentUpdate({ updateId: 5, buffer: SPOOFED })
    );
    assert.equal(rejected.status, "telegram_media_rejected");
    assert.equal(rejected.reason, "image_validation_failed");
    assert.equal(h.committed.length, 1);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ maxBytes: PNG.length - 2 });
  try {
    await start(h);
    const result = await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      photoUpdate({ updateId: 6 })
    );
    assert.equal(result.reason, "media_too_large");
    assert.equal(h.adapter.operations.some((entry) => entry.operation === "getFile"), false);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness({ maxBytes: PNG.length });
  try {
    h.adapter.registerFile({
      fileId: "photo-61-small",
      filePath: "photos/sixty-one-small.png",
      buffer: PNG,
    });
    const update = photoUpdate({ updateId: 61, fileId: "photo-61" });
    update.message.photo[0].file_size = PNG.length;
    update.message.photo[1].file_size = PNG.length + 100;
    await start(h);
    const result = await h.manager.handleUpdate(
      h.manager.listeners.get(h.session.id),
      update
    );
    assert.equal(result.status, "telegram_matrix_media_event_delivered");
    assert.equal(
      h.adapter.operations.find((entry) => entry.operation === "getFile").file_id,
      "photo-61-small"
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    h.adapter.registerFile({ fileId: "photo-7", filePath: "photos/seven.png", buffer: PNG });
    h.adapter.registerFile({ fileId: "photo-8", filePath: "photos/eight.png", buffer: PNG });
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    await h.manager.handleUpdate(state, photoUpdate({ updateId: 7, messageId: 70, caption: "album", mediaGroupId: "group-a" }));
    await h.manager.handleUpdate(state, photoUpdate({ updateId: 8, messageId: 71, mediaGroupId: "group-a" }));
    await h.manager.flushPendingMediaAlbums(h.session.id, { force: true });
    assert.equal(h.committed.length, 1);
    assert.deepEqual(h.committed[0].uploads.map((entry) => entry.filename), ["seven.png", "eight.png"]);
    assert.equal(h.committed[0].caption, "album");
    assert.equal(h.delivered.length, 1);
    await h.manager.flushPendingMediaAlbums(h.session.id, { force: true });
    assert.equal(h.committed.length, 1);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    startOutboundForChat(h.manager, state, {
      sourceUserEventId: "$user",
      clientRequestId: "request",
      updateId: 20,
    });
    h.outboundMedia.set("mxc://oysterun.local/outbound-one", {
      buffer: PNG,
      filename: "assistant.png",
      mimetype: "image/png",
    });
    const message = {
      seq: 2,
      matrix_event_id: "$assistant-image",
      role: "assistant",
      text: "assistant caption",
      semantic_type: "message.assistant",
      source_user_event_id: "$user",
      media: [{ content_uri: "mxc://oysterun.local/outbound-one", mimetype: "image/png", is_image: true }],
    };
    const first = await h.manager.processAssistantTranscriptMessage(state, message);
    const duplicate = await h.manager.processAssistantTranscriptMessage(state, message);
    assert.equal(first.sent, 1);
    assert.equal(duplicate.sent, 0);
    assert.equal(h.adapter.operations.filter((entry) => entry.operation === "sendPhoto").length, 1);
    assert.equal(h.adapter.operations.filter((entry) => entry.operation === "sendMessage").length, 0);
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    h.adapter.registerFile({ fileId: "photo-9", filePath: "photos/nine.png", buffer: PNG });
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    const first = await h.manager.handleUpdate(
      state,
      photoUpdate({ updateId: 9, caption: "restart-safe" })
    );
    assert.equal(first.status, "telegram_matrix_media_event_delivered");
    const getFileCount = h.adapter.operations.filter(
      (entry) => entry.operation === "getFile"
    ).length;
    h.manager.stopSession(h.session.id, "p077_restart_fixture");
    const restarted = h.createManager();
    await restarted.ensureSession(h.session, "p077_restart_fixture");
    const replay = await restarted.handleUpdate(
      restarted.listeners.get(h.session.id),
      photoUpdate({ updateId: 9, caption: "restart-safe" })
    );
    assert.equal(replay.status, "duplicate_terminal");
    assert.equal(h.committed.length, 1);
    assert.equal(h.delivered.length, 1);
    assert.equal(
      h.adapter.operations.filter((entry) => entry.operation === "getFile").length,
      getFileCount
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    h.adapter.registerFile({ fileId: "photo-10", filePath: "photos/ten.png", buffer: PNG });
    h.adapter.registerFile({ fileId: "photo-11", filePath: "photos/eleven.png", buffer: PNG });
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    await h.manager.handleUpdate(
      state,
      photoUpdate({ updateId: 10, messageId: 100, caption: "durable album", mediaGroupId: "group-restart" })
    );
    await h.manager.handleUpdate(
      state,
      photoUpdate({ updateId: 11, messageId: 101, mediaGroupId: "group-restart" })
    );
    h.manager.stopSession(h.session.id, "p077_album_restart_fixture");
    const restarted = h.createManager();
    await restarted.ensureSession(h.session, "p077_album_restart_fixture");
    const flush = await restarted.flushPendingMediaAlbums(h.session.id, { force: true });
    assert.equal(flush.flushed, 1);
    assert.equal(h.committed.length, 1);
    assert.equal(h.delivered.length, 1);
    assert.deepEqual(
      h.committed[0].uploads.map((entry) => entry.filename),
      ["ten.png", "eleven.png"]
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    h.adapter.registerFile({ fileId: "photo-12", filePath: "photos/twelve.png", buffer: PNG });
    await start(h);
    h.failProviderDelivery();
    const state = h.manager.listeners.get(h.session.id);
    const first = await h.manager.handleUpdate(
      state,
      photoUpdate({ updateId: 12, caption: "ambiguous provider boundary" })
    );
    assert.equal(first.reason, "ambiguous_partial_commit");
    assert.equal(h.committed.length, 1);
    assert.equal(h.delivered.length, 0);
    h.restoreProviderDelivery();
    const replay = await h.manager.handleUpdate(
      state,
      photoUpdate({ updateId: 12, caption: "ambiguous provider boundary" })
    );
    assert.equal(replay.reason, "ambiguous_partial_commit");
    assert.equal(h.committed.length, 1);
    assert.equal(h.delivered.length, 0);
    assert.equal(
      h.adapter.operations.filter((entry) => entry.operation === "getFile").length,
      1
    );
  } finally {
    h.cleanup();
  }
}

{
  const token = "1234567890:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456";
  const redacted = telegramBridgeTestHooks.redactedTelegramDiagnostic(
    `Bearer ${token} https://api.telegram.org/file/bot${token}/photos/private.png`
  );
  assert.doesNotMatch(redacted, new RegExp(token));
  assert.match(redacted, /\[redacted/);
  const malformed = new TelegramBotApiAdapter({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { ok: true, result: { file_path: "../private/token.txt" } };
      },
    }),
  });
  await assert.rejects(
    () => malformed.getFile({ botToken: token, fileId: "bad-path" }),
    /file_path is invalid/
  );

  const streaming = new TelegramBotApiAdapter({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      body: {
        async *[Symbol.asyncIterator]() {
          yield Buffer.alloc(6);
          yield Buffer.alloc(6);
        },
      },
    }),
  });
  await assert.rejects(
    () => streaming.downloadFile({ botToken: token, filePath: "photos/bounded.png", maxBytes: 10 }),
    (error) => {
      assert.match(error.message, /media_too_large during download/);
      assert.doesNotMatch(error.message, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      return true;
    }
  );
}

{
  const root = mkdtempSync(join(tmpdir(), "oysterun-p077-media-store-"));
  const previousRoot = process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT;
  const previousIndex = process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_INDEX_PATH;
  process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT = join(root, "media");
  process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_INDEX_PATH = join(root, "media-index.json");
  const binding = {
    host_session_id: "p077-store-session",
    host_agent_id: "p077-store-agent",
    matrix_room_id: "!p077-store:oysterun.local",
    matrix_user_id: "@p077-store:oysterun.local",
  };
  try {
    const first = createRouteCMatrixMediaUpload({
      bodyBuffer: PNG,
      filename: "canonical.png",
      contentType: "image/png",
      binding,
      idempotencyKey: "telegram-p077-canonical-store",
    });
    const second = createRouteCMatrixMediaUpload({
      bodyBuffer: PNG,
      filename: "canonical.png",
      contentType: "image/png",
      binding,
      idempotencyKey: "telegram-p077-canonical-store",
    });
    assert.equal(first.entry.content_uri, second.entry.content_uri);
    assert.equal(second.response_body.routec_media_idempotent_reuse, true);
    const read = readRouteCMatrixMediaContentUri({
      contentUri: first.entry.content_uri,
      binding,
    });
    assert.deepEqual(read.buffer, PNG);
    assert.equal(read.proof.integrity_hash_verified, true);
    assert.throws(
      () =>
        createRouteCMatrixMediaUpload({
          bodyBuffer: Buffer.from("different"),
          filename: "canonical.png",
          contentType: "image/png",
          binding,
          idempotencyKey: "telegram-p077-canonical-store",
        }),
      (error) => error?.status === 409
    );
  } finally {
    if (previousRoot === undefined) delete process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT;
    else process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT = previousRoot;
    if (previousIndex === undefined) delete process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_INDEX_PATH;
    else process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_INDEX_PATH = previousIndex;
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const root = mkdtempSync(join(tmpdir(), "oysterun-p077-provider-media-"));
  const configDir = join(root, "host");
  const agentRoot = join(root, "agent");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 18779, default_browse_path: agentRoot }), { mode: 0o600 });
  mkdirSync(agentRoot, { recursive: true });
  const imagePath = join(agentRoot, "canonical-assistant.png");
  writeFileSync(imagePath, PNG, { mode: 0o600 });
  const previousEnv = {
    configDir: process.env.OYSTERUN_CONFIG_DIR,
    storagePath: process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH,
    mediaRoot: process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT,
    mediaIndex: process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_INDEX_PATH,
  };
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix", "homeserver.db");
  process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT = join(root, "matrix", "media");
  process.env.OYSTERUN_ROUTEC_MATRIX_MEDIA_INDEX_PATH = join(
    root,
    "matrix",
    "media-index.json"
  );
  try {
    const binding = createRouteCMatrixRoomBinding({
      session: {
        id: "p077-provider-media-session",
        sessionName: "P077 provider media",
        provider: "fake",
      },
      agentId: "p077-provider-media-agent",
    });
    ensureRouteCMatrixRoomStorage({ binding });
    const session = {
      id: binding.host_session_id,
      agentId: binding.host_agent_id,
      provider: "fake",
      cwd: agentRoot,
    };
    const facade = createRouteCMatrixFacade({
      sessionManager: {
        getSession: (sessionId) => (sessionId === session.id ? session : null),
      },
    });
    const readEvent = async (eventId) => {
      const eventPath = `/_matrix/client/v3/rooms/${encodeURIComponent(
        binding.matrix_room_id
      )}/event/${encodeURIComponent(eventId)}`;
      const eventRead = await handleRouteCMatrixStorageRequest({
        req: { method: "GET" },
        path: eventPath,
        url: new URL(`http://routec.test${eventPath}`),
        body: null,
        binding,
      });
      assert.equal(eventRead.status, 200);
      return eventRead.body;
    };
    const inboundUpload = createRouteCMatrixMediaUpload({
      bodyBuffer: PNG,
      filename: "telegram-inbound.png",
      contentType: "image/png",
      binding,
      idempotencyKey: "telegram-p077-inbound-facade",
    }).response_body;
    const inboundResult = await facade.writeHostUserMediaMessageEvent({
      session,
      uploads: [
        {
          index: 0,
          attachment_index: 0,
          content_uri: inboundUpload.content_uri,
          saved_path: inboundUpload.saved_path,
          width: 1,
          height: 1,
        },
      ],
      caption: "telegram inbound caption",
      clientRequestId: "telegram-p077-inbound-facade-request",
      telegram: {
        source: "telegram",
        update_ids: [7001],
        token_redacted: true,
        allowed_users_redacted: true,
      },
    });
    assert.equal(inboundResult.status, "host_user_matrix_media_event_committed");
    assert.match(inboundResult.provider_text, /\[Attached files\]/);
    assert.match(inboundResult.provider_text, /telegram inbound caption/);
    const inboundEvent = await readEvent(inboundResult.event_id);
    assert.equal(inboundEvent.content.msgtype, "m.image");
    assert.equal(inboundEvent.content.url, inboundUpload.content_uri);
    assert.equal(
      inboundEvent.content["org.oysterun.semantic.v1"].telegram_media_transaction
        .authorization_before_download,
      true
    );
    const result = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.assistant",
        provider: "fake",
        text: "canonical assistant image",
        media: [
          {
            resource_ref: imagePath,
            filename: "canonical-assistant.png",
            mime_type: "image/png",
            is_image: true,
          },
        ],
        provider_turn_id: "p077-provider-media-turn",
        routec_matrix_delivery: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          source_user_event_id: "$p077-provider-media-user",
          provider_id: "fake",
          provider_turn_id: "p077-provider-media-turn",
          provider_runtime_event_index: 1,
        },
      },
    });
    assert.equal(result.status, "provider_semantic_matrix_event_committed");
    const event = await readEvent(result.event_id);
    assert.equal(event.content.msgtype, "m.image");
    assert.match(event.content.url, /^mxc:\/\/oysterun\.local\//);
    const attachments =
      event.content["org.oysterun.semantic.v1"].multi_media_attachments;
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].is_image, true);
    assert.equal(attachments[0].telegram_caption_present, true);
    const media = readRouteCMatrixMediaContentUri({
      contentUri: event.content.url,
      binding,
    });
    assert.deepEqual(media.buffer, PNG);
    assert.equal(media.proof.integrity_hash_verified, true);

    const captionlessResult = await facade.writeProviderSemanticEventFromRuntime({
      event: {
        type: "message.assistant",
        provider: "fake",
        media: [
          {
            resource_ref: imagePath,
            filename: "canonical-assistant.png",
            mime_type: "image/png",
            is_image: true,
          },
        ],
        provider_turn_id: "p077-provider-captionless-turn",
        routec_matrix_delivery: {
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
          source_user_event_id: "$p077-provider-captionless-user",
          provider_id: "fake",
          provider_turn_id: "p077-provider-captionless-turn",
          provider_runtime_event_index: 1,
        },
      },
    });
    const captionlessEvent = await readEvent(captionlessResult.event_id);
    assert.equal(
      captionlessEvent.content["org.oysterun.semantic.v1"]
        .telegram_outbound_caption_present,
      false
    );
    assert.equal(
      captionlessEvent.content["org.oysterun.semantic.v1"]
        .multi_media_attachments[0].telegram_caption_present,
      false
    );
  } finally {
    const restore = (key, value) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore("OYSTERUN_CONFIG_DIR", previousEnv.configDir);
    restore("OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH", previousEnv.storagePath);
    restore("OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT", previousEnv.mediaRoot);
    restore("OYSTERUN_ROUTEC_MATRIX_MEDIA_INDEX_PATH", previousEnv.mediaIndex);
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const h = createHarness();
  try {
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    startOutboundForChat(h.manager, state, {
      sourceUserEventId: "$album-user",
      clientRequestId: "album-request",
      updateId: 30,
    });
    h.outboundMedia.set("mxc://oysterun.local/outbound-a", {
      buffer: PNG,
      filename: "assistant-a.png",
      mimetype: "image/png",
    });
    h.outboundMedia.set("mxc://oysterun.local/outbound-b", {
      buffer: PNG,
      filename: "assistant-b.png",
      mimetype: "image/png",
    });
    const message = {
      seq: 31,
      matrix_event_id: "$assistant-album",
      role: "assistant",
      text: "album caption",
      semantic_type: "message.assistant",
      source_user_event_id: "$album-user",
      media: [
        { content_uri: "mxc://oysterun.local/outbound-a", mimetype: "image/png", is_image: true },
        { content_uri: "mxc://oysterun.local/outbound-b", mimetype: "image/png", is_image: true },
      ],
    };
    const first = await h.manager.processAssistantTranscriptMessage(state, message);
    assert.equal(first.sent, 2);
    const operation = h.adapter.operations.find((entry) => entry.operation === "sendMediaGroup");
    assert.equal(operation.media.length, 2);
    assert.equal(operation.caption, "album caption");
    h.manager.stopSession(h.session.id, "p077_outbound_restart_fixture");
    const restarted = h.createManager();
    await restarted.ensureSession(h.session, "p077_outbound_restart_fixture");
    const replay = await restarted.processAssistantTranscriptMessage(
      restarted.listeners.get(h.session.id),
      message
    );
    assert.equal(replay.sent, 0);
    assert.equal(
      h.adapter.operations.filter((entry) => entry.operation === "sendMediaGroup").length,
      1
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    startOutboundForChat(h.manager, state, {
      sourceUserEventId: "$long-user",
      clientRequestId: "long-request",
      updateId: 40,
    });
    h.outboundMedia.set("mxc://oysterun.local/outbound-long", {
      buffer: PNG,
      filename: "assistant-long.png",
      mimetype: "image/png",
    });
    const message = {
      seq: 41,
      matrix_event_id: "$assistant-long-caption",
      role: "assistant",
      text: "x".repeat(1025),
      semantic_type: "message.assistant",
      source_user_event_id: "$long-user",
      media: [{ content_uri: "mxc://oysterun.local/outbound-long", mimetype: "image/png", is_image: true }],
    };
    const result = await h.manager.processAssistantTranscriptMessage(state, message);
    assert.equal(result.sent, 2);
    const photo = h.adapter.operations.find((entry) => entry.operation === "sendPhoto");
    const text = h.adapter.operations.find((entry) => entry.operation === "sendMessage");
    assert.equal(photo.caption, null);
    assert.equal(text.text, message.text);
    assert.doesNotMatch(
      readFileSync(h.transactionPath, "utf8"),
      new RegExp(`x{${message.text.length}}`)
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    startOutboundForChat(h.manager, state, {
      sourceUserEventId: "$partial-user",
      clientRequestId: "partial-request",
      updateId: 50,
    });
    h.outboundMedia.set("mxc://oysterun.local/outbound-partial", {
      buffer: PNG,
      filename: "assistant-partial.png",
      mimetype: "image/png",
    });
    const message = {
      seq: 51,
      matrix_event_id: "$assistant-partial",
      role: "assistant",
      text: "y".repeat(1025),
      semantic_type: "message.assistant",
      source_user_event_id: "$partial-user",
      media: [{ content_uri: "mxc://oysterun.local/outbound-partial", mimetype: "image/png", is_image: true }],
    };
    h.adapter.sendMessage = async () => {
      throw new Error("Telegram send failed after image boundary");
    };
    await assert.rejects(
      () => h.manager.processAssistantTranscriptMessage(state, message),
      /send failed after image boundary/
    );
    const sentPhotos = h.adapter.operations.filter((entry) => entry.operation === "sendPhoto").length;
    h.adapter.sendMessage = TelegramMockAdapter.prototype.sendMessage.bind(h.adapter);
    const replay = await h.manager.processAssistantTranscriptMessage(state, message);
    assert.equal(replay.ambiguous, true);
    assert.equal(
      h.adapter.operations.filter((entry) => entry.operation === "sendPhoto").length,
      sentPhotos
    );
    assert.equal(
      h.adapter.operations.filter((entry) => entry.operation === "sendMessage").length,
      0
    );
  } finally {
    h.cleanup();
  }
}

{
  const h = createHarness();
  try {
    await start(h);
    const state = h.manager.listeners.get(h.session.id);
    startOutboundForChat(h.manager, state, {
      sourceUserEventId: "$captionless-user",
      clientRequestId: "captionless-request",
      updateId: 21,
    });
    h.outboundMedia.set("mxc://oysterun.local/outbound-captionless", {
      buffer: PNG,
      filename: "captionless.png",
      mimetype: "image/png",
    });
    const result = await h.manager.processAssistantTranscriptMessage(state, {
      seq: 22,
      matrix_event_id: "$assistant-captionless-image",
      role: "assistant",
      text: "captionless.png",
      semantic_type: "message.assistant",
      source_user_event_id: "$captionless-user",
      media: [
        {
          content_uri: "mxc://oysterun.local/outbound-captionless",
          mimetype: "image/png",
          is_image: true,
          telegram_caption_present: false,
        },
      ],
    });
    assert.equal(result.sent, 1);
    assert.equal(
      h.adapter.operations.find((entry) => entry.operation === "sendPhoto").caption,
      null
    );
    assert.equal(
      h.adapter.operations.some((entry) => entry.operation === "sendMessage"),
      false
    );
  } finally {
    h.cleanup();
  }
}

console.log("PASS P077 Telegram image ingress and outbound delivery");
