import Database from "better-sqlite3";
import { existsSync, mkdirSync, statSync, statfsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { getConfigDir } from "./config.mjs";
import { resolveHostStorage } from "./storage-layout.mjs";
import { isUpdateOperationBlocking, readUpdateOperationState } from "./update-reminder-state.mjs";
import { readHostRestartRestoreState } from "./restart-restore-state.mjs";
import {
  matchingToolRunsAcrossRoomsInIndex,
  searchAllMessageGroupsInIndex,
} from "./message-search-index-query.mjs";

export const MESSAGE_SEARCH_INDEX_SCHEMA = "oysterun.message_search_index.v1";
// P660: which user messages count as prompts. An index built under an older rule (multi-file prompts left out) is
// rebuilt once from the chat store by the existing background build, so earlier multi-file prompts become searchable.
export const MESSAGE_SEARCH_INDEX_CLASSIFICATION = "p660.user_prompt_attachments";
export const MESSAGE_SEARCH_INDEX_BATCH = 5_000;
export const MESSAGE_SEARCH_INDEX_CACHE_BYTES = 16 * 1024 * 1024;
export const MESSAGE_SEARCH_INDEX_ENV = "OYSTERUN_MESSAGE_SEARCH_INDEX_BACKGROUND";
export const MESSAGE_SEARCH_INDEX_ESTIMATED_RATIO = 0.15;
export const MESSAGE_SEARCH_INDEX_MIN_HEADROOM_BYTES = 32 * 1024 * 1024;
export const MESSAGE_SEARCH_INDEX_RETRY_MS = 30_000;
const ROOM_BITS = 17n;
const STREAM_BITS = 34n;
const CATEGORY_BITS = 2n;
const MAX_ROOM_REF = (1n << ROOM_BITS) - 1n;
const MAX_STREAM_SEQ = (1n << STREAM_BITS) - 1n;

export function messageSearchIndexPath(configDir = getConfigDir()) {
  const root = resolveHostStorage(configDir).root;
  return join(root, "cache/search/message-search.sqlite");
}

export function messageSearchIndexBuildCapacity({ sourceBytes, indexBytes, availableBytes }) {
  // Owner Q3: estimate the final cache at 15% of Matrix and require twice the
  // estimated space. On resume, the partial cache has already paid part of
  // that estimate, so only the remaining estimate is doubled again.
  const estimatedIndexBytes = Math.ceil(sourceBytes * MESSAGE_SEARCH_INDEX_ESTIMATED_RATIO);
  const remainingEstimatedBytes = Math.max(0, estimatedIndexBytes - indexBytes);
  const requiredFreeBytes = Math.max(
    remainingEstimatedBytes * 2,
    MESSAGE_SEARCH_INDEX_MIN_HEADROOM_BYTES
  );
  return {
    availableBytes,
    estimatedIndexBytes,
    indexBytes,
    remainingEstimatedBytes,
    requiredFreeBytes,
    allowed: availableBytes >= requiredFreeBytes,
  };
}

export function encodeMessageSearchDocId(roomRef, streamSeq, category) {
  for (const [name, value] of [["room_ref", roomRef], ["stream_seq", streamSeq], ["category", category]]) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid ${name}`);
  }
  if (BigInt(roomRef) > MAX_ROOM_REF || BigInt(streamSeq) > MAX_STREAM_SEQ || category > 3) {
    throw new RangeError("Message search document identity exceeds its bit allocation");
  }
  const value = (BigInt(roomRef) << (STREAM_BITS + CATEGORY_BITS)) | (BigInt(streamSeq) << CATEGORY_BITS) | BigInt(category);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError("Message search document identity is not JS-safe");
  return number;
}

function searchAborted(signal) {
  if (signal?.aborted) {
    throw Object.assign(new Error("Search stopped"), {
      name: "AbortError",
      code: "SEARCH_ABORTED",
    });
  }
}

export function classifyMessageSearchEvent(row, humanUserId = null) {
  let content = {};
  try { content = JSON.parse(row.content_json || "{}"); } catch { content = {}; }
  const semantic = content["org.oysterun.semantic.v1"] || {};
  const type = row.semantic_type || semantic.semantic_type || semantic.semantic_category || row.type;
  if (type === "message.assistant") return 1;
  if (type === "tool.call") return Number(semantic.tool_event_index || 1) > 1 ? 3 : 2;
  if (row.sender === humanUserId && ["m.text", "m.file", "m.image", "m.video", "m.audio", "org.oysterun.multi_media"].includes(content.msgtype)) return 0;
  if (type === "message.user") return 2;
  return null;
}

function schema(db) {
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma(`cache_size = -${MESSAGE_SEARCH_INDEX_CACHE_BYTES / 1024}`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rooms(room_ref INTEGER PRIMARY KEY, room_id TEXT UNIQUE NOT NULL, human_user_id TEXT);
    CREATE TABLE IF NOT EXISTS docs(
      doc_id INTEGER PRIMARY KEY, event_id TEXT UNIQUE NOT NULL, room_ref INTEGER NOT NULL,
      stream_seq INTEGER NOT NULL, category INTEGER NOT NULL, sender TEXT NOT NULL,
      origin_server_ts INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(search_text, content='', contentless_delete=1, tokenize='trigram');
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_cjk USING fts5(search_text, content='', contentless_delete=1, tokenize='unicode61');
    CREATE TABLE IF NOT EXISTS tool_docs(doc_id INTEGER PRIMARY KEY,run_ref TEXT UNIQUE NOT NULL,session_id TEXT NOT NULL,room_ref INTEGER NOT NULL,stream_seq INTEGER NOT NULL,created_at_ms INTEGER NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS tool_fts USING fts5(search_text, content='', contentless_delete=1, tokenize='trigram');
    CREATE VIRTUAL TABLE IF NOT EXISTS tool_cjk USING fts5(search_text, content='', contentless_delete=1, tokenize='unicode61');
    CREATE INDEX IF NOT EXISTS docs_room_seq ON docs(room_ref, stream_seq DESC);
    CREATE INDEX IF NOT EXISTS docs_time ON docs(origin_server_ts);
    CREATE INDEX IF NOT EXISTS docs_sender ON docs(sender);
  `);
  db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema',?)").run(MESSAGE_SEARCH_INDEX_SCHEMA);
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_TWO = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2}$/u;
const cjkPairs = (value) => {
  const chars = [...String(value).toLowerCase()];
  const out = new Set();
  for (let i = 0; i + 1 < chars.length; i += 1) {
    if (CJK.test(chars[i]) && CJK.test(chars[i + 1])) out.add(chars[i] + chars[i + 1]);
  }
  return [...out];
};
const indexedTerm = (term) => [...String(term)].length >= 3 || CJK_TWO.test(String(term));

