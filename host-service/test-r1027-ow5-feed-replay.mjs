// R1027-OW5: a Host page whose notification feed socket was down when a reply
// was committed (background tab, relay or network blip) receives that
// notification when the socket reconnects. A first connection never replays
// (P403 A). Covers the Host journal, the complete-message broadcaster and the
// shared client feed controller cursor.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHostNotificationFeedController } from "../dev/client/web/src/host-notification-feed.mjs";
import { createNotificationFeedJournal } from "./notification-feed-replay.mjs";
import { createCompleteMessageNotificationBroadcaster } from "./completed-turn-notification-observer.mjs";

const params = (query) => new URL(`http://h/notifications/mail${query}`).searchParams;

test("journal replays only frames after the reconnect cursor of the same instance", () => {
  const journal = createNotificationFeedJournal({ instance: "i1" });
  const status = JSON.parse(journal.status({ type: "status" }));
  assert.deepEqual([status.feed_instance, status.feed_seq], ["i1", 0]);
  const first = JSON.parse(journal.record({ type: "mail_notification", candidate: { id: "a" } }));
  journal.record({ type: "mail_notification", candidate: { id: "b" } });
  journal.record({ type: "mail_notification", candidate: { id: "c" } });
  assert.deepEqual([first.feed_instance, first.feed_seq, first.candidate.id], ["i1", 1, "a"]);
  const replay = journal.replayAfter(params("?instance=i1&after=1")).map((p) => JSON.parse(p).candidate.id);
  assert.deepEqual(replay, ["b", "c"]);
  assert.deepEqual(journal.replayAfter(params("")), [], "first connection replays nothing");
  assert.deepEqual(journal.replayAfter(params("?instance=i1")), [], "no cursor, no replay");
  assert.deepEqual(journal.replayAfter(params("?instance=old&after=0")), [], "other Host instance");
  assert.deepEqual(journal.replayAfter(params("?instance=i1&after=x")), []);
  assert.deepEqual(journal.replayAfter(params("?instance=i1&after=3")), []);
});

test("journal keeps a bounded, recent window", () => {
  let now = 0;
  const journal = createNotificationFeedJournal({ instance: "i", limit: 2, maxAgeMs: 1000, now: () => now });
  for (const id of ["a", "b", "c"]) journal.record({ candidate: { id } });
  assert.deepEqual(
    journal.replayAfter(params("?instance=i&after=0")).map((p) => JSON.parse(p).candidate.id),
    ["b", "c"]
  );
  now = 5000;
  assert.deepEqual(journal.replayAfter(params("?instance=i&after=0")), []);
});

test("complete-message broadcaster journals a reply even with no open socket", () => {
  const journal = createNotificationFeedJournal({ instance: "i" });
  const subscribers = new Set();
  const broadcast = createCompleteMessageNotificationBroadcaster({
    subscribers,
    isEnabled: () => true,
    journal,
  });
  assert.equal(broadcast({ source: "matrix_committed_event", host_session_id: "s1" }), false);
  const sent = [];
  subscribers.add({ readyState: 1, send: (p) => sent.push(JSON.parse(p)) });
  assert.equal(broadcast({ source: "matrix_committed_event", host_session_id: "s2" }), true);
  assert.equal(sent[0].feed_seq, 2);
  assert.deepEqual(
    journal.replayAfter(params("?instance=i&after=0")).map((p) => JSON.parse(p).candidate.host_session_id),
    ["s1", "s2"]
  );
  const disabled = createCompleteMessageNotificationBroadcaster({ subscribers, isEnabled: () => false, journal });
  disabled({ source: "matrix_committed_event", host_session_id: "s3" });
  assert.equal(journal.seq, 2, "a notification-disabled Session is not journaled");
});

test("feed controller sends its last position only when it reconnects", async () => {
  const sockets = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      sockets.push(this);
    }
    open(frames) {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
      for (const frame of frames) this.onmessage?.({ data: JSON.stringify(frame) });
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }
  const timers = [];
  const received = [];
  const feed = createHostNotificationFeedController({
    pathname: "/notifications/complete-message",
    payloadType: "complete_message_notification",
    onPayload: (payload) => received.push(payload.feed_seq),
    WebSocketCtor: FakeWebSocket,
    getLocation: () => ({ protocol: "https:", host: "host.example" }),
    setTimeoutImpl: (fn) => timers.push(fn),
    clearTimeoutImpl: () => {},
  });
  feed.connect();
  assert.equal(sockets[0].url, "wss://host.example/notifications/complete-message");
  sockets[0].open([
    { type: "status", feed_instance: "i1", feed_seq: 3 },
    { type: "complete_message_notification", feed_instance: "i1", feed_seq: 4 },
  ]);
  sockets[0].close();
  while (timers.length) timers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  while (timers.length) timers.shift()();
  assert.equal(
    sockets[1].url,
    "wss://host.example/notifications/complete-message?instance=i1&after=4"
  );
  // The reconnect delivers the missed frames; a restarted Host resets the cursor.
  sockets[1].open([
    { type: "status", feed_instance: "i1", feed_seq: 6 },
    { type: "complete_message_notification", feed_instance: "i1", feed_seq: 5 },
    { type: "complete_message_notification", feed_instance: "i1", feed_seq: 6 },
  ]);
  assert.deepEqual(received, [4, 5, 6]);
  sockets[1].close();
  while (timers.length) timers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  while (timers.length) timers.shift()();
  sockets[2].open([{ type: "status", feed_instance: "i2", feed_seq: 0 }]);
  sockets[2].close();
  while (timers.length) timers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  while (timers.length) timers.shift()();
  assert.equal(
    sockets[3].url,
    "wss://host.example/notifications/complete-message?instance=i2&after=0"
  );
  feed.close();
});
