import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { compareOysterunSemver } from "./npm-update-policy.mjs";
import { hostStoragePath } from "./storage-layout.mjs";
import { routeCMatrixJsonStoragePath, routeCMatrixSQLiteStoragePath } from "./routec-matrix-storage-paths.mjs";

// P412: every SQLite schema marker that a Host upgrades while it starts.
// A target can migrate these before its Sessions are checked, so a rollback
// must prove that the source version can open the data it leaves behind.
//
// Each version after the first declares how an older reader is served:
// - "marker_revert": the change only adds data an older reader ignores; the
//   updater writes the previous version marker back and the next upgrade
//   re-runs the (idempotent) migration.
// - "restore_backup_tables": the migration backs up the tables it rewrites in
//   the same transaction (backupSqliteTablesForSchemaStep); the updater
//   restores them. Never a copy of the whole database.
// - "not_reversible": no fast recovery; a rollback across it is refused.
// first_package_version is the first published package that writes the
// version. Later versions are read from the source package's declaration
// (SQLITE_SCHEMA_DECLARATION_FIELD) and may leave it null.
export const SQLITE_SCHEMA_DECLARATION_FIELD = "oysterun_sqlite_schema_versions";
export const SQLITE_SCHEDULER_FORMAT_DECLARATION_FIELD = "oysterun_scheduler_schema_version";
export const DEFAULT_SCHEDULER_STORE_FORMAT = 1;
export const SQLITE_JOURNAL_DECLARATION_FIELD = "oysterun_sqlite_journal_modes";
export const CURRENT_SQLITE_JOURNAL_MODES = Object.freeze({ routec_matrix: Object.freeze(["delete", "wal"]) });
export const SQLITE_SCHEMA_BACKUP_TABLE = "oysterun_schema_downgrade_backups";
export const SQLITE_OLD_READER_MODES = Object.freeze(["marker_revert", "restore_backup_tables", "not_reversible"]);
export const MATRIX_JOURNAL_RECOVERY_PROMPT = `Continue the retained Oysterun rollback without changing databases by hand.

1. Run: oysterun service:lifecycle-status
   If service:lifecycle-status prints nothing or the Host is not running, stop and report that the Host computer needs a manual fix; do not run service:restore.
2. Confirm it reports the same retained operation_id and next_safe_action=restore_and_restart. If either differs, stop and report the status; do not start another update.
3. Run: oysterun service:restore
4. Run again: oysterun service:lifecycle-status

Success reports the same operation_id with rollback/recovery passed and next_safe_action=null. Failure keeps rollback_failed or update_recovery_required, the same operation_id, a recovery_boundary, and its next_safe_action; report those fields and stop.

Do not delete or edit any lifecycle receipt, homeserver.sqlite, homeserver.sqlite-wal, or homeserver.sqlite-shm. Do not run SQLite commands or an internal Node script.`;

export const STARTUP_SQLITE_SCHEMAS = Object.freeze([
  {
    id: "routec_matrix_schema",
    store: "routec_matrix",
    meta_table: "matrix_schema_meta",
    meta_key: "schema_version",
    source_file: "host-service/routec-matrix-sqlite-store.mjs",
    source_constant: "MATRIX_SQLITE_SCHEMA_VERSION",
    versions: [{ version: 1, first_package_version: "1.5.7-beta.4" }],
  },
  {
    id: "routec_matrix_stream_seq_index",
    store: "routec_matrix",
    meta_table: "matrix_schema_meta",
    meta_key: "stream_seq_unique_index_version",
    source_file: "host-service/routec-matrix-sqlite-store.mjs",
    source_constant: "MATRIX_STREAM_SEQ_INDEX_VERSION",
    versions: [{ version: 1, first_package_version: "1.5.7-beta.4" }],
  },
  {
    id: "routec_matrix_completed_turn_navigation_index",
    store: "routec_matrix",
    meta_table: "matrix_schema_meta",
    meta_key: "completed_turn_navigation_index_version",
    source_file: "host-service/routec-matrix-sqlite-store.mjs",
    source_constant: "MATRIX_COMPLETED_TURN_NAVIGATION_INDEX_VERSION",
    versions: [{ version: 1, first_package_version: "1.5.7-beta.15" }],
  },
  {
    id: "routec_matrix_callbacks",
    store: "routec_matrix",
    meta_table: "matrix_schema_meta",
    meta_key: "callback_schema_version",
    min_reader_meta_key: "callback_schema_reader_compatibility",
    source_file: "host-service/routec-matrix-sqlite-store.mjs",
    source_constant: "MATRIX_CALLBACK_SCHEMA_VERSION",
    versions: [
      { version: 1, first_package_version: "1.5.7-beta.15" },
      { version: 2, first_package_version: "1.5.7-beta.15", old_reader: "not_reversible" },
      { version: 3, first_package_version: "1.6.0-beta.7", old_reader: "not_reversible" },
      // Added nullable/defaulted recovery columns and backfilled only them;
      // 1.6.0-beta.29 inserts with an explicit column list.
      { version: 4, first_package_version: "1.6.0-beta.30", old_reader: "marker_revert", tables: ["matrix_callbacks"] },
    ],
  },
  {
    id: "routec_tool_events",
    store: "routec_tool_events",
    meta_table: "tool_event_store_meta",
    meta_key: "schema_version",
    source_file: "host-service/large-tool-call-store.mjs",
    source_constant: "SQLITE_SCHEMA_VERSION",
    versions: [{ version: 2, first_package_version: "1.5.7-beta.4" }],
  },
]);

