import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";
import { SessionCollectionService } from "./session-collection-service.mjs";

const row = (id, kind) => ({
  kind,
  session_id: id,
  session_name: id,
  agent_id: "agent",
  provider: "codex",
  running: kind === "running",
  started_at: "2026-11-06T00:00:00.000Z",
  last_active_at: "2026-11-06T00:00:00.000Z",
  tags: [],
});

const web = (path) => readFileSync(new URL(`../dev/client/web-chat/src/oysterun/${path}`, import.meta.url), "utf8");

test("P459 the running view carries the stopped count without the stopped rows", () => {
  let rows = [row("a", "running"), row("b", "history"), row("c", "history")];
  const service = new SessionCollectionService({ readRows: () => rows });
  service.reconcile();
  const snapshot = service.snapshot({ view: "running" });
  assert.equal(snapshot.stopped_count, 2);
  assert.deepEqual(snapshot.rows.map((entry) => entry.session_id), ["a"]);

  // Stop: the row turns into history; the delta carries the new count.
  rows = [row("a", "history"), row("b", "history"), row("c", "history")];
  service.reconcile();
  const stopped = service.delta({ sinceRevision: snapshot.revision, view: "running" });
  assert.equal(stopped.stopped_count, 3);
  assert.deepEqual(stopped.removals.map((entry) => entry.session_id), ["a"]);

  // Resume: the count falls again.
  rows = [row("a", "running"), row("b", "history"), row("c", "history")];
  service.reconcile();
  const resumed = service.delta({ sinceRevision: stopped.revision, view: "running" });
  assert.equal(resumed.stopped_count, 2);
  assert.equal(service.delta({ sinceRevision: resumed.revision, view: "running" }).stopped_count, 2);
});

test("P459 the Session data controller keeps the count from snapshot and delta", async () => {
  let rows = [row("a", "running"), row("b", "history")];
  const service = new SessionCollectionService({ readRows: () => rows });
  service.reconcile();
  const controller = createSessionDataController({
    scope: "test",
    readCollectionSnapshot: () => service.snapshot({ view: "running" }),
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      service.delta({ collectionId, sinceRevision, view: "running" }),
    readDecoration: () => ({ session_rows: [], previews: [], unread_session_count: 0 }),
  });
  await controller.reconcileCollection();
  assert.equal(controller.getSnapshot().stopped_count, 1);
  rows = [row("a", "history"), row("b", "history")];
  service.reconcile();
  await controller.reconcileCollection({ changed: true });
  assert.equal(controller.getSnapshot().stopped_count, 2);
  controller.dispose();
});

// P421: the Session sidebar is the only Session list (the Sessions page is gone).
test("P459 the list draws the header from the count and reads the list only when expanded", () => {
  const sidebar = web("OysterunSessionSwitcher.tsx");
  assert.match(sidebar, /if \(!stoppedRowsExpanded \|\| stoppedCountValue === undefined\) return undefined;/);
  assert.match(sidebar, /stoppedCount > 0 \|\| stoppedStatus === 'failed'/);
  assert.match(sidebar, /const stoppedCount = stoppedCountValue \?\? shownStoppedRows\.length;/);
  const stopped = web("OysterunStoppedSessions.ts");
  assert.match(stopped, /stoppedRowsCache\?\.scope === oysterunSessionDataScope\(\) \? stoppedRowsCache\.rows : \[\]/, 'another Host or sign-in sees no rows');
  // The loading rows show only while there are no rows yet.
  assert.match(sidebar, /\{loading && !projection && !error && \(/);
});