function indexText(row) {
  let content = {};
  try { content = JSON.parse(row.content_json || "{}"); } catch { content = {}; }
  const semantic = content["org.oysterun.semantic.v1"] || {};
  return [...new Set([content.body, semantic.body, semantic.text, semantic.summary]
    .filter((value) => typeof value === "string" && value.trim()))].join("\n").toLowerCase();
}

export class MessageSearchIndex {
  constructor({ sourcePath, toolSourcePath = null, indexPath = messageSearchIndexPath(), lifecycleBlocked = null, observeFtsQuery = null,
    logger = console, workerFactory = null, retryMs = MESSAGE_SEARCH_INDEX_RETRY_MS,
    setRetryTimer = setTimeout, clearRetryTimer = clearTimeout } = {}) {
    this.sourcePath = resolve(sourcePath);
    this.toolSourcePath = toolSourcePath ? resolve(toolSourcePath) : null;
    this.indexPath = resolve(indexPath);
    this.lifecycleBlocked = lifecycleBlocked || (() =>
      isUpdateOperationBlocking(readUpdateOperationState()) ||
      readHostRestartRestoreState({ configDir: getConfigDir() })?.state === "prepared"
    );
    this.observeFtsQuery = typeof observeFtsQuery === "function" ? observeFtsQuery : null;
    this.logger = logger;
    this.workerFactory = workerFactory || ((url, options) => new Worker(url, options));
    this.retryMs = retryMs;
    this.setRetryTimer = setRetryTimer;
    this.clearRetryTimer = clearRetryTimer;
    mkdirSync(dirname(this.indexPath), { recursive: true, mode: 0o700 });
    this.db = new Database(this.indexPath);
    schema(this.db);
    this.statements = {
      insertRoom: this.db.prepare("INSERT INTO rooms(room_id,human_user_id) VALUES(?,?) ON CONFLICT(room_id) DO UPDATE SET human_user_id=coalesce(excluded.human_user_id,rooms.human_user_id)"),
      roomRef: this.db.prepare("SELECT room_ref FROM rooms WHERE room_id=?"),
      priorDoc: this.db.prepare("SELECT doc_id FROM docs WHERE event_id=?"),
      deleteFts: this.db.prepare("DELETE FROM docs_fts WHERE rowid=?"),
      deleteCjk: this.db.prepare("DELETE FROM docs_cjk WHERE rowid=?"),
      deleteDoc: this.db.prepare("DELETE FROM docs WHERE doc_id=?"),
      insertDoc: this.db.prepare(`INSERT INTO docs(doc_id,event_id,room_ref,stream_seq,category,sender,origin_server_ts)
        VALUES(@docId,@event_id,@roomRef,@stream_seq,@category,@sender,@origin_server_ts)`),
      insertFts: this.db.prepare("INSERT INTO docs_fts(rowid,search_text) VALUES(?,?)"),
      insertCjk: this.db.prepare("INSERT INTO docs_cjk(rowid,search_text) VALUES(?,?)"),
    };
    if (this.db.pragma("quick_check", { simple: true }) !== "ok") throw new Error("Message search index integrity check failed");
    this.reconcileSourceIdentity();
    this.building = this.db.prepare("SELECT value FROM meta WHERE key='ready'").get()?.value !== "1";
    this.buildState = this.building ? "building" : "ready";
    this.scheduled = false;
    this.retryTimer = null;
    this.closed = false;
  }