const fail = (code, message) => {
  const error = new Error(message);
  error.code = `p412_${code}`;
  return error;
};

function entry(id, schemas = STARTUP_SQLITE_SCHEMAS) {
  const found = schemas.find((schema) => schema.id === id);
  if (!found) throw fail("schema_unknown", `Unknown startup SQLite schema ${id}.`);
  return found;
}

export function currentSqliteSchemaVersion(id) {
  return entry(id).versions.at(-1).version;
}

export function currentSqliteSchemaVersions() {
  return Object.fromEntries(STARTUP_SQLITE_SCHEMAS.map((schema) => [schema.id, schema.versions.at(-1).version]));
}

// The oldest reader version that can open `version` data with no fast
// recovery at all: additive steps keep every earlier reader's tables intact.
export function minimumSqliteSchemaReaderVersion(id, version = currentSqliteSchemaVersion(id)) {
  const versions = entry(id).versions;
  let reader = version;
  for (let index = versions.findIndex((row) => row.version === version); index > 0; index -= 1) {
    if (versions[index].old_reader !== "marker_revert") break;
    reader = versions[index - 1].version;
  }
  return reader;
}

export function resolveStartupSqliteStorePaths(configDir, env = process.env) {
  return {
    routec_matrix: routeCMatrixSQLiteStoragePath(routeCMatrixJsonStoragePath(configDir, env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH)),
    routec_tool_events: hostStoragePath(configDir, "routec-tool-events.sqlite"),
  };
}

// Which version of each schema the source package opens. A package that
// declares its versions is exact. An older package predates the declaration,
// so the release history above decides; a source older than a schema's first
// version never opens that schema at all.
export function resolveSourceSqliteSchemaSupport({ sourcePackageRoot, sourceVersion, schemas = STARTUP_SQLITE_SCHEMAS }) {
  const manifest = JSON.parse(readFileSync(join(sourcePackageRoot, "package.json"), "utf8"));
  const version = manifest.version || sourceVersion;
  const declared = manifest[SQLITE_SCHEMA_DECLARATION_FIELD];
  if (declared !== undefined && (!declared || typeof declared !== "object" || Array.isArray(declared))) {
    throw fail("source_declaration", "The retained source package has an invalid SQLite schema declaration.");
  }
  return Object.fromEntries(schemas.map((schema) => {
    if (declared) {
      const value = declared[schema.id];
      if (value === undefined) return [schema.id, { supported: null, basis: "declared_absent" }];
      if (!Number.isSafeInteger(value) || value < 1) throw fail("source_declaration", `The retained source declares an invalid ${schema.id} version.`);
      return [schema.id, { supported: value, basis: "declared" }];
    }
    let supported = null;
    for (const row of schema.versions) {
      const comparison = row.first_package_version ? compareOysterunSemver(version, row.first_package_version) : -1;
      if (comparison === null) throw fail("source_version", "The retained source version cannot be compared.");
      if (comparison >= 0) supported = row.version;
    }
    return [schema.id, { supported, basis: "release_history" }];
  }));
}

