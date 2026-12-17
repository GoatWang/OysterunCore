// P669: Mark as unread right after a Session list read timed out (Owner 2026-11-24, desktop Chrome on 8802:
// "Could not mark Session as unread: Session unread status is unavailable."). The timeout leaves the snapshot
// "failed" while its rows stay on screen; the write brings it current once instead of refusing.
import assert from "node:assert/strict";
import {
  createSessionDataController,
  runWithCurrentSessionData,
  sessionDataReadyForWrite,
} from "./session-data-controller.mjs";

let passed = 0;
const test = async (name, run) => {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
};
const UNAVAILABLE = "Session unread status is unavailable.";
const STALE_CODE = "completed_session_mark_unread_generation_mismatch";
const row = (id, revision) => ({
  kind: "running",
  session_id: id,
  agent_id: `agent-${id}`,
  session_name: id,
  agent_folder: `/fixture/${id}`,
  runtime: "claude",
  model: "opus",
  started_at: null,
  last_active_at: null,
  running: true,
  resume_supported: false,
  resume_unavailable_reason: null,
  tags: [],
  collection_revision: revision,
  row_revision: revision,
});
const snapshot = (revision) => ({
  contract: "oysterun.session_collection_snapshot.v1",
  collection_id: "host-generation-a",
  revision,
  rows: [row("a", revision)],
});
const delta = (from, revision) => ({
  contract: "oysterun.session_collection_delta.v1",
  collection_id: "host-generation-a",
  from_revision: from,
  revision,
  upserts: revision > from ? [row("a", revision)] : [],
  removals: [],
  reset_required: false,
});
const decoration = () => ({
  status: "session_list_previews",
  session_rows: [{ ...row("a", 1), matrix_room_id: "!a" }],
  session_count: 1,
  previews: [{
    session_id: "a",
    status: "ready",
    last_message_preview: "done",
    latest_committed_seq: 9,
    completed_unread_status: "ready",
    latest_completed_event_id: "$a",
    latest_completed_stream_seq: 8,
    read_through_stream_seq: 8,
    has_unread_completed_message: false,
    cache_status: "hit",
    error_code: null,
  }],
  unread_session_count: 0,
  session_switcher_projection_contract: "routec.p217_live_session_switcher_projection.v1",
  session_switcher_projection_batched: true,
  session_switcher_per_row_http_requests: 0,
  session_switcher_matrix_query_count: 0,
  unread_scope: "live",
  unread_projection_contract: "routec.p236_live_completed_session_unread_projection.v1",
});
const timedOut = () => new Error("Session data refresh timed out. Retry.");

// Host fixture: a live collection revision; readers fail while `failing` holds.
const fixture = () => {
  const host = { revision: 1, failDecoration: 0, failDelta: 0, reads: [] };
  const controller = createSessionDataController({
    scope: "host-a:auth-a",
    readCollectionSnapshot: () => snapshot(host.revision),
    readCollectionDelta: ({ sinceRevision }) => {
      host.reads.push(`delta:${sinceRevision}`);
      if (host.failDelta > 0) {
        host.failDelta -= 1;
        throw timedOut();
      }
      return delta(sinceRevision, host.revision);
    },
    readDecoration: () => {
      host.reads.push("decoration");
      if (host.failDecoration > 0) {
        host.failDecoration -= 1;
        throw timedOut();
      }
      return decoration();
    },
  });
  // The Host refuses a write made with another revision (server.mjs mark-unread 409).
  const markUnread = async (current) => {
    host.reads.push(`mark:${current.collection_revision}`);
    if (current.collection_revision !== host.revision) {
      throw Object.assign(new Error("Route C Host request failed 409"), {
        status: 409,
        data: { code: STALE_CODE },
      });
    }
    return { changed: true, revision: current.collection_revision };
  };
  const run = () =>
    runWithCurrentSessionData(controller, markUnread, {
      isStaleRefusal: (error) => error?.status === 409 && error?.data?.code === STALE_CODE,
      unavailableMessage: UNAVAILABLE,
    });
  return { host, controller, run };
};
const ready = async (f) => {
  await f.controller.refreshAll();
  assert.equal(sessionDataReadyForWrite(f.controller.getSnapshot()), true);
  f.host.reads.length = 0;
};

await test("a timed-out Session activity read leaves rows on screen but the snapshot not ready (Owner state)", async () => {
  const f = fixture();
  await ready(f);
  f.host.failDecoration = 1;
  await f.controller.refreshDecoration({ changed: true }).catch(() => undefined);
  const state = f.controller.getSnapshot();
  assert.equal(state.decoration_status, "failed");
  assert.equal(state.rows[0].matrix_room_id, "!a", "the row keeps its room, so the menu item stays enabled");
  assert.equal(sessionDataReadyForWrite(state), false, "the pre-P669 guard refused here");
});

await test("Mark as unread after a timed-out activity read refreshes once and is sent", async () => {
  const f = fixture();
  await ready(f);
  f.host.failDecoration = 1;
  await f.controller.refreshDecoration({ changed: true }).catch(() => undefined);
  f.host.reads.length = 0;
  assert.deepEqual(await f.run(), { changed: true, revision: 1 });
  assert.deepEqual(f.host.reads, ["delta:1", "decoration", "mark:1"]);
});

await test("Mark as unread after a timed-out collection read re-reads the collection and is sent", async () => {
  const f = fixture();
  await ready(f);
  f.host.revision = 2;
  f.host.failDelta = 1;
  await f.controller.reconcileCollection({ changed: true }).catch(() => undefined);
  assert.equal(f.controller.getSnapshot().core_status, "failed");
  f.host.reads.length = 0;
  assert.deepEqual(await f.run(), { changed: true, revision: 2 });
  assert.deepEqual(f.host.reads, ["delta:1", "mark:2"]);
});

await test("a Host that still does not answer keeps the plain error and sends nothing", async () => {
  const f = fixture();
  await ready(f);
  f.host.failDecoration = 3;
  await f.controller.refreshDecoration({ changed: true }).catch(() => undefined);
  f.host.reads.length = 0;
  await assert.rejects(f.run(), { message: UNAVAILABLE });
  assert.ok(!f.host.reads.some((entry) => entry.startsWith("mark:")));
});

await test("a stale collection revision refused by the Host is re-read and the write retried once", async () => {
  const f = fixture();
  await ready(f);
  f.host.revision = 3; // a row changed; the change notice has not arrived yet
  assert.deepEqual(await f.run(), { changed: true, revision: 3 });
  assert.deepEqual(f.host.reads, ["mark:1", "delta:1", "mark:3"]);
});

await test("other refusals are reported as they are, without a retry", async () => {
  const f = fixture();
  await ready(f);
  const refused = Object.assign(new Error("Route C Host request failed 403"), { status: 403 });
  let calls = 0;
  await assert.rejects(
    runWithCurrentSessionData(f.controller, async () => {
      calls += 1;
      throw refused;
    }, { isStaleRefusal: (error) => error?.status === 409, unavailableMessage: UNAVAILABLE }),
    refused
  );
  assert.equal(calls, 1);
});

console.log(`p669 mark-unread after read timeout: ${passed} passed`);
