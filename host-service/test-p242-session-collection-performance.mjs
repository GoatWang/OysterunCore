// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";
import {
  SessionCollectionService,
  compareSessionCollectionRows,
} from "./session-collection-service.mjs";

const percentile = (values, fraction) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] || 0;
};
const historyRow = (index) => ({
  kind: "history",
  session_id: `history-${String(index).padStart(3, "0")}`,
  agent_id: `history-agent-${index}`,
  session_name: `History ${index}`,
  tags: index % 2 ? [] : ["Archive"],
  agent_folder: `/fixture/history-${index}`,
  runtime: "codex",
  model: "gpt-test",
  started_at:
    index % 4 === 0 ? null : "2026-09-20T01:00:00.000Z",
  last_active_at:
    index % 3 === 0 ? null : "2026-09-20T02:00:00.000Z",
  running: false,
  resume_supported: true,
  resume_unavailable_reason: null,
});
const runningRow = (index) => ({
  kind: "running",
  session_id: `live-${String(index).padStart(2, "0")}`,
  agent_id: `live-agent-${index}`,
  session_name: `Live ${index}`,
  tags: index % 2 ? ["Research"] : [],
  agent_folder: `/fixture/live-${index}`,
  runtime: "codex",
  model: "gpt-test",
  started_at:
    index % 4 === 0 ? null : "2026-09-20T03:00:00.000Z",
  last_active_at:
    index % 3 === 0 ? null : "2026-09-20T04:00:00.000Z",
  running: true,
  resume_supported: false,
  resume_unavailable_reason: null,
});
const decoration = () => ({
  status: "session_list_previews",
  session_rows: [],
  session_count: 0,
  previews: [],
  unread_session_count: 0,
  session_switcher_projection_contract:
    "routec.p217_live_session_switcher_projection.v1",
  session_switcher_projection_batched: true,
  session_switcher_per_row_http_requests: 0,
  session_switcher_matrix_query_count: 0,
  unread_scope: "live",
  unread_projection_contract:
    "routec.p236_live_completed_session_unread_projection.v1",
});
// The harness timeout only detects a wedged test. The two-second product
// acceptance is asserted independently from the measured p95 below.
const waitFor = async (label, predicate, timeoutMs = 10_000) => {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`${label} timed out`);
};

let rows = Array.from({ length: 100 }, (_, index) => historyRow(index));
const producer = new SessionCollectionService({
  collectionId: "a17-performance-generation",
  readRows: () => rows,
  retention: 128,
});
producer.reconcile({ changeKinds: ["initial"] });

const hostAssemblyMs = [];
const renderMs = [];
const createStartedAt = new Map();
const createVisibleMs = [];
let responseBytes = 0;
let requestCount = 0;
const requestsByClient = {};
const clientDefinitions = [
  { id: "dashboard-all", view: "all" },
  { id: "chat-desktop", view: "running" },
  { id: "chat-phone-closed", view: "running" },
];
const controllers = [];
const unsubscriptions = [];
const heapBefore = process.memoryUsage().heapUsed;

for (const definition of clientDefinitions) {
  requestsByClient[definition.id] = { snapshot: 0, delta: 0 };
  const measuredRead = (kind, read) => {
    const started = performance.now();
    const value = read();
    hostAssemblyMs.push(performance.now() - started);
    requestCount += 1;
    requestsByClient[definition.id][kind] += 1;
    responseBytes += Buffer.byteLength(JSON.stringify(value));
    return value;
  };
  const controller = createSessionDataController({
    scope: `${definition.id}:auth-fixture`,
    readCollectionSnapshot: () =>
      measuredRead("snapshot", () =>
        producer.snapshot({ view: definition.view })
      ),
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      measuredRead("delta", () =>
        producer.delta({
          collectionId,
          sinceRevision,
          view: definition.view,
        })
      ),
    readDecoration: decoration,
  });
  const unsubscribeRender = controller.subscribe((snapshot) => {
    const renderStarted = performance.now();
    // Exercise the selector/render work that each document performs. The
    // phone drawer remains closed during the burst; opening it later reads
    // this already-updated snapshot and must not issue another request.
    snapshot.rows.map((row) => `${row.session_id}:${row.session_name}`);
    for (const row of snapshot.rows) {
      const visibility = createStartedAt.get(row.session_id);
      if (visibility && !visibility.seen.has(definition.id)) {
        createVisibleMs.push(performance.now() - visibility.started);
        visibility.seen.add(definition.id);
        if (visibility.seen.size === clientDefinitions.length) {
          createStartedAt.delete(row.session_id);
        }
      }
    }
    renderMs.push(performance.now() - renderStarted);
  });
  const unsubscribeFeed = producer.subscribe(() => {
    void controller.reconcileCollection({ changed: true }).catch((error) => {
      queueMicrotask(() => {
        throw error;
      });
    });
  });
  controllers.push({ ...definition, controller });
  unsubscriptions.push(unsubscribeRender, unsubscribeFeed);
}

