#!/usr/bin/env node
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { routeCMatrixAuxiliaryPath } from "./routec-matrix-storage-paths.mjs";
import { getConfigDir } from "./config.mjs";

import { createHash } from "crypto";
import Database from "better-sqlite3";
import {
  chmodSync,
  existsSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "fs";
import { homedir } from "os";
import { dirname, resolve, sep } from "path";
import { pathToFileURL } from "url";

const REPAIR_CONFIRMATION = "P066_OFFLINE_STREAM_SEQ_REPAIR";
const REPAIR_VERSION = 1;
const UNIQUE_INDEX_NAME = "matrix_events_stream_seq_idx";

function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function hashRows(rows, fields) {
  const hash = createHash("sha256");
  for (const row of rows) {
    for (const field of fields) {
      const value = row[field];
      hash.update(`${field}:${Buffer.byteLength(String(value ?? ""))}:`);
      hash.update(String(value ?? ""));
      hash.update("\0");
    }
  }
  return hash.digest("hex");
}

function assertMode0600(path, label) {
  const mode = statSync(path).mode & 0o777;
  if (mode !== 0o600) {
    throw new Error(`${label} must have mode 0600`);
  }
}

function assertOfflineRepairPath(dbPath) {
  const resolved = realpathSync(dbPath);
  const forbidden = [
    resolve(homedir(), ".oysterun", "matrix", "homeserver.sqlite"),
    resolve(homedir(), ".oysterun", "matrix", "homeserver.db"),
  ];
  for (const candidate of forbidden) {
    if (existsSync(candidate) && realpathSync(candidate) === resolved) {
      throw new Error("P066 repair refuses the live production Matrix database");
    }
  }
  const worktreeRoot = resolve(process.cwd());
  if (resolved === worktreeRoot || resolved.startsWith(`${worktreeRoot}${sep}`)) {
    throw new Error("P066 repair database must remain outside the worktree");
  }
  // A non-empty WAL is normal durable state for the Matrix store. Opening the
  // database through SQLite includes committed WAL frames in both analysis
  // and repair; rejecting it would make this offline tool unusable after P436.
  // A rollback-journal sidecar is different: it means an interrupted DELETE
  // transaction whose recovery must finish before this tool can proceed.
  for (const suffix of ["-journal"]) {
    const sidecar = `${resolved}${suffix}`;
    if (existsSync(sidecar) && statSync(sidecar).size > 0) {
      throw new Error(`P066 repair refuses active SQLite sidecar: ${suffix}`);
    }
  }
  return resolved;
}

function assertMatrixSchema(db) {
  const requiredTables = [
    "matrix_schema_meta",
    "matrix_events",
    "matrix_event_search",
    "matrix_txn_map",
  ];
  const tableExists = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?"
  );
  for (const table of requiredTables) {
    if (!tableExists.get(table)) {
      throw new Error(`P066 repair requires table ${table}`);
    }
  }
  const schemaName = db
    .prepare("SELECT value FROM matrix_schema_meta WHERE key = 'schema_name'")
    .get()?.value;
  if (schemaName !== "routec.host_owned_matrix_sqlite_storage.v1") {
    throw new Error("P066 repair refuses an incompatible Matrix schema");
  }
}

function quickCheck(db, label) {
  const rows = db.pragma("quick_check");
  if (rows.length !== 1 || rows[0].quick_check !== "ok") {
    throw new Error(`${label} failed SQLite quick_check`);
  }
}