  reset() {
    this.db.exec("INSERT INTO docs_fts(docs_fts) VALUES('delete-all'); INSERT INTO docs_cjk(docs_cjk) VALUES('delete-all'); INSERT INTO tool_fts(tool_fts) VALUES('delete-all'); INSERT INTO tool_cjk(tool_cjk) VALUES('delete-all'); DELETE FROM tool_docs; DELETE FROM docs; DELETE FROM rooms; DELETE FROM meta WHERE key != 'schema';");
    this.building = true;
    this.buildState = "building";
  }

  reconcileSourceIdentity() {
    if (!existsSync(this.sourcePath)) return;
    const file = statSync(this.sourcePath);
    const identity = `${file.dev}:${file.ino}`;
    const stored = this.db.prepare("SELECT value FROM meta WHERE key='matrix_store_identity'").get()?.value;
    const source = new Database(this.sourcePath, { readonly: true, fileMustExist: true });
    const maxSeq = Number(source.prepare("SELECT COALESCE(MAX(stream_seq),0) value FROM matrix_events WHERE is_state=0").get().value);
    const hasSchemaMeta = source.prepare("SELECT 1 value FROM sqlite_master WHERE type='table' AND name='matrix_schema_meta'").get();
    const repairIdentity = hasSchemaMeta
      ? source.prepare("SELECT value FROM matrix_schema_meta WHERE key='stream_seq_startup_repair_at'").get()?.value || ""
      : "";
    source.close();
    const watermark = Number(this.db.prepare("SELECT value FROM meta WHERE key='source_stream_seq'").get()?.value || 0);
    const storedRepairIdentity = this.db.prepare("SELECT value FROM meta WHERE key='matrix_stream_seq_repair_identity'").get()?.value || "";
    const storedClassification = this.db.prepare("SELECT value FROM meta WHERE key='classification'").get()?.value || "";
    if (
      (stored && stored !== identity) ||
      watermark > maxSeq ||
      storedRepairIdentity !== repairIdentity ||
      storedClassification !== MESSAGE_SEARCH_INDEX_CLASSIFICATION
    ) this.reset();
    else if (stored && watermark < maxSeq) this.db.prepare("DELETE FROM meta WHERE key='ready'").run();
    this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('matrix_store_identity',?)").run(identity);
    this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('matrix_stream_seq_repair_identity',?)").run(repairIdentity);
    this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('classification',?)").run(MESSAGE_SEARCH_INDEX_CLASSIFICATION);
  }

