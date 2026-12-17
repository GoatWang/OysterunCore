// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "oysterun-p232-storage-bootstrap-"));
const jsonStoragePath = join(root, "matrix", "homeserver.db");
const configDir = join(root, "config");
const browseRoot = join(root, "agents");
mkdirSync(join(browseRoot, "p232-agent"), { recursive: true });
mkdirSync(dirname(jsonStoragePath), { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = jsonStoragePath;

const { writeConfig } = await import(`./config.mjs?p232=${Date.now()}`);
const { hashDashboardPassword } = await import(
  `./dashboard-password.mjs?p232=${Date.now()}`
);
writeConfig({
  dashboard_user: "admin",
  dashboard_password_hash: hashDashboardPassword("p232-test-password"),
  default_browse_path: browseRoot,
  device_id: "p232-boundary-host",
  device_token: "p232-boundary-device-token",
  cloud_registration_state: "registered",
});

const sqlite = await import(`./routec-matrix-sqlite-store.mjs?p232=${Date.now()}`);
const adapter = await import(`./routec-matrix-storage-adapter.mjs?p232=${Date.now()}`);

const initial = sqlite.openRouteCMatrixSQLiteStore({ jsonStoragePath });
initial.exec(`DROP INDEX IF EXISTS ${sqlite.MATRIX_COMPLETED_TURN_CANDIDATE_INDEX}`);
initial.exec(`DROP INDEX IF EXISTS ${sqlite.MATRIX_COMPLETED_TURN_COMPLETION_INDEX}`);
initial.prepare("DELETE FROM matrix_schema_meta WHERE key = ?").run(
  "completed_turn_navigation_index_version"
);
initial.close();

const before = sqlite.getRouteCMatrixSQLiteStorageHealth({ jsonStoragePath });
assert.equal(before.storage_ready, true);
assert.equal(before.navigation_indexes_ready, false);
assert.equal(
  before.migration_status,
  "validated_existing_sqlite_navigation_indexes_optional_absent"
);

const readiness = adapter.ensureRouteCMatrixStorageReadyBeforeHostListen();
assert.equal(readiness.status, "ready");
assert.equal(readiness.navigation_indexes_ready, false);

const reopened = sqlite.openRouteCMatrixSQLiteStore({ jsonStoragePath });
assert.equal(
  reopened
    .prepare("SELECT COUNT(*) AS count FROM matrix_schema_meta")
    .get().count > 0,
  true
);
const roomId = "!p232:oysterun.local";
const sessionId = "p232-boundary-host";
reopened.prepare(
  `INSERT INTO matrix_rooms(
     room_id, host_session_id, host_agent_id, matrix_user_id,
     actor_registry_version, actor_registry_source_of_truth,
     committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
   ) VALUES (?, ?, ?, ?, 'routec.v1', 'fixture', 'matrix_sender', 1, ?, 0)`
).run(roomId, sessionId, "p232-agent", "@p232:oysterun.local", new Date(0).toISOString());
const insertEvent = reopened.prepare(
  `INSERT INTO matrix_events(
     event_id, room_id, type, sender, stream_seq, state_key, is_state,
     origin_server_ts, semantic_type, search_text, content_json, unsigned_json
   ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
             ?, ?, '', ?, ?)`
);
reopened.transaction(() => {
  for (let turn = 1; turn <= 2_000; turn += 1) {
    const candidateSeq = turn * 2 - 1;
    const completionSeq = turn * 2;
    const providerTurnId = `p232-turn-${turn}`;
    insertEvent.run(
      `$p232_candidate_${turn}`,
      roomId,
      candidateSeq,
      1_789_000_000_000 + candidateSeq,
      "message.assistant",
      JSON.stringify({
        msgtype: "m.text",
        body: `answer ${turn}`,
        "org.oysterun.semantic.v1": {
          semantic_type: "message.assistant",
          provider_turn_id: providerTurnId,
          provider_completion_marker:
            "oysterun_provider_complete_message_notification_v1",
          provider_completion_state: "pending_turn_completion",
          host_session_id: sessionId,
          matrix_room_id: roomId,
        },
      }),
      JSON.stringify({ host_session_id: sessionId })
    );
    insertEvent.run(
      `$p232_completion_${turn}`,
      roomId,
      completionSeq,
      1_789_000_000_000 + completionSeq,
      "status",
      JSON.stringify({
        msgtype: "m.text",
        body: `completed ${turn}`,
        "org.oysterun.semantic.v1": {
          semantic_type: "status",
          provider_turn_id: providerTurnId,
          provider_completion_turn_id: providerTurnId,
          provider_completion_marker:
            "oysterun_provider_complete_message_notification_v1",
          provider_completion_state: "turn_completed",
          provider_completion_success: true,
          provider_completion_status: "completed",
          host_session_id: sessionId,
          matrix_room_id: roomId,
        },
      }),
      JSON.stringify({ host_session_id: sessionId })
    );
  }
})();
const navigation = await import(`./completed-turn-navigation.mjs?p232=${Date.now()}`);
const denseStartedAt = performance.now();
const denseLatest = navigation.readCompletedTurnFinalMessageNeighborsFromSQLite(
  reopened,
  { roomId, hostSessionId: sessionId, anchorPosition: "latest" }
);
const denseDurationMs = performance.now() - denseStartedAt;
assert.equal(denseLatest.previous.event_id, "$p232_candidate_2000");
assert.equal(denseLatest.proof.lookup_strategy, "unindexed_completed_turn_final_message");
assert.equal(denseLatest.proof.navigation_index_version, null);
assert.deepEqual(denseLatest.proof.navigation_index_names, []);
assert.ok(
  denseDurationMs < 250,
  `dense unindexed completed-turn lookup took ${denseDurationMs.toFixed(3)}ms`
);
reopened.close();

const repoRoot = join(import.meta.dirname, "..");
const runtimeRoot = process.env.P232_RUNTIME_ROOT || repoRoot;
const serverSource = readFileSync(join(repoRoot, "host-service/server.mjs"), "utf8");
const storeSource = readFileSync(
  join(repoRoot, "host-service/routec-matrix-sqlite-store.mjs"),
  "utf8"
);
const navigationSource = readFileSync(
  join(repoRoot, "host-service/completed-turn-navigation.mjs"),
  "utf8"
);
const bootstrapOffset = serverSource.indexOf(
  "const STARTUP_MATRIX_STORAGE_READINESS"
);
const callbackOffset = serverSource.indexOf("const callbackStore");
assert.ok(bootstrapOffset >= 0 && bootstrapOffset < callbackOffset);
assert.equal(
  [...serverSource.matchAll(/ensureRouteCMatrixStorageReadyBeforeHostListen\(\)/g)]
    .length,
  1
);
assert.doesNotMatch(
  storeSource,
  /completed-turn navigation index migration is required/
);
const forcedNavigationIndexes = [
  ...navigationSource.matchAll(/INDEXED BY\s+\$\{([^}]+)\}/g),
].map((match) => match[1]);
assert.deepEqual(forcedNavigationIndexes, [
  "MATRIX_COMPLETED_TURN_COMPLETION_INDEX",
]);
assert.match(
  navigationSource,
  /function hasSuccessfulCompletion[\s\S]*?INDEXED BY\s+\$\{MATRIX_COMPLETED_TURN_COMPLETION_INDEX\}/
);
assert.match(
  navigationSource,
  /const capabilities = readCompletedTurnNavigationIndexCapabilities\(db\);\s+const trace = \{ indexed: false, unindexed: false \};\s+const hasSuccessfulTurns = !capabilities\.completion \|\|\s+hasSuccessfulCompletion\(db, roomId, trace\);/
);

const oldDatabase = sqlite.openRouteCMatrixSQLiteStore({ jsonStoragePath });
oldDatabase.exec(
  `DROP INDEX IF EXISTS ${sqlite.MATRIX_COMPLETED_TURN_CANDIDATE_INDEX}`
);
oldDatabase.exec(
  `DROP INDEX IF EXISTS ${sqlite.MATRIX_COMPLETED_TURN_COMPLETION_INDEX}`
);
oldDatabase.prepare("DELETE FROM matrix_schema_meta WHERE key = ?").run(
  "completed_turn_navigation_index_version"
);
oldDatabase.close();

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((err) => (err ? reject(err) : resolve(address.port)));
    });
  });
}

