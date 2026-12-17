// P338: an update whose storage migration outlasts the runner lease is not
// killed, and the migration's per-file, hash and database costs stay bounded.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import Database from "better-sqlite3";
import {
  lifecycleRunnerIsAlive,
  lifecycleRunnerLockMetadata,
  lifecycleRunnerLockPath,
  shouldRequireUpdateOperationRecovery,
} from "./update-reminder-state.mjs";
import { acquireStorageLock } from "./storage-lock.mjs";
import {
  migrateHostStorage,
  rollbackHostStorage,
} from "./storage-migration.mjs";
import {
  STORAGE_JOURNAL,
  STORAGE_MANIFEST,
  STORAGE_PROGRESS,
  resolveHostStorage,
  hostStoragePath,
} from "./storage-layout.mjs";
import { hashStorageFile, writeAtomicJsonFile, writeAtomicTextFile } from "./atomic-file.mjs";
import {
  rebindStorageDatabase,
  storageReferenceMarkers,
} from "./storage-database.mjs";
import {
  rebindStorageObject,
  isStorageReferenceKey,
} from "./storage-references.mjs";

const binding = { stack: "p338-fixture", port: 18338, host_role: "isolated_unit_fixture" };
const quiet = () => {};
const migrate = (root, extra = {}) =>
  migrateHostStorage(root, { assertQuiescent: quiet, binding, ...extra });
function fixture(t, prefix = "oysterun-p338-") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function legacy(root) {
  writeAtomicJsonFile(join(root, "config.json"), { port: 18338, dashboard_user: "synthetic" });
  writeAtomicJsonFile(join(root, "cloud_identity.json"), { device_id: "synthetic", device_token: "synthetic-not-live" });
}
const running = (overrides = {}) => ({
  operation_id: "p338-operation",
  status: "restart_scheduled",
  running: true,
  runner_lease_expires_at: "2026-10-18T03:46:38.000Z",
  ...overrides,
});
const leaseMs = Date.parse("2026-10-18T03:46:38.000Z");

// ---------------------------------------------------------------- lease

test("an expired lease requires recovery only when the runner is not proven alive", () => {
  const operation = running();
  assert.equal(shouldRequireUpdateOperationRecovery(operation, { nowMs: leaseMs - 1 }), false);
  assert.equal(shouldRequireUpdateOperationRecovery(operation, { nowMs: leaseMs }), true);
  let probes = 0;
  const alive = () => (probes++, true);
  assert.equal(shouldRequireUpdateOperationRecovery(operation, { nowMs: leaseMs - 1, isRunnerAlive: alive }), false);
  assert.equal(probes, 0, "a valid lease never probes the runner");
  // 03:54:49.8Z in the beta.23 incident: 8 minutes after expiry, runner alive.
  assert.equal(
    shouldRequireUpdateOperationRecovery(operation, { nowMs: Date.parse("2026-10-18T03:54:49.806Z"), isRunnerAlive: alive }),
    false
  );
  assert.equal(shouldRequireUpdateOperationRecovery(operation, { nowMs: leaseMs, isRunnerAlive: () => false }), true);
  assert.equal(
    shouldRequireUpdateOperationRecovery({ ...operation, status: "update_complete", running: false }, { nowMs: leaseMs }),
    false
  );
});

test("the server's lease reconciliation passes the exact runner-lock liveness", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(
    server,
    // P450: plus this Host's own in-process preparation (install), which
    // test-p450-lifecycle-result.mjs bounds to the preparation statuses.
    /shouldRequireUpdateOperationRecovery\(operation, \{\s*isRunnerAlive: \(\) => lifecycleRunnerIsAlive\(getConfigDir\(\), operation\.operation_id\) \|\|\s*isLifecycleOwnedByThisHostBeforeRunner\(operation\),\s*\}\)/
  );
  const runner = readFileSync(new URL("../tool_scripts/oysterun_continuity_transaction.mjs", import.meta.url), "utf8");
  assert.match(runner, /acquireStorageLock\(lifecycleRunnerLockPath\(root, operationId\), \{ metadata: lifecycleRunnerLockMetadata\(\) \}\)/);
});