function logicalFingerprint(db) {
  assertMatrixSchema(db);
  quickCheck(db, "P066 repair fingerprint source");
  const eventRows = db
    .prepare(
      `SELECT event_id, room_id, stream_seq, is_state
       FROM matrix_events
       ORDER BY event_id ASC`
    )
    .all();
  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM matrix_events) AS event_count,
         (SELECT COUNT(*) FROM matrix_event_search) AS search_count,
         (SELECT COUNT(*) FROM matrix_txn_map) AS txn_count,
         (SELECT value FROM matrix_schema_meta WHERE key = 'next_stream_seq')
           AS next_stream_seq`
    )
    .get();
  return {
    event_count: counts.event_count,
    search_count: counts.search_count,
    txn_count: counts.txn_count,
    next_stream_seq: Number(counts.next_stream_seq),
    event_identity_sha256: hashRows(eventRows, [
      "event_id",
      "room_id",
      "stream_seq",
      "is_state",
    ]),
  };
}

function backupIdentityMatches(target, backup) {
  return (
    target.event_count === backup.event_count &&
    target.search_count === backup.search_count &&
    target.txn_count === backup.txn_count &&
    target.next_stream_seq === backup.next_stream_seq &&
    target.event_identity_sha256 === backup.event_identity_sha256
  );
}

function listAvailableGaps(db) {
  const gaps = [];
  let previous = null;
  for (const row of db
    .prepare("SELECT DISTINCT stream_seq FROM matrix_events ORDER BY stream_seq ASC")
    .iterate()) {
    if (!Number.isSafeInteger(row.stream_seq) || row.stream_seq < 1) {
      throw new Error("P066 repair found invalid stream_seq");
    }
    if (previous !== null && row.stream_seq > previous + 1) {
      for (let candidate = previous + 1; candidate < row.stream_seq; candidate += 1) {
        gaps.push(candidate);
      }
    }
    previous = row.stream_seq;
  }
  return gaps;
}

function firstSafeGap(gaps, reserved, streamSeq, nextRoomSeq) {
  return gaps.find(
    (gap) =>
      gap > streamSeq &&
      (nextRoomSeq === null || gap < nextRoomSeq) &&
      !reserved.has(gap)
  ) ?? null;
}

function selectKeptRow(rows) {
  const immovable = rows.filter((row) => row.safe_gap === null);
  if (immovable.length > 1) {
    throw new Error(
      `P066 repair cannot preserve room ordering for duplicate stream_seq ${rows[0].stream_seq}`
    );
  }
  if (immovable.length === 1) return immovable[0];
  const timelineRows = rows.filter((row) => row.is_state === 0);
  const candidates = timelineRows.length > 0 ? timelineRows : rows;
  return [...candidates].sort(
    (left, right) =>
      left.origin_server_ts - right.origin_server_ts ||
      left.event_id.localeCompare(right.event_id)
  )[0];
}

export function analyzeRouteCMatrixStreamSeqRepair(dbPath) {
  const resolvedDbPath = assertOfflineRepairPath(dbPath);
  assertMode0600(resolvedDbPath, "P066 repair database");
  const db = new Database(resolvedDbPath, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    db.pragma("busy_timeout = 5000");
    assertMatrixSchema(db);
    quickCheck(db, "P066 repair source");
    const duplicateGroups = db
      .prepare(
        `SELECT stream_seq, COUNT(*) AS event_count
         FROM matrix_events
         GROUP BY stream_seq
         HAVING COUNT(*) > 1
         ORDER BY stream_seq ASC`
      )
      .all();
    const gaps = listAvailableGaps(db);
    const reserved = new Set();
    const eventsAtSeq = db.prepare(
      `SELECT event_id, room_id, stream_seq, is_state, origin_server_ts,
              semantic_type
       FROM matrix_events
       WHERE stream_seq = ?
       ORDER BY origin_server_ts ASC, event_id ASC`
    );
    const nextRoomSeq = db.prepare(
      `SELECT stream_seq
       FROM matrix_events
       WHERE room_id = ? AND stream_seq > ?
       ORDER BY stream_seq ASC
       LIMIT 1`
    );
    const moves = [];
    for (const group of duplicateGroups) {
      const rows = eventsAtSeq.all(group.stream_seq).map((row) => {
        const next = nextRoomSeq.get(row.room_id, row.stream_seq)?.stream_seq ?? null;
        return {
          ...row,
          next_room_seq: next,
          safe_gap: firstSafeGap(
            gaps,
            reserved,
            row.stream_seq,
            next
          ),
        };
      });
      const kept = selectKeptRow(rows);
      for (const row of rows) {
        if (row.event_id === kept.event_id) continue;
        const target = firstSafeGap(
          gaps,
          reserved,
          row.stream_seq,
          row.next_room_seq
        );
        if (target === null) {
          throw new Error(
            `P066 repair has no room-order-safe gap for duplicate stream_seq ${group.stream_seq}`
          );
        }
        reserved.add(target);
        moves.push({
          event_id: row.event_id,
          room_id: row.room_id,
          is_state: row.is_state,
          semantic_type: row.semantic_type,
          origin_server_ts: row.origin_server_ts,
          previous_stream_seq: row.stream_seq,
          repaired_stream_seq: target,
          next_room_seq: row.next_room_seq,
        });
      }
    }
    const publicMoves = moves.map((move) => ({
      event_id_hash: sha256(move.event_id),
      room_id_hash: sha256(move.room_id),
      is_state: move.is_state === 1,
      semantic_type: move.semantic_type,
      origin_server_ts: move.origin_server_ts,
      previous_stream_seq: move.previous_stream_seq,
      repaired_stream_seq: move.repaired_stream_seq,
      next_room_seq: move.next_room_seq,
      room_order_preserved:
        move.next_room_seq === null ||
        move.repaired_stream_seq < move.next_room_seq,
    }));
    return {
      schema_version: "routec.p066_stream_seq_repair_plan.v1",
      db_path_hash: sha256(resolvedDbPath),
      duplicate_group_count: duplicateGroups.length,
      duplicate_event_row_count: duplicateGroups.reduce(
        (total, group) => total + group.event_count,
        0
      ),
      move_count: moves.length,
      available_gap_count: gaps.length,
      plan_sha256: sha256(JSON.stringify(publicMoves)),
      moves: publicMoves,
      raw_moves: moves,
      content_included: false,
    };
  } finally {
    db.close();
  }
}

function assertDistinctBackup(dbPath, backupPath) {
  const resolvedBackupPath = realpathSync(backupPath);
  const dbStats = statSync(dbPath);
  const backupStats = statSync(resolvedBackupPath);
  if (dbStats.dev === backupStats.dev && dbStats.ino === backupStats.ino) {
    throw new Error("P066 repair backup must be a distinct file/inode");
  }
  assertMode0600(resolvedBackupPath, "P066 repair backup");
  return resolvedBackupPath;
}

function setMeta(db, key, value) {
  db.prepare(
    `INSERT INTO matrix_schema_meta(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, String(value));
}

