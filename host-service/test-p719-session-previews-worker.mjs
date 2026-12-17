// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// P719: /sessions/previews runs its SQLite reads on a worker thread. The worker
// result must equal the synchronous main-thread decoration, and the Host's own
// connection must run no statement while the worker reads.

const root = mkdtempSync(join(tmpdir(), "oysterun-p719-"));
const jsonStoragePath = join(root, "matrix.json");
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = jsonStoragePath;
mkdirSync(process.env.OYSTERUN_CONFIG_DIR);

const {
  openRouteCMatrixSQLiteStore,
  ensureCompletedTurnNavigationIndexMigration,
  readRouteCMatrixSQLiteLatestTimelineSeqs,
  withRouteCMatrixSQLiteRoomReadContext,
} = await import("./routec-matrix-sqlite-store.mjs");
const {
  createRouteCMatrixRoomBinding,
  getRouteCMatrixActorByKey,
  getRouteCMatrixRoomBindings,
} = await import("./matrix-room-binding.mjs");
const {
  createCompletedSessionUnreadReader,
  ensureCompletedSessionUnreadSchema,
  HOST_OWNER_READ_CURSOR_USER_ID,
} = await import("./completed-session-unread.mjs");
const { SessionListPreviewService } = await import("./session-list-preview-service.mjs");
const { SessionListProjectionService } = await import("./session-list-projection-service.mjs");
const { SessionListDecorationWorkerClient } = await import(
  "./session-list-decoration-worker-client.mjs"
);

const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
ensureCompletedSessionUnreadSchema(db);
ensureCompletedTurnNavigationIndexMigration(db);

const sessions = ["live-a", "live-b", "history-c"].map((id) => ({
  id,
  binding: createRouteCMatrixRoomBinding({
    session: { id, sessionName: id, provider: "codex" },
    agentId: "p719-agent",
  }),
}));
for (const { id, binding } of sessions) {
  db.prepare(
    `INSERT INTO matrix_rooms(room_id,host_session_id,host_agent_id,matrix_user_id,actor_registry_version,actor_registry_source_of_truth,committed_sender_truth,semantic_role_is_sender,created_at,created_at_ms) VALUES (?,?,?,?,'routec.v1','fixture','matrix_sender',1,?,0)`
  ).run(binding.matrix_room_id, id, "p719-agent", "@assistant:oysterun.local", new Date(0).toISOString());
}
let seq = 0;
function addTurn(binding, turn, text) {
  for (const kind of ["candidate", "completion"]) {
    const n = ++seq;
    const semantic = {
      semantic_type: kind === "candidate" ? "message.assistant" : "status",
      provider_turn_id: turn,
      provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
      provider_completion_state: kind === "candidate" ? "pending_turn_completion" : "turn_completed",
      host_session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
      ...(kind === "completion"
        ? { provider_completion_turn_id: turn, provider_completion_success: true, provider_completion_status: "completed" }
        : {}),
    };
    db.prepare(
      `INSERT INTO matrix_events(event_id,room_id,type,sender,stream_seq,state_key,is_state,origin_server_ts,semantic_type,search_text,content_json,unsigned_json) VALUES (?,?,'m.room.message',?,?,NULL,0,?,?,'',?,?)`
    ).run(
      `$p719-${n}`,
      binding.matrix_room_id,
      getRouteCMatrixActorByKey(binding, kind === "candidate" ? "assistant:codex" : "host").matrix_user_id,
      n,
      1700000000000 + n,
      semantic.semantic_type,
      JSON.stringify({ msgtype: "m.text", body: kind === "candidate" ? text : `${turn} completed`, "org.oysterun.semantic.v1": semantic }),
      JSON.stringify({ host_session_id: binding.host_session_id })
    );
  }
}
for (const { id, binding } of sessions) addTurn(binding, `${id}-1`, `first answer ${id}`);

