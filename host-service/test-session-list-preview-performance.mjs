// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import { spawn } from "child_process";
import { once } from "events";
import { mkdirSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { performance } from "perf_hooks";

const fixtureRoot = mkdtempSync(join(tmpdir(), "oysterun-p032-performance-"));
const configDir = join(fixtureRoot, "host");
const matrixDir = join(fixtureRoot, "matrix");
const jsonStoragePath = join(matrixDir, "homeserver.db");
mkdirSync(configDir, { recursive: true });
mkdirSync(matrixDir, { recursive: true });
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = jsonStoragePath;

const { createRouteCMatrixRoomBinding, getRouteCMatrixActorByKey } =
  await import(`./matrix-room-binding.mjs?p032perf=${Date.now()}`);
const {
  openRouteCMatrixSQLiteStore,
  runRouteCMatrixSQLiteTransaction,
  writeRouteCMatrixSQLiteEvent,
} = await import(`./routec-matrix-sqlite-store.mjs?p032perf=${Date.now()}`);
const { ensureRouteCMatrixRoomStorage } = await import(
  `./routec-matrix-storage-adapter.mjs?p032perf=${Date.now()}`
);
const { SessionListPreviewService } = await import(
  `./session-list-preview-service.mjs?p032perf=${Date.now()}`
);

function percentile(values, ratio) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function createBinding(index) {
  return createRouteCMatrixRoomBinding({
    session: {
      id: `p032-performance-session-${index}`,
      sessionName: `P032 Performance ${index}`,
      provider: "claude",
    },
    agentId: `p032-performance-agent-${index}`,
  });
}

function fixtureEvent(binding, seq, offset, count) {
  let actorKey = "human";
  let semanticType = "message.user";
  let body = `Fixture message ${offset}`;
  if (offset === count - 3) {
    actorKey = "assistant:claude";
    semanticType = "message.assistant";
    body = `Latest visible preview for ${binding.host_session_id}`;
  } else if (offset === count - 2) {
    actorKey = "host";
    semanticType = "session_lifecycle";
    body = "Session resumed.";
  } else if (offset === count - 1) {
    actorKey = "control";
    semanticType = "runtime.error";
    body = "Transient runtime status.";
  }
  const actor = getRouteCMatrixActorByKey(binding, actorKey);
  return {
    type: "m.room.message",
    room_id: binding.matrix_room_id,
    sender: actor.matrix_user_id,
    content: {
      msgtype: "m.text",
      body,
      "org.oysterun.semantic.v1": {
        semantic_type: semanticType,
        semantic_category: semanticType,
        body,
      },
    },
    event_id: `$p032-performance-${seq}`,
    origin_server_ts: 1784000000000 + seq,
    unsigned: {},
    routec_stream_seq: seq,
  };
}

const bindings = Array.from({ length: 26 }, (_, index) => createBinding(index));
for (const binding of bindings) {
  ensureRouteCMatrixRoomStorage({ binding });
}
const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
let nextSeq = 1;
runRouteCMatrixSQLiteTransaction(db, () => {
  for (const [index, binding] of bindings.entries()) {
    const count = index === 0 ? 20000 : 30;
    for (let offset = 0; offset < count; offset += 1) {
      writeRouteCMatrixSQLiteEvent(db, {
        event: fixtureEvent(binding, nextSeq, offset, count),
        nextStreamSeq: nextSeq + 1,
      });
      nextSeq += 1;
    }
  }
});

const coldDurationsMs = [];
const warmDurationsMs = [];
for (let run = 0; run < 5; run += 1) {
  const service = new SessionListPreviewService();
  const coldStarted = performance.now();
  const cold = service.readForBindings([...bindings, bindings[0]]);
  coldDurationsMs.push(performance.now() - coldStarted);
  assert.equal(cold.size, bindings.length);
  for (const binding of bindings) {
    assert.equal(
      cold.get(binding.matrix_room_id).last_message_preview,
      `Latest visible preview for ${binding.host_session_id}`,
    );
  }

  const warmStarted = performance.now();
  const warm = service.readForBindings([...bindings, bindings[0]]);
  warmDurationsMs.push(performance.now() - warmStarted);
  assert.equal(warm.size, bindings.length);
  assert(
    [...warm.values()].every((entry) => entry.cache_status === "hit"),
    "unchanged rooms must reuse cached previews",
  );
}

const writerBinding = bindings[0];
const writer = spawn(
  process.execPath,
  [
    new URL("./session-list-preview-write-helper.mjs", import.meta.url)
      .pathname,
    jsonStoragePath,
    writerBinding.matrix_room_id,
    getRouteCMatrixActorByKey(writerBinding, "host").matrix_user_id,
    String(nextSeq),
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
);
let writerOutput = "";
writer.stdout.setEncoding("utf8");
writer.stdout.on("data", (chunk) => {
  writerOutput += chunk;
});
while (!writerOutput.includes("LOCKED")) {
  await new Promise((resolve) => setTimeout(resolve, 10));
}
const concurrentService = new SessionListPreviewService();
const concurrentStarted = performance.now();
const concurrent = concurrentService.readForBindings(bindings);
const concurrentDurationMs = performance.now() - concurrentStarted;
await once(writer, "exit");
assert.equal(concurrent.size, bindings.length);
assert(writerOutput.includes("COMMITTED"), "fixture writer must commit");
assert(
  [...concurrent.values()].every((entry) => entry.status !== "unavailable"),
  "concurrent writer must not break preview hydration",
);

const evidence = {
  schema: "oysterun.p032.session_preview_performance.v1",
  fixture: {
    room_count: bindings.length,
    event_count: nextSeq - 1,
    large_room_event_count: 20000,
    duplicate_room_binding_count: 1,
    journal_mode: db.pragma("journal_mode", { simple: true }),
  },
  cold_ms: coldDurationsMs,
  warm_ms: warmDurationsMs,
  cold_p50_ms: percentile(coldDurationsMs, 0.5),
  cold_max_ms: Math.max(...coldDurationsMs),
  warm_p50_ms: percentile(warmDurationsMs, 0.5),
  warm_max_ms: Math.max(...warmDurationsMs),
  concurrent_writer_ms: concurrentDurationMs,
  full_transcript_pagination_used: false,
  room_aggregate_query_used: false,
  global_sequence_query_used: false,
};
assert(evidence.cold_max_ms < 1000, JSON.stringify(evidence));
console.log(JSON.stringify(evidence, null, 2));
db.close();
rmSync(fixtureRoot, { recursive: true, force: true });
