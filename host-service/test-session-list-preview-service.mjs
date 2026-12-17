// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}: ${err.stack || err.message}`);
  }
}

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p032-preview-"));
const tempHome = join(tempRoot, "home");
const tempConfigDir = join(tempRoot, "stack", "host");
const tempMatrixDir = join(tempRoot, "stack", "matrix");
mkdirSync(tempHome, { recursive: true });
mkdirSync(tempConfigDir, { recursive: true });
mkdirSync(tempMatrixDir, { recursive: true });
process.env.HOME = tempHome;
process.env.OYSTERUN_CONFIG_DIR = tempConfigDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  tempMatrixDir,
  "homeserver.json",
);

const { createRouteCMatrixRoomBinding, getRouteCMatrixActorByKey } =
  await import(`./matrix-room-binding.mjs?p032=${Date.now()}`);
const { ensureRouteCMatrixRoomStorage, getRouteCMatrixStoragePath } =
  await import(`./routec-matrix-storage-adapter.mjs?p032=${Date.now()}`);
const {
  openRouteCMatrixSQLiteStore,
  readRouteCMatrixSQLiteLatestPreviewRows,
  readRouteCMatrixSQLiteLatestTimelineSeq,
  runRouteCMatrixSQLiteTransaction,
  writeRouteCMatrixSQLiteEvent,
} = await import(`./routec-matrix-sqlite-store.mjs?p032=${Date.now()}`);
const {
  readMatrixTranscriptLatestPreview,
  readMatrixTranscriptPreviewCheckpoint,
} = await import(`./matrix-transcript-read-adapter.mjs?p032=${Date.now()}`);
const { SessionListPreviewService } = await import(
  `./session-list-preview-service.mjs?p032=${Date.now()}`
);

const semanticNamespace = "org.oysterun.semantic.v1";

function createBinding(label) {
  return createRouteCMatrixRoomBinding({
    session: {
      id: `p032-${label}-session`,
      sessionName: `P032 ${label}`,
      provider: "claude",
    },
    agentId: `p032-${label}-agent`,
  });
}

function writeMessage(
  db,
  binding,
  { seq, actorKey, semanticType, body, toolSummary = null },
) {
  const actor = getRouteCMatrixActorByKey(binding, actorKey);
  assert(actor, `missing actor ${actorKey}`);
  const event = {
    type: "m.room.message",
    room_id: binding.matrix_room_id,
    sender: actor.matrix_user_id,
    content: {
      msgtype: "m.text",
      body,
      [semanticNamespace]: {
        semantic_type: semanticType,
        semantic_category: semanticType,
        body,
        text: body,
        summary: body,
        ...(toolSummary ? { tool_summary: toolSummary } : {}),
      },
    },
    event_id: `$p032-${binding.host_session_id}-${seq}`,
    origin_server_ts: Date.now() + seq,
    unsigned: {
      host_session_id: binding.host_session_id,
      routec_matrix_actor_key: actor.actor_key,
      routec_matrix_actor_kind: actor.actor_kind,
    },
    routec_stream_seq: seq,
  };
  runRouteCMatrixSQLiteTransaction(db, () => {
    writeRouteCMatrixSQLiteEvent(db, {
      event,
      txnKey: `${binding.matrix_room_id}\u001fm.room.message\u001fp032-${seq}`,
      nextStreamSeq: seq + 1,
    });
  });
}

