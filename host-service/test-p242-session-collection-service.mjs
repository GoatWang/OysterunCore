// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  SessionCollectionService,
  compareSessionCollectionRows,
} from "./session-collection-service.mjs";

const running = (id, overrides = {}) => ({
  kind: "running",
  session_id: id,
  agent_id: `agent-${id}`,
  session_name: overrides.session_name || id,
  tags: overrides.tags || [],
  agent_folder: `/fixture/${id}`,
  runtime: "codex",
  model: "gpt-test",
  started_at: overrides.started_at || "2026-09-20T00:00:00.000Z",
  last_active_at: overrides.last_active_at || "2026-09-20T00:00:00.000Z",
  running: true,
  resume_supported: false,
  resume_unavailable_reason: null,
});
const history = (id, overrides = {}) => ({
  ...running(id, overrides),
  kind: "history",
  running: false,
  resume_supported: true,
});

let rows = [];
const events = [];
const service = new SessionCollectionService({
  readRows: () => rows,
  collectionId: "fixture-host-generation",
  retention: 2,
});
service.subscribe((event) => events.push(event));

rows = [history("same"), running("same"), running("b"), running("a")];
const create = service.reconcile({ changeKinds: ["create"], affectedSessionIds: ["same"] });
assert.equal(create.revision, 1);
assert.deepEqual(
  service.snapshot({ view: "running" }).rows.map((row) => row.session_id),
  ["a", "b", "same"]
);
assert.equal(service.snapshot({ view: "all" }).rows.length, 3);
assert.equal(service.reconcile({ changeKinds: ["duplicate"] }), null);
assert.equal(events.length, 1);

rows = rows.map((row) =>
  row.session_id === "b" && row.kind === "running"
    ? { ...row, session_name: "Renamed B", tags: ["Research"] }
    : row
);
service.reconcile({ changeKinds: ["rename", "tags"], affectedSessionIds: ["b"] });
const delta = service.delta({
  collectionId: "fixture-host-generation",
  sinceRevision: 1,
  view: "running",
});
assert.equal(delta.revision, 2);
assert.deepEqual(delta.upserts.map((row) => row.session_id), ["b"]);
assert.equal(delta.upserts[0].session_name, "Renamed B");
assert.equal(delta.upserts[0].last_active_at, "2026-09-20T00:00:00.000Z", "P391 metadata preserves activity and ordering");
assert.deepEqual(delta.upserts[0].tags, ["Research"]);

rows = rows.map((row) =>
  row.session_id === "same" && row.kind === "running" ? history("same") : row
);
service.reconcile({ changeKinds: ["stop", "history"], affectedSessionIds: ["same"] });
const runningDelta = service.delta({
  collectionId: "fixture-host-generation",
  sinceRevision: 2,
  view: "running",
});
assert.deepEqual(runningDelta.upserts, []);
assert.deepEqual(runningDelta.removals.map((entry) => entry.session_id), ["same"]);
const allDelta = service.delta({
  collectionId: "fixture-host-generation",
  sinceRevision: 2,
  view: "all",
});
assert.equal(allDelta.upserts[0].kind, "history");

rows = [...rows, running("c")];
service.reconcile({ changeKinds: ["create"], affectedSessionIds: ["c"] });
assert.equal(
  service.delta({
    collectionId: "fixture-host-generation",
    sinceRevision: 0,
    view: "all",
  }).reset_required,
  true
);
assert.equal(
  service.delta({ collectionId: "old-generation", sinceRevision: 4, view: "all" })
    .reset_required,
  true
);

const tie = [running("z"), running("a")].sort(compareSessionCollectionRows);
assert.deepEqual(tie.map((row) => row.session_id), ["a", "z"]);
assert.equal(service.diagnostics().listener_count, 1);

console.log("P242 Session collection service checks passed");
