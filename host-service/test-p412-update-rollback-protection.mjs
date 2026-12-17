// P452: the production-isolation guard runs before any Host module is imported.
import { assertInsideTestRoot, testStorageEnv } from "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { resolveNodeNpmRuntimeIdentity, writeNodeNpmRuntimeIdentity } from "./node-npm-runtime-identity.mjs";
import {
  advanceContinuity, continuityDigest, prepareContinuity, readContinuity, recordContinuityRecovery,
  recordContinuityRestartAttempt, continuityFailure, writeContinuityAtomic,
} from "./lifecycle-continuity.mjs";
import { assessContinuityRestoreAvailability, digestContinuityPackage, retainContinuityFile } from "./lifecycle-continuity-assets.mjs";
import { snapshotServiceDefinition } from "./service-definition-migration.mjs";
import { isUpdateOperationBlocking, readUpdateOperationState, writeUpdateOperationState } from "./update-reminder-state.mjs";
import { buildHostLifecycleRecoveryPlan } from "./host-lifecycle-recovery.mjs";
import { runContinuityTransaction } from "../tool_scripts/oysterun_continuity_transaction.mjs";
import {
  CURRENT_SQLITE_JOURNAL_MODES, MATRIX_JOURNAL_RECOVERY_PROMPT, STARTUP_SQLITE_SCHEMAS, SQLITE_JOURNAL_DECLARATION_FIELD, SQLITE_OLD_READER_MODES, SQLITE_SCHEMA_DECLARATION_FIELD, applySqliteSchemaDowngrade,
  backupSqliteTablesForSchemaStep, currentSqliteSchemaVersions, minimumSqliteSchemaReaderVersion,
  planSqliteSchemaDowngrade, resolveSourceSqliteJournalSupport, resolveSourceSqliteSchemaSupport, resolveStartupSqliteStorePaths,
} from "./sqlite-schema-compatibility.mjs";
import { ensureCallbackSchemaMigration, initializeSchema } from "./routec-matrix-sqlite-store.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function readMeta(path, key) {
  const db = new Database(path, { readonly: true });
  try { return db.prepare("SELECT value FROM matrix_schema_meta WHERE key = ?").get(key)?.value ?? null; }
  finally { db.close(); }
}

