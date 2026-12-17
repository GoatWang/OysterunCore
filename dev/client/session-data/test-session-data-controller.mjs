import assert from "node:assert/strict";
import {
  assertSessionCollectionDelta,
  assertSessionCollectionSnapshot,
  assertSessionDecorationResponse,
  assertSessionMetadataResponse,
  createSessionDataController,
} from "./session-data-controller.mjs";

let passed = 0;
const test = async (name, run) => {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
};
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const row = (id, name = id) => ({
  kind: "running",
  session_id: id,
  agent_id: `agent-${id}`,
  session_name: name,
  agent_folder: `/fixture/${id}`,
  runtime: "codex",
  model: "gpt-test",
  started_at: null,
  last_active_at: null,
  running: true,
  resume_supported: false,
  resume_unavailable_reason: null,
});
const metadata = (...rows) => ({
  status: "session_list_metadata",
  session_switcher_metadata_contract: "routec.p236_live_session_metadata.v1",
  session_rows: rows,
  session_count: rows.length,
});
const livePreview = (id, unread = false, extra = {}) => ({
  session_id: id,
  status: "ready",
  last_message_preview: `preview-${id}`,
  latest_committed_seq: 9,
  completed_unread_status: "ready",
  latest_completed_event_id: `$${id}`,
  latest_completed_stream_seq: 8,
  read_through_stream_seq: unread ? 0 : 8,
  has_unread_completed_message: unread,
  cache_status: "hit",
  error_code: null,
  ...extra,
});
const historyPreview = (id) => ({
  session_id: id,
  status: "ready",
  last_message_preview: `preview-${id}`,
  latest_committed_seq: 7,
  completed_unread_status: "not_applicable",
  cache_status: "hit",
  error_code: null,
});
const decoration = ({ rows, previews, unread = 0, live = true }) => ({
  status: "session_list_previews",
  session_rows: rows.map((entry) => ({ ...entry, matrix_room_id: `!${entry.session_id}` })),
  session_count: rows.length,
  previews,
  unread_session_count: unread,
  session_switcher_projection_contract:
    "routec.p217_live_session_switcher_projection.v1",
  session_switcher_projection_batched: true,
  session_switcher_per_row_http_requests: 0,
  session_switcher_matrix_query_count: 0,
  ...(live
    ? {
        unread_scope: "live",
        unread_projection_contract:
          "routec.p236_live_completed_session_unread_projection.v1",
      }
    : {}),
});
const collectionRow = (id, revision, extra = {}) => ({
  ...row(id),
  tags: [],
  collection_revision: revision,
  row_revision: revision,
  ...extra,
});
const collectionSnapshot = (revision, ...rows) => ({
  contract: "oysterun.session_collection_snapshot.v1",
  collection_id: "host-generation-a",
  revision,
  rows,
});
const collectionDelta = ({ from, revision, upserts = [], removals = [], reset = false }) => ({
  contract: "oysterun.session_collection_delta.v1",
  collection_id: "host-generation-a",
  from_revision: from,
  revision,
  upserts,
  removals,
  reset_required: reset,
});

await test("versioned collection validators reject malformed generations and patches", () => {
  assert.equal(
    assertSessionCollectionSnapshot(collectionSnapshot(1, collectionRow("a", 1))).revision,
    1
  );
  assert.throws(() =>
    assertSessionCollectionSnapshot(collectionSnapshot(2, collectionRow("a", 1)))
  );
  assert.throws(() =>
    assertSessionCollectionDelta(
      collectionDelta({
        from: 1,
        revision: 2,
        upserts: [collectionRow("a", 2)],
        removals: [{ session_id: "a" }],
      })
    )
  );
});

await test("collection wake-ups coalesce and preserve decoration fencing", async () => {
  const deltas = [];
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readCollectionSnapshot: () =>
      collectionSnapshot(1, collectionRow("a", 1, { session_name: "A" })),
    readCollectionDelta: () => {
      const wait = deferred();
      deltas.push(wait);
      return wait.promise;
    },
    readDecoration: () =>
      decoration({ rows: [row("a")], previews: [livePreview("a")] }),
  });
  await controller.refreshMetadata();
  const pending = controller.reconcileCollection({ changed: true });
  await Promise.resolve();
  for (let index = 0; index < 20; index += 1) {
    controller.reconcileCollection({ changed: true }).catch(() => undefined);
  }
  assert.equal(deltas.length, 1);
  deltas[0].resolve(
    collectionDelta({
      from: 1,
      revision: 2,
      upserts: [collectionRow("b", 2, { session_name: "B" })],
    })
  );
  await pending;
  await Promise.resolve();
  assert.equal(controller.getSnapshot().rows.length, 2);
  assert.equal(deltas.length, 2);
  deltas[1].resolve(collectionDelta({ from: 2, revision: 2 }));
  await deltas[1].promise;
  await Promise.resolve();
  assert.equal(controller.diagnostics().collection_dirty, false);
});