// The same wiring as server.mjs: a main-thread projection on the Host store.
const unreadReader = createCompletedSessionUnreadReader(db, { hostUserId: HOST_OWNER_READ_CURSOR_USER_ID });
const projection = new SessionListProjectionService({
  readBindings: getRouteCMatrixRoomBindings,
  previewService: new SessionListPreviewService({
    readCheckpoints: ({ bindings }) =>
      readRouteCMatrixSQLiteLatestTimelineSeqs(db, { roomIds: bindings.map((b) => b.matrix_room_id) }),
  }),
  prepareDecorationRead: () => ({
    schemaVersion: unreadReader.schema_version,
    readUnread: (binding, readContext) => unreadReader.read(binding, readContext),
    withRoomRead: (roomId, read) => withRouteCMatrixSQLiteRoomReadContext(db, { roomId }, read),
  }),
});
const entries = sessions.map(({ id }) => ({ sessionId: id, agentId: "p719-agent" }));
const liveSessions = sessions.slice(0, 2).map(({ id }) => ({ id, agentId: "p719-agent", sessionName: id, provider: "codex" }));

// Count statements the Host's own connection executes.
let mainThreadStatements = 0;
const nativePrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  const statement = nativePrepare(sql);
  return new Proxy(statement, {
    get(target, key) {
      if (["get", "all", "run", "iterate"].includes(key)) {
        return (...args) => { mainThreadStatements += 1; return target[key](...args); };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

const worker = new SessionListDecorationWorkerClient({ jsonStoragePath });
const viaWorker = (unreadScope) =>
  projection.decorateAsync(entries, liveSessions, { unreadScope }, (read) => worker.read(read));

test.after(async () => {
  await worker.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test("P719 worker decoration runs no statement on the Host connection and equals the main-thread result", async () => {
  const workerResults = {};
  for (const unreadScope of ["all", "live"]) {
    mainThreadStatements = 0;
    workerResults[unreadScope] = await viaWorker(unreadScope);
    assert.equal(mainThreadStatements, 0, `unread scope ${unreadScope}: the Host connection must stay idle`);
  }
  for (const unreadScope of ["all", "live"]) {
    mainThreadStatements = 0;
    const synchronous = projection.decorate(entries, liveSessions, { unreadScope });
    assert.ok(mainThreadStatements > 0, "the statement probe sees main-thread reads");
    assert.deepEqual(
      workerResults[unreadScope].previews.map(({ cache_status, ...rest }) => rest),
      synchronous.previews.map(({ cache_status, ...rest }) => rest)
    );
    assert.deepEqual(workerResults[unreadScope].sessionRows, synchronous.sessionRows);
    assert.equal(workerResults[unreadScope].uniqueRoomCount, synchronous.uniqueRoomCount);
    assert.equal(workerResults[unreadScope].unreadSchemaVersion, synchronous.unreadSchemaVersion);
    assert.equal(workerResults[unreadScope].liveUnreadSessionCount, synchronous.liveUnreadSessionCount);
  }
  const live = workerResults.live.previews;
  assert.deepEqual(live.map((p) => p.last_message_preview), sessions.map(({ id }) => `first answer ${id}`));
  assert.deepEqual(live.map((p) => p.has_unread_completed_message), [true, true, undefined]);
  assert.equal(live[2].completed_unread_status, "not_applicable");
});

test("P719 a message committed after a worker read appears in the next worker read", async () => {
  const [liveA, , historyC] = sessions;
  await viaWorker("live");
  addTurn(liveA.binding, "live-a-2", "second answer live-a");
  addTurn(historyC.binding, "history-c-2", "second answer history-c");
  worker.invalidateRoom(liveA.binding.matrix_room_id);
  const { previews } = await viaWorker("live");
  assert.equal(previews[0].last_message_preview, "second answer live-a");
  assert.equal(previews[2].last_message_preview, "second answer history-c");
});

test("P719 a worker failure fails the request without a main-thread fallback, and the next request recovers", async () => {
  const broken = new SessionListDecorationWorkerClient({ jsonStoragePath: join(root, "missing", "matrix.json") });
  try {
    mainThreadStatements = 0;
    await assert.rejects(
      projection.decorateAsync(entries, liveSessions, { unreadScope: "live" }, (read) => broken.read(read)),
      /unavailable|no such|missing|SQLite/i
    );
    assert.equal(mainThreadStatements, 0);
  } finally {
    await broken.close();
  }
  const { previews } = await viaWorker("live");
  assert.equal(previews.length, 3);
  await assert.rejects(async () => broken.read({ roomReads: [], historyOnlyBindings: [] }), /closed/);
});
