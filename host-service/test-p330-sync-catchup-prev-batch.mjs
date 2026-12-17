// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

// P330 R1-5: a phone that missed more than one catch-up window and resumes into a completed turn must be able to
// reach every missed event: the catch-up plus back-pagination from its prev_batch are contiguous, in stream
// order, without a hole or a duplicate. Shapes follow test-beta8-live-completed-message-refresh.mjs.
const root = mkdtempSync(join(tmpdir(), "oysterun-p330-catchup-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "config");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix", "homeserver.db");
mkdirSync(dirname(process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH), { recursive: true });
// /sync resolves the Host port while serving; a scratch port-only Host config keeps the new scratch database
// from being classified as an unconfigured existing Host.
process.env.OYSTERUN_PORT = "18998";
mkdirSync(join(process.env.OYSTERUN_CONFIG_DIR, "config"), { recursive: true });
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR, "config", "host.json"), JSON.stringify({ port: 18998 }));
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR, "config.json"), JSON.stringify({ port: 18998 }));

const {
  ensureRouteCMatrixRoomStorage,
  handleRouteCMatrixStorageRequest,
  runRouteCMatrixStorageWriteBatch,
} = await import(`./routec-matrix-storage-adapter.mjs?p330=${Date.now()}`);
const { createRouteCMatrixRoomBinding } = await import(
  `./matrix-room-binding.mjs?p330=${Date.now()}`
);

function bindingFor(label) {
  const binding = createRouteCMatrixRoomBinding({
    session: { id: `p330-${label}`, sessionName: `P330 ${label}`, provider: "codex" },
    agentId: `p330-${label}-agent`,
  });
  ensureRouteCMatrixRoomStorage({ binding });
  return binding;
}

let txn = 0;
async function send(binding, content) {
  txn += 1;
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/send/m.room.message/p330-${txn}`;
  const result = await handleRouteCMatrixStorageRequest({
    req: { method: "PUT" },
    path,
    url: new URL(`http://p330.test${path}`),
    body: content,
    binding,
  });
  assert.equal(result.status, 200);
  return result.body.event_id;
}

async function sync(binding, { since = null, limit }) {
  const filter = encodeURIComponent(JSON.stringify({ room: { timeline: { limit } } }));
  const url = new URL(`http://p330.test/_matrix/client/v3/sync?filter=${filter}&timeout=0`);
  if (since) url.searchParams.set("since", since);
  const result = await handleRouteCMatrixStorageRequest({
    req: Object.assign(new EventEmitter(), { method: "GET" }),
    path: "/_matrix/client/v3/sync",
    url,
    body: null,
    binding,
  });
  assert.equal(result.status, 200);
  return result.body;
}

async function messagesBack(binding, from, limit = 100) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/messages`;
  const url = new URL(`http://p330.test${path}?dir=b&limit=${limit}&from=${encodeURIComponent(from)}`);
  const result = await handleRouteCMatrixStorageRequest({
    req: { method: "GET" },
    path,
    url,
    body: null,
    binding,
  });
  assert.equal(result.status, 200);
  return result.body;
}

const semantic = (binding, turnId, extra) => ({
  provider_turn_id: turnId,
  provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
  host_session_id: binding.host_session_id,
  matrix_room_id: binding.matrix_room_id,
  ...extra,
});
const assistant = (binding, turnId, label) => ({
  msgtype: "m.text",
  body: `assistant ${label}`,
  "org.oysterun.semantic.v1": semantic(binding, turnId, {
    semantic_type: "message.assistant",
    provider_completion_state: "pending_turn_completion",
  }),
});
const toolResult = (binding, turnId, label) => ({
  msgtype: "m.text",
  body: `tool ${label}`,
  "org.oysterun.semantic.v1": semantic(binding, turnId, {
    semantic_type: "tool.result",
    provider_completion_state: "pending_turn_completion",
  }),
});
const completion = (binding, turnId) => ({
  msgtype: "m.text",
  body: "Provider turn completed.",
  "org.oysterun.semantic.v1": semantic(binding, turnId, {
    semantic_type: "session_lifecycle",
    target_turn_id: turnId,
    provider_completion_turn_id: turnId,
    provider_completion_state: "turn_completed",
    provider_completion_status: "completed",
    provider_completion_success: true,
  }),
});

const seqOf = (event) => event.unsigned.routec_stream_seq;

// Every timeline event of the room in stream order, read by back-paginating from the latest position.
async function canonicalTimeline(binding) {
  const events = [];
  let from = null;
  for (let page = 0; page < 20; page += 1) {
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/messages`;
    const url = new URL(`http://p330.test${path}?dir=b&limit=100${from ? `&from=${encodeURIComponent(from)}` : ""}`);
    const result = await handleRouteCMatrixStorageRequest({ req: { method: "GET" }, path, url, body: null, binding });
    assert.equal(result.status, 200);
    events.unshift(...[...result.body.chunk].reverse());
    if (!result.body.end || result.body.end === result.body.start) break;
    from = result.body.end;
  }
  return events.map((event) => event.event_id);
}

