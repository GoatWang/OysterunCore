// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import test from "node:test";
import { SessionCollectionService } from "./session-collection-service.mjs";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = (path) => readFileSync(join(root, path), "utf8");

const running = (id, providerLifecycleActive = false) => ({
  kind: "running",
  session_id: id,
  agent_id: `agent-${id}`,
  session_name: `Session ${id}`,
  tags: [],
  agent_folder: `/fixture/${id}`,
  runtime: "codex",
  model: "gpt-test",
  started_at: "2026-09-21T00:00:00.000Z",
  last_active_at: "2026-09-21T00:00:00.000Z",
  running: true,
  provider_lifecycle_active: providerLifecycleActive,
  resume_supported: false,
  resume_unavailable_reason: null,
});

const decoration = (rows, unreadIds = []) => ({
  status: "session_list_previews",
  session_rows: rows.map((row) => ({ ...row, matrix_room_id: `!${row.session_id}:fixture` })),
  session_count: rows.length,
  previews: rows.map((row) => ({
    session_id: row.session_id,
    status: "ready",
    last_message_preview: `Preview ${row.session_id}`,
    latest_committed_seq: 2,
    completed_unread_status: "ready",
    latest_completed_event_id: `$${row.session_id}`,
    latest_completed_stream_seq: 2,
    read_through_stream_seq: unreadIds.includes(row.session_id) ? 1 : 2,
    has_unread_completed_message: unreadIds.includes(row.session_id),
    matrix_room_id: `!${row.session_id}:fixture`,
  })),
  unread_session_count: unreadIds.length,
  session_switcher_projection_contract:
    "routec.p217_live_session_switcher_projection.v1",
  session_switcher_projection_batched: true,
  session_switcher_per_row_http_requests: 0,
  session_switcher_matrix_query_count: 0,
  unread_scope: "live",
  unread_projection_contract:
    "routec.p236_live_completed_session_unread_projection.v1",
});

test("P245 lifecycle transitions update the shared collection without replacing unread truth", async () => {
  let rows = [running("current"), running("other")];
  const producer = new SessionCollectionService({
    collectionId: "p245-lifecycle-generation",
    readRows: () => rows,
  });
  producer.reconcile({ changeKinds: ["initial"] });
  const controller = createSessionDataController({
    scope: "p245-lifecycle",
    readCollectionSnapshot: () => producer.snapshot({ view: "running" }),
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      producer.delta({ collectionId, sinceRevision, view: "running" }),
    readDecoration: () => decoration(rows, ["current"]),
  });
  await controller.refreshAll();

  const transitions = [
    ["queued", true],
    ["running", true],
    ["completed", false],
    ["failed", false],
    ["canceled", false],
    ["interrupted", false],
  ];
  for (const [state, active] of transitions) {
    rows = [running("current", active), running("other")];
    producer.reconcile({
      changeKinds: ["provider_lifecycle", state],
      affectedSessionIds: ["current"],
    });
    await controller.reconcileCollection({ changed: true });
    const current = controller
      .getSnapshot()
      .rows.find((row) => row.session_id === "current");
    assert.equal(current.provider_lifecycle_active, active, state);
    assert.equal(current.has_unread_completed_message, true, `${state} unread`);
  }
  assert.equal(controller.getSnapshot().rows.length, 2);
});

test("P245 stale generations and collection replacement cannot restore an old Typing value", async () => {
  let resolveStale;
  const stale = new Promise((resolve) => {
    resolveStale = resolve;
  });
  let activeProducer = new SessionCollectionService({
    collectionId: "old-generation",
    readRows: () => [running("old", true)],
  });
  activeProducer.reconcile({ changeKinds: ["initial"] });
  let holdOldRead = true;
  const controller = createSessionDataController({
    scope: "old-scope",
    readCollectionSnapshot: async () => {
      const captured = activeProducer.snapshot({ view: "running" });
      if (holdOldRead) await stale;
      return captured;
    },
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      activeProducer.delta({ collectionId, sinceRevision, view: "running" }),
    readDecoration: () => decoration(activeProducer.snapshot({ view: "running" }).rows),
  });
  const oldRead = controller.refreshMetadata();
  await Promise.resolve();
  controller.replaceScope("new-scope");
  activeProducer = new SessionCollectionService({
    collectionId: "new-generation",
    readRows: () => [running("new", false)],
  });
  activeProducer.reconcile({ changeKinds: ["replacement"] });
  holdOldRead = false;
  resolveStale();
  await oldRead;
  await controller.refreshMetadata();
  assert.equal(controller.getSnapshot().collection_id, "new-generation");
  assert.deepEqual(
    controller.getSnapshot().rows.map((row) => [row.session_id, row.provider_lifecycle_active]),
    [["new", false]]
  );
});

test("P245 History is fail-closed while Current, Typing and unread remain independent", async () => {
  const historySource = {
    ...running("history", true),
    kind: "history",
    running: false,
    resume_supported: true,
  };
  const producer = new SessionCollectionService({
    collectionId: "history-generation",
    readRows: () => [running("current", true), historySource],
  });
  producer.reconcile({ changeKinds: ["initial"] });
  assert.equal(
    producer.snapshot({ view: "all" }).rows.find((row) => row.kind === "history")
      .provider_lifecycle_active,
    false
  );
  assert.equal(producer.snapshot({ view: "running" }).rows.length, 1);

  const controller = createSessionDataController({
    scope: "coexistence",
    readCollectionSnapshot: () => producer.snapshot({ view: "running" }),
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      producer.delta({ collectionId, sinceRevision, view: "running" }),
    readDecoration: () => decoration([running("current", true)], ["current"]),
  });
  await controller.refreshAll();
  const current = controller.getSnapshot().rows[0];
  assert.equal(current.provider_lifecycle_active, true);
  assert.equal(current.has_unread_completed_message, true);
  assert.equal(current.kind, "running");
});

// P421: the Session sidebar is the only Session list (the Sessions page is gone).
test("P245 the Session list uses the collection field, accessible Typing text and no row recolor or polling", () => {
  const server = source("host-service/server.mjs");
  const dashboardStyles = source("dev/client/web/src/styles.css");
  const switcher = source(
    "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"
  );
  const switcherStyles = source(
    "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.css.ts"
  );

  assert.match(server, /provider_lifecycle_active: providerLifecycle\.active === true/);
  assert.match(server, /\["provider_lifecycle"\]/);
  assert.match(switcher, /row\.provider_lifecycle_active === true/);
  assert.match(switcher, /role="status"[\s\S]*\{activityLabel\}/);
  assert.match(switcher, /activity \? `, \$\{activity\}` : ''/);
  for (const styles of [dashboardStyles, switcherStyles]) {
    assert.match(styles, /color: ['"]?#1d4ed8/);
    assert.match(styles, /background: ['"]?#dbeafe/);
    assert.match(styles, /padding: ['"]?3px 6px/);
  }
  assert.match(dashboardStyles, /border-radius: 999px/);
  assert.match(switcherStyles, /borderRadius: 999/);
  assert.doesNotMatch(switcher, /setInterval/);
  assert.doesNotMatch(switcher, /typing && css\.CurrentRow/);
});

