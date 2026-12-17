// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  MessageSearchIndex,
  backgroundMessageSearchIndexEnabled,
  createMessageSearchIndex,
  classifyMessageSearchEvent,
  encodeMessageSearchDocId,
  messageSearchIndexBuildCapacity,
} from "./message-search-index.mjs";
import { searchAllSessions, searchAllSessionsIndexed, searchOneSession } from "./cross-session-search.mjs";

function source(path) {
  const db = new Database(path);
  db.exec(`CREATE TABLE matrix_rooms(room_id TEXT PRIMARY KEY,matrix_user_id TEXT);
    CREATE TABLE matrix_events(event_id TEXT PRIMARY KEY,room_id TEXT,type TEXT,sender TEXT,stream_seq INTEGER,is_state INTEGER,origin_server_ts INTEGER,semantic_type TEXT,search_text TEXT,content_json TEXT,unsigned_json TEXT);`);
  db.prepare("INSERT INTO matrix_rooms VALUES(?,?)").run("!one:local", "@owner:local");
  const put = db.prepare("INSERT INTO matrix_events VALUES(@event_id,@room_id,@type,@sender,@stream_seq,0,@origin_server_ts,@semantic_type,@search_text,@content_json,'{}')");
  put.run({ event_id: "$1", room_id: "!one:local", type: "m.room.message", sender: "@owner:local", stream_seq: 1, origin_server_ts: 10, semantic_type: "message.user", search_text: "alpha tunnel 隧道", content_json: JSON.stringify({ msgtype: "m.text", body: "alpha tunnel 隧道" }) });
  put.run({ event_id: "$2", room_id: "!one:local", type: "m.room.message", sender: "@agent:local", stream_seq: 2, origin_server_ts: 20, semantic_type: "message.assistant", search_text: "beta tunnel", content_json: JSON.stringify({ msgtype: "m.text", body: "beta tunnel", "org.oysterun.semantic.v1": { semantic_type: "message.assistant" } }) });
  return db;
}

test("P447 document IDs preserve room/sequence/category bit allocation", () => {
  assert.equal(encodeMessageSearchDocId(1, 2, 3), 68719476747);
  assert.throws(() => encodeMessageSearchDocId(131072, 1, 0));
});

test("P447 categories exclude tool output and distinguish user/assistant/tool continuations", () => {
  assert.equal(classifyMessageSearchEvent({ sender: "@me", type: "m.room.message", content_json: '{"msgtype":"m.text"}' }, "@me"), 0);
  assert.equal(classifyMessageSearchEvent({ sender: "@a", semantic_type: "message.assistant", content_json: '{}' }), 1);
  assert.equal(classifyMessageSearchEvent({ sender: "@a", semantic_type: "tool.result", content_json: '{}' }), null);
  assert.equal(classifyMessageSearchEvent({ sender: "@a", semantic_type: "tool.call", content_json: '{"org.oysterun.semantic.v1":{"tool_event_index":3}}' }), 3);
});

test("P447 resumable build indexes trigram/CJK2 and filters sender", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-index-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  const index = new MessageSearchIndex({ sourcePath, indexPath: join(root, "cache/search/message-search.sqlite"), lifecycleBlocked: () => false });
  assert.deepEqual(index.buildBatch(), { blocked: false, complete: true, indexed: 2 });
  assert.equal(index.status("tunnel").indexed, true);
  const rooms = [{ room_id: "!one:local", matrix_user_id: "@owner:local" }];
  assert.equal(index.searchGroups({ rooms, searchTerm: "tunnel" })[0].hit_count, 2);
  assert.equal(index.searchGroups({ rooms, searchTerm: "隧道" })[0].hit_count, 1);
  assert.equal(index.searchGroups({ rooms, searchTerm: "tunnel", sender: "me" })[0].hit_count, 1);
  assert.equal(index.searchGroups({ rooms, searchTerm: "tunnel", sender: "agent" })[0].hit_count, 1);
  assert.equal(index.listHits({ room: rooms[0], searchTerm: "tunnel", limit: 10 })[0].event.content.body, "beta tunnel");
  assert.equal(index.status("a").indexed, false);
  index.close();
  const resumed = new MessageSearchIndex({ sourcePath, indexPath: join(root, "cache/search/message-search.sqlite"), lifecycleBlocked: () => false });
  assert.equal(resumed.status("tunnel").state, "ready");
  resumed.close();
});