// Writes an older finished turn, takes the client's checkpoint, optionally lets the client see the new final
// assistant, then writes `tools` tool results (and the completion) while the client is away.
async function resumeAfterMissedTurn(label, { clientHasFinal, completed, tools, limit }) {
  const binding = bindingFor(label);
  for (let i = 0; i < 4; i += 1) await send(binding, assistant(binding, "turn-0", `older-${i}`));
  await send(binding, completion(binding, "turn-0"));
  let checkpoint = (await sync(binding, { limit: 100 })).next_batch;
  const finalId = await send(binding, assistant(binding, "turn-1", "final"));
  if (clientHasFinal) checkpoint = (await sync(binding, { since: checkpoint, limit: 100 })).next_batch;
  const missed = clientHasFinal ? [] : [finalId];
  await runRouteCMatrixStorageWriteBatch(async () => {
    for (let i = 0; i < tools; i += 1) missed.push(await send(binding, toolResult(binding, "turn-1", `t${i + 1}`)));
    if (completed) missed.push(await send(binding, completion(binding, "turn-1")));
  });
  const catchup = await sync(binding, { since: checkpoint, limit });
  const timeline = catchup.rooms.join[binding.matrix_room_id].timeline;
  return { binding, finalId, missed, timeline };
}

// The catch-up, preceded by back-pagination from its prev_batch, must be exactly the room's own sequence:
// contiguous, in stream order, without a hole or a duplicate, and holding every missed event.
async function assertContiguousAndComplete({ binding, missed, timeline }, backChunk) {
  const returned = timeline.events;
  const seqs = returned.map(seqOf);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "catch-up is in stream order");
  const joined = [...backChunk, ...returned].map((event) => event.event_id);
  assert.equal(new Set(joined).size, joined.length, "no duplicate between catch-up and back-pagination");
  const canonical = await canonicalTimeline(binding);
  const start = canonical.indexOf(joined[0]);
  assert.ok(start >= 0);
  assert.deepEqual(joined, canonical.slice(start), "back-pagination plus catch-up is the room's exact sequence");
  for (const eventId of missed) assert.ok(joined.includes(eventId), `missed event ${eventId} is reachable`);
}

test("A: limited catch-up into a completed turn whose final assistant the client never saw", async () => {
  const resumed = await resumeAfterMissedTurn("a", { clientHasFinal: false, completed: true, tools: 12, limit: 5 });
  assert.equal(resumed.timeline.limited, true);
  assert.equal(resumed.timeline.events[0].event_id, resumed.finalId, "the final assistant travels with its completion");
  const back = await messagesBack(resumed.binding, resumed.timeline.prev_batch);
  await assertContiguousAndComplete(resumed, [...back.chunk].reverse());
});

test("B: the client already had the final assistant", async () => {
  const resumed = await resumeAfterMissedTurn("b", { clientHasFinal: true, completed: true, tools: 12, limit: 5 });
  assert.equal(resumed.timeline.events[0].event_id, resumed.finalId);
  // matrix-js-sdk keeps its timeline (it knows the final assistant) and appends the events after it, so the
  // events after the final assistant must all be in this catch-up.
  const returnedIds = resumed.timeline.events.map((event) => event.event_id);
  for (const eventId of resumed.missed) assert.ok(returnedIds.includes(eventId), `${eventId} delivered`);
  const back = await messagesBack(resumed.binding, resumed.timeline.prev_batch);
  await assertContiguousAndComplete(resumed, [...back.chunk].reverse());
});

test("C: control, the turn has not completed", async () => {
  const resumed = await resumeAfterMissedTurn("c", { clientHasFinal: false, completed: false, tools: 12, limit: 5 });
  assert.equal(resumed.timeline.events.length, 5);
  const back = await messagesBack(resumed.binding, resumed.timeline.prev_batch);
  await assertContiguousAndComplete(resumed, [...back.chunk].reverse());
});

// beta8 requirement 1 holds for any gap size: more than 100 events between the final assistant and the window
// start (beyond one timeline read page) still bring the final assistant and every gap event.
test("D: a gap of more than 100 events still brings the final assistant without a hole", async () => {
  const resumed = await resumeAfterMissedTurn("large", { clientHasFinal: false, completed: true, tools: 250, limit: 5 });
  assert.equal(resumed.timeline.limited, true);
  assert.equal(resumed.timeline.events[0].event_id, resumed.finalId, "the final assistant travels with its completion");
  assert.equal(resumed.timeline.events.length, resumed.missed.length, "the final assistant, every gap event and the window");
  const back = await messagesBack(resumed.binding, resumed.timeline.prev_batch);
  await assertContiguousAndComplete(resumed, [...back.chunk].reverse());
});

test.after(() => {
  rmSync(root, { recursive: true, force: true });
});
