// P683 (Owner 2026-11-26 "why the msg is not turned into read status"): an open Chat's shown reply is marked read
// even while the connection is being rebuilt. The read visit and acknowledgement get the Session-data 5 s limit and
// reason (so the P599/P676 connection decision judges the path that carried them), and a transport failure (no HTTP
// status) is tried again after 1, 2, 4, 8 s instead of waiting for an unrelated scroll, focus or list change.
// Same method as test-p654-refused-read-retry.mjs: the real read effect from RoomTimeline.tsx and the real
// hostJsonReadMarker from OysterunHostClient.ts, compiled with esbuild, against a stand-in Host.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webChatRoot = path.join(repoRoot, "dev/client/web-chat");
const timelineSource = readFileSync(path.join(webChatRoot, "src/app/features/room/RoomTimeline.tsx"), "utf8");
const clientSource = readFileSync(path.join(webChatRoot, "src/oysterun/OysterunHostClient.ts"), "utf8");
const { transform } = await import(pathToFileURL(createRequire(path.join(webChatRoot, "package.json")).resolve("esbuild")).href);

const START = "useEffect(() => {\n    if (!routeCChatShell) return undefined;\n    let active = true;\n    let frame: number | undefined;\n    let eligibilityEpoch = 0;";
const END = "}, [chatVisitEpoch, eventsLength, room.roomId, routeCChatShell]);";
const effectStart = timelineSource.indexOf(START);
const effectEnd = timelineSource.indexOf(END, effectStart);
assert.ok(effectStart >= 0 && effectEnd > effectStart, "RoomTimeline's completed-message read effect was found");
const { code: effectCode } = await transform(`const effect = ${timelineSource.slice(effectStart + "useEffect(".length, effectEnd + 1)};`,
  { loader: "ts", target: "es2020" });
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
const makeEffect = new Function(...DEPENDENCIES, `${effectCode}\nreturn effect;`);

const markerStart = clientSource.indexOf("async function hostJsonReadMarker<T>(");
const markerEnd = clientSource.indexOf("\n}\n", markerStart) + 2;
assert.ok(markerStart > 0);
const { code: markerCode } = await transform(clientSource.slice(markerStart, markerEnd), { loader: "ts", target: "es2020" });
// eslint-disable-next-line no-new-func
const makeMarker = new Function("hostJson", "window", `${markerCode}\nreturn hostJsonReadMarker;`);

const SESSION = "host-session-1";
const ROOM = "!room:test";
const REPLY = "$reply-event";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const transportFailure = () => Object.assign(new Error("Session data refresh timed out."), { name: "AbortError" });

// visitFailures / ackFailures: how many times each request fails in transport (no HTTP status) before it succeeds.
function run({ visitFailures = 0, ackFailures = 0, visibility = "visible", focused = true } = {}) {
  const host = { visits: [], acks: [], rereads: 0 };
  const snapshot = () => ({
    collection_id: "collection-1", collection_revision: 6, session_rows: [{ session_id: SESSION }],
    decoration_status: "ready",
    previews: [{ session_id: SESSION, latest_completed_event_id: REPLY, has_unread_completed_message: true }],
  });
  const refs = { visitIdentity: { current: { id: "document-visit-1" } }, ackInFlight: { current: undefined }, acked: { current: undefined } };
  const frames = new Map();
  let nextFrame = 1;
  const window = {
    requestAnimationFrame: (callback) => {
      const id = nextFrame++;
      frames.set(id, setTimeout(() => { frames.delete(id); callback(); }, 0));
      return id;
    },
    cancelAnimationFrame: (id) => { clearTimeout(frames.get(id)); frames.delete(id); },
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (id) => clearTimeout(id),
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
  };
  const page = { visibility, focused };
  const document = {
    get visibilityState() { return page.visibility; },
    hasFocus: () => page.focused, addEventListener() {}, removeEventListener() {},
  };
  const effect = makeEffect(
    true, { roomId: ROOM }, refs.visitIdentity, refs.ackInFlight, refs.acked, { current: null },
    async ({ sessionId }) => {
      host.visits.push(Date.now());
      if (host.visits.length <= visitFailures) throw transportFailure();
      return { visit_id: `visit-${host.visits.length}`, session_id: sessionId, collection_revision: 6 };
    },
    async ({ eventId }) => {
      host.acks.push(Date.now());
      if (host.acks.length <= ackFailures) throw transportFailure();
      return { advanced: true, unread_session_count: 0, event_id: eventId };
    },
    async () => { host.rereads += 1; return snapshot(); },
    snapshot,
    () => () => {},
    () => SESSION,
    () => ROOM,
    () => false,
    () => true,
    () => page.visibility === "visible" && page.focused,
    () => ({ qualified: page.visibility === "visible" && page.focused }),
    () => ({}),
    () => "live",
    () => "live",
    { Forward: "f" },
    "oysterun-native-window-focus",
    window,
    document,
  );
  const cleanup = effect();
  return { host, refs, cleanup, page };
}