test("P447 lifecycle blocks background build without changing durable source", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-block-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  const index = new MessageSearchIndex({ sourcePath, indexPath: join(root, "index.sqlite"), lifecycleBlocked: () => true });
  assert.deepEqual(index.buildBatch(), { allowed: false, reason: "lifecycle_blocked", watermark: 0, blocked: true, complete: false, indexed: 0 });
  assert.equal(index.status("tunnel").state, "building");
  index.close();
});

test("P447 resume uses twice the remaining accepted 15 percent estimate", () => {
  const scale = 1024 * 1024;
  const blocked = messageSearchIndexBuildCapacity({
    sourceBytes: 1_000 * scale,
    indexBytes: 0,
    availableBytes: 299 * scale,
  });
  assert.equal(blocked.estimatedIndexBytes, 150 * scale);
  assert.equal(blocked.requiredFreeBytes, 300 * scale);
  assert.equal(blocked.allowed, false);
  const resumed = messageSearchIndexBuildCapacity({
    sourceBytes: 1_000 * scale,
    indexBytes: 100 * scale,
    availableBytes: 100 * scale,
  });
  assert.equal(resumed.remainingEstimatedBytes, 50 * scale);
  assert.equal(resumed.requiredFreeBytes, 100 * scale);
  assert.equal(resumed.allowed, true);
});

class FakeWorker extends EventEmitter {
  terminate() { return Promise.resolve(0); }
}

test("P447 lifecycle block reschedules with bounded backoff and resumes", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-retry-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  let timerCallback;
  let blocked = true;
  const worker = new FakeWorker();
  const index = new MessageSearchIndex({
    sourcePath,
    indexPath: join(root, "index.sqlite"),
    lifecycleBlocked: () => blocked,
    workerFactory: () => worker,
    setRetryTimer: (callback) => { timerCallback = callback; return { unref() {} }; },
    clearRetryTimer: () => {},
    logger: { info() {}, warn() {} },
  });
  index.schedule();
  assert.equal(index.status().state, "building");
  assert.equal(typeof timerCallback, "function");
  blocked = false;
  timerCallback();
  worker.emit("message", { reason: "complete", complete: true, watermark: 2 });
  assert.equal(index.status().state, "ready");
  index.close();
});

test("P447 persistent disk shortage is unavailable, logged, and not building", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-disk-blocked-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  const warnings = [];
  let workerStarted = false;
  const index = new MessageSearchIndex({
    sourcePath,
    indexPath: join(root, "index.sqlite"),
    lifecycleBlocked: () => false,
    workerFactory: () => { workerStarted = true; return new FakeWorker(); },
    logger: { info() {}, warn: (line) => warnings.push(line) },
  });
  index.buildReadiness = () => ({ allowed: false, reason: "disk_blocked", watermark: 50, availableBytes: 10, requiredFreeBytes: 20 });
  index.schedule();
  assert.equal(workerStarted, false);
  assert.equal(index.status("tunnel").state, "unavailable");
  assert.equal(index.status("tunnel").indexed, false);
  assert.equal(index.upsertLive({ event_id: "$blocked", room_id: "!one:local", type: "m.room.message", sender: "@owner:local", stream_seq: 3, origin_server_ts: 30, semantic_type: "message.user", content_json: '{"msgtype":"m.text","body":"must not write"}' }, "@owner:local"), false);
  assert.equal(index.db.prepare("SELECT COUNT(*) count FROM docs").get().count, 0);
  assert.match(warnings.join("\n"), /disk_blocked.*watermark=50.*free=10 required=20/);
  index.close();
});

