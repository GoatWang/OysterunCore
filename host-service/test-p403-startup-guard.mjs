// P403 A: opening or switching a Chat page must not notify (sound/banner) for
// replies the page only loads while it catches up. Real matrix-js-sdk (the
// web-chat lock) + the real completed-turn consumer, fake /sync responses, no
// network and no Host. The cached reopen and the reopen-then-new cases are the
// P403 RCA reproduction (they release the old turn on unmodified Beta).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const webChat = join(root, "dev/client/web-chat");
const { createClient, MemoryStore, ClientEvent, RoomEvent } = await import(
  pathToFileURL(join(webChat, "node_modules/matrix-js-sdk/lib/index.js")).href
);
const { attachOysterunCompletedTurnTimelineConsumer, createOysterunCompletedTurnTimelineConsumer } = await import(
  pathToFileURL(join(webChat, "src/oysterun/OysterunCompletedTurnTimelineConsumer.mjs")).href
);

const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "ok" : "not ok"} - ${name}${condition ? "" : ` ${JSON.stringify(detail)}`}`);
};

const USER = "@u:oysterun.local";
const ROOM = "!room:oysterun.local";
let ts = 1_700_000_000_000;
const ev = (id, type, content, unsigned) => ({
  event_id: id, type, sender: USER, origin_server_ts: ts++, content, unsigned: unsigned || {},
});
const finalMsg = (id) => ev(id, "m.room.message", { msgtype: "m.text", body: "x" });
const projectionOf = (id, turn, finalId) => ({
  schema: "local_turn_completion.v1", provider_turn_id: turn, outcome: "completed",
  successful: true, completion_event_id: id, final_notifiable_event_id: finalId,
  final_assistant_event_id: finalId, output_finalization_proof: "p", conflict: false,
});
const completion = (id, turn, finalId) =>
  ev(id, "org.oysterun.marker", { body: "" }, { "org.oysterun.completed_turn.v1": projectionOf(id, turn, finalId) });
const roomBlock = (events) => ({
  state: { events: [] },
  timeline: { events, prev_batch: "p0", limited: false },
  ephemeral: { events: [] }, account_data: { events: [] },
});
const stateEvents = [
  { event_id: "$c", type: "m.room.create", state_key: "", sender: USER, origin_server_ts: 1, content: { creator: USER } },
  { event_id: "$m", type: "m.room.member", state_key: USER, sender: USER, origin_server_ts: 2, content: { membership: "join" } },
];
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function makeClient({ savedSync, syncPlan }) {
  const store = new MemoryStore();
  if (savedSync) {
    store.getSavedSync = async () => savedSync;
    store.getSavedSyncToken = async () => savedSync.nextBatch;
  }
  const served = [];
  let index = 0;
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/sync")) {
      served.push(parsed.searchParams.get("since"));
      if (index < syncPlan.length) return json(syncPlan[index++]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return json({ next_batch: `idle${served.length}`, rooms: {} });
    }
    if (parsed.pathname.includes("/filter") && init.method === "POST") return json({ filter_id: "f1" });
    if (parsed.pathname.endsWith("/versions")) return json({ versions: ["v1.11"] });
    if (parsed.pathname.includes("/pushrules")) return json({ global: {} });
    return json({});
  };
  const mx = createClient({ baseUrl: "http://fake.invalid", accessToken: "t", userId: USER, deviceId: "D", store, timelineSupport: true, fetchFn });
  return { mx, served };
}

async function run({ savedSync, syncPlan, waitMs = 600 }) {
  const { mx, served } = makeClient({ savedSync, syncPlan });
  const releases = [];
  let invalidations = 0;
  let consumer;
  mx.on(ClientEvent.Sync, (state) => {
    if (state !== "PREPARED" || consumer) return;
    // Cinny mounts ClientNonUIFeatures only after PREPARED (ClientRoot.tsx),
    // and passes the client's sync state (ClientNonUIFeatures.tsx).
    consumer = attachOysterunCompletedTurnTimelineConsumer({
      emitter: mx,
      eventName: RoomEvent.Timeline,
      getSyncState: () => mx.getSyncState(),
      getProjectionBinding: () => ({ mode: "canonical", generation: "g1" }),
      getProjection: (event) => event.getUnsigned()?.["org.oysterun.completed_turn.v1"],
      getCandidate: (finalEvent, room) => ({
        roomId: room.roomId, matrixRoomId: room.roomId,
        providerTurnId: finalEvent.getId().replace("$final-", "turn-"),
        eventId: finalEvent.getId(), matrixEventId: finalEvent.getId(),
      }),
      onRelease: (candidate) => { releases.push(candidate.providerTurnId); },
      onInvalidate: () => { invalidations += 1; },
      onNonCanonicalTimelineEvent: () => undefined,
      reportDiagnostic: () => undefined,
    });
  });
  await mx.startClient({ lazyLoadMembers: true });
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  mx.stopClient();
  consumer?.dispose();
  return { releases, invalidations, served };
}

// Turn 1 completed after the cache was last saved; the Owner has seen it.
const seenTurn = [finalMsg("$final-1"), completion("$done-1", "turn-1", "$final-1")];
const savedSync = {
  nextBatch: "s_cached",
  roomsData: { join: { [ROOM]: { ...roomBlock([finalMsg("$old")]), state: { events: stateEvents } } } },
  accountData: [],
};
const catchUp = { next_batch: "s_now", rooms: { join: { [ROOM]: roomBlock(seenTurn) } } };
const fresh = { next_batch: "s_new", rooms: { join: { [ROOM]: roomBlock([finalMsg("$final-2"), completion("$done-2", "turn-2", "$final-2")]) } } };

const reopen = await run({ savedSync, syncPlan: [catchUp] });
check("cached reopen (open or Session switch): the caught-up old reply releases nothing", reopen.served[0] === "s_cached" && reopen.releases.length === 0, reopen);
check("cached reopen: the caught-up completion still refreshes Session decoration", reopen.invalidations >= 1, reopen);

const cold = await run({ savedSync: null, syncPlan: [{ next_batch: "s_now", rooms: { join: { [ROOM]: { ...roomBlock([finalMsg("$old"), ...seenTurn]), state: { events: stateEvents } } } } }] });
check("cold open without cache releases nothing", cold.releases.length === 0, cold);

const openThenNew = await run({ savedSync, syncPlan: [catchUp, fresh] });
check("reopen, then a new reply while open: only the new reply releases (once)", JSON.stringify(openThenNew.releases) === JSON.stringify(["turn-2"]), openThenNew);

// After the first SYNCING, reconnect catch-up (RECONNECTING / CATCHUP) still
// notifies: every new reply sounds.
{
  let syncState = "PREPARED";
  const releases = [];
  const room = { roomId: ROOM, isSpaceRoom: () => false, findEventById: (id) => ({ getId: () => id }) };
  const consumer = createOysterunCompletedTurnTimelineConsumer({
    getSyncState: () => syncState,
    getProjectionBinding: () => ({ mode: "canonical", generation: "g1" }),
    getProjection: (event) => event.projection,
    getCandidate: (finalEvent) => ({
      roomId: ROOM, matrixRoomId: ROOM, providerTurnId: finalEvent.getId().replace("$final-", "turn-"),
      eventId: finalEvent.getId(), matrixEventId: finalEvent.getId(),
    }),
    onRelease: (candidate) => { releases.push(candidate.providerTurnId); },
    onInvalidate: () => undefined,
    reportDiagnostic: () => undefined,
  });
  const deliver = (n) =>
    consumer.handleTimelineEvent(
      { getId: () => `$done-${n}`, projection: projectionOf(`$done-${n}`, `turn-${n}`, `$final-${n}`) },
      room, false, false, { liveEvent: true }
    );
  deliver(1);
  syncState = "SYNCING";
  deliver(2);
  syncState = "RECONNECTING";
  deliver(3);
  syncState = "CATCHUP";
  deliver(4);
  syncState = "SYNCING";
  deliver(5);
  check(
    "PREPARED catch-up silent; SYNCING, RECONNECTING and CATCHUP replies each release once",
    JSON.stringify(releases) === JSON.stringify(["turn-2", "turn-3", "turn-4", "turn-5"]),
    releases
  );
}

let missing = null;
try {
  createOysterunCompletedTurnTimelineConsumer({
    getProjectionBinding: () => ({ mode: "canonical" }), getProjection: () => null,
    getCandidate: () => null, onRelease: () => undefined,
  });
} catch (error) {
  missing = error;
}
check("the consumer requires getSyncState (fails fast)", missing instanceof Error, String(missing));

const failed = results.filter((result) => !result.ok);
console.log(`# pass ${results.length - failed.length}`);
console.log(`# fail ${failed.length}`);
// The stopped SDK clients leave timers behind; end explicitly.
process.exit(failed.length ? 1 : 0);