  status(term = "") {
    return { state: this.buildState, indexed: this.buildState === "ready" && indexedTerm(term) };
  }

  buildReadiness() {
    const watermark = Number(this.db.prepare("SELECT value FROM meta WHERE key='source_stream_seq'").get()?.value || 0);
    if (this.lifecycleBlocked()) return { allowed: false, reason: "lifecycle_blocked", watermark };
    if (!existsSync(this.sourcePath)) return { allowed: false, reason: "source_missing", watermark };
    const source = new Database(this.sourcePath, { readonly: true, fileMustExist: true });
    const sourceBytes = source.pragma("page_count", { simple: true }) * source.pragma("page_size", { simple: true });
    source.close();
    const fs = statfsSync(dirname(this.indexPath));
    const indexBytes = [this.indexPath, `${this.indexPath}-wal`, `${this.indexPath}-shm`]
      .reduce((total, path) => total + (existsSync(path) ? statSync(path).size : 0), 0);
    const capacity = messageSearchIndexBuildCapacity({
      sourceBytes,
      indexBytes,
      availableBytes: fs.bavail * fs.bsize,
    });
    return { ...capacity, reason: capacity.allowed ? null : "disk_blocked", watermark };
  }

  canBuild() {
    return this.buildReadiness().allowed;
  }

  scheduleRetry(reason) {
    if (this.retryTimer || this.buildState !== "building") return;
    this.logger.warn?.(`[message-search-index] build paused (${reason}); retrying in ${this.retryMs}ms`);
    this.retryTimer = this.setRetryTimer(() => {
      this.retryTimer = null;
      this.schedule();
    }, this.retryMs);
    this.retryTimer?.unref?.();
  }

  invalidateAndRetry(reason, error = null) {
    try { this.reset(); } catch (resetError) {
      this.building = true;
      this.buildState = "unavailable";
      this.logger.warn?.(`[message-search-index] build error (${reason}); invalidation failed: ${resetError.message}`);
      return;
    }
    this.logger.warn?.(`[message-search-index] build error (${reason}); cache invalidated${error ? `: ${error}` : ""}`);
    this.scheduleRetry("error");
  }

  schedule() {
    if (this.closed || this.scheduled || this.retryTimer || this.buildState === "ready") return;
    const readiness = this.buildReadiness();
    if (!readiness.allowed) {
      if (readiness.reason === "lifecycle_blocked") {
        this.building = true;
        this.buildState = "building";
        this.scheduleRetry(readiness.reason);
      } else {
        this.building = true;
        this.buildState = "unavailable";
        this.logger.warn?.(`[message-search-index] build not started (${readiness.reason}); ` +
          `watermark=${readiness.watermark} free=${readiness.availableBytes ?? "unknown"} required=${readiness.requiredFreeBytes ?? "unknown"}`);
      }
      return;
    }
    this.building = true;
    this.buildState = "building";
    this.scheduled = true;
    let worker;
    try {
      worker = this.workerFactory(new URL("./message-search-index-worker.mjs", import.meta.url), {
        workerData: { sourcePath: this.sourcePath, toolSourcePath: this.toolSourcePath, indexPath: this.indexPath },
      });
    } catch (error) {
      this.scheduled = false;
      this.invalidateAndRetry("worker_start_error", error.message);
      return;
    }
    this.worker = worker;
    let settled = false;
    const settle = (result, origin) => {
      if (settled || this.closed) return;
      settled = true;
      this.scheduled = false;
      this.worker = null;
      const reason = result?.reason || (result?.complete ? "complete" : "error");
      this.logger.info?.(`[message-search-index] worker ${origin} reason=${reason} watermark=${result?.watermark ?? "unknown"}` +
        ` free=${result?.availableBytes ?? "unknown"} required=${result?.requiredFreeBytes ?? "unknown"}`);
      if (reason === "complete") {
        this.building = false;
        this.buildState = "ready";
      } else if (reason === "lifecycle_blocked") {
        this.building = true;
        this.buildState = "building";
        this.scheduleRetry(reason);
      } else if (reason === "disk_blocked" || reason === "source_missing") {
        this.building = true;
        this.buildState = "unavailable";
      } else {
        this.invalidateAndRetry(reason, result?.error);
      }
    };
    worker.once("message", (result) => {
      settle(result, "message");
    });
    worker.once("error", (error) => settle({ reason: "error", error: error.message }, "error"));
    worker.once("exit", (code) => {
      this.logger.info?.(`[message-search-index] worker exit code=${code}`);
      if (!settled) settle({ reason: "error", error: `worker exited without a result (code ${code})` }, "exit");
    });
  }