// The columns the previous version (1.6.0-beta.29) writes, plus optional new ones.
function insertCallback(db, id, extra = {}) {
  const row = { callback_id: id, callback_request_idempotency_key: `key-${id}`, reply_to_message_id: `reply-${id}`,
    original_request_matrix_event_id: `$request-${id}`, source_session_id: "session-1", source_session_name: "Source",
    source_matrix_room_id: "!session-1:task", target_session_id: "session-2", target_session_name: "Target",
    target_matrix_room_id: "!session-2:task", callback_state: "delivered", delivery_kind: "callback_result",
    callback_requested: 1, created_at: "2026-10-25T00:00:00Z", updated_at: "2026-10-25T00:00:00Z", version: 1, ...extra };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO matrix_callbacks(${keys.join(", ")}) VALUES (${keys.map((key) => `@${key}`).join(", ")})`).run(row);
}

// A Matrix store migrated by this package, as a target leaves it.
function writeMatrixStore(path, { root, callbackVersion = null }) {
  // P452: never delete or create a store outside this test's own temp root.
  assertInsideTestRoot(root, path);
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  const db = new Database(path);
  try {
    initializeSchema(db);
    ensureCallbackSchemaMigration(db);
    insertCallback(db, "cb-1", { source_resend_count: 2 });
    if (callbackVersion !== null) {
      db.prepare("UPDATE matrix_schema_meta SET value = ? WHERE key = 'callback_schema_version'").run(String(callbackVersion));
    }
  } finally { db.close(); }
}

function sourcePackage(root, version, extra = {}) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "oysterun", version, ...extra }));
  return root;
}

test("P412 static check: every startup SQLite schema version declares what an older version can read", () => {
  for (const schema of STARTUP_SQLITE_SCHEMAS) {
    const text = readFileSync(join(repoRoot, schema.source_file), "utf8");
    const match = new RegExp(`(?:export )?const ${schema.source_constant} = (\\d+);`).exec(text);
    assert.ok(match, `${schema.source_file} must define ${schema.source_constant}`);
    assert.equal(Number(match[1]), schema.versions.at(-1).version,
      `${schema.id}: changing ${schema.source_constant} requires a declared entry in sqlite-schema-compatibility.mjs`);
    schema.versions.forEach((row, index) => {
      if (index === 0) return;
      assert.equal(row.version, schema.versions[index - 1].version + 1, `${schema.id} versions must be contiguous`);
      assert.ok(SQLITE_OLD_READER_MODES.includes(row.old_reader), `${schema.id} v${row.version} must declare old_reader`);
      if (row.old_reader === "restore_backup_tables") assert.ok(row.tables?.length, `${schema.id} v${row.version} must name its backup tables`);
    });
  }
  // A new versioned SQLite store must join the registry.
  const registered = new Set(STARTUP_SQLITE_SCHEMAS.map((schema) => `${schema.source_file}:${schema.source_constant}`));
  for (const name of readdirSync(join(repoRoot, "host-service")).filter((file) => file.endsWith(".mjs") && !file.startsWith("test-"))) {
    const text = readFileSync(join(repoRoot, "host-service", name), "utf8");
    if (!/from "better-sqlite3"/.test(text)) continue;
    for (const [, constant] of text.matchAll(/const ([A-Z0-9_]*(?:SCHEMA|INDEX)_VERSION) = \d+;/g)) {
      assert.ok(registered.has(`host-service/${name}:${constant}`), `host-service/${name} ${constant} is a SQLite schema version outside the P412 registry`);
    }
  }
  const rootPackage = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  assert.deepEqual(rootPackage[SQLITE_SCHEMA_DECLARATION_FIELD], currentSqliteSchemaVersions());
  assert.deepEqual(rootPackage[SQLITE_JOURNAL_DECLARATION_FIELD], CURRENT_SQLITE_JOURNAL_MODES);
  assert.match(readFileSync(join(repoRoot, "tool_scripts/package_oysterun_npm.mjs"), "utf8"),
    /\[SQLITE_SCHEMA_DECLARATION_FIELD\]: currentSqliteSchemaVersions\(\)/);
  assert.match(readFileSync(join(repoRoot, "tool_scripts/package_oysterun_npm.mjs"), "utf8"),
    /\[SQLITE_JOURNAL_DECLARATION_FIELD\]: CURRENT_SQLITE_JOURNAL_MODES/);
  assert.match(readFileSync(join(repoRoot, "tool_scripts/oysterun_npm_package_manifest.mjs"), "utf8"),
    /"host-service\/sqlite-schema-compatibility\.mjs"/);
  // The release check's target_start_failure repack stops right after this line.
  const server = readFileSync(join(repoRoot, "host-service/server.mjs"), "utf8");
  assert.equal(server.split("const callbackStore = openDurableCallbackStore(STARTUP_MATRIX_STORAGE);").length, 2);
});

test("P412 release check refuses a task root inside Host storage", async (t) => {
  const { assertTaskRootOutsideHostStorage } = await import("../tool_scripts/test_previous_release_update.mjs");
  const home = mkdtempSync(join(tmpdir(), "p412-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".oysterun"));
  assert.throws(() => assertTaskRootOutsideHostStorage(join(home, ".oysterun", "task"), home), /must not be inside/);
  assert.throws(() => assertTaskRootOutsideHostStorage(join(home, ".oysterun-stacks", "x", "task"), home), /must not be inside/);
  assert.throws(() => assertTaskRootOutsideHostStorage(join(home, ".oysterun"), home), /must not be inside/);
  assert.ok(assertTaskRootOutsideHostStorage(join(home, "OysterunTestHosts", "task"), home).endsWith("/OysterunTestHosts/task"));
});

test("P412 release check waits only for the provider model-refresh race", async () => {
  const { startSessionAfterModelRefresh } = await import("../tool_scripts/test_previous_release_update.mjs");
  let attempts = 0;
  const wait = async (label, check, timeout) => {
    assert.equal(timeout, 120_000);
    const first = await check();
    if (label === "fake model") {
      assert.equal(first, null);
      return check();
    }
    return first;
  };
  assert.equal(await startSessionAfterModelRefresh("fake model", () => {
    attempts += 1;
    if (attempts === 1) throw new Error("No available models for codex. Refresh the provider model list and retry.");
    return "session-p412";
  }, wait), "session-p412");
  await assert.rejects(
    startSessionAfterModelRefresh("other failure", () => { throw new Error("provider process exited"); }, wait),
    /provider process exited/,
  );
});

test("P412 release check protects the real home's Host storage when HOME is a task folder", async (t) => {
  const { assertTaskRootOutsideHostStorage } = await import("../tool_scripts/test_previous_release_update.mjs");
  const { homedir, userInfo } = await import("node:os");
  const taskHome = mkdtempSync(join(tmpdir(), "p412-task-home-"));
  t.after(() => rmSync(taskHome, { recursive: true, force: true }));
  const previous = process.env.HOME;
  process.env.HOME = taskHome;
  t.after(() => { process.env.HOME = previous; });
  assert.equal(homedir(), taskHome);
  const realHome = userInfo().homedir;
  assert.notEqual(realHome, taskHome);
  // Default protection covers both HOME and the account's real home; paths are only resolved.
  assert.throws(() => assertTaskRootOutsideHostStorage(join(realHome, ".oysterun", "task")), /must not be inside/);
  assert.throws(() => assertTaskRootOutsideHostStorage(join(realHome, ".oysterun-stacks", "x")), /must not be inside/);
  assert.throws(() => assertTaskRootOutsideHostStorage(join(taskHome, ".oysterun", "task")), /must not be inside/);
  assert.ok(assertTaskRootOutsideHostStorage(join(taskHome, "previous-release-update")).endsWith("/previous-release-update"));
});

test("P412 source support: published history, explicit declaration, and schemas a source never opens", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p412-support-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const beta29 = resolveSourceSqliteSchemaSupport({ sourcePackageRoot: sourcePackage(join(root, "a"), "1.6.0-beta.29") });
  assert.equal(beta29.routec_matrix_callbacks.supported, 3);
  assert.equal(beta29.routec_matrix_callbacks.basis, "release_history");
  assert.equal(resolveSourceSqliteSchemaSupport({ sourcePackageRoot: sourcePackage(join(root, "b"), "1.6.0-beta.30") }).routec_matrix_callbacks.supported, 4);
  assert.equal(resolveSourceSqliteSchemaSupport({ sourcePackageRoot: sourcePackage(join(root, "c"), "1.5.7-beta.10") }).routec_matrix_callbacks.supported, null);
  const declared = resolveSourceSqliteSchemaSupport({ sourcePackageRoot: sourcePackage(join(root, "d"), "1.6.0-beta.31",
    { [SQLITE_SCHEMA_DECLARATION_FIELD]: { routec_matrix_callbacks: 4 } }) });
  assert.deepEqual(declared.routec_matrix_callbacks, { supported: 4, basis: "declared" });
  assert.equal(declared.routec_tool_events.supported, null);
  assert.equal(minimumSqliteSchemaReaderVersion("routec_matrix_callbacks"), 3);
});

test("P436 rollback checkpoints WAL and reads back DELETE before an older Host starts", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p436-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "host");
  const env = { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db") };
  const matrix = resolveStartupSqliteStorePaths(config, env).routec_matrix;
  writeMatrixStore(matrix, { root });
  const plan = planSqliteSchemaDowngrade({ configDir: config, env,
    sourcePackageRoot: sourcePackage(join(root, "source"), "1.6.0-beta.35"), sourceVersion: "1.6.0-beta.35" });
  const journal = plan.stores.find((row) => row.id === "routec_matrix_schema");
  assert.equal(journal.journal_mode, "wal");
  assert.equal(journal.journal_target, "delete");
  assert.equal(journal.journal_transition_required, true);
  const result = applySqliteSchemaDowngrade(plan);
  assert.deepEqual(result.applied, [{
    id: "routec_matrix_journal_mode", store: "routec_matrix", from: "wal", to: "delete",
    checkpoint_busy: 0, checkpoint_log_frames: 0, checkpointed_frames: 0,
    readback_log_frames: 0, readback_checkpointed_frames: 0,
  }]);
  const oldReader = new Database(matrix, { readonly: true });
  try { assert.equal(String(oldReader.pragma("journal_mode", { simple: true })).toLowerCase(), "delete"); }
  finally { oldReader.close(); }
});

test("P436 rollback to a WAL-capable source keeps WAL without checkpoint or journal transition", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p436-journal-wal-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "host");
  const env = { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db") };
  const matrix = resolveStartupSqliteStorePaths(config, env).routec_matrix;
  writeMatrixStore(matrix, { root });
  const source = sourcePackage(join(root, "source"), "1.6.0-beta.36", {
    [SQLITE_JOURNAL_DECLARATION_FIELD]: CURRENT_SQLITE_JOURNAL_MODES,
  });
  assert.deepEqual(resolveSourceSqliteJournalSupport({ sourcePackageRoot: source }).routec_matrix,
    { modes: ["delete", "wal"], basis: "declared" });
  const plan = planSqliteSchemaDowngrade({ configDir: config, env, sourcePackageRoot: source, sourceVersion: "1.6.0-beta.36" });
  const journal = plan.stores.find((row) => row.id === "routec_matrix_schema");
  assert.equal(journal.journal_mode, "wal");
  assert.equal(journal.journal_target, "wal");
  assert.equal(journal.journal_transition_required, false);
  assert.deepEqual(applySqliteSchemaDowngrade(plan).applied, []);
  const readback = new Database(matrix, { readonly: true });
  try { assert.equal(String(readback.pragma("journal_mode", { simple: true })).toLowerCase(), "wal"); }
  finally { readback.close(); }
});

test("P436 rollback fails closed with a public recovery prompt when a WAL holder blocks checkpoint", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p436-journal-busy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "host");
  const env = { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db") };
  const matrix = resolveStartupSqliteStorePaths(config, env).routec_matrix;
  writeMatrixStore(matrix, { root });
  const plan = planSqliteSchemaDowngrade({ configDir: config, env,
    sourcePackageRoot: sourcePackage(join(root, "source"), "1.6.0-beta.35"), sourceVersion: "1.6.0-beta.35" });
  const reader = new Database(matrix, { readonly: true });
  const writer = new Database(matrix);
  try {
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) AS count FROM matrix_callbacks").get();
    writer.prepare("INSERT INTO matrix_schema_meta(key, value) VALUES (?, ?)").run("p436_busy_probe", "1");
    let failure;
    try { applySqliteSchemaDowngrade(plan); } catch (error) { failure = error; }
    assert.equal(failure?.code, "p412_journal_checkpoint_busy");
    assert.equal(failure?.journal_compatibility?.status, "failed");
    assert.equal(failure?.recovery_prompt, MATRIX_JOURNAL_RECOVERY_PROMPT);
    assert.match(failure.recovery_prompt, /oysterun service:lifecycle-status/);
    // P450 review: without a running Host the prompt stops instead of running service:restore.
    assert.match(failure.recovery_prompt, /If service:lifecycle-status prints nothing or the Host is not running, stop and report that the Host computer needs a manual fix; do not run service:restore\./);
    assert.match(failure.recovery_prompt, /oysterun service:restore/);
    assert.doesNotMatch(failure.recovery_prompt, /sqlite3|run-staged-lifecycle-recovery/);
    assert.equal(String(writer.pragma("journal_mode", { simple: true })).toLowerCase(), "wal");
  } finally {
    reader.exec("ROLLBACK");
    reader.close();
    writer.close();
  }
});

test("P412 2a: callback schema 3 -> 4 is undone by a marker revert and re-applied idempotently", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p412-marker-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "host");
  const env = { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db") };
  const matrix = resolveStartupSqliteStorePaths(config, env).routec_matrix;
  writeMatrixStore(matrix, { root });
  assert.equal(readMeta(matrix, "callback_schema_version"), "4");
  assert.deepEqual(JSON.parse(readMeta(matrix, "callback_schema_reader_compatibility")), { version: 4, min_reader: 3 });
  const plan = planSqliteSchemaDowngrade({ configDir: config, env,
    sourcePackageRoot: sourcePackage(join(root, "source"), "1.6.0-beta.29"), sourceVersion: "1.6.0-beta.29" });
  assert.equal(plan.feasible, true);
  assert.deepEqual(plan.stores.find((row) => row.id === "routec_matrix_callbacks").steps,
    [{ from: 4, to: 3, mode: "marker_revert", tables: ["matrix_callbacks"] }]);
  const result = applySqliteSchemaDowngrade(plan);
  assert.deepEqual(result.applied.map((row) => row.id), ["routec_matrix_callbacks", "routec_matrix_journal_mode"]);
  assert.equal(readMeta(matrix, "callback_schema_version"), "3");
  assert.equal(readMeta(matrix, "callback_schema_reader_compatibility"), null);
  const db = new Database(matrix);
  try {
    // The previous version writes a delivered callback without the new columns.
    insertCallback(db, "cb-2");
    ensureCallbackSchemaMigration(db);
    const rows = db.prepare("SELECT callback_id, source_resend_count, source_recovery_completed_at FROM matrix_callbacks ORDER BY callback_id").all();
    assert.deepEqual(rows.map((row) => [row.callback_id, row.source_resend_count]), [["cb-1", 2], ["cb-2", 0]]);
    assert.ok(rows.every((row) => row.source_recovery_completed_at));
  } finally { db.close(); }
  assert.equal(readMeta(matrix, "callback_schema_version"), "4");
});

test("P412 2a: a source older than an irreversible step is refused before anything changes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p412-refuse-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "host");
  const env = { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db") };
  const matrix = resolveStartupSqliteStorePaths(config, env).routec_matrix;
  writeMatrixStore(matrix, { root });
  const plan = planSqliteSchemaDowngrade({ configDir: config, env,
    sourcePackageRoot: sourcePackage(join(root, "source"), "1.6.0-beta.6"), sourceVersion: "1.6.0-beta.6" });
  assert.equal(plan.feasible, false);
  assert.equal(plan.blocked.code, "schema_step_not_reversible");
  assert.throws(() => applySqliteSchemaDowngrade(plan), /no fast recovery/);
  assert.equal(readMeta(matrix, "callback_schema_version"), "4");
  // Data from an updater newer than this one is never guessed at.
  writeMatrixStore(matrix, { root, callbackVersion: 9 });
  const newer = planSqliteSchemaDowngrade({ configDir: config, env,
    sourcePackageRoot: sourcePackage(join(root, "source2"), "1.6.0-beta.29"), sourceVersion: "1.6.0-beta.29" });
  assert.equal(newer.blocked.code, "data_newer_than_updater");
});

test("P412 2: the callback store opens newer data only when that data declares this reader compatible", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p412-reader-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "homeserver.sqlite");
  writeMatrixStore(path, { root });
  const db = new Database(path);
  try {
    const setCompatibility = (value) => db.prepare("UPDATE matrix_schema_meta SET value = ? WHERE key = 'callback_schema_reader_compatibility'").run(JSON.stringify(value));
    db.prepare("UPDATE matrix_schema_meta SET value = '5' WHERE key = 'callback_schema_version'").run();
    // The marker written for version 4 cannot vouch for version 5.
    assert.throws(() => ensureCallbackSchemaMigration(db), /callback schema 5 is newer than supported 4/);
    setCompatibility({ version: 5, min_reader: 4 });
    const opened = ensureCallbackSchemaMigration(db);
    assert.equal(opened.compatible_newer_schema, true);
    assert.equal(db.prepare("SELECT value FROM matrix_schema_meta WHERE key = 'callback_schema_version'").get().value, "5");
    setCompatibility({ version: 5, min_reader: 5 });
    assert.throws(() => ensureCallbackSchemaMigration(db), /callback schema 5 is newer than supported 4/);
    db.prepare("DELETE FROM matrix_schema_meta WHERE key = 'callback_schema_reader_compatibility'").run();
    assert.throws(() => ensureCallbackSchemaMigration(db), /callback schema 5 is newer than supported 4/);
  } finally { db.close(); }
});

test("P412 2a: a rewriting migration restores only its same-transaction table backup", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p412-backup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "host");
  const env = { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db") };
  const path = resolveStartupSqliteStorePaths(config, env).routec_matrix;
  mkdirSync(dirname(path), { recursive: true });
  const schemas = [{ id: "fixture_rewrite", store: "routec_matrix", meta_table: "matrix_schema_meta", meta_key: "fixture_version",
    versions: [{ version: 1, first_package_version: "1.6.0-beta.1" },
      { version: 2, first_package_version: null, old_reader: "restore_backup_tables", tables: ["fixture_rows"] }] }];
  const db = new Database(path);
  db.exec(`CREATE TABLE matrix_schema_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE fixture_rows(id INTEGER PRIMARY KEY, body TEXT NOT NULL);
    CREATE INDEX fixture_rows_body ON fixture_rows(body);
    INSERT INTO fixture_rows VALUES (1, 'kept'), (2, 'also kept');
    INSERT INTO matrix_schema_meta VALUES ('fixture_version', '1');
    CREATE TABLE unrelated(value TEXT); INSERT INTO unrelated VALUES ('untouched');`);
  db.transaction(() => {
    backupSqliteTablesForSchemaStep(db, { schemaId: "fixture_rewrite", fromVersion: 1, tables: ["fixture_rows"], schemas });
    db.exec("DROP TABLE fixture_rows; CREATE TABLE fixture_rows(id INTEGER PRIMARY KEY, payload_json TEXT);");
    db.exec("INSERT INTO fixture_rows VALUES (1, '{}')");
    db.prepare("UPDATE matrix_schema_meta SET value = '2' WHERE key = 'fixture_version'").run();
  })();
  assert.throws(() => backupSqliteTablesForSchemaStep(db, { schemaId: "fixture_rewrite", fromVersion: 1, tables: ["unrelated"], schemas }),
    /does not declare these backup tables/);
  db.close();
  const sourceRoot = sourcePackage(join(root, "source"), "1.6.0-beta.30");
  const plan = planSqliteSchemaDowngrade({ configDir: config, env, sourcePackageRoot: sourceRoot, sourceVersion: "1.6.0-beta.30", schemas });
  assert.equal(plan.feasible, true);
  applySqliteSchemaDowngrade(plan);
  const after = new Database(path, { readonly: true });
  try {
    assert.deepEqual(after.prepare("SELECT id, body FROM fixture_rows ORDER BY id").all(), [{ id: 1, body: "kept" }, { id: 2, body: "also kept" }]);
    assert.ok(after.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'fixture_rows_body'").get());
    assert.equal(after.prepare("SELECT value FROM matrix_schema_meta WHERE key = 'fixture_version'").get().value, "1");
    assert.equal(after.prepare("SELECT value FROM unrelated").get().value, "untouched");
    assert.equal(after.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'oysterun_backup__%'").get().n, 0);
  } finally { after.close(); }
  // Without its backup the rewrite cannot be undone.
  const db2 = new Database(path);
  db2.prepare("UPDATE matrix_schema_meta SET value = '2' WHERE key = 'fixture_version'").run();
  db2.close();
  assert.equal(planSqliteSchemaDowngrade({ configDir: config, env, sourcePackageRoot: sourceRoot, sourceVersion: "1.6.0-beta.30", schemas }).blocked.code,
    "schema_backup_missing");
});

// ---- Continuity transaction (shape of test-p233-continuity-runner.mjs) ----

const SOURCE = "1.6.0-beta.29", TARGET = "1.6.0-beta.31";

function fixture(t, { sourceVersion = SOURCE, targetVersion = TARGET, targetSessions = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p412-runner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prefix = join(root, "prefix"), active = join(prefix, "lib/node_modules/oysterun"), config = join(root, "host");
  const operationRoot = join(prefix, ".oysterun-update-p412"), previous = join(operationRoot, "previous-oysterun");
  for (const p of [join(active, "bin"), join(active, "host-service"), config, operationRoot]) mkdirSync(p, { recursive: true });
  const writePackage = (version) => writeFileSync(join(active, "package.json"), JSON.stringify({ name: "oysterun", version }));
  writeFileSync(join(active, "bin/oysterun.mjs"), "// fixture only");
  writeFileSync(join(active, "host-service/lifecycle-user-path.mjs"), "// fixture hook capability");
  writePackage(sourceVersion);
  const sourceHash = digestContinuityPackage(active);
  cpSync(active, previous, { recursive: true });
  writePackage(targetVersion);
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(config, identity);
  const definition = join(root, "task.plist"), authority = join(config, "service-definition-authority.json");
  writeFileSync(definition, "source-definition"); writeFileSync(authority, '{"source":true}');
  const snapshotPath = join(operationRoot, "service-definition-snapshot.json");
  const snapshot = snapshotServiceDefinition({ definitionPath: definition, snapshotPath });
  const targetHash = continuityDigest("target-definition");
  writeFileSync(definition, "target-definition");
  const restartPath = join(config, "restart-restore-state.json");
  writeFileSync(restartPath, JSON.stringify({ schema: "oysterun_host_restart_restore_state", version: 1,
    storage_owner: "host_config_dir_restart_restore_state_json", state: "prepared", restart_id: "fresh-restart", stack_name: "p412_unit",
    prompt_replay_policy: "never_replay_prompts_or_terminal_commands" }));
  const id = "p412-runner", path = join(config, "operation_logs", `continuity-${id}.json`);
  const sessions = [1, 2].map((n) => ({ session_id: `session-${n}`, provider: "codex", provider_resume_id: `resume-${n}`,
    provider_thread_id: `resume-${n}`, agent_id: `agent-${n}`, agent_folder: join(root, `agent-${n}`), alive: true, ready: true,
    matrix_binding_host_session_id: `session-${n}`, matrix_room_id: `!session-${n}:task`,
    adapter_resume_identity_kind: "provider_metadata", adapter_registered: true,
    history_anchors: [{ event_id: `$event-${n}`, sha256: `event-hash-${n}` }] }));
  const host = { version: sourceVersion, pid: 100, package_root: active, process_cwd: join(active, "host-service"),
    node_version: identity.node_version, runtime_identity_digest: identity.toolchain_identity_digest,
    device_id: "task-device", config_dir: config, host_folder: config, browser_root: root, port: 49412, stack: "p412_unit",
    managed_endpoint: "https://task.example", service_definition_path: definition, service_definition_sha256: snapshot.sha256 };
  prepareContinuity({ path, operationId: id, operationRoot, source: { version: sourceVersion, runtime_identity_digest: identity.toolchain_identity_digest },
    target: { version: targetVersion, runtime_identity_digest: identity.toolchain_identity_digest }, baseline: { host, sessions, captured_at: new Date().toISOString() } });
  const globalLock = join(prefix, "lib/node_modules/.package-lock.json");
  writeFileSync(globalLock, "source-lock");
  const resources = { active_package_root: active, previous_package_root: previous, failed_package_root: join(operationRoot, "failed-oysterun"),
    global_lock_path: globalLock, saved_global_lock_path: join(operationRoot, "global-package-lock.json"),
    restart_restore_state_path: restartPath, saved_pre_handoff_restart_restore_state_path: join(operationRoot, "pre-handoff-restart-restore-state.json"),
    service_definition_path: definition, service_definition_snapshot_path: snapshotPath, service_definition_authority_path: authority,
    saved_service_definition_authority_path: join(operationRoot, "service-definition-authority.json"),
    source_service_render_bundle_path: join(operationRoot, "source-service-render-bundle.json"), mutation_journal_path: join(operationRoot, "update-mutation-journal.json") };
  const receipt = readContinuity(path, id);
  writeContinuityAtomic(path, { ...receipt, restart_id: "fresh-restart", resources,
    source: { ...receipt.source, package_tree_sha256: sourceHash, definition_snapshot_digest: continuityDigest(snapshot), service_definition_sha256: snapshot.sha256 },
    target: { ...receipt.target, service_definition_sha256: targetHash },
    retained_files: { runtime_identity: retainContinuityFile(join(config, "node-npm-runtime-identity.json"), join(operationRoot, "node-npm-runtime-identity.json")),
      service_authority: retainContinuityFile(authority, resources.saved_service_definition_authority_path),
      global_lock: retainContinuityFile(globalLock, resources.saved_global_lock_path),
      fresh_restart_state: retainContinuityFile(restartPath, join(operationRoot, "restart-restore-state.pre-restart.json")) } });
  writeUpdateOperationState({ operation_id: id, continuity_path: path, status: "restart_scheduled", running: true,
    transaction_kind: "update_beta_and_restart", channel: "beta", current_version: sourceVersion, target_version: targetVersion, restart_id: "fresh-restart" }, { configDir: config });
  const args = { operation_id: id, active_package_root: active, config_dir: config, node_bin: identity.node_path,
    npm_cli: identity.npm_cli_path, identity_digest: identity.toolchain_identity_digest, stack: "p412_unit",
    health_url: "http://127.0.0.1:49412/health", restart_id: "fresh-restart" };
  let pid = 100, listenerPids = null;
  const calls = [];
  const activeVersion = () => JSON.parse(readFileSync(join(active, "package.json"))).version;
  const overrides = {
    inspectListener: () => listenerPids || (pid ? [pid] : []),
    confirmStoppedService: () => !pid,
    qualificationTimeoutMs: 3,
    runService: (command) => { calls.push(command); if (command === "service:stop") { pid = 0; return; }
      recordContinuityRestartAttempt(path, id); pid = command === "service:start" ? 300 : 200; },
    observeContinuity: async ({ origin }) => {
      const version = activeVersion();
      const seen = version === sourceVersion || !targetSessions ? sessions : targetSessions(sessions);
      return { host: { ...host, pid, version, service_definition_sha256: existsSync(definition) ? continuityDigest(readFileSync(definition)) : "absent" },
        sessions: seen, restart_state: "consumed", restart_id: "fresh-restart", restore_result: { session_restore: {
          restored: seen.map((row) => ({ session_id: row.session_id, restored_as_runtime: true, prompt_replay: false })), failed: [], skipped: [] } },
        authenticated_user_path: { pid }, route: { origin, device_id: host.device_id, operation_id: id, authenticated: true, http_status: 200 } };
    },
  };
  // P452: the store the transaction reverts is this test's own, passed explicitly;
  // it never comes from the inherited OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH.
  const env = testStorageEnv({ root, configDir: config });
  overrides.env = env;
  const matrixPath = assertInsideTestRoot(root, resolveStartupSqliteStorePaths(config, env).routec_matrix);
  return { root, path, id, active, previous, config, operationRoot, args, overrides, calls, matrixPath, sessions,
    setPid: (value) => { pid = value; }, setListeners: (value) => { listenerPids = value; }, writePackage };
}

// P659 (C25): a changed provider resume id is evidence, not a failure, so the
// later Session check that fails here is a changed Oysterun-owned field.
const changedResumeId = (sessions) => sessions.map((row) => row.session_id === "session-2"
  ? { ...row, provider_resume_id: "fresh-resume", provider_thread_id: "fresh-resume" } : row);
const changedAgentFolder = (sessions) => sessions.map((row) => row.session_id === "session-2"
  ? { ...row, agent_folder: `${row.agent_folder}-moved` } : row);

test("P659: a target whose provider rewrote a resume id completes without a failed check", async (t) => {
  const f = fixture(t, { targetSessions: changedResumeId });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const result = await runContinuityTransaction(f.args, f.overrides);
  assert.equal(result.status, "update_complete");
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.target_retention ?? null, null);
  assert.equal(receipt.first_failure ?? null, null);
  const evidence = receipt.identity_comparisons.at(-1);
  assert.equal(evidence.verdict.passed, true);
  assert.deepEqual(evidence.provider_evidence.map((row) => row.session_id), ["session-2"]);
});

test("P412 2b: a target that passed its Host check is kept when a later Session check fails", async (t) => {
  const f = fixture(t, { targetSessions: changedAgentFolder });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const result = await runContinuityTransaction(f.args, f.overrides);
  assert.deepEqual(f.calls, ["service:restart"]);
  assert.equal(result.status, "update_complete");
  const receipt = readContinuity(f.path, f.id);
  assert.equal(receipt.state, "CLEANED");
  assert.equal(receipt.target_retention.reason, "post_host_qualification_check_failed");
  assert.equal(receipt.target_retention.failed_check.check, "session_agent_folder");
  assert.equal(receipt.first_failure.code, "p233_session_agent_folder");
  assert.equal(existsSync(f.operationRoot), false);
  const operation = readUpdateOperationState({ configDir: f.config });
  assert.equal(operation.status, "update_complete");
  assert.equal(operation.final_observed_version, TARGET);
  assert.equal(operation.next_safe_action, null);
  assert.equal(operation.root_failure.check, "session_agent_folder");
  assert.match(operation.phase, /post-update check failed and was recorded \(session_agent_folder\)/);
  assert.equal(isUpdateOperationBlocking(operation), false);
});

test("P412 2b: a target that stopped after its Host check is not kept", async (t) => {
  const f = fixture(t, { targetSessions: changedAgentFolder });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const observe = f.overrides.observeContinuity;
  let failedOnce = false;
  f.overrides.observeContinuity = async (options) => {
    const seen = await observe(options);
    if (seen.host.version === TARGET && !failedOnce && readContinuity(f.path, f.id).state === "RECOVERY_REQUIRED") {
      failedOnce = true;
      f.setPid(0);
      throw Object.assign(new TypeError("fetch failed"), {});
    }
    return seen;
  };
  const result = await runContinuityTransaction(f.args, f.overrides);
  assert.equal(result.status, "rolled_back");
  assert.equal(readContinuity(f.path, f.id).target_retention, undefined);
});

test("P412 2c: a target that fails before its Host check rolls back after the SQLite fast recovery", async (t) => {
  const f = fixture(t);
  writeMatrixStore(f.matrixPath, { root: f.root });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const observe = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await observe(options);
    // The target started, migrated the store, then failed its Host identity.
    return seen.host.version === TARGET ? { ...seen, host: { ...seen.host, device_id: "other-device" } } : seen;
  };
  const result = await runContinuityTransaction(f.args, f.overrides);
  assert.equal(result.status, "rolled_back");
  assert.deepEqual(f.calls, ["service:restart", "service:stop", "service:start"]);
  assert.equal(readMeta(f.matrixPath, "callback_schema_version"), "3");
  const receipt = readContinuity(f.path, f.id);
  assert.deepEqual(receipt.schema_recovery.applied.map((row) => row.id), [
    "routec_matrix_callbacks",
    "routec_matrix_journal_mode",
  ]);
  const oldReader = new Database(f.matrixPath, { readonly: true });
  try { assert.equal(String(oldReader.pragma("journal_mode", { simple: true })).toLowerCase(), "delete"); }
  finally { oldReader.close(); }
  assert.equal(receipt.state, "ROLLED_BACK_HEALTHY");
});

test("P412 2c: a rollback the source cannot read never stops the Host and offers no Restore", async (t) => {
  const f = fixture(t, { sourceVersion: "1.6.0-beta.6" });
  writeMatrixStore(f.matrixPath, { root: f.root });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  const observe = f.overrides.observeContinuity;
  f.overrides.observeContinuity = async (options) => {
    const seen = await observe(options);
    return seen.host.version === TARGET ? { ...seen, host: { ...seen.host, device_id: "other-device" } } : seen;
  };
  await assert.rejects(runContinuityTransaction(f.args, f.overrides), /no fast recovery/);
  assert.deepEqual(f.calls, ["service:restart"]);
  assert.equal(readMeta(f.matrixPath, "callback_schema_version"), "4");
  const operation = readUpdateOperationState({ configDir: f.config });
  assert.equal(operation.status, "update_recovery_required");
  assert.equal(operation.terminal_result_status, "rollback_failed");
  assert.equal(operation.next_safe_action, null);
  assert.match(operation.phase, /was not stopped or changed/);
  const receipt = readContinuity(f.path, f.id);
  const availability = assessContinuityRestoreAvailability({ receipt, configDir: f.config, activePackageRoot: f.active, env: f.overrides.env });
  assert.equal(availability.available, false);
  assert.equal(availability.code, "p233_schema_step_not_reversible");
  const plan = buildHostLifecycleRecoveryPlan({ operation, continuityReceipt: receipt, restoreAvailability: availability });
  assert.equal(plan.user_action.kind, "export_diagnostics");
  assert.equal(plan.reason_code, "continuity_restore_unavailable");
});

function stuckLike8802(f) {
  // 8802 b9de50ce (produced by the older code): Host check passed, Session
  // check failed, the paired restore ran, the source crash-looped, and the
  // target was later reinstalled by hand.
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  recordContinuityRestartAttempt(f.path, f.id);
  advanceContinuity(f.path, f.id, "SERVICE_RESTARTED");
  advanceContinuity(f.path, f.id, "HOST_QUALIFIED", { passed: true, pid: 200 });
  recordContinuityRecovery(f.path, f.id, continuityFailure("session_qualification", "session_provider_resume_id", "Continuity identity failed session_provider_resume_id."));
  recordContinuityRecovery(f.path, f.id, new Error("canonical Oysterun service:start failed with status 1"));
  writeContinuityAtomic(f.path, { ...readContinuity(f.path, f.id), paired_restore_completed_at: new Date().toISOString() });
  mkdirSync(join(f.operationRoot, "failed-oysterun"), { recursive: true });
  writeFileSync(join(f.operationRoot, "failed-oysterun/package.json"), JSON.stringify({ name: "oysterun", version: TARGET }));
  writeUpdateOperationState({ ...readUpdateOperationState({ configDir: f.config }), status: "update_recovery_required",
    running: false, terminal_result_status: "rollback_failed", next_safe_action: "restore_and_restart" }, { configDir: f.config });
  f.setPid(23770);
}

test("P412 5: a stuck 8802-shaped operation offers no Restore when the exchange is ambiguous", (t) => {
  const f = fixture(t);
  stuckLike8802(f);
  const receipt = readContinuity(f.path, f.id);
  const availability = assessContinuityRestoreAvailability({ receipt, configDir: f.config, activePackageRoot: f.active, env: f.overrides.env });
  assert.equal(availability.code, "p233_ambiguous_active_package");
  assert.equal(buildHostLifecycleRecoveryPlan({ operation: readUpdateOperationState({ configDir: f.config }),
    continuityReceipt: receipt, restoreAvailability: availability }).user_action.kind, "export_diagnostics");
});

test("P412 2c: Restore is proved before the Host is touched (ambiguous active and failed package)", async (t) => {
  const f = fixture(t);
  stuckLike8802(f);
  await assert.rejects(runContinuityTransaction({ ...f.args, restore_before_restart: "1" }, f.overrides), /Both an active target and failed target/);
  assert.deepEqual(f.calls, []);
  assert.equal(JSON.parse(readFileSync(join(f.active, "package.json"))).version, TARGET);
  const operation = readUpdateOperationState({ configDir: f.config });
  assert.equal(operation.next_safe_action, null);
  assert.match(operation.phase, /was not stopped or changed/);
});

test("P412 5: Restore is offered only when the package exchange and data reading can finish", (t) => {
  const f = fixture(t);
  writeMatrixStore(f.matrixPath, { root: f.root });
  advanceContinuity(f.path, f.id, "PACKAGE_SWITCHED");
  recordContinuityRecovery(f.path, f.id, continuityFailure("restart", "interrupted_restart", "Interrupted restart has no proven replacement Host."));
  const receipt = readContinuity(f.path, f.id);
  const operation = { ...readUpdateOperationState({ configDir: f.config }), running: false };
  const availability = assessContinuityRestoreAvailability({ receipt, configDir: f.config, activePackageRoot: f.active, env: f.overrides.env });
  assert.deepEqual(availability, { available: true });
  assert.equal(buildHostLifecycleRecoveryPlan({ operation, continuityReceipt: receipt, restoreAvailability: availability }).user_action.kind, "restore_and_restart");
  assert.equal(buildHostLifecycleRecoveryPlan({ operation, continuityReceipt: receipt }).user_action.kind, "export_diagnostics");
});

test("P412 2c: the updater reads never-messaged evidence from the store when an older Host does not report it", async (t) => {
  const { readStoreProviderConversationEvidence } = await import("./lifecycle-continuity-runner.mjs");
  const root = mkdtempSync(join(tmpdir(), "p412-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "host");
  const env = { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "matrix/homeserver.db") };
  const path = resolveStartupSqliteStorePaths(config, env).routec_matrix;
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  initializeSchema(db);
  let seq = 0;
  const room = (id) => db.prepare(`INSERT INTO matrix_rooms(room_id, host_session_id, host_agent_id, matrix_user_id, actor_registry_version,
    actor_registry_source_of_truth, committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms)
    VALUES (?, ?, 'main', '@host:oysterun.local', 'v1', 'host', 'host', 0, '2026-10-25T00:00:00Z', 0)`).run(id, id);
  const actor = (roomId, userId, kind) => db.prepare(`INSERT INTO matrix_room_actors(room_id, actor_key, actor_kind, matrix_user_id, display_name,
    membership, browser_send_allowed, sender_source) VALUES (?, ?, ?, ?, ?, 'join', 0, 'host')`).run(roomId, `${kind}-${userId}`, kind, userId, kind);
  const event = (roomId, sender, semantic) => db.prepare(`INSERT INTO matrix_events(event_id, room_id, type, sender, stream_seq, is_state,
    origin_server_ts, semantic_type, content_json, unsigned_json) VALUES (?, ?, 'm.room.message', ?, ?, 0, 0, ?, '{}', '{}')`)
    .run(`$e${++seq}`, roomId, sender, seq, semantic);
  room("!notices:task"); actor("!notices:task", "@host:task", "host");
  event("!notices:task", "@host:task", "session_lifecycle"); event("!notices:task", "@host:task", "session_lifecycle");
  room("!typed:task"); event("!typed:task", "@owner:task", "message.user");
  room("!human:task"); actor("!human:task", "@owner:task", "human"); event("!human:task", "@owner:task", null);
  db.close();
  assert.equal(readStoreProviderConversationEvidence(config, "!notices:task", env), "none");
  assert.equal(readStoreProviderConversationEvidence(config, "!typed:task", env), "present");
  assert.equal(readStoreProviderConversationEvidence(config, "!human:task", env), "present");
  assert.equal(readStoreProviderConversationEvidence(config, "!missing:task", env), "unknown");
  assert.equal(readStoreProviderConversationEvidence(join(root, "other"), "!notices:task", { OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(root, "none/homeserver.db") }), "unknown");
});
