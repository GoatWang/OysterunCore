// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { SyncAccumulator } from "../dev/client/web-chat/node_modules/matrix-js-sdk/lib/sync-accumulator.js";

const root = mkdtempSync(join(tmpdir(), "oysterun-beta8-live-refresh-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix", "homeserver.db");
process.env.OYSTERUN_ROUTEC_CHAT_LIVENESS_DIAGNOSTICS = "1";
mkdirSync(dirname(process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH), { recursive: true });
// P262: a Host with existing Matrix storage must name its port; this store is never served.
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR, "config.json"), `${JSON.stringify({ port: 19208 })}\n`);

const {
  ensureRouteCMatrixRoomStorage,
  handleRouteCMatrixStorageRequest,
  runRouteCMatrixStorageWriteBatch,
} = await import(`./routec-matrix-storage-adapter.mjs?beta8=${Date.now()}`);
const { createRouteCMatrixRoomBinding } = await import(
  `./matrix-room-binding.mjs?beta8=${Date.now()}`
);

function bindingFor(label) {
  const binding = createRouteCMatrixRoomBinding({
    session: { id: `beta8-${label}`, sessionName: `Beta8 ${label}`, provider: "codex" },
    agentId: `beta8-${label}-agent`,
  });
  ensureRouteCMatrixRoomStorage({ binding });
  return binding;
}

async function writeEvent(binding, txnId, content) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/send/m.room.message/${encodeURIComponent(txnId)}`;
  const result = await handleRouteCMatrixStorageRequest({
    req: { method: "PUT" },
    path,
    url: new URL(`http://beta8.test${path}`),
    body: content,
    binding,
  });
  assert.equal(result.status, 200);
  return result.body.event_id;
}

async function sync(binding, { since = null, limit = 100, timeout = null } = {}) {
  const filter = encodeURIComponent(JSON.stringify({ room: { timeline: { limit } } }));
  const url = new URL(`http://beta8.test/_matrix/client/v3/sync?filter=${filter}`);
  if (since) url.searchParams.set("since", since);
  if (timeout !== null) url.searchParams.set("timeout", String(timeout));
  return handleRouteCMatrixStorageRequest({
    req: Object.assign(new EventEmitter(), { method: "GET" }),
    path: "/_matrix/client/v3/sync",
    url,
    body: null,
    binding,
  });
}

function candidateContent(binding, turnId, { semanticType = "message.assistant", delta = false } = {}) {
  return {
    msgtype: "m.text",
    body: `${semanticType} ${turnId}`,
    ...(delta ? { delta: true } : {}),
    "org.oysterun.semantic.v1": {
      semantic_type: semanticType,
      provider_turn_id: turnId,
      provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
      provider_completion_state: "pending_turn_completion",
      host_session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
    },
  };
}

function completionContent(binding, turnId, status = "completed") {
  const successful = status === "completed";
  return {
    msgtype: "m.text",
    body: "Provider turn completed.",
    "org.oysterun.semantic.v1": {
      semantic_type: "session_lifecycle",
      provider_turn_id: turnId,
      target_turn_id: turnId,
      provider_completion_turn_id: turnId,
      provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
      provider_completion_state: successful ? "turn_completed" : "turn_failed",
      provider_completion_status: status,
      provider_completion_success: successful,
      host_session_id: binding.host_session_id,
      matrix_room_id: binding.matrix_room_id,
    },
  };
}

function roomEvents(result, binding) {
  assert.equal(result.status, 200);
  return result.body.rooms.join[binding.matrix_room_id].timeline.events;
}

