// P654 T1 (Engineer A's verifier finding): RoomTimeline's refused-read retry, run for real. After a short absence
// the page can hold an outdated Session collection revision; the Host then refuses the read visit (409) or the
// acknowledgement (403). The page re-reads the collection once for that revision and reconciles again, so the reply
// is marked read at once instead of after the next collection change. Until now only the source text was checked.
// RoomTimeline is too large to render here, so its read-reporting effect is taken from the source as it is, compiled
// with esbuild and run against a stand-in Host; the timeline lookups and the visibility decision are stubs.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webChatRoot = path.join(repoRoot, "dev/client/web-chat");
const source = readFileSync(path.join(webChatRoot, "src/app/features/room/RoomTimeline.tsx"), "utf8");
const { transform } = await import(pathToFileURL(createRequire(path.join(webChatRoot, "package.json")).resolve("esbuild")).href);

// The completed-message read effect: from its useEffect to its dependency list.
const START = "useEffect(() => {\n    if (!routeCChatShell) return undefined;\n    let active = true;\n    let frame: number | undefined;\n    let eligibilityEpoch = 0;";
const END = "}, [chatVisitEpoch, eventsLength, room.roomId, routeCChatShell]);";
const start = source.indexOf(START);
assert.ok(start >= 0, "RoomTimeline's completed-message read effect was found");
const end = source.indexOf(END, start);
assert.ok(end > start);
const effectSource = source.slice(start + "useEffect(".length, end + 1);
const { code } = await transform(`const effect = ${effectSource};`, { loader: "ts", target: "es2020" });
const DEPENDENCIES = [
  "routeCChatShell", "room", "completedMessageVisitIdentityRef", "completedMessageAckInFlightRef",
  "completedMessageAckedRef", "scrollRef", "beginOysterunCompletedSessionChatVisit",
  "acknowledgeOysterunVisibleCompletedMessage", "reconcileOysterunSessionCollection", "getOysterunSessionDataSnapshot",
  "subscribeOysterunSessionData", "getOysterunBootstrappedHostSessionId", "getOysterunBootstrappedRoomId",
  "isOysterunCurrentChatReadOnly", "isOysterunNativeWindowFocused", "oysterunPageHasReaderFocus",
  "evaluateCompletedMessageVisibilityAcknowledgement", "getEventTimeline", "getFirstLinkedTimeline", "getLiveTimeline",
  "Direction", "OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT", "window", "document",
];
// eslint-disable-next-line no-new-func
const makeEffect = new Function(...DEPENDENCIES, `${code}\nreturn effect;`);

const SESSION = "host-session-1";
const ROOM = "!room:test";
const REPLY = "$reply-event";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const refused = (status) => Object.assign(new Error(`Route C Host request failed ${status}`), { status });

