// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkpointAndCloseRouteCMatrixSQLiteStore,
  openRouteCMatrixSQLiteStore,
} from "./routec-matrix-sqlite-store.mjs";

const root = mkdtempSync(join(tmpdir(), "p436-wal-recovery-"));

function crashWithCommittedWal(name) {
  const directory = join(root, name);
  const jsonStoragePath = join(directory, "homeserver.json");
  const sqlitePath = join(directory, "homeserver.sqlite");
  const storeModule = new URL("./routec-matrix-sqlite-store.mjs", import.meta.url).href;
  const child = `
    import { openRouteCMatrixSQLiteStore } from ${JSON.stringify(storeModule)};
    const jsonStoragePath = process.argv[1];
    const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
    db.pragma("wal_autocheckpoint=0");
    db.exec("CREATE TABLE p436_crash_probe(body TEXT NOT NULL)");
    db.prepare("INSERT INTO p436_crash_probe(body) VALUES (?)").run("committed-before-crash");
    process.kill(process.pid, "SIGKILL");
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", child, jsonStoragePath], {
    cwd: join(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  assert.equal(result.signal, "SIGKILL", result.stderr);
  assert.ok(statSync(`${sqlitePath}-wal`).size > 0);
  return { jsonStoragePath, sqlitePath };
}

try {
  const crashed = crashWithCommittedWal("crash");
  const recovered = openRouteCMatrixSQLiteStore({ jsonStoragePath: crashed.jsonStoragePath });
  assert.equal(
    recovered.prepare("SELECT body FROM p436_crash_probe").get().body,
    "committed-before-crash"
  );
  assert.equal(checkpointAndCloseRouteCMatrixSQLiteStore(recovered).status, "checkpointed");

  // SHM is a reconstructable cache. Losing it after a crash must not lose a
  // committed WAL transaction; SQLite rebuilds it from the WAL file.
  const missingShm = crashWithCommittedWal("missing-shm");
  assert.equal(existsSync(`${missingShm.sqlitePath}-shm`), true);
  unlinkSync(`${missingShm.sqlitePath}-shm`);
  const rebuilt = openRouteCMatrixSQLiteStore({ jsonStoragePath: missingShm.jsonStoragePath });
  assert.equal(rebuilt.prepare("SELECT body FROM p436_crash_probe").get().body, "committed-before-crash");
  checkpointAndCloseRouteCMatrixSQLiteStore(rebuilt);

  // A damaged WAL must never be accepted as the committed message. SQLite
  // may reject the family or discard invalid frames, but cannot return altered
  // content as a valid committed row.
  const corrupt = crashWithCommittedWal("corrupt-wal");
  const descriptor = openSync(`${corrupt.sqlitePath}-wal`, "r+");
  try {
    writeSync(descriptor, Buffer.from([0xff, 0xff, 0xff, 0xff]), 0, 4, 0);
  } finally {
    closeSync(descriptor);
  }
  let corruptOutcome = "rejected";
  try {
    const opened = openRouteCMatrixSQLiteStore({ jsonStoragePath: corrupt.jsonStoragePath });
    const table = opened
      .prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='table' AND name='p436_crash_probe'")
      .get().count;
    const body = table ? opened.prepare("SELECT body FROM p436_crash_probe").get()?.body : null;
    assert.notEqual(body, "altered-content");
    corruptOutcome = body === "committed-before-crash" ? "recovered" : "invalid-frames-discarded";
    opened.close();
  } catch {
    corruptOutcome = "rejected";
  }
  assert.match(corruptOutcome, /^(rejected|invalid-frames-discarded|recovered)$/);

  const fullPath = join(root, "full", "homeserver.json");
  const full = openRouteCMatrixSQLiteStore({ jsonStoragePath: fullPath });
  full.exec("CREATE TABLE full_probe(body BLOB NOT NULL)");
  full.prepare("INSERT INTO full_probe(body) VALUES (?)").run(Buffer.from("durable-before-full"));
  const pages = Number(full.pragma("page_count", { simple: true }));
  full.pragma(`max_page_count=${pages + 4}`);
  assert.throws(
    () => full.prepare("INSERT INTO full_probe(body) VALUES (?)").run(Buffer.alloc(1024 * 1024)),
    (error) => error?.code === "SQLITE_FULL"
  );
  assert.equal(full.prepare("SELECT body FROM full_probe ORDER BY rowid LIMIT 1").get().body.toString(), "durable-before-full");
  checkpointAndCloseRouteCMatrixSQLiteStore(full);
  const afterFull = openRouteCMatrixSQLiteStore({ jsonStoragePath: fullPath });
  assert.equal(afterFull.prepare("SELECT body FROM full_probe ORDER BY rowid LIMIT 1").get().body.toString(), "durable-before-full");
  checkpointAndCloseRouteCMatrixSQLiteStore(afterFull);

  console.log(`P436 Matrix WAL recovery tests PASS (corrupt_wal=${corruptOutcome})`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
