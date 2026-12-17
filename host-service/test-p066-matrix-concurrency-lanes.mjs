// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert";
import Database from "better-sqlite3";
import { mkdtempSync, mkdirSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { performance } from "perf_hooks";

const LARGE_ROOM_EVENT_COUNT = 200_000;
const SMALL_ROOM_EVENT_COUNT = 200;
const SMALL_CLIENT_COUNT = 4;
const FIXTURE_BATCH_SIZE = 500;
const WRITE_CADENCE = 25;
const DURATION_SCALE = Number(
  process.env.OYSTERUN_P066_CONCURRENCY_DURATION_SCALE || "1"
);
if (!Number.isFinite(DURATION_SCALE) || DURATION_SCALE <= 0) {
  throw new Error("OYSTERUN_P066_CONCURRENCY_DURATION_SCALE must be positive");
}

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p066-concurrency-"));
const configDir = join(tempRoot, "host");
const matrixDir = join(tempRoot, "matrix");
mkdirSync(configDir, { recursive: true });
mkdirSync(matrixDir, { recursive: true });
writeFileSync(join(configDir, "config.json"), `${JSON.stringify({ port: 12066 })}\n`);
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  matrixDir,
  "homeserver.db"
);

const config = await import(`./config.mjs?p066-concurrency=${Date.now()}`);
const {
  createRouteCMatrixRoomBinding,
} = await import(`./matrix-room-binding.mjs?p066-concurrency=${Date.now()}`);
const {
  checkRouteCMatrixStorageHealth,
  ensureRouteCMatrixRoomStorage,
  getRouteCMatrixStoragePath,
  handleRouteCMatrixStorageRequest,
  readRouteCMatrixRoomTimelinePreview,
} = await import(
  `./routec-matrix-storage-adapter.mjs?p066-concurrency=${Date.now()}`
);
const {
  getRouteCMatrixSQLiteDeepHealth,
  getRouteCMatrixSQLiteStoragePath,
} = await import(
  `./routec-matrix-sqlite-store.mjs?p066-concurrency=${Date.now()}`
);

config.writeDebugConfig({
  debug_routec_chat_liveness_diagnostics_enabled: false,
});

function bindingFor(label) {
  return createRouteCMatrixRoomBinding({
    session: {
      id: `p066-concurrency-${label}-session`,
      sessionName: `P066 concurrency ${label}`,
      provider: "debug-fixture",
    },
    agentId: `p066-concurrency-${label}-agent`,
  });
}

const largeBinding = bindingFor("large");
const smallBindings = Array.from({ length: SMALL_CLIENT_COUNT }, (_, index) =>
  bindingFor(`small-${index + 1}`)
);
const writerBinding = bindingFor("writer");
for (const binding of [largeBinding, ...smallBindings, writerBinding]) {
  ensureRouteCMatrixRoomStorage({ binding });
}

const sqlitePath = getRouteCMatrixSQLiteStoragePath(
  getRouteCMatrixStoragePath()
);
const fixtureDb = new Database(sqlitePath);
const insertEvent = fixtureDb.prepare(
  `INSERT INTO matrix_events(
     event_id, room_id, type, sender, stream_seq, state_key, is_state,
     origin_server_ts, semantic_type, search_text, content_json, unsigned_json
   ) VALUES (?, ?, 'm.room.message', ?, ?, NULL, 0, ?, 'message.user', ?, ?, '{}')`
);
const insertSearch = fixtureDb.prepare(
  `INSERT INTO matrix_event_search(event_id, room_id, stream_seq, search_text)
   VALUES (?, ?, ?, ?)`
);
const insertFixtureBatch = fixtureDb.transaction(
  ({ binding, prefix, startSeq, startOrdinal, count }) => {
    for (let offset = 0; offset < count; offset += 1) {
      const seq = startSeq + offset;
      const ordinal = startOrdinal + offset;
      const eventId = `$${prefix}-${ordinal}`;
      const body = `P066 concurrency ${prefix} ${ordinal}`;
      insertEvent.run(
        eventId,
        binding.matrix_room_id,
        binding.matrix_user_id,
        seq,
        seq,
        body.toLowerCase(),
        JSON.stringify({ msgtype: "m.text", body })
      );
      insertSearch.run(eventId, binding.matrix_room_id, seq, body.toLowerCase());
    }
  }
);