function holdRunnerLock(configDir, operationId) {
  const lockModule = new URL("./storage-lock.mjs", import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {acquireStorageLock} from ${JSON.stringify(lockModule)};acquireStorageLock(process.argv[1]);process.stdout.write("held\\n");setInterval(()=>{},1000);`,
      lifecycleRunnerLockPath(configDir, operationId),
    ],
    { stdio: ["ignore", "pipe", "inherit"] }
  );
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout.once("data", () => resolve(child));
  });
}

test("a live runner that waits through a migration longer than the lease is never marked for recovery; a killed runner is, at its lease bound", async (t) => {
  const config = fixture(t);
  const id = "p338-operation";
  const runner = await holdRunnerLock(config, id);
  t.after(() => runner.kill("SIGKILL"));
  const operation = running({ runner_lease_expires_at: new Date(leaseMs).toISOString() });
  const decide = (nowMs) =>
    shouldRequireUpdateOperationRecovery(operation, { nowMs, isRunnerAlive: () => lifecycleRunnerIsAlive(config, id) });
  // Fake clock: one progress step per minute for a 13-minute migration.
  for (let minute = 0; minute <= 13; minute++)
    assert.equal(decide(leaseMs - 5 * 60_000 + minute * 60_000), false, `minute ${minute}`);
  runner.kill("SIGKILL");
  await new Promise((resolve) => runner.once("exit", resolve));
  assert.equal(lifecycleRunnerIsAlive(config, id), false);
  assert.equal(decide(leaseMs - 1), false, "a lease that has not expired is still honored");
  assert.equal(decide(leaseMs), true, "a stopped runner is recovered once its lease expires");
});

test("runner liveness requires the exact lock owner identity", (t) => {
  const config = fixture(t);
  const id = "p338-identity";
  assert.equal(lifecycleRunnerIsAlive(config, id), false, "no lock");
  const release = acquireStorageLock(lifecycleRunnerLockPath(config, id));
  assert.equal(lifecycleRunnerIsAlive(config, id), true, "this live process owns it");
  release();
  mkdirSync(join(config, "runtime/locks"), { recursive: true });
  const path = lifecycleRunnerLockPath(config, id);
  writeFileSync(path, JSON.stringify({ pid: process.pid, start: "another birth", id: "x", process_start_encoding: "ps_lstart_C_v1" }));
  assert.equal(lifecycleRunnerIsAlive(config, id), false, "reused PID");
  writeFileSync(path, JSON.stringify({ pid: process.pid, start: "unknown", id: "x" }));
  assert.equal(lifecycleRunnerIsAlive(config, id), false, "unverifiable encoding");
  writeFileSync(path, "{");
  assert.equal(lifecycleRunnerIsAlive(config, id), false, "unreadable record");
  assert.equal(lifecycleRunnerIsAlive(config, "../escape"), false, "invalid identity");
});

// ------------------------------------------------------- progress records

test("20,000 small files: progress records grow linearly and the journal is not rewritten per file", { timeout: 600_000 }, (t) => {
  const root = fixture(t);
  legacy(root);
  const count = 20_000;
  for (let n = 0; n < count; n++) {
    const dir = join(root, "tool_event_details", `s${n % 40}`);
    if (n < 40) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `detail-${n}.json`), `{"n":${n}}`, { mode: 0o600 });
  }
  const journalPath = join(root, STORAGE_JOURNAL);
  const progressPath = join(root, STORAGE_PROGRESS);
  let journalWrites = 0,
    lastJournal = null,
    progressBytes = 0,
    records = 0,
    copies = 0;
  migrate(root, {
    checkpoint(at) {
      if (!at.startsWith("copy:")) return;
      copies++;
      const inode = statSync(journalPath).ino;
      if (inode !== lastJournal) journalWrites++;
      lastJournal = inode;
      progressBytes = statSync(progressPath).size;
      if (copies === count + 2) records = readFileSync(progressPath, "utf8").split("\n").length - 1;
    },
  });
  assert.equal(copies, count + 2);
  assert.equal(records, count + 2, "one record per copied file");
  assert.equal(journalWrites, 1, "only the prepare write precedes the copies");
  const longest = Math.max(...JSON.parse(readFileSync(journalPath, "utf8")).files.map((f) => f.length));
  assert.ok(progressBytes <= records * (JSON.stringify({ generation: "x".repeat(36), file: "" }).length + longest + 1));
  assert.equal(existsSync(progressPath), false, "the journal absorbed every record");
  assert.equal(JSON.parse(readFileSync(journalPath, "utf8")).files.length, count + 2);
  assert.equal(resolveHostStorage(root).version, 2);
});

test("each copied small file costs one data sync; claims and directories are synced per batch", async (t) => {
  const fs = await import("node:fs"),
    { syncBuiltinESMExports } = await import("node:module");
  const root = fixture(t);
  legacy(root);
  const count = 2000;
  for (let n = 0; n < count; n++) {
    const dir = join(root, "transcripts", `s${n % 20}`);
    if (n < 20) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `t-${n}.jsonl`), `${n}\n`, { mode: 0o600 });
  }
  let syncs = 0;
  const original = fs.default.fsyncSync;
  fs.default.fsyncSync = (fd) => (syncs++, original(fd));
  syncBuiltinESMExports();
  try {
    migrate(root);
  } finally {
    fs.default.fsyncSync = original;
    syncBuiltinESMExports();
  }
  const files = count + 2;
  // data sync per file + ceil(files/256) claims + 20 transcript directories and their ancestors + a few journal/manifest writes
  assert.ok(syncs >= files, `${syncs} syncs`);
  assert.ok(syncs <= files + Math.ceil(files / 256) + 20 + 40, `${syncs} syncs for ${files} files`);
});

test("a conflicting destination is rejected before this generation claims it", (t) => {
  const root = fixture(t);
  legacy(root);
  mkdirSync(join(root, "transcripts"), { mode: 0o700 });
  writeAtomicTextFile(join(root, "transcripts/a.jsonl"), "legacy\n");
  mkdirSync(join(root, "data/transcripts"), { recursive: true, mode: 0o700 });
  writeAtomicTextFile(join(root, "data/transcripts/a.jsonl"), "someone else's bytes\n");
  assert.throws(() => migrate(root), /Conflicting Host storage destination/);
  const progressPath = join(root, STORAGE_PROGRESS);
  const claimed = existsSync(progressPath) ? readFileSync(progressPath, "utf8") : "";
  assert.equal(claimed.includes("transcripts/a.jsonl"), false);
  assert.equal(readFileSync(join(root, "data/transcripts/a.jsonl"), "utf8"), "someone else's bytes\n");
  assert.equal(resolveHostStorage(root).version, 1);
});

test("a crash with a torn progress record resumes; every file is copied again and ownership is exact", (t) => {
  const root = fixture(t);
  legacy(root);
  mkdirSync(join(root, "transcripts"), { mode: 0o700 });
  for (const name of ["a", "b", "c"]) writeAtomicTextFile(join(root, `transcripts/${name}.jsonl`), `${name}\n`);
  assert.throws(
    () => migrate(root, { checkpoint(at) { if (at === "copy:transcripts/b.jsonl") throw new Error("synthetic crash"); } }),
    /synthetic crash/
  );
  const progressPath = join(root, STORAGE_PROGRESS);
  const generation = JSON.parse(readFileSync(join(root, STORAGE_JOURNAL), "utf8")).generation;
  const recorded = readFileSync(progressPath, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line).file);
  // The batch is claimed before its first copy; c was claimed but not yet copied.
  // config.json is claimed separately, after its split destinations are written.
  assert.deepEqual([...recorded].sort(), ["cloud_identity.json", "config.json", "transcripts/a.jsonl", "transcripts/b.jsonl", "transcripts/c.jsonl"]);
  assert.equal(existsSync(join(root, "data/transcripts/c.jsonl")), false);
  // Power loss in the middle of a later record.
  appendFileSync(progressPath, `{"generation":"${generation}","file":"transcripts/d.js`);
  writeAtomicTextFile(join(root, "transcripts/c.jsonl"), "c latest\n");
  let copiedAgain = false;
  migrate(root, { checkpoint(at) { if (at === "copy:transcripts/c.jsonl") copiedAgain = true; } });
  assert.equal(copiedAgain, true);
  assert.equal(readFileSync(hostStoragePath(root, "transcripts/c.jsonl"), "utf8"), "c latest\n");
  const files = JSON.parse(readFileSync(join(root, STORAGE_JOURNAL), "utf8")).files;
  assert.deepEqual([...files].sort(), ["cloud_identity.json", "config.json", "transcripts/a.jsonl", "transcripts/b.jsonl", "transcripts/c.jsonl"]);
  assert.equal(existsSync(progressPath), false);
});

test("a malformed complete progress record fails closed with legacy intact", (t) => {
  const root = fixture(t);
  legacy(root);
  assert.throws(() => migrate(root, { checkpoint(at) { if (at === "copy:config.json") throw new Error("synthetic crash"); } }), /synthetic crash/);
  appendFileSync(join(root, STORAGE_PROGRESS), "not json\n");
  const before = readFileSync(join(root, "config.json"));
  assert.throws(() => migrate(root), /Invalid Host storage migration progress/);
  assert.equal(resolveHostStorage(root).version, 1);
  assert.deepEqual(readFileSync(join(root, "config.json")), before);
});

test("a progress record from another generation grants no ownership", (t) => {
  const root = fixture(t);
  legacy(root);
  assert.throws(() => migrate(root, { checkpoint(at) { if (at === "prepare") throw new Error("synthetic crash"); } }), /synthetic crash/);
  mkdirSync(join(root, "config"), { recursive: true });
  writeAtomicJsonFile(join(root, "config/host.json"), { unrelated: true });
  appendFileSync(join(root, STORAGE_PROGRESS), JSON.stringify({ generation: "other", file: "config.json" }) + "\n");
  assert.throws(() => migrate(root), /Conflicting Host storage destination/);
  assert.equal(resolveHostStorage(root).version, 1);
});

// ------------------------------------------------------------ one hash

test("a source changed after its copy is detected before commit and legacy stays authoritative", (t) => {
  const root = fixture(t);
  legacy(root);
  mkdirSync(join(root, "transcripts"), { mode: 0o700 });
  writeAtomicTextFile(join(root, "transcripts/a.jsonl"), "original\n");
  writeAtomicTextFile(join(root, "transcripts/z.jsonl"), "later\n");
  assert.throws(
    () =>
      migrate(root, {
        checkpoint(at) {
          if (at === "copy:transcripts/z.jsonl") writeFileSync(join(root, "transcripts/a.jsonl"), "changed during migration\n");
        },
      }),
    /Host storage changed before authority commit/
  );
  assert.equal(existsSync(join(root, STORAGE_MANIFEST)), false);
  assert.equal(resolveHostStorage(root).version, 1);
  assert.equal(readFileSync(join(root, "transcripts/a.jsonl"), "utf8"), "changed during migration\n");
  assert.equal(readFileSync(join(root, "config.json"), "utf8").includes("synthetic"), true);
  // A retry copies the latest legacy bytes.
  migrate(root);
  assert.equal(readFileSync(hostStoragePath(root, "transcripts/a.jsonl"), "utf8"), "changed during migration\n");
});

test("each copied file is read once while copying plus once for the pre-commit proof", async (t) => {
  const fs = await import("node:fs"),
    { syncBuiltinESMExports } = await import("node:module");
  const root = fixture(t);
  legacy(root);
  mkdirSync(join(root, "transcripts"), { mode: 0o700 });
  writeAtomicTextFile(join(root, "transcripts/a.jsonl"), "bytes\n");
  const source = join(root, "transcripts/a.jsonl"),
    destination = join(root, "data/transcripts/a.jsonl");
  const opens = { source: 0, destination: 0 };
  const original = fs.default.openSync;
  fs.default.openSync = (path, ...rest) => {
    if (path === source) opens.source++;
    if (path === destination) opens.destination++;
    return original(path, ...rest);
  };
  syncBuiltinESMExports();
  try {
    migrate(root);
  } finally {
    fs.default.openSync = original;
    syncBuiltinESMExports();
  }
  assert.deepEqual(opens, { source: 2, destination: 0 });
});

// ------------------------------------------------------ database rewrite

// The pre-P338 implementation, kept here as the row-for-row reference.
function legacyRebindStorageDatabase(path, root, options = {}) {
  const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
  const db = new Database(path);
  let changed = 0;
  try {
    const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    db.transaction(() => {
      for (const { name, sql } of tables) {
        const columns = db.prepare(`PRAGMA table_info(${quote(name)})`).all();
        const referenceColumns = columns.filter((column) => /(?:^|_)json$/.test(column.name) || isStorageReferenceKey(column.name));
        if (!referenceColumns.length) continue;
        const primary = columns.filter((column) => column.pk).sort((a, b) => a.pk - b.pk).map((column) => column.name);
        const rowid = !/\bWITHOUT\s+ROWID\b/i.test(sql);
        if (!rowid && !primary.length) throw new Error("Storage reference migration cannot identify database rows");
        const keys = rowid ? ["__storage_rowid"] : primary;
        const order = rowid ? ["rowid"] : primary.map(quote);
        let cursor = null;
        for (;;) {
          const predicate = cursor ? ` WHERE (${order.join(", ")}) > (${order.map(() => "?").join(", ")})` : "";
          const batch = db.prepare(`SELECT ${rowid ? "rowid AS __storage_rowid, " : ""}* FROM ${quote(name)}${predicate} ORDER BY ${order.join(", ")} LIMIT 256`).all(...(cursor || []));
          if (!batch.length) break;
          for (const row of batch) {
            const updates = [];
            for (const column of referenceColumns) {
              const value = row[column.name];
              if (typeof value !== "string") continue;
              let next = value;
              try {
                const parsed = /(?:^|_)json$/.test(column.name) ? JSON.parse(value) : null;
                if (parsed && typeof parsed === "object") {
                  const rebound = rebindStorageObject(parsed, root, options);
                  if (JSON.stringify(rebound) !== JSON.stringify(parsed)) next = JSON.stringify(rebound);
                }
              } catch { /* plain text */ }
              const direct = rebindStorageObject({ [column.name]: value }, root, options)[column.name];
              if (direct !== value) next = direct;
              if (next !== value) updates.push([column.name, next]);
            }
            if (!updates.length) continue;
            if (!rowid && updates.some(([key]) => primary.includes(key))) throw new Error("Host storage reference change would alter a database primary identity");
            const where = keys.map((key) => `${key === "__storage_rowid" ? "rowid" : quote(key)} IS ?`).join(" AND ");
            db.prepare(`UPDATE ${quote(name)} SET ${updates.map(([key]) => `${quote(key)} = ?`).join(", ")} WHERE ${where}`).run(...updates.map(([, value]) => value), ...keys.map((key) => row[key]));
            changed++;
          }
          const last = batch.at(-1);
          cursor = keys.map((key) => last[key]);
        }
      }
    })();
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw new Error("Host storage database integrity failed");
    db.pragma("wal_checkpoint(TRUNCATE)");
    return { changed };
  } finally {
    db.close();
  }
}

function dump(path) {
  const db = new Database(path, { readonly: true });
  try {
    const out = {};
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all())
      out[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY 1, 2`).all();
    return out;
  } finally {
    db.close();
  }
}

// Deterministic generator covering every value shape the rewrite treats differently.
function seededRandom(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}
function buildDatabase(path, root, { reverse = false, rows = 1500, seed = 338 } = {}) {
  const random = seededRandom(seed);
  const pick = (values) => values[Math.floor(random() * values.length)];
  const legacyTails = ["uploads/s/file.txt", "transcripts/s.jsonl", "matrix/media/m.bin", "tool_event_details/s/d.json", "config.json", "operation_logs/oysterun-update-x.log", "run/host-runtime.json", "large_tool_calls/unmapped.json"];
  const currentTails = ["data/uploads/s/file.txt", "data/transcripts/s.jsonl", "data/matrix/media/m.bin", "data/tool_event_details/s/d.json", "config/host.json", "logs/operations/oysterun-update-x.log", "runtime/host-runtime.json", "large_tool_calls/unmapped.json"];
  const tails = reverse ? currentTails : legacyTails;
  const path_ = () => join(root, pick(tails));
  const values = [
    () => JSON.stringify({ body: "plain message", n: random() }),
    () => JSON.stringify({ saved_path: path_(), body: path_() }),
    () => JSON.stringify({ file: { upload_path: path_() }, list: [{ media_path: path_() }, "text"] }),
    () => JSON.stringify({ saved_path: "/elsewhere/" + pick(tails) }),
    () => JSON.stringify({ text: `see ${path_()} in prose`, esc: "\u001b[31mred\u001b[0m" }),
    () => `not json but mentions ${path_()}`,
    () => path_(),
    () => JSON.stringify([path_(), { db_path: path_() }]),
    () => JSON.stringify("just a string " + path_()),
    () => null,
    () => 42,
    () => Buffer.from(JSON.stringify({ saved_path: path_() })),
  ];
  const db = new Database(path);
  db.exec(`
    CREATE TABLE events(id INTEGER PRIMARY KEY, content_json TEXT, unsigned_json TEXT, body TEXT);
    CREATE TABLE refs(k TEXT, n INTEGER, saved_path TEXT, metadata_json TEXT, PRIMARY KEY(k, n)) WITHOUT ROWID;
    CREATE TABLE plain(id INTEGER PRIMARY KEY, body TEXT);
  `);
  const event = db.prepare("INSERT INTO events(content_json, unsigned_json, body) VALUES (?, ?, ?)");
  const ref = db.prepare("INSERT INTO refs VALUES (?, ?, ?, ?)");
  const plain = db.prepare("INSERT INTO plain(body) VALUES (?)");
  db.transaction(() => {
    for (let n = 0; n < rows; n++) {
      event.run(pick(values)(), pick(values)(), path_());
      ref.run(`k${n % 17}`, n, pick(values)(), pick(values)());
      plain.run(path_());
    }
  })();
  db.close();
}

function rowsContainingMarker(path, root) {
  const db = new Database(path, { readonly: true });
  const markers = storageReferenceMarkers(root);
  const has = (value) =>
    (typeof value === "string" || Buffer.isBuffer(value)) && markers.some((marker) => value.includes(marker));
  try {
    return (
      db.prepare("SELECT content_json, unsigned_json FROM events").all().filter((row) => has(row.content_json) || has(row.unsigned_json)).length +
      db.prepare("SELECT saved_path, metadata_json FROM refs").all().filter((row) => has(row.saved_path) || has(row.metadata_json)).length
    );
  } finally {
    db.close();
  }
}

for (const reverse of [false, true])
  for (const rootName of ["oysterun-p338-db-", 'oysterun-p338-"quote\\slash-'])
    test(`database rewrite ${reverse ? "reverse" : "forward"} is row-for-row identical to the previous implementation (${rootName.includes('"') ? "escaped root" : "plain root"})`, (t) => {
      const base = fixture(t, "oysterun-p338-dbbase-");
      const root = join(base, rootName.replace(/-$/, ""));
      mkdirSync(root);
      const previous = join(base, "previous.sqlite"),
        current = join(base, "current.sqlite");
      buildDatabase(previous, root, { reverse });
      buildDatabase(current, root, { reverse });
      const expected = rowsContainingMarker(current, root);
      const old = legacyRebindStorageDatabase(previous, root, { reverse });
      const next = rebindStorageDatabase(current, root, { reverse });
      assert.ok(old.changed > 0);
      assert.equal(next.changed, old.changed);
      assert.equal(next.examined, expected, "only rows holding a Host-root path are read and parsed");
      assert.ok(next.examined < 3000, "rows without a Host-root path are filtered by SQLite");
      assert.deepEqual(dump(current), dump(previous));
    });

test("a database without any Host-root path is not parsed at all", (t) => {
  const base = fixture(t);
  const path = join(base, "clean.sqlite");
  const db = new Database(path);
  db.exec("CREATE TABLE events(id INTEGER PRIMARY KEY, content_json TEXT)");
  const add = db.prepare("INSERT INTO events(content_json) VALUES (?)");
  for (let n = 0; n < 2000; n++) add.run(JSON.stringify({ saved_path: `/elsewhere/${n}`, body: "x".repeat(200) }));
  db.close();
  const before = readFileSync(path);
  const originalParse = JSON.parse;
  let parsed = 0;
  JSON.parse = (...args) => (parsed++, originalParse(...args));
  try {
    assert.deepEqual(rebindStorageDatabase(path, join(base, "host")), { changed: 0, examined: 0 });
  } finally {
    JSON.parse = originalParse;
  }
  assert.equal(parsed, 0);
  assert.deepEqual(readFileSync(path), before);
});

// --------------------------------------------- capacity and rollback

test("a rebuild after rollback overwrites the retained v2 copy without reserving space for it", async (t) => {
  const fs = await import("node:fs"),
    { syncBuiltinESMExports } = await import("node:module");
  const root = fixture(t);
  legacy(root);
  mkdirSync(join(root, "transcripts"), { mode: 0o700 });
  const size = 4 * 1024 * 1024;
  writeFileSync(join(root, "transcripts/big.jsonl"), Buffer.alloc(size, 7), { mode: 0o600 });
  const fresh = 2n * BigInt(size);
  const original = fs.default.statfsSync;
  const limit = (bytes) => {
    fs.default.statfsSync = () => ({ bavail: bytes / 4096n, bsize: 4096n });
    syncBuiltinESMExports();
  };
  try {
    limit(fresh);
    assert.throws(() => migrate(root), /Insufficient free space/, "a fresh migration still needs twice its bytes");
    limit(fresh + 4n * 1048576n);
    migrate(root);
    fs.default.statfsSync = original;
    syncBuiltinESMExports();
    rollbackHostStorage(root, { assertQuiescent: quiet, binding });
    assert.equal(existsSync(join(root, "data/transcripts/big.jsonl")), true, "the rolled-back v2 copy remains");
    // Enough for one staged copy of the largest file, far less than twice the data.
    limit(BigInt(size) + 2n * 1048576n);
    migrate(root);
  } finally {
    fs.default.statfsSync = original;
    syncBuiltinESMExports();
  }
  assert.equal(resolveHostStorage(root).version, 2);
  assert.equal(hashStorageFile(hostStoragePath(root, "transcripts/big.jsonl")), hashStorageFile(join(root, "transcripts/big.jsonl")));
  assert.equal(existsSync(join(root, "credentials/migrations/storage-v2-retired-writes")), false, "the retained copy is overwritten, not kept");
});

test("rollback records exact digests of what it wrote without re-reading copied files", (t) => {
  const root = fixture(t);
  legacy(root);
  mkdirSync(join(root, "transcripts"), { mode: 0o700 });
  writeAtomicTextFile(join(root, "transcripts/a.jsonl"), "a\n");
  const db = new Database(join(root, "oysterun.sqlite"));
  db.pragma("journal_mode = WAL");
  db.exec("CREATE TABLE events(id INTEGER PRIMARY KEY, content_json TEXT)");
  db.prepare("INSERT INTO events(content_json) VALUES (?)").run(JSON.stringify({ saved_path: join(root, "uploads/x") }));
  db.close();
  const layout = migrate(root);
  writeAtomicTextFile(layout.path("transcripts/a.jsonl"), "a latest\n");
  rollbackHostStorage(root, { assertQuiescent: quiet, binding });
  const journal = JSON.parse(readFileSync(join(root, STORAGE_JOURNAL), "utf8"));
  assert.equal(journal.phase, "rolled-back");
  for (const [file, sha] of Object.entries(journal.reverse_writes))
    assert.equal(hashStorageFile(join(root, file)), sha, file);
  assert.equal(readFileSync(join(root, "transcripts/a.jsonl"), "utf8"), "a latest\n");
  const rebound = new Database(join(root, "oysterun.sqlite"), { readonly: true });
  assert.equal(JSON.parse(rebound.prepare("SELECT content_json FROM events").get().content_json).saved_path, join(root, "uploads/x"));
  rebound.close();
});

// ------------------------------------------------- independent review fixes

// B1: a claimed config.json makes ownsSplitDestinations skip the split
// credential conflict checks, so the claim must never precede those checks.
function conflictingDashboardGrant(root) {
  writeAtomicJsonFile(join(root, "config.json"), { port: 18338, dashboard_user: "synthetic" });
  writeAtomicJsonFile(join(root, "cloud_identity.json"), { device_id: "synthetic", device_token: "synthetic-not-live" });
  mkdirSync(join(root, "credentials"), { recursive: true, mode: 0o700 });
  writeAtomicJsonFile(join(root, "credentials/dashboard.json"), { dashboard_user: "someone-else" });
}

test("B1 a retry after a dashboard-grant conflict still refuses and keeps the existing grant", (t) => {
  const root = fixture(t);
  conflictingDashboardGrant(root);
  assert.throws(() => migrate(root), /Conflicting Host dashboard destination/);
  assert.throws(() => migrate(root), /Conflicting Host dashboard destination/);
  assert.equal(JSON.parse(readFileSync(join(root, "credentials/dashboard.json"), "utf8")).dashboard_user, "someone-else");
  assert.equal(resolveHostStorage(root).version, 1);
});

test("B1 a crash earlier in config.json's batch never lets a retry skip the split checks", (t) => {
  const root = fixture(t);
  conflictingDashboardGrant(root);
  // cloud_identity.json sorts before config.json in the same batch.
  assert.throws(
    () => migrate(root, { checkpoint(at) { if (at === "copy:cloud_identity.json") throw new Error("synthetic crash"); } }),
    /synthetic crash|Conflicting Host dashboard destination/
  );
  assert.throws(() => migrate(root), /Conflicting Host dashboard destination/);
  assert.equal(JSON.parse(readFileSync(join(root, "credentials/dashboard.json"), "utf8")).dashboard_user, "someone-else");
  assert.equal(resolveHostStorage(root).version, 1);
});

test("B1 a crash right after config.json's split writes resumes and keeps the staged grant", (t) => {
  const root = fixture(t);
  writeAtomicJsonFile(join(root, "config.json"), { port: 18338, dashboard_user: "fixture", dashboard_password: "synthetic legacy password" });
  writeAtomicJsonFile(join(root, "cloud_identity.json"), { device_id: "synthetic", device_token: "synthetic-not-live" });
  assert.throws(() => migrate(root, { checkpoint(at) { if (at === "copy:config.json") throw new Error("synthetic crash"); } }), /synthetic crash/);
  const staged = readFileSync(join(root, "credentials/dashboard.json"), "utf8");
  assert.equal(migrate(root).version, 2);
  assert.equal(readFileSync(join(root, "credentials/dashboard.json"), "utf8"), staged);
});

// S1: Python's json writes non-ASCII characters as \uXXXX, so a non-ASCII
// Host root is matched by a full scan, exactly as before P338.
test("S1 a non-ASCII Host root rewrites \\uXXXX-escaped references like the previous implementation", (t) => {
  const base = fixture(t, "oysterun-p338-s1-");
  const root = join(base, "p338-測試-host");
  mkdirSync(root);
  assert.equal(storageReferenceMarkers(root), null);
  assert.ok(storageReferenceMarkers(join(base, "ascii-host")).length >= 1);
  const asciiEscaped = (text) => text.replace(/[^\x00-\x7f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  const build = (path) => {
    const db = new Database(path);
    db.exec("CREATE TABLE events(id INTEGER PRIMARY KEY, content_json TEXT, json TEXT)");
    const add = db.prepare("INSERT INTO events(content_json, json) VALUES (?, ?)");
    add.run(asciiEscaped(JSON.stringify({ saved_path: join(root, "config.json") })), null);
    add.run(JSON.stringify({ saved_path: join(root, "uploads/u.bin") }), asciiEscaped(JSON.stringify({ media_path: join(root, "matrix/media/m") })));
    add.run(JSON.stringify({ body: "no paths" }), null);
    db.close();
  };
  const previous = join(base, "previous.sqlite"), current = join(base, "current.sqlite");
  build(previous);
  build(current);
  const old = legacyRebindStorageDatabase(previous, root);
  const next = rebindStorageDatabase(current, root);
  assert.equal(old.changed, 2);
  assert.equal(next.changed, old.changed);
  assert.deepEqual(dump(current), dump(previous));
  const first = new Database(current, { readonly: true });
  assert.equal(JSON.parse(first.prepare("SELECT content_json FROM events WHERE id = 1").get().content_json).saved_path, join(root, "config/host.json"));
  first.close();
});

// S2: `ps -o lstart` follows the caller's TZ. The runner records its start in
// UTC and liveness compares in UTC, whatever TZ either process runs with.
test("S2 runner liveness does not depend on the time zone of the runner or the Host", async (t) => {
  const config = fixture(t);
  const id = "p338-tz";
  const module = new URL("./update-reminder-state.mjs", import.meta.url).href;
  const lockModule = new URL("./storage-lock.mjs", import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const {lifecycleRunnerLockPath,lifecycleRunnerLockMetadata}=await import(${JSON.stringify(module)});const {acquireStorageLock}=await import(${JSON.stringify(lockModule)});acquireStorageLock(lifecycleRunnerLockPath(process.argv[1],"p338-tz"),{metadata:lifecycleRunnerLockMetadata()});process.stdout.write("held\\n");setInterval(()=>{},1000);`,
      config,
    ],
    { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, TZ: "Asia/Taipei" } }
  );
  t.after(() => child.kill("SIGKILL"));
  await new Promise((resolve, reject) => { child.once("error", reject); child.stdout.once("data", resolve); });
  const record = JSON.parse(readFileSync(lifecycleRunnerLockPath(config, id), "utf8"));
  assert.equal(record.start_utc_encoding, "ps_lstart_C_TZ_UTC_v1");
  const previousTz = process.env.TZ;
  t.after(() => { if (previousTz === undefined) delete process.env.TZ; else process.env.TZ = previousTz; });
  for (const tz of ["America/New_York", "UTC", "Asia/Taipei"]) {
    process.env.TZ = tz;
    assert.equal(lifecycleRunnerIsAlive(config, id), true, tz);
  }
  // A reused PID with another start, or a dead runner, is not alive.
  writeFileSync(lifecycleRunnerLockPath(config, id), JSON.stringify({ ...record, start_utc: "Thu Jan  1 00:00:00 1970" }));
  assert.equal(lifecycleRunnerIsAlive(config, id), false);
  writeFileSync(lifecycleRunnerLockPath(config, id), JSON.stringify(record));
  child.kill("SIGKILL");
  await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(lifecycleRunnerIsAlive(config, id), false);
  assert.equal(lifecycleRunnerLockMetadata().start_utc_encoding, "ps_lstart_C_TZ_UTC_v1");
});