test("A to B switch restores B past its previous read position with the unread completion exactly once", async () => {
  const sessionA = bindingFor("switch-source-a");
  const sessionB = bindingFor("switch-target-b");
  await writeEvent(sessionA, "a-visible", { msgtype: "m.text", body: "Session A is open" });
  const previousReadEventId = await writeEvent(sessionB, "b-previous-read", {
    msgtype: "m.text",
    body: "Session B previous read position",
  });

  const cachedB = await sync(sessionB, { limit: 100, timeout: 0 });
  const cachedBCheckpoint = cachedB.body.next_batch;
  const accumulatedB = new SyncAccumulator();
  accumulatedB.accumulate(cachedB.body);
  assert.deepEqual(
    accumulatedB
      .getJSON(true)
      .roomsData.join[sessionB.matrix_room_id].timeline.events.map((event) => event.event_id),
    [previousReadEventId]
  );

  // B completes while the visible room/client is A. B's durable read position
  // remains the old event; it is presentation state, never a sync upper bound.
  const aOpenCheckpoint = (await sync(sessionA, { limit: 100, timeout: 0 })).body.next_batch;
  let assistantEventId;
  let completionEventId;
  await runRouteCMatrixStorageWriteBatch(async () => {
    assistantEventId = await writeEvent(
      sessionB,
      "b-unread-assistant",
      candidateContent(sessionB, "turn-switch-b")
    );
    completionEventId = await writeEvent(
      sessionB,
      "b-unread-completion",
      completionContent(sessionB, "turn-switch-b")
    );
  });

  const switchToB = await sync(sessionB, {
    since: cachedBCheckpoint,
    limit: 1,
    timeout: 0,
  });
  assert.deepEqual(
    roomEvents(switchToB, sessionB).map((event) => event.event_id),
    [assistantEventId, completionEventId],
    "the switch catch-up must carry the final assistant beside its successful terminal"
  );
  accumulatedB.accumulate(switchToB.body);

  const visibleBEventIds = accumulatedB
    .getJSON(true)
    .roomsData.join[sessionB.matrix_room_id].timeline.events.map((event) => event.event_id);
  assert.deepEqual(
    visibleBEventIds,
    [assistantEventId, completionEventId],
    "matrix-js-sdk replaces the cached limited timeline with the authoritative newest window"
  );
  assert.equal(visibleBEventIds.filter((eventId) => eventId === assistantEventId).length, 1);
  assert.equal(visibleBEventIds.includes(previousReadEventId), false);
  assert.ok(visibleBEventIds.indexOf(assistantEventId) < visibleBEventIds.indexOf(completionEventId));

  const aStillOpen = await sync(sessionA, {
    since: aOpenCheckpoint,
    limit: 1,
    timeout: 0,
  });
  assert.deepEqual(roomEvents(aStillOpen, sessionA), []);

  const currentB = await sync(sessionB, {
    since: switchToB.body.next_batch,
    limit: 1,
    timeout: 0,
  });
  assert.deepEqual(roomEvents(currentB, sessionB), []);
});

test("same-room live waiter and reconnect recover a completed assistant exactly once and in order", async () => {
  const binding = bindingFor("success");
  await writeEvent(binding, "seed", { msgtype: "m.text", body: "seed" });
  const checkpoint = (await sync(binding)).body.next_batch;
  const pending = sync(binding, { since: checkpoint, limit: 1, timeout: 1_000 });

  let assistantEventId;
  let completionEventId;
  await runRouteCMatrixStorageWriteBatch(async () => {
    assistantEventId = await writeEvent(
      binding,
      "assistant",
      candidateContent(binding, "turn-success")
    );
    completionEventId = await writeEvent(
      binding,
      "completion",
      completionContent(binding, "turn-success")
    );
  });

  const live = await pending;
  const liveEvents = roomEvents(live, binding);
  assert.deepEqual(
    liveEvents.map((event) => event.event_id),
    [assistantEventId, completionEventId]
  );
  assert.equal(new Set(liveEvents.map((event) => event.event_id)).size, 2);

  const reconnectEvents = roomEvents(
    await sync(binding, { since: checkpoint, limit: 1, timeout: 0 }),
    binding
  );
  assert.deepEqual(
    reconnectEvents.map((event) => event.event_id),
    [assistantEventId, completionEventId]
  );
  assert.equal(new Set(reconnectEvents.map((event) => event.event_id)).size, 2);
});

test("pending, delta, tool-only, failed, and conflicting turns are not completed assistants", async () => {
  for (const fixture of [
    { label: "pending", completion: false },
    { label: "delta", completion: true, delta: true },
    { label: "tool", completion: true, semanticType: "tool.result" },
    { label: "failed", completion: true, completionStatuses: ["failed"] },
    {
      label: "conflict",
      completion: true,
      completionStatuses: ["completed", "failed"],
    },
  ]) {
    const binding = bindingFor(fixture.label);
    await writeEvent(
      binding,
      `${fixture.label}-candidate`,
      candidateContent(binding, `turn-${fixture.label}`, fixture)
    );
    let expectedLatestEventId;
    if (fixture.completion) {
      for (const [index, status] of (
        fixture.completionStatuses ?? ["completed"]
      ).entries()) {
        expectedLatestEventId = await writeEvent(
          binding,
          `${fixture.label}-completion-${index}`,
          completionContent(binding, `turn-${fixture.label}`, status)
        );
      }
    }
    const result = await sync(binding, { limit: 1, timeout: 0 });
    const events = roomEvents(result, binding);
    assert.equal(events.length, 1, fixture.label);
    if (expectedLatestEventId) assert.equal(events[0].event_id, expectedLatestEventId);
  }
});

test.after(() => {
  rmSync(root, { recursive: true, force: true });
});