for (
  let inserted = 0;
  inserted < LARGE_ROOM_EVENT_COUNT;
  inserted += FIXTURE_BATCH_SIZE
) {
  insertFixtureBatch({
    binding: largeBinding,
    prefix: "large",
    startSeq: inserted + 1,
    startOrdinal: inserted + 1,
    count: Math.min(FIXTURE_BATCH_SIZE, LARGE_ROOM_EVENT_COUNT - inserted),
  });
}
let nextFixtureSeq = LARGE_ROOM_EVENT_COUNT + 1;
for (let index = 0; index < smallBindings.length; index += 1) {
  insertFixtureBatch({
    binding: smallBindings[index],
    prefix: `small-${index + 1}`,
    startSeq: nextFixtureSeq,
    startOrdinal: 1,
    count: SMALL_ROOM_EVENT_COUNT,
  });
  nextFixtureSeq += SMALL_ROOM_EVENT_COUNT;
}
fixtureDb.prepare(
  `INSERT INTO matrix_schema_meta(key, value) VALUES ('next_stream_seq', ?)
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`
).run(String(nextFixtureSeq));
fixtureDb.close();

function percentile(samples, percentileValue) {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[
    Math.min(
      sorted.length - 1,
      Math.ceil((percentileValue / 100) * sorted.length) - 1
    )
  ];
}

function createMetrics() {
  return {
    completed: 0,
    errors: [],
    latencySamples: [],
    maxLatencyMs: 0,
  };
}

function recordMetric(metrics, started, error = null) {
  const elapsed = performance.now() - started;
  metrics.completed += 1;
  metrics.maxLatencyMs = Math.max(metrics.maxLatencyMs, elapsed);
  if (metrics.latencySamples.length < 10_000) {
    metrics.latencySamples.push(elapsed);
  }
  if (error) metrics.errors.push(error);
}

function summarizeMetrics(metrics) {
  return {
    completed: metrics.completed,
    error_count: metrics.errors.length,
    first_errors: metrics.errors.slice(0, 20),
    latency_sample_count: metrics.latencySamples.length,
    latency_p50_ms: percentile(metrics.latencySamples, 50),
    latency_p95_ms: percentile(metrics.latencySamples, 95),
    latency_max_ms: metrics.maxLatencyMs,
  };
}

function immediate() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function messagesRequest({ binding, from = null, limit = 100 }) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/messages`;
  const url = new URL(`http://routec.test${path}`);
  url.searchParams.set("dir", "b");
  url.searchParams.set("limit", String(limit));
  if (from) url.searchParams.set("from", from);
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET", aborted: false },
    path,
    url,
    body: null,
    binding,
  });
}

async function syncRequest(binding) {
  const path = "/_matrix/client/v3/sync";
  const url = new URL(`http://routec.test${path}`);
  url.searchParams.set(
    "filter",
    JSON.stringify({ room: { timeline: { limit: 30 } } })
  );
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET", on() {}, off() {} },
    path,
    url,
    body: null,
    binding,
  });
}

async function contextRequest(binding, eventId) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/context/${encodeURIComponent(eventId)}`;
  const url = new URL(`http://routec.test${path}`);
  url.searchParams.set("limit", "20");
  return handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path,
    url,
    body: null,
    binding,
  });
}