test("P447 worker error invalidates and schedules retry instead of orphaning building", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-worker-error-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  let timerCallback;
  const worker = new FakeWorker();
  const warnings = [];
  const index = new MessageSearchIndex({
    sourcePath,
    indexPath: join(root, "index.sqlite"),
    lifecycleBlocked: () => false,
    workerFactory: () => worker,
    setRetryTimer: (callback) => { timerCallback = callback; return { unref() {} }; },
    clearRetryTimer: () => {},
    logger: { info() {}, warn: (line) => warnings.push(line) },
  });
  index.schedule();
  worker.emit("error", new Error("fixture worker failed"));
  assert.equal(index.status().state, "building");
  assert.equal(index.worker, null);
  assert.equal(typeof timerCallback, "function");
  assert.match(warnings.join("\n"), /cache invalidated: fixture worker failed/);
  index.close();
});

test("P447 worker completes while concurrent yielding slow work only consumes time", async () => {
  const root = mkdtempSync(join(tmpdir(), "p447-concurrent-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  const index = new MessageSearchIndex({ sourcePath, indexPath: join(root, "index.sqlite"), lifecycleBlocked: () => false });
  index.schedule();
  const slowRead = (async () => {
    for (let i = 0; i < 100; i += 1) await new Promise((resolve) => setImmediate(resolve));
  })();
  for (let attempts = 0; index.status().state !== "ready" && attempts < 200; attempts += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await slowRead;
  assert.equal(index.status().state, "ready");
  index.close();
});

test("P447 catches up a ready index and resets an identity that moved backwards", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-tail-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  const indexPath = join(root, "index.sqlite");
  const index = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  index.buildBatch();
  sourceDb.prepare("INSERT INTO matrix_events VALUES('$3','!one:local','m.room.message','@owner:local',3,0,30,'message.user','new marker','{\"msgtype\":\"m.text\",\"body\":\"new marker\"}','{}')").run();
  assert.equal(index.buildBatch().indexed, 1);
  assert.equal(index.searchGroups({ rooms: [{ room_id: "!one:local", matrix_user_id: "@owner:local" }], searchTerm: "marker" })[0].hit_count, 1);
  index.close();
  sourceDb.prepare("DELETE FROM matrix_events WHERE stream_seq=3").run();
  sourceDb.close();
  const reset = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  assert.equal(reset.status("marker").state, "building");
  reset.close();
});

test("P447 live synchronization advances the watermark and a missed write resumes on restart", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-live-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  const indexPath = join(root, "index.sqlite");
  const index = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  index.buildBatch();
  sourceDb.prepare("INSERT INTO matrix_events VALUES('$3','!one:local','m.room.message','@owner:local',3,0,30,'message.user','live marker','{\"msgtype\":\"m.text\",\"body\":\"live marker\"}','{}')").run();
  const live = sourceDb.prepare("SELECT e.*,r.matrix_user_id FROM matrix_events e JOIN matrix_rooms r USING(room_id) WHERE e.event_id='$3'").get();
  assert.equal(index.upsertLive(live, live.matrix_user_id), true);
  assert.equal(index.db.prepare("SELECT value FROM meta WHERE key='source_stream_seq'").get().value, "3");
  sourceDb.prepare("INSERT INTO matrix_events VALUES('$4','!one:local','m.room.message','@owner:local',4,0,40,'message.user','missed marker','{\"msgtype\":\"m.text\",\"body\":\"missed marker\"}','{}')").run();
  index.close();
  sourceDb.close();
  const resumed = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  assert.equal(resumed.status("missed").state, "building");
  assert.equal(resumed.buildBatch().complete, true);
  assert.equal(resumed.searchGroups({ rooms: [{ room_id: "!one:local", matrix_user_id: "@owner:local" }], searchTerm: "missed" })[0].hit_count, 1);
  resumed.close();
});

test("P447 invalidates an index after an in-place stream sequence repair", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-repair-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  sourceDb.exec("CREATE TABLE matrix_schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)");
  const indexPath = join(root, "index.sqlite");
  const index = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  index.buildBatch();
  assert.equal(index.status("tunnel").state, "ready");
  index.close();
  sourceDb.prepare("INSERT INTO matrix_schema_meta(key,value) VALUES('stream_seq_startup_repair_at',?)").run("2026-11-02T01:02:03.000Z");
  sourceDb.close();
  const reset = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  assert.equal(reset.status("tunnel").state, "building");
  reset.close();
});