const port = await reservePort();
const childEnv = { ...process.env };
for (const key of [
  "OYSTERUN_ROUTEC_STACK_NAME",
  "OYSTERUN_STACK_NAME",
  "OYSTERUN_STACK",
  "OYSTERUN_RELEASE_STACK",
  "OYSTERUN_ROUTEC_STACK_ROOT",
  "OYSTERUN_HOST_ORIGIN",
  "OYSTERUN_SESSION_ID",
  "OYSTERUN_AGENT_ID",
  "OYSTERUN_CAPABILITY_TOKEN",
]) {
  delete childEnv[key];
}
Object.assign(childEnv, {
  HOME: root,
  OYSTERUN_CONFIG_DIR: configDir,
  OYSTERUN_PORT: String(port),
  OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: jsonStoragePath,
  OYSTERUN_BOUNDARY_TEST: "1",
  OYSTERUN_REPO_ROOT: runtimeRoot,
});
const logs = [];
const child = spawn(process.execPath, ["server.mjs"], {
  cwd: join(runtimeRoot, "host-service"),
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
try {
  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(ready, true, logs.join(""));
  const output = logs.join("");
  assert.match(output, /Matrix SQLite readiness complete before consumers/);
  assert.doesNotMatch(output, /navigation index migration is required/);
} finally {
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", resolve);
  });
}