const gaps = (times) => times.slice(1).map((t, i) => t - times[i]);

test("P683 the read visit and acknowledgement use the Session-data 5 s limit and timeout reason", async () => {
  for (const name of ["beginOysterunCompletedSessionChatVisit", "acknowledgeOysterunVisibleCompletedMessage"]) {
    const start = clientSource.indexOf(`export async function ${name}(`);
    const body = clientSource.slice(start, clientSource.indexOf("\n}\n", start));
    assert.match(body, /hostJsonReadMarker</, `${name} is bounded`);
    assert.doesNotMatch(body, /await hostJson</, `${name} no longer uses the 120 s POST limit`);
  }
  let seenSignal = null;
  const timers = [];
  const fakeWindow = { setTimeout: (fn, ms) => { timers.push(ms); return setTimeout(fn, 5); }, clearTimeout: (id) => clearTimeout(id) };
  const marker = makeMarker((pathName, init) => new Promise((resolve, reject) => {
    seenSignal = init.signal;
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  }), fakeWindow);
  await assert.rejects(marker("/sessions/completed-message-read-ack", { method: "POST" }), (error) => error.name === "AbortError");
  assert.deepEqual(timers, [5_000]);
  assert.equal(seenSignal.reason.code, "session_data_refresh_timeout", "the connection decision recognises it (isSessionDataTimeout)");
  const browser = readFileSync(path.join(repoRoot, "dev/client/connectivity/managed-host-browser.mjs"), "utf8");
  assert.match(browser, /signal\.reason\?\.code === "session_data_refresh_timeout"/);
});

test("P683 a visit that fails in transport is sent again by itself and the reply is marked read", async () => {
  // The first failure is tried again at once by the acknowledgement path (as before P683); the second is the
  // one that used to wait for an unrelated change and is now resent by the timer.
  const h = run({ visitFailures: 2 });
  await sleep(1_600);
  h.cleanup();
  assert.equal(h.host.visits.length, 3, `two failures, one timed resend: ${h.host.visits.length}`);
  assert.ok(gaps(h.host.visits).at(-1) >= 950, `resent after about 1 s: ${gaps(h.host.visits)}`);
  assert.equal(h.refs.acked.current, REPLY, "no scroll, focus or list change was needed");
});

test("P683 an acknowledgement that keeps failing is resent after 1, 2, 4 s, then stops after success", async () => {
  const h = run({ ackFailures: 3 });
  await sleep(8_000);
  h.cleanup();
  assert.equal(h.host.acks.length, 4, `three failures and one success: ${h.host.acks.length}`);
  const [first, second, third] = gaps(h.host.acks); // each resend reopens a visit, which keeps the backoff
  assert.ok(first >= 950 && first < 1_600, `1 s: ${first}`);
  assert.ok(second >= 1_950 && second < 2_700, `2 s: ${second}`);
  assert.ok(third >= 3_950 && third < 4_800, `4 s: ${third}`);
  assert.equal(h.refs.acked.current, REPLY);
  assert.equal(h.host.rereads, 0, "a transport failure is not a refusal (P654 re-read only for 409/403)");
});

test("P683 the backoff is capped at 8 s", () => {
  assert.match(timelineSource, /retryDelayMs = Math\.min\(retryDelayMs \* 2, 8_000\);/);
});

test("P683 a hidden or unfocused page does not send and does not resend; leaving the Chat cancels the resend", async () => {
  const hidden = run({ visitFailures: 5, visibility: "hidden" });
  await sleep(2_500);
  hidden.cleanup();
  assert.ok(hidden.host.visits.length <= 1, `no resend while hidden: ${hidden.host.visits.length}`);
  assert.equal(hidden.host.acks.length, 0, "nothing marked read while hidden");
  const unfocused = run({ visitFailures: 5, focused: false });
  await sleep(2_500);
  unfocused.cleanup();
  assert.ok(unfocused.host.visits.length <= 1, `no resend while unfocused: ${unfocused.host.visits.length}`);
  const left = run({ visitFailures: 5 });
  await sleep(200);
  left.cleanup();
  const atClose = left.host.visits.length;
  await sleep(1_500);
  assert.equal(left.host.visits.length, atClose, "the resend was cancelled when the Chat closed");
});

test("P683 normal connection: read at once, no resend", async () => {
  const h = run();
  await sleep(1_300);
  h.cleanup();
  assert.equal(h.host.visits.length, 1);
  assert.equal(h.host.acks.length, 1);
  assert.equal(h.refs.acked.current, REPLY);
});