await Promise.all(
  controllers.map(({ controller }) => controller.refreshMetadata())
);
assert.equal(
  controllers.find(({ id }) => id === "dashboard-all").controller.getSnapshot()
    .rows.length,
  100
);
assert.equal(
  controllers.find(({ id }) => id === "chat-phone-closed").controller.getSnapshot()
    .rows.length,
  0
);

const loopProbeStarted = performance.now();
const loopProbe = new Promise((resolve) =>
  setImmediate(() => resolve(performance.now() - loopProbeStarted))
);
for (let index = 0; index < 20; index += 1) {
  const row = runningRow(index);
  createStartedAt.set(row.session_id, {
    started: performance.now(),
    seen: new Set(),
  });
  rows = [...rows, row];
  producer.reconcile({
    changeKinds: [index % 2 ? "rename" : "create", "tags"],
    affectedSessionIds: [row.session_id],
  });
}
const eventLoopDelayMs = await loopProbe;
await waitFor("three-client final revision", () =>
  controllers.every(
    ({ controller }) => controller.getSnapshot().collection_revision === 21
  )
);

const hostAll = producer.snapshot({ view: "all" });
const hostRunning = producer.snapshot({ view: "running" });
assert.equal(hostAll.rows.length, 120);
assert.equal(hostRunning.rows.length, 20);
assert.equal(hostAll.revision, 21);
for (const { id, view, controller } of controllers) {
  const expected = (view === "all" ? hostAll : hostRunning).rows.map(
    (row) => row.session_id
  );
  assert.deepEqual(
    controller.getSnapshot().rows.map((row) => row.session_id),
    expected,
    `${id} final order must match the Host snapshot`
  );
  assert.equal(controller.diagnostics().listener_count, 1);
}
assert.deepEqual(
  [...hostAll.rows].sort(compareSessionCollectionRows).map((row) => row.session_id),
  hostAll.rows.map((row) => row.session_id)
);
assert.equal(producer.diagnostics().listener_count, 3);
assert.equal(createVisibleMs.length, 60);
assert(requestCount <= 9, `request count was not coalesced: ${requestCount}`);
const phoneBeforeOpenRequests = requestCount;
const phoneRowsOnOpen = controllers
  .find(({ id }) => id === "chat-phone-closed")
  .controller.getSnapshot().rows;
assert.equal(phoneRowsOnOpen.length, 20);
assert.equal(requestCount, phoneBeforeOpenRequests);

const createToVisibleP95Ms = percentile(createVisibleMs, 0.95);
assert(
  createToVisibleP95Ms <= 2_000,
  `create-to-visible p95 exceeded acceptance: ${createToVisibleP95Ms}ms`
);
const heapAfter = process.memoryUsage().heapUsed;
const retainedListenerCount = {
  host: producer.diagnostics().listener_count,
  clients: Object.fromEntries(
    controllers.map(({ id, controller }) => [
      id,
      controller.diagnostics().listener_count,
    ])
  ),
};
const receipt = {
  schema: "oysterun.p242.a17_performance.v1",
  status: "PASS",
  fixture: {
    client_count: 3,
    history_count: 100,
    roster_mutation_count: 20,
    collection_id: hostAll.collection_id,
  },
  metrics: {
    request_count: requestCount,
    requests_by_client: requestsByClient,
    response_bytes: responseBytes,
    host_assembly_p95_ms: Number(percentile(hostAssemblyMs, 0.95).toFixed(3)),
    host_assembly_max_ms: Number(Math.max(...hostAssemblyMs).toFixed(3)),
    event_loop_delay_ms: Number(eventLoopDelayMs.toFixed(3)),
    render_p95_ms: Number(percentile(renderMs, 0.95).toFixed(3)),
    render_max_ms: Number(Math.max(...renderMs).toFixed(3)),
    create_to_visible_p95_ms: Number(createToVisibleP95Ms.toFixed(3)),
    create_to_visible_acceptance_ms: 2_000,
    retained_listener_count: retainedListenerCount,
    heap_delta_bytes: heapAfter - heapBefore,
  },
  final: {
    revision: hostAll.revision,
    all_row_count: hostAll.rows.length,
    running_row_count: hostRunning.rows.length,
    order_sha256: createHash("sha256")
      .update(hostAll.rows.map((row) => row.session_id).join("\n"))
      .digest("hex"),
    phone_closed_then_open_extra_requests: requestCount - phoneBeforeOpenRequests,
  },
};

for (const unsubscribe of unsubscriptions) unsubscribe();
for (const { controller } of controllers) controller.dispose();
assert.equal(producer.diagnostics().listener_count, 0);
assert(controllers.every(({ controller }) => controller.diagnostics().listener_count === 0));
receipt.cleanup = {
  host_listener_count: producer.diagnostics().listener_count,
  client_listener_counts: Object.fromEntries(
    controllers.map(({ id, controller }) => [
      id,
      controller.diagnostics().listener_count,
    ])
  ),
};

console.log(JSON.stringify(receipt, null, 2));