const afterStart = sqlite.openRouteCMatrixSQLiteStore({ jsonStoragePath });
const afterStartEventCount = afterStart
  .prepare("SELECT COUNT(*) AS count FROM matrix_events")
  .get().count;
const afterStartLastEventId = afterStart
  .prepare("SELECT event_id FROM matrix_events ORDER BY stream_seq DESC LIMIT 1")
  .get().event_id;
afterStart.close();
assert.equal(afterStartEventCount, 4_000);
assert.equal(afterStartLastEventId, "$p232_completion_2000");

const receipt = {
  schema_version: "p232.installed_package_old_database_startup.v1",
  runtime_kind: process.env.P232_RUNTIME_ROOT ? "installed_npm_tarball" : "source",
  package_integrity: process.env.P232_PACKAGE_INTEGRITY || null,
  package_parity: process.env.P232_PACKAGE_PARITY || null,
  node_version: process.version,
  navigation_indexes_present: false,
  event_count_before: 4_000,
  event_count_after: afterStartEventCount,
  last_event_id_before: "$p232_completion_2000",
  last_event_id_after: afterStartLastEventId,
  latest_completed_candidate_event_id: denseLatest.previous.event_id,
  dense_unindexed_lookup_duration_ms: Number(denseDurationMs.toFixed(3)),
  host_listened_after_storage_bootstrap: true,
  production_8802_contacted: false,
};
if (process.env.P232_RECEIPT_PATH) {
  mkdirSync(dirname(process.env.P232_RECEIPT_PATH), { recursive: true });
  writeFileSync(
    process.env.P232_RECEIPT_PATH,
    `${JSON.stringify(receipt, null, 2)}\n`,
    "utf8"
  );
}

rmSync(root, { recursive: true, force: true });
console.log(JSON.stringify(receipt));
console.log("PASS P232 storage bootstrap order and optional navigation indexes");