  buildBatch() {
    const readiness = this.buildReadiness();
    if (!readiness.allowed) return { ...readiness, blocked: true, complete: false, indexed: 0 };
    const source = new Database(this.sourcePath, { readonly: true, fileMustExist: true });
    source.pragma("query_only = ON");
    const after = Number(this.db.prepare("SELECT value FROM meta WHERE key='source_stream_seq'").get()?.value || 0);
    const rows = source.prepare(`SELECT e.*, r.matrix_user_id FROM matrix_events e JOIN matrix_rooms r USING(room_id)
      WHERE e.is_state=0 AND e.stream_seq>? ORDER BY e.stream_seq LIMIT ?`).all(after, MESSAGE_SEARCH_INDEX_BATCH);
    source.close();
    const commit = this.db.transaction(() => {
      for (const row of rows) this.upsert(row, row.matrix_user_id);
      if (rows.length) this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('source_stream_seq',?)").run(String(rows.at(-1).stream_seq));
      if (rows.length < MESSAGE_SEARCH_INDEX_BATCH && !this.toolSourcePath) this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('ready','1')").run();
    });
    commit();
    if (rows.length === MESSAGE_SEARCH_INDEX_BATCH) {
      this.building = true;
      this.buildState = "building";
      return { blocked: false, complete: false, indexed: rows.length };
    }
    const tools = this.buildToolBatch();
    this.building = !tools.complete;
    this.buildState = this.building ? "building" : "ready";
    if (!this.building) this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('ready','1')").run();
    return { blocked: false, complete: !this.building, indexed: rows.length + tools.indexed };
  }

  buildToolBatch() {
    if (!this.toolSourcePath || !existsSync(this.toolSourcePath)) return { complete: true, indexed: 0 };
    const after = this.db.prepare("SELECT value FROM meta WHERE key='tool_run_watermark'").get()?.value || "";
    const tools = new Database(this.toolSourcePath, { readonly: true, fileMustExist: true });
    const runs = tools.prepare(`SELECT r.run_ref,r.source_host_session_id session_id,r.source_matrix_room_id room_id,
        r.first_retained_matrix_event_id event_id,
        group_concat(coalesce(c.tool_name,'') || ' ' || coalesce(c.body,'') || ' ' || coalesce(c.payload_json,''),'\n') search_text,
        MAX(c.created_at) created_at
      FROM tool_runs r JOIN tool_event_continuations c USING(run_ref)
      WHERE r.run_ref>? AND c.semantic_type='tool.call'
      GROUP BY r.run_ref ORDER BY r.run_ref LIMIT ?`).all(after, MESSAGE_SEARCH_INDEX_BATCH);
    tools.close();
    const source = new Database(this.sourcePath, { readonly: true, fileMustExist: true });
    const anchor = source.prepare("SELECT stream_seq,sender,origin_server_ts FROM matrix_events WHERE event_id=?");
    const commit = this.db.transaction(() => {
      for (const run of runs) {
        const position = anchor.get(run.event_id);
        if (position) this.upsertToolRun({ ...run, ...position });
      }
      if (runs.length) this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('tool_run_watermark',?)").run(runs.at(-1).run_ref);
    });
    commit();
    source.close();
    return { complete: runs.length < MESSAGE_SEARCH_INDEX_BATCH, indexed: runs.length };
  }

