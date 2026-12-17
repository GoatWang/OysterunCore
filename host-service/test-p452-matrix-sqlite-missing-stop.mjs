// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import { spawn } from "child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { createConnection, createServer } from "net";
import { tmpdir } from "os";
import { join } from "path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p452-missing-sqlite-"));

function selectFixture(name) {
  const home = join(tempRoot, name, "home");
  const configDir = join(tempRoot, name, "stack", "host");
  const matrixDir = join(tempRoot, name, "stack", "matrix");
  mkdirSync(home, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(matrixDir, { recursive: true });
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 18797, default_browse_path: home }));
  process.env.HOME = home;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(matrixDir, "homeserver.db");
  return { configDir, jsonStoragePath: process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH };
}

selectFixture("bootstrap");
const {
  checkpointAndCloseRouteCMatrixSQLiteStore,
  getLatchedRouteCMatrixSQLiteStartupError,
  getRouteCMatrixSQLiteDegradedRuntimeDiagnostics,
  getRouteCMatrixSQLiteStorageHealth,
  getRouteCMatrixSQLiteStoragePath,
  openRouteCMatrixSQLiteDegradedRuntimeStore,
  openRouteCMatrixSQLiteStore,
  resetRouteCMatrixSQLiteStartupErrorForTest,
  sealRouteCMatrixSQLiteDegradedRuntimeStore,
} = await import("./routec-matrix-sqlite-store.mjs");
const { checkRouteCMatrixStorageHealth } = await import("./routec-matrix-storage-adapter.mjs");

function closeAndRemove(db, sqlitePath) {
  checkpointAndCloseRouteCMatrixSQLiteStore(db);
  for (const path of [sqlitePath, `${sqlitePath}-wal`, `${sqlitePath}-shm`]) {
    if (existsSync(path)) unlinkSync(path);
  }
}

const originalConsoleError = console.error;
const logged = [];
console.error = (...values) => logged.push(values.map(String).join(" "));
try {
  const established = selectFixture("established");
  const establishedSqlite = getRouteCMatrixSQLiteStoragePath(established.jsonStoragePath);
  const establishedDb = openRouteCMatrixSQLiteStore(established);
  const establishedHealth = getRouteCMatrixSQLiteStorageHealth(established);
  closeAndRemove(establishedDb, establishedSqlite);
  const staleLegacyJson = '{"stale":"must not be migrated"}\n';
  writeFileSync(established.jsonStoragePath, staleLegacyJson);

  let firstError = null;
  let secondError = null;
  try { openRouteCMatrixSQLiteStore(established); } catch (error) { firstError = error; }
  try { openRouteCMatrixSQLiteStore(established); } catch (error) { secondError = error; }
  assert(firstError, "missing prior SQLite must stop store startup");
  assert.strictEqual(secondError, firstError, "subsequent requests must reuse the latched error");
  assert.equal(firstError.code, "MATRIX_SQLITE_MISSING_AFTER_CREATION");
  assert.match(firstError.message, /Matrix conversation storage is unavailable/);
  assert.match(firstError.next_step, /verified backup/);
  assert.match(firstError.next_step, /restart Oysterun/);
  assert.equal(logged.length, 1, "missing storage must be logged exactly once");
  assert.equal(existsSync(establishedSqlite), false, "missing SQLite must not be recreated");
  assert.equal(readFileSync(established.jsonStoragePath, "utf8"), staleLegacyJson);

  const status = checkRouteCMatrixStorageHealth();
  assert.equal(status.status, "degraded");
  assert.equal(status.code, "MATRIX_SQLITE_MISSING_AFTER_CREATION");
  assert.equal(status.storage_ready, false);
  assert.equal(status.reason, firstError.reason);
  assert.equal(status.next_step, firstError.next_step);
  assert.equal(status.migration_proof_path, establishedHealth.migration_proof_path);
  assert.equal(logged.length, 1, "status reads must not log the latched error again");

  resetRouteCMatrixSQLiteStartupErrorForTest();
  const damaged = selectFixture("damaged-proof");
  const damagedSqlite = getRouteCMatrixSQLiteStoragePath(damaged.jsonStoragePath);
  const damagedDb = openRouteCMatrixSQLiteStore(damaged);
  const damagedHealth = getRouteCMatrixSQLiteStorageHealth(damaged);
  closeAndRemove(damagedDb, damagedSqlite);
  writeFileSync(damagedHealth.migration_proof_path, "{not-json\n");
  let damagedError = null;
  try { openRouteCMatrixSQLiteStore(damaged); } catch (error) { damagedError = error; }
  assert.equal(damagedError?.code, "MATRIX_SQLITE_PROOF_INVALID");
  assert.match(damagedError?.reason || "", /not readable valid JSON/);
  assert.equal(existsSync(damagedSqlite), false);
  assert.equal(logged.length, 2, "each distinct fatal storage state logs once");

  resetRouteCMatrixSQLiteStartupErrorForTest();
  const fresh = selectFixture("fresh");
  const freshSqlite = getRouteCMatrixSQLiteStoragePath(fresh.jsonStoragePath);
  const freshDb = openRouteCMatrixSQLiteStore(fresh);
  assert.equal(existsSync(freshSqlite), true, "fresh Host must create SQLite");
  checkpointAndCloseRouteCMatrixSQLiteStore(freshDb);

  resetRouteCMatrixSQLiteStartupErrorForTest();
  const legacy = selectFixture("legacy-json");
  const legacySqlite = getRouteCMatrixSQLiteStoragePath(legacy.jsonStoragePath);
  writeFileSync(legacy.jsonStoragePath, `${JSON.stringify({
    schema_version: "routec.host_owned_matrix_storage.v1",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    next_stream_seq: 1,
    rooms: {},
    events_by_id: {},
    txn_to_event_id: {},
  })}\n`);
  const legacyDb = openRouteCMatrixSQLiteStore(legacy);
  assert.equal(existsSync(legacySqlite), true, "legacy JSON Host must migrate");
  assert.equal(
    getRouteCMatrixSQLiteStorageHealth(legacy).migration_status,
    "validated_existing_sqlite_navigation_indexes_optional_absent"
  );
  assert.equal(
    getLatchedRouteCMatrixSQLiteStartupError(),
    null,
    "accepted legacy migration must not latch a missing-SQLite error"
  );
  checkpointAndCloseRouteCMatrixSQLiteStore(legacyDb);
} finally {
  console.error = originalConsoleError;
}

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