// P660: an index built before multi-file prompts counted as prompts is rebuilt once, so an earlier multi-file prompt
// becomes searchable; a current index is not rebuilt again.
test("P660 rebuilds an index made under the old prompt rule and then finds an earlier multi-file prompt", () => {
  const root = mkdtempSync(join(tmpdir(), "p660-reindex-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  sourceDb.prepare("INSERT INTO matrix_events VALUES('$3','!one:local','m.room.message','@owner:local',3,0,30,NULL,'gamma bundle','{\"msgtype\":\"org.oysterun.multi_media\",\"body\":\"gamma bundle\"}','{}')").run();
  sourceDb.close();
  const indexPath = join(root, "index.sqlite");
  const index = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  index.buildBatch();
  const rooms = [{ room_id: "!one:local", matrix_user_id: "@owner:local" }];
  assert.equal(index.searchGroups({ rooms, searchTerm: "gamma" })[0].hit_count, 1, "a new index classifies it at once");
  // Simulate an index built before P660: the multi-file prompt was left out and no classification was recorded.
  index.db.prepare("DELETE FROM meta WHERE key='classification'").run();
  const doc = index.db.prepare("SELECT doc_id FROM docs WHERE event_id='$3'").get();
  index.db.prepare("DELETE FROM docs_fts WHERE rowid=?").run(doc.doc_id);
  index.db.prepare("DELETE FROM docs_cjk WHERE rowid=?").run(doc.doc_id);
  index.db.prepare("DELETE FROM docs WHERE doc_id=?").run(doc.doc_id);
  assert.equal(index.searchGroups({ rooms, searchTerm: "gamma" }).length, 0);
  index.close();
  const upgraded = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  assert.equal(upgraded.status("gamma").state, "building", "old index is rebuilt");
  assert.equal(upgraded.buildBatch().complete, true);
  assert.equal(upgraded.searchGroups({ rooms, searchTerm: "gamma" })[0].hit_count, 1, "earlier multi-file prompt found");
  upgraded.close();
  const again = new MessageSearchIndex({ sourcePath, indexPath, lifecycleBlocked: () => false });
  assert.equal(again.status("gamma").state, "ready", "a current index is not rebuilt again");
  again.close();
});

test("P447 corrupt cache cannot prevent Host construction or bounded fallback", async () => {
  const root = mkdtempSync(join(tmpdir(), "p447-corrupt-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  const indexPath = join(root, "index.sqlite");
  writeFileSync(indexPath, "not sqlite");
  const warnings = [];
  const index = createMessageSearchIndex({ sourcePath, indexPath }, { warn: (line) => warnings.push(line) });
  assert.equal(index.status("tunnel").indexed, false);
  assert.equal(index.searchGroups({}), null);
  assert.equal(await index.searchAllGroups({}), null);
  assert.equal(await index.matchingToolRunsAcrossRooms({}), null);
  assert.equal(warnings.length, 1);
});

test("P447 background migration runs in a worker and reaches ready", async () => {
  const root = mkdtempSync(join(tmpdir(), "p447-worker-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  const index = new MessageSearchIndex({ sourcePath, indexPath: join(root, "index.sqlite"), lifecycleBlocked: () => false });
  index.schedule();
  for (let attempts = 0; index.status("tunnel").state !== "ready" && attempts < 100; attempts += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(index.status("tunnel").state, "ready");
  index.close();
});

test("P447 indexes later tool-call names and inputs but not outputs", () => {
  const root = mkdtempSync(join(tmpdir(), "p447-tools-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  sourceDb.prepare("UPDATE matrix_events SET semantic_type='tool.call' WHERE event_id='$2'").run();
  sourceDb.close();
  const toolSourcePath = join(root, "tools.sqlite");
  const tools = new Database(toolSourcePath);
  tools.exec(`CREATE TABLE tool_runs(run_ref TEXT PRIMARY KEY,source_host_session_id TEXT,source_matrix_room_id TEXT,first_retained_matrix_event_id TEXT);
    CREATE TABLE tool_event_continuations(run_ref TEXT,semantic_type TEXT,tool_name TEXT,body TEXT,payload_json TEXT,created_at TEXT);`);
  tools.prepare("INSERT INTO tool_runs VALUES('run-1','s1','!one:local','$2')").run();
  tools.prepare("INSERT INTO tool_event_continuations VALUES('run-1','tool.call','Read','read p447-tool-input','{\"path\":\"needle.txt\"}','2026-11-02T00:00:00Z')").run();
  tools.prepare("INSERT INTO tool_event_continuations VALUES('run-1','tool.result','Read','p447-secret-output','{}','2026-11-02T00:00:01Z')").run();
  tools.close();
  const index = new MessageSearchIndex({ sourcePath, toolSourcePath, indexPath: join(root, "index.sqlite"), lifecycleBlocked: () => false });
  index.buildBatch();
  assert.deepEqual(index.matchingToolRuns({ roomId: "!one:local", searchTerm: "p447-tool-input" }), ["run-1"]);
  assert.deepEqual(index.matchingToolRuns({ roomId: "!one:local", searchTerm: "p447-secret-output" }), []);
  index.close();
});

test("P447 indexed one-Session hits keep the P398 envelope for tool.call rendering", async () => {
  const root = mkdtempSync(join(tmpdir(), "p447-hit-envelope-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  sourceDb.prepare("UPDATE matrix_events SET semantic_type='tool.call',search_text='Bash p447-live-sync marker',content_json=? WHERE event_id='$2'")
    .run(JSON.stringify({
      msgtype: "m.text",
      body: "Bash p447-live-sync marker",
      "org.oysterun.semantic.v1": { semantic_type: "tool.call", tool_name: "Bash" },
    }));
  sourceDb.prepare("INSERT INTO matrix_events VALUES('$3','!one:local','m.room.message','@agent:local',3,0,30,'tool.result','p447-live-sync output','{\"msgtype\":\"m.text\",\"body\":\"p447-live-sync output\"}','{}')").run();
  sourceDb.close();
  const index = new MessageSearchIndex({
    sourcePath,
    indexPath: join(root, "index.sqlite"),
    lifecycleBlocked: () => false,
  });
  index.buildBatch();
  const room = { room_id: "!one:local", matrix_user_id: "@owner:local" };
  const indexedHits = index.listHits({ room, searchTerm: "p447-live-sync", sender: "anyone", limit: 20 });
  assert.equal(indexedHits.length, 1, "tool output must stay excluded from the index");
  assert.equal(indexedHits[0].stream_seq, 2);
  assert.equal(indexedHits[0].category, "tool.call");
  assert.equal(indexedHits[0].event.sender, "@agent:local");
  assert.equal(indexedHits[0].event.content["org.oysterun.semantic.v1"].semantic_type, "tool.call");

  const result = await searchOneSession({
    target: {
      session_id: "s1", agent_id: "a1", matrix_room_id: room.room_id,
      matrix_user_id: room.matrix_user_id, session_name: "P447 Live Sync",
      agent_folder: "/task/p447", provider: "claude", running: true, in_history: true,
    },
    query: { term: "p447-live-sync", sender: "anyone", provider: null, folder: null, sinceMs: null, groupOffset: 0 },
    cursor: null,
    searchGroups: (input) => index.searchGroups(input),
    listHits: (input) => index.listHits(input),
    sliceFloor: () => null,
    readActivity: () => null,
    senderDisplayName: (_target, sender) => sender === "@agent:local" ? "Oysterun Tool" : null,
  });
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].event.sender, "@agent:local");
  assert.equal(result.hits[0].sender_display_name, "Oysterun Tool");
  assert.equal(result.next_cursor, null);
  index.close();
});

test("P447 index-native all-Session search makes one FTS pass and keeps exact filters/previews", async () => {
  const root = mkdtempSync(join(tmpdir(), "p447-native-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  sourceDb.prepare("INSERT INTO matrix_rooms VALUES(?,?)").run("!two:local", "@second:local");
  const put = sourceDb.prepare("INSERT INTO matrix_events VALUES(@event_id,@room_id,@type,@sender,@stream_seq,0,@origin_server_ts,@semantic_type,@search_text,@content_json,'{}')");
  put.run({ event_id: "$3", room_id: "!two:local", type: "m.room.message", sender: "@second:local", stream_seq: 3, origin_server_ts: 30, semantic_type: "message.user", search_text: "new tunnel", content_json: JSON.stringify({ msgtype: "m.text", body: "new tunnel" }) });
  put.run({ event_id: "$4", room_id: "!two:local", type: "m.room.message", sender: "@agent:local", stream_seq: 4, origin_server_ts: 40, semantic_type: "message.assistant", search_text: "new tunnel", content_json: JSON.stringify({ msgtype: "m.text", body: "new tunnel", "org.oysterun.semantic.v1": { semantic_type: "message.assistant" } }) });
  sourceDb.close();
  const observed = [];
  const index = new MessageSearchIndex({
    sourcePath,
    indexPath: join(root, "index.sqlite"),
    lifecycleBlocked: () => false,
    observeFtsQuery: (kind) => observed.push(kind),
  });
  index.buildBatch();
  const rooms = [
    { room_id: "!one:local", matrix_user_id: "@owner:local" },
    { room_id: "!two:local", matrix_user_id: "@second:local" },
  ];
  const groups = await index.searchAllGroups({ rooms, searchTerm: "tunnel", previewLimit: 3 });
  assert.equal(observed.filter((kind) => kind === "messages").length, 1);
  assert.deepEqual(groups.map((group) => [group.room_id, group.hit_count]).sort(), [["!one:local", 2], ["!two:local", 2]]);
  assert.deepEqual(groups.find((group) => group.room_id === "!two:local").preview_doc_ids.length, 2);
  assert.equal((await index.searchAllGroups({ rooms, searchTerm: "tunnel", sender: "me" })).reduce((sum, group) => sum + group.hit_count, 0), 2);
  assert.equal((await index.searchAllGroups({ rooms, searchTerm: "tunnel", sender: "agent" })).reduce((sum, group) => sum + group.hit_count, 0), 2);
  const recent = await index.searchAllGroups({ rooms, searchTerm: "tunnel", sinceMs: 25 });
  assert.deepEqual(recent.map((group) => [group.room_id, group.hit_count]), [["!two:local", 2]]);
  const hydrated = index.hydrateDocIds(groups.flatMap((group) => group.preview_doc_ids));
  assert.equal(hydrated.size, 4);
  index.close();
});

test("P447 index-native tool matching crosses allowed rooms in one FTS query", async () => {
  const root = mkdtempSync(join(tmpdir(), "p447-native-tools-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath); sourceDb.close();
  const toolSourcePath = join(root, "tools.sqlite");
  const tools = new Database(toolSourcePath);
  tools.exec(`CREATE TABLE tool_runs(run_ref TEXT PRIMARY KEY,source_host_session_id TEXT,source_matrix_room_id TEXT,first_retained_matrix_event_id TEXT);
    CREATE TABLE tool_event_continuations(run_ref TEXT,semantic_type TEXT,tool_name TEXT,body TEXT,payload_json TEXT,created_at TEXT);`);
  tools.prepare("INSERT INTO tool_runs VALUES('run-1','s1','!one:local','$2')").run();
  tools.prepare("INSERT INTO tool_event_continuations VALUES('run-1','tool.call','Read','shared tool marker','{}','2026-11-02T00:00:00Z')").run();
  tools.prepare("INSERT INTO tool_event_continuations VALUES('run-1','tool.result','Read','output-only marker','{}','2026-11-02T00:00:01Z')").run();
  tools.close();
  const observed = [];
  const index = new MessageSearchIndex({ sourcePath, toolSourcePath, indexPath: join(root, "index.sqlite"), lifecycleBlocked: () => false, observeFtsQuery: (kind) => observed.push(kind) });
  index.buildBatch();
  const allowed = [{ room_id: "!one:local", matrix_user_id: "@owner:local" }, { room_id: "!not-allowed:local", matrix_user_id: "@owner:local" }];
  assert.deepEqual([...(await index.matchingToolRunsAcrossRooms({ rooms: allowed, searchTerm: "tool marker" }))], [["!one:local", ["run-1"]]]);
  assert.equal(observed.filter((kind) => kind === "tool").length, 1);
  assert.equal((await index.matchingToolRunsAcrossRooms({ rooms: allowed, searchTerm: "output-only" })).size, 0);
  index.close();
});

test("P447 index-native iteration observes abort without falling through", async () => {
  const root = mkdtempSync(join(tmpdir(), "p447-native-abort-"));
  const sourcePath = join(root, "source.sqlite");
  const sourceDb = source(sourcePath);
  const put = sourceDb.prepare("INSERT INTO matrix_events VALUES(?, '!one:local', 'm.room.message', '@owner:local', ?, 0, ?, 'message.user', 'abort marker', '{\"msgtype\":\"m.text\",\"body\":\"abort marker\"}', '{}')");
  sourceDb.transaction(() => {
    for (let seq = 3; seq < 5_100; seq += 1) put.run(`$abort-${seq}`, seq, seq);
  })();
  sourceDb.close();
  const controller = new AbortController();
  const index = new MessageSearchIndex({
    sourcePath,
    indexPath: join(root, "index.sqlite"),
    lifecycleBlocked: () => false,
  });
  while (!index.buildBatch().complete) {}
  setImmediate(() => controller.abort());
  await assert.rejects(
    index.searchAllGroups({ rooms: [{ room_id: "!one:local", matrix_user_id: "@owner:local" }], searchTerm: "abort marker", signal: controller.signal }),
    (error) => error.code === "SEARCH_ABORTED"
  );
  index.close();
});

test("P447 indexed response hydrates only the visible page and preserves remaining cursors", async () => {
  const targets = Array.from({ length: 12 }, (_, index) => ({
    session_id: `s${index}`, agent_id: "a", matrix_room_id: `r${index}`,
    matrix_user_id: "u", session_name: `S${index}`, agent_folder: index % 2 ? "/b" : "/a",
    provider: "codex", running: true, in_history: true,
  }));
  const indexedGroups = targets.map((target, index) => ({
    room_id: target.matrix_room_id, hit_count: 5, newest_ts: 1000 - index,
    preview_doc_ids: [index * 10 + 1, index * 10 + 2, index * 10 + 3],
  }));
  let hydratedIds = [];
  const result = await searchAllSessionsIndexed({
    targets,
    query: { term: "marker", sender: "anyone", provider: null, folder: null, sinceMs: null, groupOffset: 0 },
    indexedGroups,
    hydrateDocIds: (ids) => {
      hydratedIds = ids;
      return new Map(ids.map((id) => [id, { event_id: `$${id}`, room_id: `r${Math.floor(id / 10)}`, sender: "u", routec_stream_seq: id, origin_server_ts: id, content: {}, unsigned: {} }]));
    },
    readActivity: () => null,
  });
  assert.equal(hydratedIds.length, 30);
  assert.equal(result.groups.length, 10);
  assert.equal(result.total_groups, 12);
  assert.equal(result.next_group_offset, 10);
  assert.equal(result.groups[0].remaining, 2);
  assert.equal(result.groups[0].next_cursor, "1.0");
});

test("P447 a new search/page leave stops an old slow scan at a slice boundary", async () => {
  const controller = new AbortController();
  let slices = 0;
  await assert.rejects(
    searchAllSessions({
      targets: [{ session_id: "s", agent_id: "a", matrix_room_id: "r", matrix_user_id: "u", session_name: "S", running: true, in_history: true }],
      query: { term: "x", sender: "anyone", provider: null, folder: null, sinceMs: null, groupOffset: 0 },
      searchGroups: () => [],
      listHits: () => [],
      sliceFloor: () => (slices++ === 0 ? 1 : null),
      readActivity: () => null,
      yieldBetweenSessions: async () => controller.abort(),
      signal: controller.signal,
    }),
    (error) => error.code === "SEARCH_ABORTED"
  );
});

test("P447 cancellation is observed immediately after a synchronous slice", async () => {
  const controller = new AbortController();
  let slices = 0;
  let yields = 0;
  await assert.rejects(
    searchAllSessions({
      targets: [{ session_id: "s", agent_id: "a", matrix_room_id: "r", matrix_user_id: "u", session_name: "S", running: true, in_history: true }],
      query: { term: "x", sender: "anyone", provider: null, folder: null, sinceMs: null, groupOffset: 0 },
      searchGroups: () => {
        slices += 1;
        controller.abort();
        return [];
      },
      listHits: () => [],
      sliceFloor: () => null,
      readActivity: () => null,
      yieldBetweenSessions: async () => {
        yields += 1;
      },
      signal: controller.signal,
    }),
    (error) => error.code === "SEARCH_ABORTED"
  );
  assert.equal(slices, 1);
  assert.equal(yields, 0);
});

test("P447 integration enables the builder after P436 and owns cache lifecycle boundaries", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const lifecycle = readFileSync(new URL("./storage-lifecycle.mjs", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../dev/client/web-chat/src/oysterun/surfaces/search/OysterunMessageSearch.tsx", import.meta.url), "utf8");
  assert.match(server, /backgroundMessageSearchIndexEnabled\(\)/);
  assert.match(lifecycle, /cache\/search\/message-search\.sqlite/);
  assert.match(ui, /Search index is being built\. Searches may be slower until it is ready\./);
  assert.match(ui, /data-oysterun-search-index-building="true"[\s\S]*?<Spinner variant="Secondary" size="200" \/>/);
  assert.match(ui, /signal: querySignal/);
  assert.match(ui, /X-Oysterun-Search-Client/);
  assert.match(server, /BACKGROUND_MESSAGE_SEARCH_JOBS/);
  assert.match(server, /oysterun\.background_message_search\.v1/);
  assert.match(server, /if \(!indexStatus\.indexed\) return startBackgroundSearch\(\)/);
  assert.match(server, /executeSearch\(\{ useIndex: true, signal: searchAbort\.signal \}\)/);
  assert.match(server, /indexed query failed; continuing as a background bounded scan/);
  assert.match(ui, /Searching… this can take a few minutes on a large history/);
  assert.match(ui, /data-oysterun-background-search="true"[\s\S]*?<Spinner variant="Secondary" size="200" \/>/);
  assert.match(ui, /method: 'DELETE'/);
  assert.match(ui, /!isExpectedBackgroundSearchStop\(active\.error\)/);
  const backgroundClient = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/surfaces/search/backgroundMessageSearch.ts",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(backgroundClient, /job\.state === 'cancelled'\) throw stoppedError\(\)/);
  assert.match(backgroundClient, /error\.name === 'AbortError'[\s\S]*?code === 'SEARCH_ABORTED'/);
  assert.match(server, /path === "\/sessions\/messages\/search-index-status"/);
  assert.match(server, /search-index-status"\) \{[\s\S]*?requireDashboardMode\(claims, res\)[\s\S]*?MESSAGE_SEARCH_INDEX\.status\(\)\.state/);
  assert.match(ui, /requestOysterunSessionSurface<\{ state: 'building' \| 'ready' \| 'unavailable' \}>\([\s\S]*?'\/sessions\/messages\/search-index-status'/);
  assert.match(ui, /query\.state\.data\?\.state === 'building' \? SEARCH_INDEX_STATUS_POLL_MS : false/);
  assert.match(ui, /indexStatus\.data\?\.state === 'building'[\s\S]*?data-oysterun-search-index-building="true"/);
  assert.match(ui, /indexStatus\.data\?\.state === 'ready'[\s\S]*?resolveOysterunShellNotice\(SEARCH_FAILURE_NOTICE_KEY\)/);
  assert.equal(backgroundMessageSearchIndexEnabled({}), true);
  assert.equal(backgroundMessageSearchIndexEnabled({ OYSTERUN_MESSAGE_SEARCH_INDEX_BACKGROUND: "0" }), false);
});