  upsertToolRun(run) {
    if (!run?.run_ref || !run?.room_id || !run?.search_text) return false;
    this.db.prepare("INSERT INTO rooms(room_id,human_user_id) VALUES(?,NULL) ON CONFLICT(room_id) DO NOTHING").run(run.room_id);
    const roomRef = this.db.prepare("SELECT room_ref FROM rooms WHERE room_id=?").get(run.room_id).room_ref;
    const docId = encodeMessageSearchDocId(roomRef, run.stream_seq, 3);
    const prior = this.db.prepare("SELECT doc_id FROM tool_docs WHERE run_ref=?").get(run.run_ref);
    if (prior) {
      this.db.prepare("DELETE FROM tool_fts WHERE rowid=?").run(prior.doc_id);
      this.db.prepare("DELETE FROM tool_cjk WHERE rowid=?").run(prior.doc_id);
      this.db.prepare("DELETE FROM tool_docs WHERE doc_id=?").run(prior.doc_id);
    }
    this.db.prepare("INSERT INTO tool_docs(doc_id,run_ref,session_id,room_ref,stream_seq,created_at_ms) VALUES(?,?,?,?,?,?)")
      .run(docId, run.run_ref, run.session_id, roomRef, run.stream_seq, Date.parse(run.created_at) || run.origin_server_ts);
    const body = String(run.search_text).toLowerCase();
    this.db.prepare("INSERT INTO tool_fts(rowid,search_text) VALUES(?,?)").run(docId, body);
    const cjk = cjkPairs(body);
    if (cjk.length) this.db.prepare("INSERT INTO tool_cjk(rowid,search_text) VALUES(?,?)").run(docId, cjk.join(" "));
    return true;
  }

  upsertToolRunFromSources(runRef) {
    if (!this.toolSourcePath || !existsSync(this.toolSourcePath)) return false;
    const tools = new Database(this.toolSourcePath, { readonly: true, fileMustExist: true });
    const run = tools.prepare(`SELECT r.run_ref,r.source_host_session_id session_id,r.source_matrix_room_id room_id,r.first_retained_matrix_event_id event_id,
      group_concat(coalesce(c.tool_name,'') || ' ' || coalesce(c.body,'') || ' ' || coalesce(c.payload_json,''),'\n') search_text,MAX(c.created_at) created_at
      FROM tool_runs r JOIN tool_event_continuations c USING(run_ref) WHERE r.run_ref=? AND c.semantic_type='tool.call' GROUP BY r.run_ref`).get(runRef);
    tools.close();
    if (!run) return false;
    const source = new Database(this.sourcePath, { readonly: true, fileMustExist: true });
    const position = source.prepare("SELECT stream_seq,sender,origin_server_ts FROM matrix_events WHERE event_id=?").get(run.event_id);
    source.close();
    return position ? this.upsertToolRun({ ...run, ...position }) : false;
  }

  matchingToolRuns({ roomId, searchTerm, sinceMs = null }) {
    const term = String(searchTerm).toLowerCase();
    if (!indexedTerm(term) || this.building) return null;
    const table = CJK_TWO.test(term) ? "tool_cjk" : "tool_fts";
    const params = { roomId, match: `"${term.replace(/"/g, '""')}"` };
    const since = sinceMs === null ? "" : "AND t.created_at_ms>=@sinceMs";
    if (sinceMs !== null) params.sinceMs = sinceMs;
    return this.db.prepare(`SELECT t.run_ref FROM ${table} f JOIN tool_docs t ON t.doc_id=f.rowid JOIN rooms r ON r.room_ref=t.room_ref
      WHERE ${table} MATCH @match AND r.room_id=@roomId ${since}`).all(params).map((row) => row.run_ref);
  }

  async matchingToolRunsAcrossRooms({ rooms, searchTerm, sinceMs = null, signal = null }) {
    if (this.building) return null;
    return matchingToolRunsAcrossRoomsInIndex({ db: this.db, rooms, searchTerm, sinceMs, signal, observeFtsQuery: this.observeFtsQuery });
  }

  upsert(row, humanUserId = null) {
    const category = classifyMessageSearchEvent(row, humanUserId);
    const body = indexText(row);
    if (category === null || !body) return false;
    this.statements.insertRoom.run(row.room_id, humanUserId);
    const roomRef = this.statements.roomRef.get(row.room_id).room_ref;
    const docId = encodeMessageSearchDocId(roomRef, row.stream_seq, category);
    const prior = this.statements.priorDoc.get(row.event_id);
    if (prior) {
      this.statements.deleteFts.run(prior.doc_id);
      this.statements.deleteCjk.run(prior.doc_id);
      this.statements.deleteDoc.run(prior.doc_id);
    }
    this.statements.insertDoc.run({ ...row, docId, roomRef, category });
    this.statements.insertFts.run(docId, body);
    const cjk = cjkPairs(body);
    if (cjk.length) this.statements.insertCjk.run(docId, cjk.join(" "));
    return true;
  }