const binding = createBinding("semantic");
ensureRouteCMatrixRoomStorage({ binding });
const db = openRouteCMatrixSQLiteStore({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
writeMessage(db, binding, {
  seq: 1,
  actorKey: "human",
  semanticType: "message.user",
  body: "  user   prompt  ",
});
writeMessage(db, binding, {
  seq: 2,
  actorKey: "assistant:claude",
  semanticType: "message.assistant",
  body: "matrix preview assistant final answer",
});
writeMessage(db, binding, {
  seq: 3,
  actorKey: "host",
  semanticType: "session_lifecycle",
  body: "Claude session resumed.",
});

test("dedicated preview skips lifecycle rows and preserves visible semantics", () => {
  const result = readMatrixTranscriptLatestPreview({ binding });
  assert.equal(
    result.last_message_preview,
    "matrix preview assistant final answer",
  );
  assert.equal(result.latest_committed_seq, 3);
  assert.equal(result.full_transcript_pagination_used, false);
  assert.equal(result.room_aggregate_query_used, false);
  assert.equal(result.global_sequence_query_used, false);
});

test("preview checkpoint reads the latest room sequence", () => {
  const result = readMatrixTranscriptPreviewCheckpoint({ binding });
  assert.equal(result.latest_committed_seq, 3);
  assert.equal(
    readRouteCMatrixSQLiteLatestTimelineSeq(db, {
      roomId: binding.matrix_room_id,
    }),
    3,
  );
});

test("preview row query selects bounded fields in newest-first order", () => {
  const rows = readRouteCMatrixSQLiteLatestPreviewRows(db, {
    roomId: binding.matrix_room_id,
    limit: 2,
  });
  assert.deepEqual(
    rows.map((row) => row.stream_seq),
    [3, 2],
  );
  assert(!Object.hasOwn(rows[0], "content_json"));
  assert(!Object.hasOwn(rows[0], "unsigned_json"));
});

test("preview query plan uses the room/sequence index", () => {
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT event_id, room_id, type, sender, stream_seq, origin_server_ts,
              semantic_type, json_extract(content_json, '$.body') AS body
       FROM matrix_events
       WHERE room_id = ? AND is_state = 0
       ORDER BY stream_seq DESC
       LIMIT ?`,
    )
    .all(binding.matrix_room_id, 20)
    .map((row) => String(row.detail || ""))
    .join("\n");
  assert(
    plan.includes("idx_matrix_events_room_seq"),
    `expected room/sequence index, got ${plan}`,
  );
});

test("empty Matrix room returns an empty preview", () => {
  const emptyBinding = createBinding("empty");
  ensureRouteCMatrixRoomStorage({ binding: emptyBinding });
  const result = readMatrixTranscriptLatestPreview({ binding: emptyBinding });
  assert.equal(result.last_message_preview, null);
  assert.equal(result.latest_committed_seq, 0);
});

test("preview preserves tool fallback and 80-character truncation semantics", () => {
  const toolBinding = createBinding("tool");
  ensureRouteCMatrixRoomStorage({ binding: toolBinding });
  writeMessage(db, toolBinding, {
    seq: 4,
    actorKey: "tool",
    semanticType: "tool.call",
    body: "",
    toolSummary: "Run the focused preview command",
  });
  writeMessage(db, toolBinding, {
    seq: 5,
    actorKey: "host",
    semanticType: "session_lifecycle",
    body: "Session resumed.",
  });
  assert.equal(
    readMatrixTranscriptLatestPreview({ binding: toolBinding })
      .last_message_preview,
    "tool.call",
  );

  const longBinding = createBinding("long");
  ensureRouteCMatrixRoomStorage({ binding: longBinding });
  const longBody = `  ${"a".repeat(40)}   ${"b".repeat(50)}  `;
  writeMessage(db, longBinding, {
    seq: 6,
    actorKey: "assistant:claude",
    semanticType: "message.assistant",
    body: longBody,
  });
  const preview = readMatrixTranscriptLatestPreview({
    binding: longBinding,
  }).last_message_preview;
  assert.equal(preview.length, 81);
  assert.equal(
    preview,
    `${`${"a".repeat(40)} ${"b".repeat(50)}`.slice(0, 80)}…`,
  );
});

test("service reuses unchanged room previews and invalidates one room", () => {
  const checkpoints = new Map([
    ["!room-a", 4],
    ["!room-b", 9],
  ]);
  const reads = new Map();
  const service = new SessionListPreviewService({
    readCheckpoint: ({ binding: item }) => ({
      latest_committed_seq: checkpoints.get(item.matrix_room_id),
    }),
    readPreview: ({ binding: item }) => {
      reads.set(item.matrix_room_id, (reads.get(item.matrix_room_id) || 0) + 1);
      return {
        latest_committed_seq: checkpoints.get(item.matrix_room_id),
        last_message_preview: `preview ${item.matrix_room_id}`,
      };
    },
  });
  const roomA = { matrix_room_id: "!room-a" };
  const roomB = { matrix_room_id: "!room-b" };
  service.readForBindings([roomA, roomA, roomB]);
  service.readForBindings([roomA, roomB]);
  assert.equal(reads.get("!room-a"), 1);
  assert.equal(reads.get("!room-b"), 1);
  checkpoints.set("!room-a", 5);
  service.invalidateRoom("!room-a");
  service.readForBindings([roomA, roomB]);
  assert.equal(reads.get("!room-a"), 2);
  assert.equal(reads.get("!room-b"), 1);
});

test("service batches fresh checkpoints while preserving per-room cache invalidation", () => {
  const checkpoints = new Map([
    ["!batch-a", 11],
    ["!batch-b", 12],
  ]);
  let batchReads = 0;
  const previewReads = new Map();
  const service = new SessionListPreviewService({
    readCheckpoints: ({ bindings: selected }) => {
      batchReads += 1;
      assert.deepEqual(
        selected.map((item) => item.matrix_room_id),
        ["!batch-a", "!batch-b"],
      );
      return new Map(checkpoints);
    },
    readPreview: ({ binding: item }) => {
      const roomId = item.matrix_room_id;
      previewReads.set(roomId, (previewReads.get(roomId) || 0) + 1);
      return {
        latest_committed_seq: checkpoints.get(roomId),
        last_message_preview: `batch ${roomId}`,
      };
    },
  });
  const selected = [
    { matrix_room_id: "!batch-a" },
    { matrix_room_id: "!batch-a" },
    { matrix_room_id: "!batch-b" },
  ];
  service.readForBindings(selected);
  service.readForBindings(selected);
  assert.equal(batchReads, 2);
  assert.equal(previewReads.get("!batch-a"), 1);
  assert.equal(previewReads.get("!batch-b"), 1);
  checkpoints.set("!batch-a", 13);
  service.readForBindings(selected);
  assert.equal(batchReads, 3);
  assert.equal(previewReads.get("!batch-a"), 2);
  assert.equal(previewReads.get("!batch-b"), 1);
});

test("service keeps cached row-local preview on checkpoint failure", () => {
  let failCheckpoint = false;
  const service = new SessionListPreviewService({
    readCheckpoint: () => {
      if (failCheckpoint) throw new Error("database is locked");
      return { latest_committed_seq: 2 };
    },
    readPreview: () => ({
      latest_committed_seq: 2,
      last_message_preview: "retained preview",
    }),
  });
  const bindingValue = { matrix_room_id: "!locked-room" };
  assert.equal(service.readForBinding(bindingValue).status, "ready");
  failCheckpoint = true;
  const stale = service.readForBinding(bindingValue);
  assert.equal(stale.status, "stale");
  assert.equal(stale.last_message_preview, "retained preview");
  assert.equal(stale.error_code, "session_preview_checkpoint_unavailable");
});

// P421: the Session sidebar is the only Session list (the Sessions page is gone).
test("the Session list and Host source preserve preview loading boundaries", () => {
  const serverSource = readFileSync(
    new URL("./server.mjs", import.meta.url),
    "utf8",
  );
  const sessionsSource = readFileSync(
    new URL("../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx", import.meta.url),
    "utf8",
  );
  const stoppedSource = readFileSync(
    new URL("../dev/client/web-chat/src/oysterun/OysterunStoppedSessions.ts", import.meta.url),
    "utf8",
  );
  const historyRoute = serverSource.slice(
    serverSource.indexOf("// ── GET /sessions/history"),
    serverSource.indexOf("// ── GET /session/transcript?"),
  );
  const liveRoute = serverSource.slice(
    serverSource.indexOf("// ── GET /sessions ─"),
    serverSource.indexOf("// ── 404"),
  );
  assert(historyRoute.includes("shouldIncludeSessionListPreviews(url)"));
  assert(liveRoute.includes("shouldIncludeSessionListPreviews(url)"));
  assert(serverSource.includes('path === "/sessions/previews"'));
  assert(stoppedSource.includes("'/sessions/history?include_previews=0'"));
  assert(sessionsSource.includes("row.last_message_preview"));
  assert(!historyRoute.includes("readMatrixTranscriptPage"));
  assert(!liveRoute.includes("readMatrixTranscriptPage"));
});

test("the Session list preserves progressive row-local preview hydration", () => {
  const sessionsSource = readFileSync(
    new URL("../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx", import.meta.url),
    "utf8"
  );
  const stoppedSource = readFileSync(
    new URL("../dev/client/web-chat/src/oysterun/OysterunStoppedSessions.ts", import.meta.url),
    "utf8"
  );
  assert.match(stoppedSource, /include_previews=0/);
  assert.match(stoppedSource, /\/sessions\/previews/);
  assert.match(sessionsSource, /readOysterunStoppedSessionPreviews\(\)/);
});

console.log(`\n${passed} passed, ${failed} failed`);
db.close();
rmSync(tempRoot, { recursive: true, force: true });
if (failed > 0) process.exit(1);