// A stand-in Host: its collection revision moves on (a reply completed while the page was away) and it refuses a
// visit or acknowledgement made with another revision, as server.mjs does.
function run({ pageRevision = 5, hostRevision = 6, visitRevision = null, rereadFails = false, refuseWith = null } = {}) {
  const host = { revision: hostRevision, visits: [], acks: [], rereads: 0 };
  const page = { revision: pageRevision };
  const snapshot = () => ({
    collection_id: "collection-1",
    collection_revision: page.revision,
    session_rows: [{ session_id: SESSION }],
    decoration_status: "ready",
    previews: [{ session_id: SESSION, latest_completed_event_id: REPLY, has_unread_completed_message: true }],
  });
  const refs = {
    visitIdentity: { current: { id: "document-visit-1" } },
    ackInFlight: { current: undefined },
    acked: { current: undefined },
  };
  const frames = new Map();
  let nextFrame = 1;
  const window = {
    requestAnimationFrame: (callback) => {
      const id = nextFrame++;
      frames.set(id, setTimeout(() => { frames.delete(id); callback(); }, 0));
      return id;
    },
    cancelAnimationFrame: (id) => { clearTimeout(frames.get(id)); frames.delete(id); },
    // P683: the effect retries a transport failure with window timers.
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (id) => clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
  };
  const document = { visibilityState: "visible", hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
  const effect = makeEffect(
    true, { roomId: ROOM }, refs.visitIdentity, refs.ackInFlight, refs.acked, { current: null },
    // beginOysterunCompletedSessionChatVisit: the client sends the page's revision.
    async ({ sessionId }) => {
      const revision = visitRevision ?? page.revision;
      host.visits.push(revision);
      if (refuseWith === "visit-network") throw new Error("network down");
      if (refuseWith === "visit-always" || revision !== host.revision) throw refused(409);
      return { visit_id: `visit-${host.visits.length}`, session_id: sessionId, collection_revision: revision };
    },
    // acknowledgeOysterunVisibleCompletedMessage
    async ({ visit, eventId }) => {
      host.acks.push(visit.collection_revision);
      if (visit.collection_revision !== host.revision) throw refused(403);
      return { ok: true, event_id: eventId };
    },
    // reconcileOysterunSessionCollection: the page reads the Host's current revision.
    async () => {
      host.rereads += 1;
      if (rereadFails) throw new Error("re-read failed");
      page.revision = host.revision;
      return snapshot();
    },
    snapshot,
    () => () => {},
    () => SESSION,
    () => ROOM,
    () => false,
    () => true,
    () => true,
    () => ({ qualified: true }),
    () => ({}),
    () => "live",
    () => "live",
    { Forward: "f" },
    "oysterun-native-window-focus",
    window,
    document,
  );
  const cleanup = effect();
  return { host, page, refs, cleanup, move: (revision) => { host.revision = revision; } };
}

test("P654 a read visit refused for an outdated revision (409): one re-read, then the reply is marked read", async () => {
  const h = run({ pageRevision: 5, hostRevision: 6 });
  await sleep(60);
  h.cleanup();
  assert.equal(h.host.rereads, 1, "the collection is re-read once");
  assert.deepEqual(h.host.visits, [5, 6], "refused at revision 5, then opened at the re-read revision 6");
  assert.deepEqual(h.host.acks, [6]);
  assert.equal(h.refs.acked.current, REPLY, "the reply is marked read");
});

test("P654 an acknowledgement refused for an outdated revision (403): one re-read, a new visit, then read", async () => {
  // The visit opened at revision 5 while the Host was there; the reply then moved the Host to revision 6.
  const h = run({ pageRevision: 5, hostRevision: 5 });
  h.move(6);
  await sleep(60);
  h.cleanup();
  assert.equal(h.host.rereads, 1);
  assert.deepEqual(h.host.acks.at(-1), 6, "acknowledged with the visit of the re-read revision");
  assert.equal(h.host.acks[0], 5, "the first acknowledgement, with the old visit, was refused");
  assert.equal(h.refs.acked.current, REPLY);
});

test("P654 a Host that keeps refusing at the same revision gets one re-read, not a loop", async () => {
  const h = run({ pageRevision: 6, hostRevision: 6, refuseWith: "visit-always" });
  await sleep(120);
  h.cleanup();
  assert.equal(h.host.rereads, 1, "one re-read for revision 6, then no more");
  assert.ok(h.host.visits.length <= 4, `visits stay bounded, saw ${h.host.visits.length}`);
  assert.equal(h.refs.acked.current, undefined);
});

test("P654 a failed re-read still reconciles once more and does not loop", async () => {
  const h = run({ pageRevision: 5, hostRevision: 6, rereadFails: true });
  await sleep(120);
  h.cleanup();
  assert.equal(h.host.rereads, 1);
  assert.equal(h.refs.acked.current, undefined, "the page revision is still outdated");
});

test("P654 a network error is not a refusal: no re-read", async () => {
  const h = run({ pageRevision: 6, hostRevision: 6, refuseWith: "visit-network" });
  await sleep(60);
  h.cleanup();
  assert.equal(h.host.rereads, 0);
});

test("P654 nothing outdated: no re-read, read at once", async () => {
  const h = run({ pageRevision: 6, hostRevision: 6 });
  await sleep(60);
  h.cleanup();
  assert.equal(h.host.rereads, 0);
  assert.deepEqual(h.host.visits, [6]);
  assert.equal(h.refs.acked.current, REPLY);
});