  upsertLive(row, humanUserId = null) {
    if (this.buildState === "unavailable") return false;
    if (this.building) return this.upsert(row, humanUserId);
    return this.db.transaction(() => {
      const indexed = this.upsert(row, humanUserId);
      this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('source_stream_seq',?)").run(String(row.stream_seq));
      return indexed;
    })();
  }

  where({ rooms, searchTerm, sinceMs = null, sender = "anyone", floorSeq = null, beforeSeq = null }) {
    const term = String(searchTerm).toLowerCase();
    if (!indexedTerm(term) || this.building) return null;
    const params = { term, ftsTerm: `"${term.replace(/"/g, '""')}"`, pattern: `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%` };
    const roomClauses = rooms.map((room, i) => { params[`room${i}`] = room.room_id; params[`human${i}`] = room.matrix_user_id; return `(@room${i},@human${i})`; });
    const clauses = [];
    if (CJK_TWO.test(term)) clauses.push("d.doc_id IN (SELECT rowid FROM docs_cjk WHERE docs_cjk MATCH @ftsTerm)");
    else clauses.push("d.doc_id IN (SELECT rowid FROM docs_fts WHERE docs_fts MATCH @ftsTerm)");
    if (sinceMs !== null) { clauses.push("d.origin_server_ts>=@sinceMs"); params.sinceMs = sinceMs; }
    if (floorSeq !== null) { clauses.push("d.stream_seq>=@floorSeq"); params.floorSeq = floorSeq; }
    if (beforeSeq !== null) { clauses.push("d.stream_seq<@beforeSeq"); params.beforeSeq = beforeSeq; }
    if (sender === "me") clauses.push("d.sender=r.human");
    else if (sender === "agent") clauses.push("d.category=1");
    return { params, from: `WITH selected(room_id,human) AS (VALUES ${roomClauses.join(",")}) SELECT %COLUMNS% FROM docs d JOIN rooms rr ON rr.room_ref=d.room_ref JOIN selected r ON r.room_id=rr.room_id`, where: clauses.join(" AND ") };
  }

  searchGroups(input) {
    const sql = this.where(input); if (!sql) return null;
    return this.db.prepare(`${sql.from.replace("%COLUMNS%", "rr.room_id room_id,COUNT(*) hit_count,MAX(d.origin_server_ts) newest_ts")} WHERE ${sql.where} GROUP BY rr.room_id ORDER BY newest_ts DESC`).all(sql.params);
  }

  async searchAllGroups({ rooms, searchTerm, sinceMs = null, sender = "anyone", previewLimit = 3, signal = null }) {
    if (this.building) return null;
    return searchAllMessageGroupsInIndex({ db: this.db, rooms, searchTerm, sinceMs, sender, previewLimit, signal, observeFtsQuery: this.observeFtsQuery });
  }

  hydrateDocIds(docIds, signal = null) {
    if (!Array.isArray(docIds) || docIds.length === 0) return new Map();
    const readDoc = this.db.prepare("SELECT event_id FROM docs WHERE doc_id=?");
    const source = new Database(this.sourcePath, { readonly: true, fileMustExist: true });
    source.pragma("query_only = ON");
    const readEvent = source.prepare("SELECT * FROM matrix_events WHERE event_id=?");
    const events = new Map();
    for (const docId of docIds) {
      searchAborted(signal);
      const eventId = readDoc.get(docId)?.event_id;
      const row = eventId ? readEvent.get(eventId) : null;
      if (!row) continue;
      events.set(docId, {
        event_id: row.event_id, room_id: row.room_id, type: row.type, sender: row.sender,
        routec_stream_seq: row.stream_seq, origin_server_ts: row.origin_server_ts,
        content: JSON.parse(row.content_json), unsigned: JSON.parse(row.unsigned_json),
      });
    }
    source.close();
    return events;
  }

