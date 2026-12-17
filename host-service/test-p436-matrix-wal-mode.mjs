// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  checkpointAndCloseRouteCMatrixSQLiteStore,
  getRouteCMatrixSQLiteStorageHealth,
  openRouteCMatrixSQLiteReadOnlyStore,
  openRouteCMatrixSQLiteStore,
} from "./routec-matrix-sqlite-store.mjs";
import { snapshotHostStorage } from "./storage-snapshot.mjs";

const root = mkdtempSync(join(tmpdir(), "p436-matrix-wal-"));
const jsonStoragePath = join(root, "matrix.json");
const sqlitePath = join(root, "homeserver.sqlite");

try {
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  assert.equal(String(db.pragma("journal_mode", { simple: true })).toLowerCase(), "wal");
  assert.equal(Number(db.pragma("synchronous", { simple: true })), 2);
  assert.equal(Number(db.pragma("busy_timeout", { simple: true })), 5000);
  assert.equal(Number(db.pragma("wal_autocheckpoint", { simple: true })), 1000);

  db.exec("CREATE TABLE IF NOT EXISTS p436_probe(value TEXT NOT NULL)");
  const reader = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  reader.exec("BEGIN");
  reader.prepare("SELECT count(*) AS count FROM p436_probe").get();
  db.prepare("INSERT INTO p436_probe(value) VALUES (?)").run("writer-is-not-blocked-by-reader");
  assert.equal(db.prepare("SELECT count(*) AS count FROM p436_probe").get().count, 1);
  assert.equal(existsSync(`${sqlitePath}-wal`), true);
  assert.ok(statSync(`${sqlitePath}-wal`).size > 0);

  const productReader = openRouteCMatrixSQLiteReadOnlyStore({ jsonStoragePath });
  assert.equal(Number(productReader.pragma("busy_timeout", { simple: true })), 5000);
  assert.equal(productReader.prepare("SELECT count(*) AS count FROM p436_probe").get().count, 1);
  productReader.close();

  const busyCheckpoint = db.pragma("wal_checkpoint(TRUNCATE)")[0];
  assert.equal(busyCheckpoint.busy, 1);
  reader.exec("ROLLBACK");
  reader.close();

  const shutdown = checkpointAndCloseRouteCMatrixSQLiteStore(db);
  assert.equal(shutdown.status, "checkpointed");
  assert.equal(shutdown.journal_mode, "wal");
  assert.equal(shutdown.checkpoint_busy, 0);
  assert.equal(shutdown.wal_bytes, 0);

  const health = getRouteCMatrixSQLiteStorageHealth({ jsonStoragePath });
  assert.equal(health.sqlite_journal_mode, "wal");
  assert.equal(health.sqlite_synchronous, 2);
  assert.equal(health.sqlite_busy_timeout_ms, 5000);
  assert.equal(health.sqlite_wal_autocheckpoint_pages, 1000);
  assert.equal(Number.isSafeInteger(health.sqlite_wal_bytes), true);
  assert.equal(Number.isSafeInteger(health.sqlite_shm_bytes), true);

  const reopened = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  assert.equal(reopened.prepare("SELECT value FROM p436_probe").get().value, "writer-is-not-blocked-by-reader");
  reopened.close();

  // A compatibility snapshot must include commits that still live only in
  // Matrix WAL pages, without copying either live sidecar into the snapshot.
  const hostRoot = join(root, "snapshot-source");
  const snapshotRoot = join(root, "snapshot-target");
  mkdirSync(join(hostRoot, "matrix"), { recursive: true });
  const livePath = join(hostRoot, "matrix", "homeserver.sqlite");
  const live = new Database(livePath);
  live.pragma("journal_mode=WAL");
  live.pragma("wal_autocheckpoint=0");
  live.exec("CREATE TABLE messages(body TEXT NOT NULL)");
  live.prepare("INSERT INTO messages(body) VALUES (?)").run("committed-in-wal");
  assert.ok(statSync(`${livePath}-wal`).size > 0);
  snapshotHostStorage(hostRoot, snapshotRoot);
  const snappedPath = join(snapshotRoot, "matrix", "homeserver.sqlite");
  const snapped = new Database(snappedPath, { readonly: true, fileMustExist: true });
  assert.equal(snapped.prepare("SELECT body FROM messages").get().body, "committed-in-wal");
  snapped.close();
  assert.equal(existsSync(`${snappedPath}-wal`), false);
  assert.equal(existsSync(`${snappedPath}-shm`), false);
  live.close();
  console.log("P436 Matrix WAL mode tests PASS");
} finally {
  rmSync(root, { recursive: true, force: true });
}