export function repairRouteCMatrixStreamSeqOffline({
  dbPath,
  backupPath,
  confirmation,
  reportPath = null,
}) {
  if (confirmation !== REPAIR_CONFIRMATION) {
    throw new Error(`P066 repair requires --confirm ${REPAIR_CONFIRMATION}`);
  }
  const resolvedDbPath = assertOfflineRepairPath(dbPath);
  assertMode0600(resolvedDbPath, "P066 repair database");
  const resolvedBackupPath = assertDistinctBackup(
    resolvedDbPath,
    backupPath
  );
  const plan = analyzeRouteCMatrixStreamSeqRepair(resolvedDbPath);
  if (plan.duplicate_group_count === 0 || plan.move_count === 0) {
    throw new Error("P066 repair found no duplicate stream_seq rows to repair");
  }

  const backupDb = new Database(resolvedBackupPath, {
    readonly: true,
    fileMustExist: true,
  });
  let backupFingerprint;
  try {
    backupFingerprint = logicalFingerprint(backupDb);
  } finally {
    backupDb.close();
  }

  const db = new Database(resolvedDbPath, { fileMustExist: true });
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  const beforeFingerprint = logicalFingerprint(db);
  if (!backupIdentityMatches(beforeFingerprint, backupFingerprint)) {
    db.close();
    throw new Error(
      "P066 repair backup does not match the pre-repair event identity"
    );
  }
  const updateEvent = db.prepare(
    `UPDATE matrix_events
     SET stream_seq = ?
     WHERE event_id = ? AND stream_seq = ?`
  );
  const readSearch = db.prepare(
    "SELECT stream_seq FROM matrix_event_search WHERE event_id = ?"
  );
  const updateSearch = db.prepare(
    `UPDATE matrix_event_search
     SET stream_seq = ?
     WHERE event_id = ? AND stream_seq = ?`
  );
  const targetExists = db.prepare(
    "SELECT 1 AS ok FROM matrix_events WHERE stream_seq = ? LIMIT 1"
  );
  const apply = db.transaction(() => {
    db.exec(
      `CREATE TABLE IF NOT EXISTS matrix_stream_seq_repair_map (
         event_id TEXT PRIMARY KEY,
         previous_stream_seq INTEGER NOT NULL,
         repaired_stream_seq INTEGER NOT NULL UNIQUE,
         repaired_at TEXT NOT NULL,
         repair_version INTEGER NOT NULL,
         FOREIGN KEY(event_id) REFERENCES matrix_events(event_id) ON DELETE CASCADE
       )`
    );
    const insertRepair = db.prepare(
      `INSERT INTO matrix_stream_seq_repair_map(
         event_id, previous_stream_seq, repaired_stream_seq,
         repaired_at, repair_version
       ) VALUES (?, ?, ?, ?, ?)`
    );
    const repairedAt = new Date().toISOString();
    for (const move of plan.raw_moves) {
      if (targetExists.get(move.repaired_stream_seq)) {
        throw new Error("P066 repair target gap became occupied");
      }
      const search = readSearch.get(move.event_id);
      if (move.is_state === 0) {
        if (search?.stream_seq !== move.previous_stream_seq) {
          throw new Error("P066 repair search projection does not match event");
        }
      } else if (search !== undefined) {
        throw new Error("P066 repair state event unexpectedly has search projection");
      }
      const eventResult = updateEvent.run(
        move.repaired_stream_seq,
        move.event_id,
        move.previous_stream_seq
      );
      if (eventResult.changes !== 1) {
        throw new Error("P066 repair event update cardinality mismatch");
      }
      if (move.is_state === 0) {
        const searchResult = updateSearch.run(
          move.repaired_stream_seq,
          move.event_id,
          move.previous_stream_seq
        );
        if (searchResult.changes !== 1) {
          throw new Error("P066 repair search update cardinality mismatch");
        }
      }
      insertRepair.run(
        move.event_id,
        move.previous_stream_seq,
        move.repaired_stream_seq,
        repairedAt,
        REPAIR_VERSION
      );
    }
    setMeta(db, "stream_seq_duplicate_repair_version", REPAIR_VERSION);
    setMeta(db, "stream_seq_duplicate_repair_status", "applied_offline");
    setMeta(db, "stream_seq_duplicate_repair_move_count", plan.move_count);
    setMeta(db, "stream_seq_duplicate_repair_plan_sha256", plan.plan_sha256);
    setMeta(db, "stream_seq_duplicate_repair_at", repairedAt);
  });

  try {
    apply.exclusive();
    const remainingDuplicates = db
      .prepare(
        `SELECT COUNT(*) AS count FROM (
           SELECT stream_seq FROM matrix_events
           GROUP BY stream_seq HAVING COUNT(*) > 1
         )`
      )
      .get().count;
    if (remainingDuplicates !== 0) {
      throw new Error("P066 repair left duplicate stream_seq groups");
    }
    const integrityRows = db.pragma("integrity_check");
    const foreignKeyRows = db.pragma("foreign_key_check");
    if (integrityRows.length !== 1 || integrityRows[0].integrity_check !== "ok") {
      throw new Error("P066 repair failed SQLite integrity_check");
    }
    if (foreignKeyRows.length !== 0) {
      throw new Error("P066 repair failed SQLite foreign_key_check");
    }
    const afterFingerprint = logicalFingerprint(db);
    if (
      afterFingerprint.event_count !== beforeFingerprint.event_count ||
      afterFingerprint.search_count !== beforeFingerprint.search_count ||
      afterFingerprint.txn_count !== beforeFingerprint.txn_count ||
      afterFingerprint.next_stream_seq !== beforeFingerprint.next_stream_seq
    ) {
      throw new Error("P066 repair changed counts or next_stream_seq metadata");
    }
    const finalReportPath = resolve(
      reportPath || routeCMatrixAuxiliaryPath(getConfigDir(), resolvedDbPath, ".stream-seq-repair.json")
    );
    const report = {
      schema_version: "routec.p066_stream_seq_repair_report.v1",
      status: "applied_offline",
      repair_version: REPAIR_VERSION,
      db_path_hash: sha256(resolvedDbPath),
      backup_path_hash: sha256(resolvedBackupPath),
      backup_verified: true,
      backup_distinct_inode: true,
      duplicate_group_count_before: plan.duplicate_group_count,
      duplicate_group_count_after: 0,
      move_count: plan.move_count,
      plan_sha256: plan.plan_sha256,
      moves: plan.moves,
      event_count_preserved: true,
      search_count_preserved: true,
      txn_count_preserved: true,
      next_stream_seq_preserved: true,
      integrity_check: "ok",
      foreign_key_check_rows: 0,
      unique_index_created: false,
      unique_index_name: UNIQUE_INDEX_NAME,
      content_included: false,
    };
    writeAtomicJsonFile(finalReportPath, report);
    return { ...report, report_path: finalReportPath };
  } finally {
    db.close();
  }
}

function parseArgs(argv) {
  const options = {
    apply: false,
    dbPath: null,
    backupPath: null,
    confirmation: null,
    reportPath: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") {
      options.apply = true;
      continue;
    }
    if (["--db", "--backup", "--confirm", "--report"].includes(arg)) {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      index += 1;
      if (arg === "--db") options.dbPath = value;
      if (arg === "--backup") options.backupPath = value;
      if (arg === "--confirm") options.confirmation = value;
      if (arg === "--report") options.reportPath = value;
      continue;
    }
    throw new Error(`Unknown P066 repair argument: ${arg}`);
  }
  if (!options.dbPath) throw new Error("P066 repair requires --db");
  if (options.apply && !options.backupPath) {
    throw new Error("P066 repair --apply requires --backup");
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.apply) {
    const plan = analyzeRouteCMatrixStreamSeqRepair(options.dbPath);
    const { raw_moves: _rawMoves, ...publicPlan } = plan;
    console.log(JSON.stringify({ ...publicPlan, dry_run: true }, null, 2));
    return;
  }
  const report = repairRouteCMatrixStreamSeqOffline(options);
  console.log(JSON.stringify(report, null, 2));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(`[p066-repair] ${error?.message || error}`);
    process.exitCode = 1;
  });
}