  listHits({ room, limit, ...input }) {
    const term = String(input.searchTerm).toLowerCase();
    if (!indexedTerm(term) || this.building) return null;
    const roomRef = this.db.prepare("SELECT room_ref FROM rooms WHERE room_id=?").get(room.room_id)?.room_ref;
    if (!Number.isSafeInteger(roomRef)) return [];
    const table = CJK_TWO.test(term) ? "docs_cjk" : "docs_fts";
    const floorSeq = input.floorSeq === null || input.floorSeq === undefined ? 0 : input.floorSeq;
    const beforeSeq = input.beforeSeq === null || input.beforeSeq === undefined ? Number(MAX_STREAM_SEQ) + 1 : input.beforeSeq;
    const params = {
      match: `"${term.replace(/"/g, '""')}"`,
      lower: encodeMessageSearchDocId(roomRef, floorSeq, 0),
      upper: encodeMessageSearchDocId(roomRef, beforeSeq - 1, 3),
      limit,
    };
    const clauses = [`f.rowid BETWEEN @lower AND @upper`];
    if (input.sinceMs !== null && input.sinceMs !== undefined) { clauses.push("d.origin_server_ts>=@sinceMs"); params.sinceMs = input.sinceMs; }
    if (input.sender === "me") { clauses.push("d.category=0"); }
    else if (input.sender === "agent") { clauses.push("d.category=1"); }
    this.observeFtsQuery?.("messages-page");
    const hits = this.db.prepare(`SELECT d.event_id FROM ${table} f JOIN docs d ON d.doc_id=f.rowid
      WHERE ${table} MATCH @match AND ${clauses.join(" AND ")} ORDER BY f.rowid DESC LIMIT @limit`).all(params);
    const source = new Database(this.sourcePath, { readonly: true, fileMustExist: true });
    const read = source.prepare("SELECT * FROM matrix_events WHERE event_id=?");
    const events = hits.map(({ event_id: eventId }) => read.get(eventId)).filter(Boolean).map((row) => {
      const content = JSON.parse(row.content_json);
      const semantic = content["org.oysterun.semantic.v1"] || {};
      return {
        stream_seq: row.stream_seq,
        category: row.semantic_type || semantic.semantic_type || semantic.semantic_category || null,
        event: {
        event_id: row.event_id, room_id: row.room_id, type: row.type, sender: row.sender,
        routec_stream_seq: row.stream_seq, origin_server_ts: row.origin_server_ts,
          content, unsigned: JSON.parse(row.unsigned_json),
        },
      };
    });
    source.close();
    return events;
  }
  checkpoint() { this.db.pragma("wal_checkpoint(TRUNCATE)"); }
  close() { this.closed = true; if (this.retryTimer) this.clearRetryTimer(this.retryTimer); this.retryTimer = null; this.worker?.terminate(); this.checkpoint(); this.db.close(); }
  shutdown() {
    this.shutdownSequence ??= this.runShutdown();
    return this.shutdownSequence;
  }
  async runShutdown() {
    this.closed = true;
    if (this.retryTimer) this.clearRetryTimer(this.retryTimer);
    this.retryTimer = null;
    if (this.worker) await this.worker.terminate();
    this.worker = null;
    this.checkpoint();
    this.db.close();
  }
}

export function backgroundMessageSearchIndexEnabled(env = process.env) {
  return env[MESSAGE_SEARCH_INDEX_ENV] !== "0";
}

export function createMessageSearchIndex(options, logger = console) {
  try {
    return new MessageSearchIndex(options);
  } catch (error) {
    logger.warn?.(`[message-search-index] cache unavailable; bounded search remains active: ${error.message}`);
    return {
      building: true,
      status: () => ({ state: "unavailable", indexed: false }),
      schedule() {},
      buildBatch: () => ({ blocked: true, complete: false, indexed: 0 }),
      upsert: () => false,
      upsertLive: () => false,
      searchGroups: () => null,
      searchAllGroups: async () => null,
      matchingToolRunsAcrossRooms: async () => null,
      hydrateDocIds: () => new Map(),
      listHits: () => null,
      checkpoint() {},
      close() {},
      async shutdown() {},
    };
  }
}
