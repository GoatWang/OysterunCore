// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  admitSessionCollectionLiveSession,
  SessionCollectionService,
  compareSessionCollectionRows,
  isSessionCollectionLiveSessionAdmitted,
} from "./session-collection-service.mjs";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";

const core = (id, name = id, extra = {}) => ({
  kind: "running",
  session_id: id,
  agent_id: `agent-${id}`,
  session_name: name,
  tags: [],
  agent_folder: `/fixture/${id}`,
  runtime: "codex",
  model: "gpt-test",
  started_at: null,
  last_active_at: null,
  running: true,
  resume_supported: false,
  resume_unavailable_reason: null,
  ...extra,
});
const historyCore = (id, name = id, extra = {}) =>
  core(id, name, {
    kind: "history",
    running: false,
    resume_supported: true,
    ...extra,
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

// Real producer -> consumer catch-up: A changes at r2, B changes at r3, and
// the single final r3 envelope legitimately carries A's r2 row revision.
let rows = [core("a", "A1"), core("b", "B1")];
const producer = new SessionCollectionService({
  readRows: () => rows,
  collectionId: "generation-a",
});
producer.reconcile({ changeKinds: ["initial"] });
const controller = createSessionDataController({
  scope: "fixture",
  readCollectionSnapshot: () => producer.snapshot({ view: "running" }),
  readCollectionDelta: ({ collectionId, sinceRevision }) =>
    producer.delta({ collectionId, sinceRevision, view: "running" }),
  readDecoration: decoration,
});
await controller.refreshMetadata();
rows = [core("a", "A2"), core("b", "B1")];
producer.reconcile({ changeKinds: ["rename"] });
rows = [core("a", "A2"), core("b", "B3", { tags: ["Research"] })];
producer.reconcile({ changeKinds: ["tags"] });
const catchup = producer.delta({
  collectionId: "generation-a",
  sinceRevision: 1,
  view: "running",
});
assert.equal(catchup.revision, 3);
assert.deepEqual(
  catchup.upserts.map((row) => [row.session_id, row.collection_revision, row.row_revision]),
  [
    ["a", 2, 2],
    ["b", 3, 3],
  ]
);
await controller.reconcileCollection({ changed: true });
assert.deepEqual(
  controller.getSnapshot().rows.map((row) => [row.session_id, row.session_name]),
  [
    ["a", "A2"],
    ["b", "B3"],
  ]
);
assert.equal(controller.getSnapshot().collection_revision, 3);

// The canonical owner cannot publish the runtime-created row until every
// existing navigation prerequisite, including binding, becomes true.
const pendingSession = {
  id: "delayed",
  agentId: "agent-delayed",
  sessionName: "Delayed",
  cwd: "/fixture/delayed",
  provider: "codex",
  providerReadinessDeferred: true,
  _ready: false,
  providerReady: false,
  chatShellReady: false,
  historyCommitted: false,
};
let binding = null;
const admittedSessionIds = new Set();
const admissionProducer = new SessionCollectionService({
  collectionId: "admission-generation",
  readRows: () =>
    admittedSessionIds.has(pendingSession.id) &&
    isSessionCollectionLiveSessionAdmitted(pendingSession, binding)
      ? [core("delayed", "Delayed")]
      : [],
});
assert.equal(
  admitSessionCollectionLiveSession({
    session: pendingSession,
    binding,
    admittedSessionIds,
  }),
  null
);
assert.equal(admissionProducer.reconcile({ changeKinds: ["runtime_started"] }), null);
assert.deepEqual(admissionProducer.snapshot({ view: "running" }).rows, []);
pendingSession._ready = true;
pendingSession.providerReady = true;
pendingSession.chatShellReady = true;
pendingSession.historyCommitted = true;
assert.equal(admissionProducer.reconcile({ changeKinds: ["readiness"] }), null);
assert.deepEqual(admissionProducer.snapshot({ view: "running" }).rows, []);
assert.throws(
  () =>
    admitSessionCollectionLiveSession({
      session: pendingSession,
      binding,
      admittedSessionIds,
      required: true,
    }),
  (error) => error.code === "session_collection_admission_incomplete"
);
binding = {
  host_session_id: "delayed",
  host_agent_id: "agent-delayed",
  matrix_room_id: "!delayed:fixture",
};
assert.equal(
  admitSessionCollectionLiveSession({
    session: pendingSession,
    binding,
    admittedSessionIds,
    required: true,
  }),
  "delayed"
);
const admitted = admissionProducer.reconcile({ changeKinds: ["binding", "create"] });
assert.equal(admitted.revision, 1);
assert.deepEqual(
  admissionProducer.snapshot({ view: "running" }).rows.map((row) => row.session_id),
  ["delayed"]
);

// A Host generation replacement must apply even when both generations use r1.
let activeProducer = producer;
const generationController = createSessionDataController({
  scope: "fixture-generation",
  readCollectionSnapshot: () => activeProducer.snapshot({ view: "running" }),
  readCollectionDelta: ({ collectionId, sinceRevision }) =>
    activeProducer.delta({ collectionId, sinceRevision, view: "running" }),
  readDecoration: decoration,
});
await generationController.refreshMetadata();
let replacementRows = [core("replacement", "Replacement")];
activeProducer = new SessionCollectionService({
  readRows: () => replacementRows,
  collectionId: "generation-b",
});
activeProducer.reconcile({ changeKinds: ["restore"] });
await generationController.reconcileCollection({ changed: true });
assert.equal(generationController.getSnapshot().collection_id, "generation-b");
assert.equal(generationController.getSnapshot().collection_revision, 1);
assert.deepEqual(
  generationController.getSnapshot().rows.map((row) => row.session_id),
  ["replacement"]
);

// Host and client use the same missing/equal timestamp semantics and stable ID
// tiebreaker. A real producer delta forces the client-side comparator to run.
const unordered = [
  core("missing-z"),
  core("equal-b", "equal-b", {
    started_at: "2026-09-20T10:00:00.000Z",
    last_active_at: "2026-09-20T11:00:00.000Z",
  }),
  core("equal-a", "equal-a", {
    started_at: "2026-09-20T10:00:00.000Z",
    last_active_at: "2026-09-20T11:00:00.000Z",
  }),
  core("missing-a"),
];
const ordered = [...unordered].sort(compareSessionCollectionRows);
assert.deepEqual(ordered.map((row) => row.session_id), [
  "equal-a",
  "equal-b",
  "missing-a",
  "missing-z",
]);
let orderRows = [unordered[0]];
const orderProducer = new SessionCollectionService({
  readRows: () => orderRows,
  collectionId: "order-generation",
});
orderProducer.reconcile({ changeKinds: ["initial"] });
const orderController = createSessionDataController({
  scope: "fixture-order",
  readCollectionSnapshot: () => orderProducer.snapshot({ view: "running" }),
  readCollectionDelta: ({ collectionId, sinceRevision }) =>
    orderProducer.delta({ collectionId, sinceRevision, view: "running" }),
  readDecoration: decoration,
});
await orderController.refreshMetadata();
orderRows = unordered;
orderProducer.reconcile({ changeKinds: ["create", "rename"] });
await orderController.reconcileCollection({ changed: true });
assert.deepEqual(
  orderController.getSnapshot().rows.map((row) => row.session_id),
  ordered.map((row) => row.session_id)
);
assert.deepEqual(
  orderController.getSnapshot().rows.map((row) => row.session_id),
  orderProducer.snapshot({ view: "running" }).rows.map((row) => row.session_id)
);

// A snapshot/feed race cannot lose the row committed after the snapshot read:
// the changed wake-up marks one dirty reconciliation and catches up by delta.
let raceRows = [core("race-a")];
const raceProducer = new SessionCollectionService({
  readRows: () => raceRows,
  collectionId: "race-generation",
});
raceProducer.reconcile({ changeKinds: ["initial"] });
let releaseSnapshot;
const snapshotGate = new Promise((resolve) => {
  releaseSnapshot = resolve;
});
let capturedSnapshot;
const raceController = createSessionDataController({
  scope: "fixture-race",
  readCollectionSnapshot: async () => {
    capturedSnapshot = raceProducer.snapshot({ view: "running" });
    await snapshotGate;
    return capturedSnapshot;
  },
  readCollectionDelta: ({ collectionId, sinceRevision }) =>
    raceProducer.delta({ collectionId, sinceRevision, view: "running" }),
  readDecoration: decoration,
});
const initialRaceRead = raceController.refreshMetadata();
await Promise.resolve();
raceRows = [core("race-a"), core("race-b")];
raceProducer.reconcile({ changeKinds: ["create"] });
void raceController.reconcileCollection({ changed: true });
releaseSnapshot();
await initialRaceRead;
for (let attempt = 0; attempt < 20; attempt += 1) {
  if (raceController.getSnapshot().collection_revision === 2) break;
  await new Promise((resolve) => setImmediate(resolve));
}
assert.equal(raceController.getSnapshot().collection_revision, 2);
assert.deepEqual(
  raceController.getSnapshot().rows.map((row) => row.session_id),
  ["race-a", "race-b"]
);

// A disconnected client beyond retained deltas performs one bounded reset
// snapshot, while replayed older notifications cannot lower the revision.
let gapRows = [core("gap-a")];
const gapProducer = new SessionCollectionService({
  readRows: () => gapRows,
  collectionId: "gap-generation",
  retention: 1,
});
gapProducer.reconcile({ changeKinds: ["initial"] });
let gapSnapshotReads = 0;
const gapController = createSessionDataController({
  scope: "fixture-gap",
  readCollectionSnapshot: () => {
    gapSnapshotReads += 1;
    return gapProducer.snapshot({ view: "running" });
  },
  readCollectionDelta: ({ collectionId, sinceRevision }) =>
    gapProducer.delta({ collectionId, sinceRevision, view: "running" }),
  readDecoration: decoration,
});
await gapController.refreshMetadata();
gapRows = [core("gap-a"), core("gap-b")];
gapProducer.reconcile({ changeKinds: ["create"] });
gapRows = [core("gap-a"), core("gap-b"), core("gap-c")];
gapProducer.reconcile({ changeKinds: ["create"] });
await gapController.reconcileCollection({ changed: true });
assert.equal(gapSnapshotReads, 2);
assert.equal(gapController.getSnapshot().collection_revision, 3);
assert.deepEqual(
  gapController.getSnapshot().rows.map((row) => row.session_id),
  ["gap-a", "gap-b", "gap-c"]
);
await gapController.reconcileCollection({ changed: true });
assert.equal(gapController.getSnapshot().collection_revision, 3);

// Same-ID Resume replaces History once; branch Resume adds one child identity.
// A failed restore remains absent, and a new generation retains only the
// successfully admitted navigable rows.
let lifecycleRows = [historyCore("resume-source", "Resume Source")];
let lifecycleProducer = new SessionCollectionService({
  readRows: () => lifecycleRows,
  collectionId: "lifecycle-generation-a",
});
lifecycleProducer.reconcile({ changeKinds: ["initial", "history"] });
const lifecycleController = createSessionDataController({
  scope: "fixture-lifecycle",
  readCollectionSnapshot: () =>
    lifecycleProducer.snapshot({ view: "all" }),
  readCollectionDelta: ({ collectionId, sinceRevision }) =>
    lifecycleProducer.delta({ collectionId, sinceRevision, view: "all" }),
  readDecoration: decoration,
});
await lifecycleController.refreshMetadata();
lifecycleRows = [core("resume-source", "Resume Source")];
lifecycleProducer.reconcile({ changeKinds: ["resume", "admission"] });
await lifecycleController.reconcileCollection({ changed: true });
assert.deepEqual(
  lifecycleController.getSnapshot().rows.map((row) => [row.session_id, row.kind]),
  [["resume-source", "running"]]
);
lifecycleRows = [
  core("resume-source", "Resume Source"),
  core("branch-child", "Branch Child"),
];
lifecycleProducer.reconcile({ changeKinds: ["branch_resume", "admission"] });
await lifecycleController.reconcileCollection({ changed: true });
assert.deepEqual(
  lifecycleController.getSnapshot().rows.map((row) => row.session_id).sort(),
  ["branch-child", "resume-source"]
);
lifecycleRows = [core("resume-source", "Resume Source")];
lifecycleProducer = new SessionCollectionService({
  readRows: () => lifecycleRows,
  collectionId: "lifecycle-generation-b",
});
lifecycleProducer.reconcile({
  changeKinds: ["restore", "restore_failed_omitted"],
  affectedSessionIds: ["resume-source", "failed-restore"],
});
await lifecycleController.reconcileCollection({ changed: true });
assert.equal(lifecycleController.getSnapshot().collection_id, "lifecycle-generation-b");
assert.deepEqual(
  lifecycleController.getSnapshot().rows.map((row) => row.session_id),
  ["resume-source"]
);
assert.equal(
  lifecycleController.getSnapshot().rows.some(
    (row) => row.session_id === "failed-restore"
  ),
  false
);

console.log("P242 producer/controller integration checks passed");

// Row-local tag diagnostics survive canonical snapshots and deltas and clear on
// repaired metadata without hiding the Session or retaining stale errors.
const tagError = { code: 'session_tag_comma_forbidden', message: 'Invalid saved tag' };
let diagnosticRows = [core('healthy', 'Healthy'), historyCore('bad', 'Corrupt', { session_tags_error: tagError, session_tag_labels_error: { code: 'session_tag_labels_unavailable', message: 'Invalid provenance' } })];
const diagnosticProducer = new SessionCollectionService({ readRows: () => diagnosticRows });
diagnosticProducer.reconcile();
const diagnosticController = createSessionDataController({
  scope: 'private-diagnostic-fixture',
  readCollectionSnapshot: () => diagnosticProducer.snapshot(),
  readCollectionDelta: ({ collectionId, sinceRevision }) => diagnosticProducer.delta({ collectionId, sinceRevision }),
  readDecoration: decoration,
});
await diagnosticController.refreshMetadata();
assert.deepEqual(diagnosticController.getSnapshot().rows.find(row => row.session_id === 'bad').session_tags_error, tagError);
assert.equal(diagnosticController.getSnapshot().rows.length, 2);
diagnosticRows = [core('healthy', 'Healthy'), historyCore('bad', 'Corrupt', { tags: ['Fixed'] })];
diagnosticProducer.reconcile({ changeKinds: ['tags'] });
await diagnosticController.reconcileCollection({ changed: true });
assert.equal(diagnosticController.getSnapshot().rows.find(row => row.session_id === 'bad').session_tags_error, null);
assert.equal(diagnosticController.getSnapshot().rows.length, 2);
console.log('PASS row-local tag diagnostic snapshot/delta/clear (5 assertions)');
assert.equal(diagnosticController.getSnapshot().rows.find(row => row.session_id === 'bad').session_tag_labels_error, null);