await test("collection replacement rejects old generation and resets through one snapshot", async () => {
  let snapshots = 0;
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readCollectionSnapshot: () => {
      snapshots += 1;
      return snapshots === 1
        ? collectionSnapshot(1, collectionRow("a", 1))
        : {
            ...collectionSnapshot(1, collectionRow("b", 1)),
            collection_id: "host-generation-b",
          };
    },
    readCollectionDelta: () => ({
      ...collectionDelta({ from: 1, revision: 1, reset: true }),
      collection_id: "host-generation-b",
    }),
    readDecoration: () => decoration({ rows: [], previews: [] }),
  });
  await controller.refreshMetadata();
  await controller.reconcileCollection({ changed: true });
  assert.equal(controller.getSnapshot().collection_id, "host-generation-b");
  assert.deepEqual(controller.getSnapshot().rows.map((entry) => entry.session_id), ["b"]);
  assert.equal(snapshots, 2);
});

await test("metadata validator rejects decoration and duplicate identities", () => {
  assert.equal(assertSessionMetadataResponse(metadata(row("a"))).session_count, 1);
  assert.throws(() =>
    assertSessionMetadataResponse(metadata({ ...row("a"), matrix_room_id: "!a" }))
  );
  assert.throws(() => assertSessionMetadataResponse(metadata(row("a"), row("a"))));
});

await test("live validator distinguishes ready, not-applicable, unknown and real zero", () => {
  const value = decoration({
    rows: [row("a")],
    previews: [livePreview("a")],
    unread: 0,
  });
  assert.equal(assertSessionDecorationResponse(value).unread_session_count, 0);
  assert.throws(() =>
    assertSessionDecorationResponse({ ...value, unread_session_count: undefined })
  );
  assert.throws(() =>
    assertSessionDecorationResponse({ ...value, previews: [] })
  );
  assert.throws(() =>
    assertSessionDecorationResponse({ ...value, unread_session_count: 1 })
  );
  assert.equal(
    assertSessionDecorationResponse({
      ...value,
      session_rows: [{
        ...row("history"),
        kind: "history",
        running: false,
        matrix_room_id: "!history",
      }],
      previews: [historyPreview("history")],
    }).previews[0].completed_unread_status,
    "not_applicable"
  );
  assert.throws(() =>
    assertSessionDecorationResponse({
      ...value,
      previews: [{ ...livePreview("a"), completed_unread_status: "unknown" }],
    })
  );
  assert.throws(() =>
    assertSessionDecorationResponse({
      ...value,
      previews: [
        {
          ...historyPreview("history"),
          has_unread_completed_message: false,
        },
      ],
    })
  );
});

await test("externally owned metadata uses the same validation and publication path", () => {
  const controller = createSessionDataController({
    scope: "dashboard:auth-a",
    readMetadata: () => metadata(),
    readDecoration: () => decoration({ rows: [], previews: [] }),
  });
  controller.acceptMetadata(metadata(row("a", "Catalog A")));
  assert.equal(controller.getSnapshot().core_status, "ready");
  assert.equal(controller.getSnapshot().rows[0].session_name, "Catalog A");
  assert.throws(() => controller.acceptMetadata(metadata(row("a"), row("a"))));
});

await test("legacy full response remains accepted without live marker", () => {
  const preview = livePreview("a");
  delete preview.completed_unread_status;
  const value = decoration({
    rows: [row("a")],
    previews: [preview],
    live: false,
  });
  assert.equal(assertSessionDecorationResponse(value), value);
});

await test("metadata publishes before delayed decoration and canonical core wins", async () => {
  const wait = deferred();
  const states = [];
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readMetadata: () => metadata(row("a", "Canonical A")),
    readDecoration: () => wait.promise,
  });
  controller.subscribe((state) => states.push(state));
  await controller.refreshMetadata();
  const pending = controller.refreshDecoration();
  assert.equal(controller.getSnapshot().rows[0].session_name, "Canonical A");
  assert.equal(controller.getSnapshot().decoration_status, "unknown");
  wait.resolve(
    decoration({
      rows: [row("a", "Stale decoration name")],
      previews: [livePreview("a", true)],
      unread: 1,
    })
  );
  await pending;
  assert.equal(controller.getSnapshot().rows[0].session_name, "Canonical A");
  assert.equal(controller.getSnapshot().rows[0].last_message_preview, "preview-a");
  assert(states.some((state) => state.core_status === "ready" && state.decoration_status === "unknown"));
});

await test("single in-flight and one changed follow-up bound a 100-trigger burst", async () => {
  const requests = [];
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readMetadata: () => metadata(row("a")),
    readDecoration: () => {
      const wait = deferred();
      requests.push(wait);
      return wait.promise;
    },
  });
  await controller.refreshMetadata();
  const first = controller.refreshDecoration();
  await Promise.resolve();
  for (let index = 0; index < 100; index += 1) {
    controller.refreshDecoration({ changed: index % 3 === 0 }).catch(() => undefined);
  }
  assert.equal(requests.length, 1);
  requests[0].resolve(
    decoration({ rows: [row("a")], previews: [livePreview("a")] })
  );
  await first;
  await Promise.resolve();
  assert.equal(requests.length, 2);
  requests[1].resolve(
    decoration({ rows: [row("a")], previews: [livePreview("a", true)], unread: 1 })
  );
  await requests[1].promise;
  await Promise.resolve();
  assert.equal(requests.length, 2);
  assert.equal(controller.diagnostics().decoration_dirty, false);
});

