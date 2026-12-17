// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import { execFileSync, spawnSync } from "child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { fileURLToPath, pathToFileURL } from "url";

// P436 (b99d00bfa) moved the Matrix store to WAL; a previous binary still forces
// journal_mode=DELETE when it opens. The accepted contract is single-holder: the
// previous binary may open the upgraded database only after the current Host
// closed it and the rollback step checkpointed WAL and read back DELETE
// (37427ba57, sqlite-schema-compatibility.mjs). Until then it must be refused.
const PREVIOUS_ACCEPTED_REF =
  process.env.OYSTERUN_P066_PREVIOUS_ACCEPTED_REF || "c1f41a09";
const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p066-old-binary-"));
const extractionDir = mkdtempSync(join(hostServiceDir, ".p066-old-binary-"));
const configDir = join(tempRoot, "host");
const matrixDir = join(tempRoot, "matrix");
mkdirSync(configDir, { recursive: true });
mkdirSync(matrixDir, { recursive: true });
writeFileSync(join(configDir, "config.json"), `${JSON.stringify({ port: 12067 })}\n`);
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  matrixDir,
  "homeserver.db"
);

try {
  const previousSource = execFileSync(
    "git",
    [
      "show",
      `${PREVIOUS_ACCEPTED_REF}:host-service/routec-matrix-sqlite-store.mjs`,
    ],
    {
      cwd: join(hostServiceDir, ".."),
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  assert.equal(
    previousSource.includes("matrix_events_stream_seq_idx"),
    false,
    "previous accepted store source must predate P066 UNIQUE authority"
  );
  const previousStorePath = join(
    extractionDir,
    "routec-matrix-sqlite-store.mjs"
  );
  writeFileSync(previousStorePath, previousSource, "utf8");

  const {
    createRouteCMatrixRoomBinding,
  } = await import(`./matrix-room-binding.mjs?p066-old=${Date.now()}`);
  const {
    ensureRouteCMatrixRoomStorage,
    getRouteCMatrixStoragePath,
    handleRouteCMatrixStorageRequest,
  } = await import(
    `./routec-matrix-storage-adapter.mjs?p066-old=${Date.now()}`
  );
  const {
    checkpointAndCloseRouteCMatrixSQLiteStore,
    getRouteCMatrixSQLiteDeepHealth,
    getRouteCMatrixSQLiteStorageHealth,
    getRouteCMatrixSQLiteStoragePath,
    openRouteCMatrixSQLiteStore,
  } = await import("./routec-matrix-sqlite-store.mjs");
  const {
    applySqliteSchemaDowngrade,
    planSqliteSchemaDowngrade,
    resolveStartupSqliteStorePaths,
  } = await import(`./sqlite-schema-compatibility.mjs?p066-old=${Date.now()}`);

  const binding = createRouteCMatrixRoomBinding({
    session: {
      id: "p066-old-binary-session",
      sessionName: "P066 old binary compatibility",
      provider: "debug-fixture",
    },
    agentId: "p066-old-binary-agent",
  });
  ensureRouteCMatrixRoomStorage({ binding });

  async function currentSend(txnId, body) {
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
      binding.matrix_room_id
    )}/send/m.room.message/${encodeURIComponent(txnId)}`;
    return handleRouteCMatrixStorageRequest({
      req: { method: "PUT" },
      path,
      url: new URL(`http://routec.test${path}`),
      body: {
        msgtype: "m.text",
        body,
        "org.oysterun.semantic.v1": {
          semantic_type: "message.user",
          semantic_category: "message.user",
          body,
        },
      },
      binding,
    });
  }

  const first = await currentSend("p066-current-before-old", "current before old");
  assert.equal(first.status, 200);

  const runnerPath = join(extractionDir, "old-binary-runner.mjs");
  writeFileSync(
    runnerPath,
    `import * as store from ${JSON.stringify(
      pathToFileURL(previousStorePath).href
    )};
const jsonStoragePath = process.env.P066_JSON_STORAGE_PATH;
const roomId = process.env.P066_ROOM_ID;
const sender = process.env.P066_SENDER;
const mode = process.env.P066_OLD_BINARY_MODE;
const db = store.openRouteCMatrixSQLiteStore({ jsonStoragePath });
const journalMode = String(db.pragma("journal_mode", { simple: true })).toLowerCase();
const before = store.readRouteCMatrixSQLiteTimelineEvents(db, {
  roomId,
  order: "asc",
  limit: 100,
});
let writtenEventId = null;
if (mode === "read_write") {
  const nextSeq = store.readRouteCMatrixSQLiteNextStreamSeq(db);
  writtenEventId = "$p066-old-binary-write";
  const event = {
    type: "m.room.message",
    room_id: roomId,
    sender,
    content: { msgtype: "m.text", body: "previous accepted binary write" },
    event_id: writtenEventId,
    origin_server_ts: Date.now(),
    unsigned: { transaction_id: "p066-old-binary-txn" },
    routec_stream_seq: nextSeq,
  };
  store.runRouteCMatrixSQLiteTransaction(db, () => {
    store.writeRouteCMatrixSQLiteEvent(db, {
      event,
      txnKey: roomId + "\\u001f" + event.type + "\\u001f" +
        "p066-old-binary-txn",
      isState: false,
      nextStreamSeq: nextSeq + 1,
    });
  });
}
const after = store.readRouteCMatrixSQLiteTimelineEvents(db, {
  roomId,
  order: "asc",
  limit: 100,
});
const marker = db.prepare(
  "SELECT value FROM matrix_schema_meta WHERE key = 'stream_seq_unique_index_version'"
).get()?.value || null;
const uniqueIndex = db.prepare(
  "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'matrix_events_stream_seq_idx'"
).get()?.sql || null;
db.close();
console.log(JSON.stringify({
  mode,
  journal_mode: journalMode,
  before_count: before.length,
  after_count: after.length,
  written_event_id: writtenEventId,
  marker,
  unique_index_preserved: /CREATE\\s+UNIQUE\\s+INDEX/i.test(uniqueIndex || ""),
}));
`,
    "utf8"
  );

  const childEnv = {
    ...process.env,
    P066_JSON_STORAGE_PATH: getRouteCMatrixStoragePath(),
    P066_ROOM_ID: binding.matrix_room_id,
    P066_SENDER: binding.matrix_user_id,
  };
  const jsonStoragePath = getRouteCMatrixStoragePath();
  const sqlitePath = getRouteCMatrixSQLiteStoragePath(jsonStoragePath);
  const journalModeOf = (db) =>
    String(db.pragma("journal_mode", { simple: true })).toLowerCase();
  const holder = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  assert.equal(journalModeOf(holder), "wal");
  assert.ok(statSync(`${sqlitePath}-wal`).size > 0);

  // While the current Host still holds the store, the previous binary is refused
  // and neither its journal switch nor its write reaches the database.
  const refused = spawnSync(process.execPath, [runnerPath], {
    env: { ...childEnv, P066_OLD_BINARY_MODE: "read_write" },
    encoding: "utf8",
  });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /SQLITE_BUSY/);
  assert.equal(refused.stdout, "");
  assert.equal(journalModeOf(holder), "wal");
  const countEvents = (db) =>
    db.prepare("SELECT COUNT(*) AS count FROM matrix_events WHERE type = 'm.room.message'").get().count;
  assert.equal(countEvents(holder), 1);

  // The rollback plan targets the previous package, which predates WAL.
  const previousPackageRoot = join(tempRoot, "previous-package");
  mkdirSync(previousPackageRoot);
  const previousManifest = execFileSync(
    "git",
    ["show", `${PREVIOUS_ACCEPTED_REF}:host-service/package.json`],
    { cwd: join(hostServiceDir, ".."), encoding: "utf8" }
  );
  writeFileSync(join(previousPackageRoot, "package.json"), previousManifest, "utf8");
  const previousVersion = JSON.parse(previousManifest).version;
  const planRollback = () =>
    planSqliteSchemaDowngrade({
      configDir,
      env: process.env,
      sourcePackageRoot: previousPackageRoot,
      sourceVersion: previousVersion,
    });
  assert.equal(resolveStartupSqliteStorePaths(configDir).routec_matrix, sqlitePath);
  const plan = planRollback();
  assert.equal(plan.feasible, true);
  const matrixRow = plan.stores.find((row) => row.id === "routec_matrix_schema");
  assert.equal(matrixRow.journal_mode, "wal");
  assert.equal(matrixRow.journal_target, "delete");
  assert.equal(matrixRow.journal_transition_required, true);

  // The journal switch needs the only connection: with the holder open it fails
  // closed, keeps WAL, and the Host keeps the data.
  let heldFailure = null;
  try {
    applySqliteSchemaDowngrade(plan);
  } catch (error) {
    heldFailure = error;
  }
  assert.equal(heldFailure?.journal_compatibility?.status, "failed");
  assert.equal(journalModeOf(holder), "wal");
  assert.equal(countEvents(holder), 1);

  // Close first, then checkpoint and switch to DELETE, then read it back.
  const shutdown = checkpointAndCloseRouteCMatrixSQLiteStore(holder);
  assert.equal(shutdown.status, "checkpointed");
  assert.equal(shutdown.checkpoint_busy, 0);
  assert.equal(shutdown.wal_bytes, 0);
  const rollback = applySqliteSchemaDowngrade(planRollback());
  const journalStep = rollback.applied.find(
    (step) => step.id === "routec_matrix_journal_mode"
  );
  assert.equal(journalStep.from, "wal");
  assert.equal(journalStep.to, "delete");
  assert.equal(existsSync(`${sqlitePath}-wal`), false);
  assert.equal(existsSync(`${sqlitePath}-shm`), false);

  const oldWrite = JSON.parse(
    execFileSync(process.execPath, [runnerPath], {
      env: { ...childEnv, P066_OLD_BINARY_MODE: "read_write" },
      encoding: "utf8",
    }).trim()
  );
  assert.equal(oldWrite.journal_mode, "delete");
  assert.equal(oldWrite.before_count, 1);
  assert.equal(oldWrite.after_count, 2);
  assert.equal(oldWrite.written_event_id, "$p066-old-binary-write");
  assert.equal(oldWrite.marker, "1");
  assert.equal(oldWrite.unique_index_preserved, true);

  const oldReopen = JSON.parse(
    execFileSync(process.execPath, [runnerPath], {
      env: { ...childEnv, P066_OLD_BINARY_MODE: "reopen_read" },
      encoding: "utf8",
    }).trim()
  );
  assert.equal(oldReopen.journal_mode, "delete");
  assert.equal(oldReopen.before_count, 2);
  assert.equal(oldReopen.after_count, 2);
  assert.equal(oldReopen.marker, "1");
  assert.equal(oldReopen.unique_index_preserved, true);

  // Upgrading again: the current Host reopens the store and returns it to WAL.
  const reopened = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  assert.notEqual(reopened, holder);
  assert.equal(journalModeOf(reopened), "wal");
  const p066Health = getRouteCMatrixSQLiteStorageHealth({
    jsonStoragePath: getRouteCMatrixStoragePath(),
  });
  assert.equal(p066Health.sqlite_journal_mode, "wal");
  assert.equal(p066Health.storage_ready, true);
  assert.equal(p066Health.unique_index_ready, true);
  assert.equal(p066Health.next_stream_seq, 3);
  const second = await currentSend("p066-current-after-old", "current after old");
  assert.equal(second.status, 200);
  const deepHealth = getRouteCMatrixSQLiteDeepHealth({
    jsonStoragePath: getRouteCMatrixStoragePath(),
  });
  assert.equal(deepHealth.timeline_event_count, 3);
  const validationDb = new (await import("better-sqlite3")).default(sqlitePath, {
    readonly: true,
    fileMustExist: true,
  });
  const duplicate = validationDb
    .prepare(
      `SELECT stream_seq FROM matrix_events
       GROUP BY stream_seq HAVING COUNT(*) > 1 LIMIT 1`
    )
    .get();
  validationDb.close();
  assert.equal(duplicate, undefined);
  assert.equal(checkpointAndCloseRouteCMatrixSQLiteStore(reopened).status, "checkpointed");

  console.log(
    JSON.stringify(
      {
        schema_version: "routec.p066_old_binary_compatibility.v1",
        previous_accepted_ref: PREVIOUS_ACCEPTED_REF,
        database_restored: false,
        old_binary_refused_while_current_holds: true,
        journal_switch_refused_while_current_holds: true,
        rollback_journal: { from: journalStep.from, to: journalStep.to },
        old_binary_read_write_reopen: true,
        current_returned_to_wal: true,
        additive_marker_preserved: true,
        unique_index_preserved: true,
        p066_startup_validation_passed: true,
        duplicate_stream_seq: false,
      },
      null,
      2
    )
  );
  console.log("P066 Matrix old binary compatibility tests PASS");
} finally {
  rmSync(extractionDir, { recursive: true, force: true });
}