export function resolveSourceSqliteJournalSupport({ sourcePackageRoot }) {
  const manifest = JSON.parse(readFileSync(join(sourcePackageRoot, "package.json"), "utf8"));
  const declared = manifest[SQLITE_JOURNAL_DECLARATION_FIELD];
  // Packages before P436 have no declaration and use rollback journaling.
  if (declared === undefined) return { routec_matrix: { modes: ["delete"], basis: "legacy_default" } };
  if (!declared || typeof declared !== "object" || Array.isArray(declared)) {
    throw fail("source_journal_declaration", "The retained source package has an invalid SQLite journal declaration.");
  }
  const modes = declared.routec_matrix;
  if (!Array.isArray(modes) || !modes.length || modes.some((mode) => !["delete", "wal"].includes(mode)) || new Set(modes).size !== modes.length) {
    throw fail("source_journal_declaration", "The retained source declares invalid routec_matrix journal modes.");
  }
  return { routec_matrix: { modes: [...modes], basis: "declared" } };
}

function openReadOnly(path) {
  return new Database(path, { readonly: true, fileMustExist: true });
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function readMarker(db, schema) {
  if (!tableExists(db, schema.meta_table)) return null;
  const raw = db.prepare(`SELECT value FROM ${schema.meta_table} WHERE key = ?`).get(schema.meta_key)?.value;
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw fail("marker_corrupt", `${schema.id} has a corrupt version marker.`);
  return value;
}

function readBackupRows(db, schemaId, fromVersion) {
  if (!tableExists(db, SQLITE_SCHEMA_BACKUP_TABLE)) return [];
  return db.prepare(`SELECT * FROM ${SQLITE_SCHEMA_BACKUP_TABLE} WHERE schema_id = ? AND from_version = ?`).all(schemaId, fromVersion);
}

// Read-only: which downgrade steps would let the source open every startup
// SQLite store as it is now. The data stays unchanged; nothing is stopped.
export function planSqliteSchemaDowngrade({ configDir, sourcePackageRoot, sourceVersion, env = process.env, schemas = STARTUP_SQLITE_SCHEMAS }) {
  const support = resolveSourceSqliteSchemaSupport({ sourcePackageRoot, sourceVersion, schemas });
  const journalSupport = resolveSourceSqliteJournalSupport({ sourcePackageRoot });
  const paths = resolveStartupSqliteStorePaths(configDir, env);
  const stores = [];
  let blocked = null;
  const handles = new Map();
  try {
    for (const schema of schemas) {
      const path = paths[schema.store];
      const supported = support[schema.id].supported;
      if (!existsSync(path)) { stores.push({ id: schema.id, path, current: null, supported, steps: [] }); continue; }
      if (!handles.has(path)) handles.set(path, openReadOnly(path));
      const db = handles.get(path);
      const current = readMarker(db, schema);
      const journalMode = schema.store === "routec_matrix"
        ? String(db.pragma("journal_mode", { simple: true })).toLowerCase()
        : null;
      const sourceSupportsWal = journalSupport.routec_matrix.modes.includes("wal");
      const journalTarget = schema.store === "routec_matrix" ? (sourceSupportsWal ? journalMode : "delete") : null;
      const row = { id: schema.id, path, current, supported, steps: [],
        journal_mode: journalMode,
        journal_target: journalTarget,
        journal_support_basis: schema.store === "routec_matrix" ? journalSupport.routec_matrix.basis : null,
        journal_transition_required: schema.store === "routec_matrix" && journalMode === "wal" && !sourceSupportsWal,
        meta_table: schema.meta_table, meta_key: schema.meta_key, min_reader_meta_key: schema.min_reader_meta_key || null };
      stores.push(row);
      // An unversioned store, a schema the source never opens, or data the
      // source already supports needs no recovery.
      if (current === null || supported === null || current <= supported) continue;
      if (current > schema.versions.at(-1).version) {
        blocked ||= { id: schema.id, code: "data_newer_than_updater", message: `${schema.id} version ${current} is newer than this updater knows.` };
        continue;
      }
      for (let version = current; version > supported; version -= 1) {
        const declared = schema.versions.find((candidate) => candidate.version === version);
        const previous = schema.versions.find((candidate) => candidate.version === version - 1);
        if (!declared || !previous || !SQLITE_OLD_READER_MODES.includes(declared.old_reader) || declared.old_reader === "not_reversible") {
          blocked ||= { id: schema.id, code: "schema_step_not_reversible", message: `${schema.id} ${version - 1} -> ${version} has no fast recovery for the source version.` };
          break;
        }
        if (declared.old_reader === "restore_backup_tables") {
          const backups = readBackupRows(db, schema.id, version - 1);
          const tables = declared.tables || [];
          if (!tables.length || tables.some((table) => !backups.some((backup) => backup.table_name === table && tableExists(db, backup.backup_table)))) {
            blocked ||= { id: schema.id, code: "schema_backup_missing", message: `${schema.id} ${version - 1} -> ${version} has no retained table backup.` };
            break;
          }
        }
        row.steps.push({ from: version, to: version - 1, mode: declared.old_reader, tables: declared.tables || [] });
      }
    }
  } finally {
    for (const db of handles.values()) db.close();
  }
  return { feasible: !blocked, blocked, source_version: sourceVersion, support, stores };
}

function setMarker(db, schema, value) {
  db.prepare(`UPDATE ${schema.meta_table} SET value = ? WHERE key = ?`).run(String(value), schema.meta_key);
  if (schema.min_reader_meta_key) {
    db.prepare(`DELETE FROM ${schema.meta_table} WHERE key = ?`).run(schema.min_reader_meta_key);
  }
}

function restoreBackupTables(db, schemaId, fromVersion, tables) {
  for (const table of tables) {
    const backup = readBackupRows(db, schemaId, fromVersion).find((row) => row.table_name === table);
    if (!backup || !tableExists(db, backup.backup_table)) throw fail("schema_backup_missing", `${schemaId} backup for ${table} is missing.`);
    db.exec(`DROP TABLE IF EXISTS "${table}"`);
    db.exec(backup.table_sql);
    db.exec(`INSERT INTO "${table}" SELECT * FROM "${backup.backup_table}"`);
    for (const sql of JSON.parse(backup.index_sql_json)) db.exec(sql);
    db.exec(`DROP TABLE "${backup.backup_table}"`);
    db.prepare(`DELETE FROM ${SQLITE_SCHEMA_BACKUP_TABLE} WHERE schema_id = ? AND from_version = ? AND table_name = ?`).run(schemaId, fromVersion, table);
  }
}

// Runs only while no Host holds the stores (after the target is stopped and
// before the source starts). Each store changes in one transaction and only
// if its marker still equals the planned value.
export function applySqliteSchemaDowngrade(plan) {
  if (!plan?.feasible) throw fail("schema_downgrade_unplanned", plan?.blocked?.message || "No feasible SQLite downgrade plan.");
  const applied = [];
  const byPath = new Map();
  for (const row of plan.stores) if (row.steps.length || row.journal_transition_required) {
    byPath.set(row.path, [...(byPath.get(row.path) || []), row]);
  }
  for (const [path, rows] of byPath) {
    const db = new Database(path, { fileMustExist: true });
    try {
      db.pragma("busy_timeout = 5000");
      const journalRow = rows.find((row) => row.journal_transition_required);
      let journal = null;
      if (journalRow) {
        try {
          const before = String(db.pragma("journal_mode", { simple: true })).toLowerCase();
          if (before !== "wal") throw fail("journal_mode_changed", `routec_matrix journal mode changed from planned WAL to ${before}.`);
          const checkpoint = db.pragma("wal_checkpoint(TRUNCATE)")[0];
          if (!checkpoint || checkpoint.busy !== 0) throw fail("journal_checkpoint_busy", "routec_matrix WAL checkpoint could not finish because a database holder is still active.");
          const checkpointReadback = db.pragma("wal_checkpoint(PASSIVE)")[0];
          if (!checkpointReadback || checkpointReadback.busy !== 0 || checkpointReadback.log !== checkpointReadback.checkpointed) {
            throw fail("journal_checkpoint_readback", "routec_matrix WAL checkpoint read back did not prove every frame durable in the main database.");
          }
          const switched = String(db.pragma("journal_mode = DELETE", { simple: true })).toLowerCase();
          const readback = String(db.pragma("journal_mode", { simple: true })).toLowerCase();
          if (switched !== "delete" || readback !== "delete") throw fail("journal_delete_readback", "routec_matrix did not read back DELETE journal mode.");
          journal = {
            store: "routec_matrix",
            from: before,
            to: readback,
            checkpoint_busy: checkpoint.busy,
            checkpoint_log_frames: checkpoint.log,
            checkpointed_frames: checkpoint.checkpointed,
            readback_log_frames: checkpointReadback.log,
            readback_checkpointed_frames: checkpointReadback.checkpointed,
          };
        } catch (error) {
          error.recovery_prompt = MATRIX_JOURNAL_RECOVERY_PROMPT;
          error.journal_compatibility = {
            store: "routec_matrix",
            status: "failed",
            code: error.code || "p436_journal_compatibility_failed",
            reason: error.message,
          };
          throw error;
        }
      }
      db.transaction(() => {
        for (const row of rows) {
          if (!row.steps.length) continue;
          const schema = { id: row.id, meta_table: row.meta_table, meta_key: row.meta_key, min_reader_meta_key: row.min_reader_meta_key };
          if (readMarker(db, schema) !== row.current) throw fail("schema_marker_changed", `${row.id} changed after the downgrade was planned.`);
          for (const step of row.steps) {
            if (step.mode === "restore_backup_tables") restoreBackupTables(db, row.id, step.to, step.tables);
            setMarker(db, schema, step.to);
          }
          applied.push({ id: row.id, from: row.current, to: row.steps.at(-1).to, modes: row.steps.map((step) => step.mode) });
        }
      }).immediate();
      if (journal) applied.push({ id: "routec_matrix_journal_mode", ...journal });
    } finally {
      db.close();
    }
  }
  return { applied, at: new Date().toISOString() };
}

// For a future "restore_backup_tables" step: call inside the migration's
// transaction, before the tables change. Keeps the exact table/index SQL so
// the restore rebuilds the source shape. Only the named tables are copied.
export function backupSqliteTablesForSchemaStep(db, { schemaId, fromVersion, tables, schemas = STARTUP_SQLITE_SCHEMAS }) {
  const declared = entry(schemaId, schemas).versions.find((row) => row.version === fromVersion + 1);
  if (declared?.old_reader !== "restore_backup_tables" || JSON.stringify(declared.tables) !== JSON.stringify(tables)) {
    throw fail("schema_backup_undeclared", `${schemaId} ${fromVersion} -> ${fromVersion + 1} does not declare these backup tables.`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS ${SQLITE_SCHEMA_BACKUP_TABLE} (
    schema_id TEXT NOT NULL, from_version INTEGER NOT NULL, table_name TEXT NOT NULL,
    backup_table TEXT NOT NULL, table_sql TEXT NOT NULL, index_sql_json TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(schema_id, from_version, table_name))`);
  for (const table of tables) {
    const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql;
    if (!tableSql) throw fail("schema_backup_table", `${table} does not exist.`);
    const indexSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table).map((row) => row.sql);
    const backupTable = `oysterun_backup__${schemaId}__v${fromVersion}__${table}`;
    db.exec(`DROP TABLE IF EXISTS "${backupTable}"`);
    db.exec(`CREATE TABLE "${backupTable}" AS SELECT * FROM "${table}"`);
    db.prepare(`INSERT OR REPLACE INTO ${SQLITE_SCHEMA_BACKUP_TABLE} VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(schemaId, fromVersion, table, backupTable, tableSql, JSON.stringify(indexSql), new Date().toISOString());
  }
}

// After an update is kept, its table backups are no longer a rollback path.
export function dropSqliteSchemaDowngradeBackups({ configDir, env = process.env }) {
  const dropped = [];
  for (const path of new Set(Object.values(resolveStartupSqliteStorePaths(configDir, env)))) {
    if (!existsSync(path)) continue;
    const db = new Database(path, { fileMustExist: true });
    try {
      if (!tableExists(db, SQLITE_SCHEMA_BACKUP_TABLE)) continue;
      db.pragma("busy_timeout = 5000");
      db.transaction(() => {
        for (const row of db.prepare(`SELECT backup_table FROM ${SQLITE_SCHEMA_BACKUP_TABLE}`).all()) {
          db.exec(`DROP TABLE IF EXISTS "${row.backup_table}"`);
          dropped.push(row.backup_table);
        }
        db.exec(`DROP TABLE ${SQLITE_SCHEMA_BACKUP_TABLE}`);
      }).immediate();
    } finally {
      db.close();
    }
  }
  return dropped;
}

// P879 §06.5: Verify oysterun.sqlite (Scheduler store) can be safely read & written
// by the target rollback version before downgrading. Refuses unsafe rollback when a
// newer Core wrote incompatible Scheduler schema versions or unknown task kinds.
const KNOWN_SCHEDULER_KINDS_V1 = new Set(["once", "interval", "daily", "weekly", "cron", "loop"]);
const KNOWN_SCHEDULER_STATUSES_V1 = new Set(["draft", "active", "paused", "stopped", "failed"]);

export function inspectSchedulerSqliteRollbackCompatibility({
  configDir,
  sourcePackageRoot,
  env = process.env,
} = {}) {
  const dbPath = existsSync(join(configDir, "oysterun.sqlite"))
    ? join(configDir, "oysterun.sqlite")
    : hostStoragePath(configDir, "oysterun.sqlite");
  if (!existsSync(dbPath)) {
    return { feasible: true, blocked: null, path: dbPath, present: false };
  }
  let sourceSupportedVersion = DEFAULT_SCHEDULER_STORE_FORMAT;
  try {
    const manifest = JSON.parse(readFileSync(join(sourcePackageRoot, "package.json"), "utf8"));
    const declared = manifest?.[SQLITE_SCHEDULER_FORMAT_DECLARATION_FIELD];
    if (Number.isSafeInteger(declared) && declared >= 1) {
      sourceSupportedVersion = declared;
    }
  } catch {
    // Legacy source without explicit declaration defaults to v1.
  }

  let db;
  try {
    db = openReadOnly(dbPath);
    const userVersion = Number(db.pragma("user_version", { simple: true }) || 0);
    let currentSchemaVersion = userVersion > 0 ? userVersion : 1;
    if (tableExists(db, "scheduler_schema_meta")) {
      const raw = db.prepare("SELECT value FROM scheduler_schema_meta WHERE key = 'schema_version'").get()?.value;
      const parsed = Number(raw);
      if (Number.isSafeInteger(parsed) && parsed >= 1) {
        currentSchemaVersion = Math.max(currentSchemaVersion, parsed);
      }
    }
    if (currentSchemaVersion > sourceSupportedVersion) {
      return {
        feasible: false,
        blocked: {
          id: "oysterun_scheduler",
          code: "scheduler_schema_newer_than_source",
          message: `oysterun.sqlite Scheduler schema version ${currentSchemaVersion} cannot be safely opened by rollback target (supports v${sourceSupportedVersion}).`,
        },
        path: dbPath,
        present: true,
        current_version: currentSchemaVersion,
        source_supported_version: sourceSupportedVersion,
      };
    }
    if (tableExists(db, "schedules")) {
      const kinds = db.prepare("SELECT DISTINCT schedule_kind FROM schedules").all().map((r) => String(r.schedule_kind || ""));
      const unknownKind = kinds.find((k) => k && !KNOWN_SCHEDULER_KINDS_V1.has(k));
      if (unknownKind && sourceSupportedVersion <= 1) {
        return {
          feasible: false,
          blocked: {
            id: "oysterun_scheduler",
            code: "scheduler_unknown_kind_for_source",
            message: `oysterun.sqlite contains newer schedule_kind "${unknownKind}" unsupported by rollback target.`,
          },
          path: dbPath,
          present: true,
          current_version: currentSchemaVersion,
          source_supported_version: sourceSupportedVersion,
        };
      }
      const statuses = db.prepare("SELECT DISTINCT status FROM schedules").all().map((r) => String(r.status || ""));
      const unknownStatus = statuses.find((s) => s && !KNOWN_SCHEDULER_STATUSES_V1.has(s));
      if (unknownStatus && sourceSupportedVersion <= 1) {
        return {
          feasible: false,
          blocked: {
            id: "oysterun_scheduler",
            code: "scheduler_unknown_status_for_source",
            message: `oysterun.sqlite contains newer schedule status "${unknownStatus}" unsupported by rollback target.`,
          },
          path: dbPath,
          present: true,
          current_version: currentSchemaVersion,
          source_supported_version: sourceSupportedVersion,
        };
      }
    }
    return {
      feasible: true,
      blocked: null,
      path: dbPath,
      present: true,
      current_version: currentSchemaVersion,
      source_supported_version: sourceSupportedVersion,
    };
  } catch (err) {
    return {
      feasible: false,
      blocked: {
        id: "oysterun_scheduler",
        code: "scheduler_sqlite_unreadable",
        message: `oysterun.sqlite could not be verified for safe rollback: ${err.message}`,
      },
      path: dbPath,
      present: true,
    };
  } finally {
    if (db) db.close();
  }
}