await test("timer-like duplicates do not create a follow-up", async () => {
  const wait = deferred();
  let count = 0;
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readMetadata: () => metadata(row("a")),
    readDecoration: () => {
      count += 1;
      return wait.promise;
    },
  });
  await controller.refreshMetadata();
  const pending = controller.refreshDecoration();
  await Promise.resolve();
  for (let index = 0; index < 100; index += 1) controller.refreshDecoration();
  wait.resolve(decoration({ rows: [row("a")], previews: [livePreview("a")] }));
  await pending;
  await Promise.resolve();
  assert.equal(count, 1);
});

await test("old roster and scope responses cannot overwrite a new generation", async () => {
  const oldMetadata = deferred();
  const newMetadata = deferred();
  let reads = 0;
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readMetadata: () => (reads++ === 0 ? oldMetadata.promise : newMetadata.promise),
    readDecoration: () => Promise.resolve(
      decoration({ rows: [row("b")], previews: [livePreview("b")] })
    ),
  });
  const oldRequest = controller.refreshMetadata();
  controller.replaceScope("host-b:auth-b");
  const newRequest = controller.refreshMetadata();
  newMetadata.resolve(metadata(row("b", "New B")));
  await newRequest;
  oldMetadata.resolve(metadata(row("a", "Old A")));
  await oldRequest;
  assert.deepEqual(controller.getSnapshot().rows.map((entry) => entry.session_id), ["b"]);

  const staleDecoration = deferred();
  const second = createSessionDataController({
    scope: "host-a:auth-a",
    readMetadata: async () => metadata(row("a")),
    readDecoration: () => staleDecoration.promise,
  });
  await second.refreshMetadata();
  const pending = second.refreshDecoration();
  second.replaceScope("host-a:auth-b");
  staleDecoration.resolve(
    decoration({ rows: [row("a")], previews: [livePreview("a", true)], unread: 1 })
  );
  await pending;
  assert.equal(second.getSnapshot().rows.length, 0);
  assert.equal(second.getSnapshot().unread_session_count, null);
});

await test("consumer unsubscribe does not cancel another waiter; dispose clears pending state", async () => {
  const wait = deferred();
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readMetadata: () => metadata(row("a")),
    readDecoration: () => wait.promise,
  });
  let first = 0;
  let second = 0;
  const removeFirst = controller.subscribe(() => { first += 1; });
  controller.subscribe(() => { second += 1; });
  await controller.refreshMetadata();
  const pending = controller.refreshDecoration();
  removeFirst();
  wait.resolve(decoration({ rows: [row("a")], previews: [livePreview("a")] }));
  await pending;
  assert.equal(first, 2);
  assert.equal(second, 3);
  controller.dispose();
  assert.equal(controller.diagnostics().listener_count, 0);
  assert.equal(controller.diagnostics().decoration_in_flight, false);
  assert.equal(controller.diagnostics().decoration_dirty, false);
});

await test("failure preserves known core and never fabricates zero", async () => {
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readMetadata: () => metadata(row("a")),
    readDecoration: () => Promise.reject(new Error("fixture decoration failed")),
  });
  await controller.refreshMetadata();
  await assert.rejects(() => controller.refreshDecoration(), /fixture decoration failed/);
  const state = controller.getSnapshot();
  assert.equal(state.rows[0].session_name, "a");
  assert.equal(state.decoration_status, "failed");
  assert.equal(state.unread_session_count, null);
});

await test("Chat and Dashboard instances share live semantics but retain page roster scope", async () => {
  const history = {
    ...row("history", "History"),
    kind: "history",
    running: false,
  };
  const sharedDecoration = decoration({
    rows: [row("a")],
    previews: [livePreview("a", true), historyPreview("history")],
    unread: 1,
  });
  const chat = createSessionDataController({
    scope: "chat:auth-a",
    readMetadata: () => metadata(row("a")),
    readDecoration: () => sharedDecoration,
  });
  const dashboard = createSessionDataController({
    scope: "dashboard:auth-a",
    readMetadata: () => metadata(row("a"), history),
    readDecoration: () => sharedDecoration,
  });
  await Promise.all([chat.refreshAll(), dashboard.refreshAll()]);
  assert.deepEqual(chat.getSnapshot().rows[0], dashboard.getSnapshot().rows[0]);
  assert.deepEqual(chat.getSnapshot().rows.map((entry) => entry.session_id), ["a"]);
  assert.deepEqual(
    dashboard.getSnapshot().rows.map((entry) => entry.session_id),
    ["a", "history"]
  );
  assert.equal(
    dashboard.getSnapshot().rows[1].completed_unread_status,
    "not_applicable"
  );
});

console.log(JSON.stringify({ status: "PASS", passed }));