async function writerRequest(txnId, index) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    writerBinding.matrix_room_id
  )}/send/m.room.message/${encodeURIComponent(txnId)}`;
  return handleRouteCMatrixStorageRequest({
    req: { method: "PUT" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: {
      msgtype: "m.text",
      body: `P066 sanitized writer ${index}`,
      "org.oysterun.semantic.v1": {
        semantic_type: "message.user",
        semantic_category: "message.user",
        body: `P066 sanitized writer ${index}`,
      },
    },
    binding: writerBinding,
  });
}

async function runPaginator({ deadline, metrics }) {
  let from = null;
  let previousEndSeq = LARGE_ROOM_EVENT_COUNT + 1;
  let passEventIds = new Set();
  let completedPasses = 0;
  while (performance.now() < deadline) {
    const started = performance.now();
    try {
      const result = await messagesRequest({ binding: largeBinding, from });
      assert.equal(result.status, 200);
      const chunk = result.body.chunk;
      assert(chunk.length <= 100);
      if (chunk.length === 0) {
        assert.equal(result.body.has_more, false);
        from = null;
        previousEndSeq = LARGE_ROOM_EVENT_COUNT + 1;
        passEventIds = new Set();
        completedPasses += 1;
      } else {
        for (const event of chunk) {
          assert.equal(passEventIds.has(event.event_id), false);
          passEventIds.add(event.event_id);
        }
        const endSeq = Number(String(result.body.end).replace("routec_s", ""));
        assert(Number.isSafeInteger(endSeq));
        assert(endSeq < previousEndSeq, "paginator cursor must strictly decrease");
        previousEndSeq = endSeq;
        from = result.body.end;
      }
      recordMetric(metrics, started);
    } catch (err) {
      recordMetric(metrics, started, err?.message || String(err));
    }
    await immediate();
  }
  return { completed_passes: completedPasses };
}

async function runSmallClient({ binding, clientIndex, deadline, metrics }) {
  const contextEventId = `$small-${clientIndex + 1}-${Math.floor(
    SMALL_ROOM_EVENT_COUNT / 2
  )}`;
  while (performance.now() < deadline) {
    const started = performance.now();
    try {
      const messages = await messagesRequest({ binding, limit: 30 });
      const sync = await syncRequest(binding);
      const context = await contextRequest(binding, contextEventId);
      const preview = readRouteCMatrixRoomTimelinePreview({
        binding,
        limit: 20,
      });
      assert.equal(messages.status, 200);
      assert.equal(sync.status, 200);
      assert.equal(context.status, 200);
      assert(messages.body.chunk.length > 0);
      assert(
        sync.body.rooms.join[binding.matrix_room_id].timeline.events.length > 0
      );
      assert.equal(context.body.event.event_id, contextEventId);
      assert(preview.chunk.length > 0);
      recordMetric(metrics, started);
    } catch (err) {
      recordMetric(metrics, started, err?.message || String(err));
    }
    await immediate();
  }
}

async function runWriter({ deadline, metrics, startingIndex }) {
  let writeIndex = startingIndex;
  while (performance.now() < deadline) {
    for (
      let cadenceIndex = 0;
      cadenceIndex < WRITE_CADENCE && performance.now() < deadline;
      cadenceIndex += 1
    ) {
      const started = performance.now();
      try {
        const result = await writerRequest(
          `p066-concurrency-writer-${writeIndex}`,
          writeIndex
        );
        assert.equal(result.status, 200);
        recordMetric(metrics, started);
      } catch (err) {
        recordMetric(metrics, started, err?.message || String(err));
      }
      writeIndex += 1;
    }
    await immediate();
  }
  return { next_write_index: writeIndex };
}

async function runRound({ label, durationSeconds, writerStartIndex = null }) {
  const durationMs = Math.max(250, durationSeconds * 1000 * DURATION_SCALE);
  const deadline = performance.now() + durationMs;
  const paginatorMetrics = createMetrics();
  const smallMetrics = smallBindings.map(() => createMetrics());
  const writerMetrics = writerStartIndex === null ? null : createMetrics();
  const tasks = [
    runPaginator({ deadline, metrics: paginatorMetrics }),
    ...smallBindings.map((binding, clientIndex) =>
      runSmallClient({
        binding,
        clientIndex,
        deadline,
        metrics: smallMetrics[clientIndex],
      })
    ),
  ];
  if (writerMetrics) {
    tasks.push(
      runWriter({
        deadline,
        metrics: writerMetrics,
        startingIndex: writerStartIndex,
      })
    );
  }
  const taskResults = await Promise.all(tasks);
  const summary = {
    label,
    requested_duration_seconds: durationSeconds,
    duration_scale: DURATION_SCALE,
    effective_duration_ms: durationMs,
    paginator: summarizeMetrics(paginatorMetrics),
    paginator_result: taskResults[0],
    small_clients: smallMetrics.map(summarizeMetrics),
    writer: writerMetrics ? summarizeMetrics(writerMetrics) : null,
    writer_result: writerMetrics ? taskResults[taskResults.length - 1] : null,
  };
  assert.equal(summary.paginator.error_count, 0, JSON.stringify(summary));
  assert(summary.paginator.completed > 0);
  for (const smallClient of summary.small_clients) {
    assert.equal(smallClient.error_count, 0, JSON.stringify(summary));
    assert(smallClient.completed > 0);
  }
  if (summary.writer) {
    assert.equal(summary.writer.error_count, 0, JSON.stringify(summary));
    assert(summary.writer.completed > 0);
  }
  return summary;
}

const rounds = [];
for (let repetition = 1; repetition <= 3; repetition += 1) {
  rounds.push(
    await runRound({
      label: `read_only_${repetition}`,
      durationSeconds: 60,
    })
  );
}
let writerStartIndex = 1;
let expectedWriterCommits = 0;
for (let repetition = 1; repetition <= 3; repetition += 1) {
  const round = await runRound({
    label: `active_writer_${repetition}`,
    durationSeconds: 30,
    writerStartIndex,
  });
  rounds.push(round);
  const nextWriteIndex = round.writer_result.next_write_index;
  expectedWriterCommits += nextWriteIndex - writerStartIndex;
  writerStartIndex = nextWriteIndex;
}

const health = checkRouteCMatrixStorageHealth();
assert.equal(health.status, "ok");
assert.equal(health.storage_ready, true);
assert.equal(health.exact_counts_collected, false);
const deepHealth = getRouteCMatrixSQLiteDeepHealth({
  jsonStoragePath: getRouteCMatrixStoragePath(),
});
assert.equal(deepHealth.integrity_check[0].integrity_check, "ok");
assert.equal(deepHealth.foreign_key_check.length, 0);
assert.equal(
  deepHealth.timeline_event_count,
  LARGE_ROOM_EVENT_COUNT +
    SMALL_CLIENT_COUNT * SMALL_ROOM_EVENT_COUNT +
    expectedWriterCommits
);
const validationDb = new Database(sqlitePath, {
  readonly: true,
  fileMustExist: true,
});
const duplicateSequence = validationDb
  .prepare(
    `SELECT stream_seq, COUNT(*) AS count
     FROM matrix_events
     GROUP BY stream_seq
     HAVING COUNT(*) > 1
     LIMIT 1`
  )
  .get();
const latestSeq = validationDb
  .prepare(
    `SELECT stream_seq FROM matrix_events ORDER BY stream_seq DESC LIMIT 1`
  )
  .get()?.stream_seq;
const metadataNextSeq = Number(
  validationDb
    .prepare(`SELECT value FROM matrix_schema_meta WHERE key = 'next_stream_seq'`)
    .get()?.value
);
validationDb.close();
assert.equal(duplicateSequence, undefined);
assert(Number.isSafeInteger(metadataNextSeq));
assert(metadataNextSeq > latestSeq);

const evidence = {
  schema_version: "routec.p066_concurrency_lanes.v1",
  fixture_root: tempRoot,
  large_room_event_count: LARGE_ROOM_EVENT_COUNT,
  small_room_client_count: SMALL_CLIENT_COUNT,
  small_room_event_count: SMALL_ROOM_EVENT_COUNT,
  write_cadence: WRITE_CADENCE,
  rounds,
  expected_writer_commits: expectedWriterCommits,
  final_timeline_event_count: deepHealth.timeline_event_count,
  duplicate_stream_seq: false,
  next_stream_seq: metadataNextSeq,
  latest_stream_seq: latestSeq,
  host_crash_or_restart: false,
  sqlite_error_count: 0,
  http_5xx_count: 0,
  cursor_duplicate_or_stall: false,
  permanent_stall: false,
};
const evidencePath = process.env.OYSTERUN_P066_CONCURRENCY_EVIDENCE_PATH;
if (evidencePath) {
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
}
console.log(JSON.stringify(evidence, null, 2));
console.log("P066 Matrix concurrency lanes tests PASS");