async function rawWebSocketUpgrade(port) {
  return await new Promise((resolve, reject) => {
    const socket = createConnection(port, "127.0.0.1");
    let response = "";
    socket.setEncoding("utf8");
    socket.once("error", reject);
    socket.on("data", (chunk) => { response += chunk; });
    socket.once("end", () => resolve(response));
    socket.once("connect", () => socket.write(
      "GET /session/stream HTTP/1.1\r\n" +
      `Host: 127.0.0.1:${port}\r\n` +
      "Connection: Upgrade\r\n" +
      "Upgrade: websocket\r\n" +
      "Sec-WebSocket-Version: 13\r\n" +
      "Sec-WebSocket-Key: cDQ1Mi1kZWdyYWRlZA==\r\n\r\n"
    ));
  });
}

const degradedStore = openRouteCMatrixSQLiteDegradedRuntimeStore();
const degradedRead = degradedStore.prepare("SELECT COUNT(*) AS count FROM matrix_events");
sealRouteCMatrixSQLiteDegradedRuntimeStore(degradedStore);
assert.throws(() => degradedRead.get(), /Matrix conversation storage is unavailable/);
assert.throws(
  () => degradedStore.exec("INSERT INTO matrix_schema_meta(key, value) VALUES ('p452', 'forbidden')"),
  /Matrix conversation storage is unavailable/
);
assert.equal(
  getRouteCMatrixSQLiteDegradedRuntimeDiagnostics(degradedStore).blocked_operation_count,
  2,
  "sealed degraded runtime store must reject every read and write"
);
degradedStore.close();

resetRouteCMatrixSQLiteStartupErrorForTest();
const serverFixture = selectFixture("server-degraded");
const serverSqlite = getRouteCMatrixSQLiteStoragePath(serverFixture.jsonStoragePath);
const serverDb = openRouteCMatrixSQLiteStore(serverFixture);
closeAndRemove(serverDb, serverSqlite);
const port = await reservePort();
writeFileSync(join(serverFixture.configDir, "config.json"), `${JSON.stringify({
  port,
  dashboard_user: "admin",
  default_browse_path: join(tempRoot, "server-degraded", "home"),
  device_id: "p452-degraded-host",
  device_token: "p452-degraded-device-token",
  cloud_registration_state: "registered",
}, null, 2)}\n`);
const childLogs = [];
const childEnv = { ...process.env,
  HOME: join(tempRoot, "server-degraded", "home"),
  OYSTERUN_CONFIG_DIR: serverFixture.configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: serverFixture.jsonStoragePath,
  OYSTERUN_BOUNDARY_TEST: "1",
};
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: import.meta.dirname,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (chunk) => childLogs.push(chunk.toString()));
child.stderr.on("data", (chunk) => childLogs.push(chunk.toString()));
try {
  let health = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, childLogs.join(""));
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) {
        health = await response.json();
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert(health, childLogs.join(""));
  assert.equal(health.matrix_storage.status, "degraded");
  assert.equal(health.matrix_storage.code, "MATRIX_SQLITE_MISSING_AFTER_CREATION");
  assert.match(health.matrix_storage.reason, /database is missing/);
  assert.match(health.matrix_storage.next_step, /verified backup/);
  assert.match(health.matrix_storage.next_step, /restart Oysterun/);
  for (const request of [
    ["GET", "/sessions"],
    ["POST", "/sessions/p452/messages"],
    ["POST", "/callbacks"],
  ]) {
    const response = await fetch(`http://127.0.0.1:${port}${request[1]}`, {
      method: request[0],
      headers: { "content-type": "application/json" },
      body: request[0] === "POST" ? "{}" : undefined,
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, "MATRIX_SQLITE_MISSING_AFTER_CREATION");
    assert.equal(body.reason, health.matrix_storage.reason);
    assert.equal(body.next_step, health.matrix_storage.next_step);
  }
  const websocketResponse = await rawWebSocketUpgrade(port);
  assert.match(websocketResponse, /^HTTP\/1\.1 503 Service Unavailable/m);
  assert.match(websocketResponse, /MATRIX_SQLITE_MISSING_AFTER_CREATION/);
  assert.equal(existsSync(serverSqlite), false, "degraded server must not recreate SQLite");
  assert.equal(existsSync(`${serverSqlite}-wal`), false);
  assert.equal(existsSync(`${serverSqlite}-shm`), false);
  const logText = childLogs.join("");
  assert.equal(
    logText.split("Matrix conversation storage is unavailable:").length - 1,
    1,
    logText
  );
  assert.doesNotMatch(logText, /startup reconciliation considered/);
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => child.exitCode !== null ? resolve() : child.once("exit", resolve));
}

console.log("P452 missing Matrix SQLite stop tests passed");
