// P654: after the App returns from the background, a Session list feed socket that died silently while the
// network was gone (no close event) is replaced at once, and a pending reconnect does not wait for its backoff.
// Before P654 the page waited for the 20 s liveness timer and then a 2-10 s backoff; until then the page kept
// an outdated collection revision and the Host refused the read visit/acknowledgement (Pixel 19.5-31 s).
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { createHostNotificationFeedController, HOST_NOTIFICATION_FEED_HEARTBEAT_TYPE } = await import(
  "../dev/client/web/src/host-notification-feed.mjs"
);

function harness() {
  let clock = 0;
  const timers = [];
  const sockets = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.closed = false;
      sockets.push(this);
    }
    open() {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    }
    frame(payload) {
      this.onmessage?.({ data: JSON.stringify(payload) });
    }
    close() {
      this.closed = true;
      this.readyState = FakeWebSocket.CLOSED;
    }
  }
  const advance = (ms) => {
    const end = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      clock = next.at;
      next.fn();
    }
    clock = end;
  };
  const feed = createHostNotificationFeedController({
    pathname: "/sessions/collection/stream",
    payloadType: "sessions.collection.changed",
    onPayload: () => {},
    WebSocketCtor: FakeWebSocket,
    getLocation: () => ({ protocol: "http:", host: "127.0.0.1:1" }),
    setTimeoutImpl: (fn, ms) => {
      const timer = { fn, at: clock + ms };
      timers.push(timer);
      return timer;
    },
    clearTimeoutImpl: (timer) => {
      const index = timers.indexOf(timer);
      if (index >= 0) timers.splice(index, 1);
    },
    now: () => clock,
  });
  return { feed, sockets, advance, timers };
}

const heartbeat = { type: HOST_NOTIFICATION_FEED_HEARTBEAT_TYPE };

test("resume replaces a socket that has been silent longer than a heartbeat, at once", () => {
  const { feed, sockets, advance } = harness();
  feed.connect();
  sockets[0].open();
  sockets[0].frame(heartbeat);
  advance(15_000); // network gone in the background: no frame, no close event
  assert.equal(sockets.length, 1, "the liveness timer (20 s) has not replaced it yet");
  assert.equal(feed.resume(), true);
  assert.equal(sockets[0].closed, true);
  assert.equal(sockets.length, 2, "a new socket is opened without waiting for a timer");
});

test("resume keeps a socket that delivered a frame within the last heartbeat interval", () => {
  const { feed, sockets, advance } = harness();
  feed.connect();
  sockets[0].open();
  sockets[0].frame(heartbeat);
  advance(5_000);
  assert.equal(feed.resume(), false);
  assert.equal(sockets[0].closed, false);
  assert.equal(sockets.length, 1);
});

test("resume connects now when a reconnect is waiting for its backoff", () => {
  const { feed, sockets } = harness();
  feed.connect();
  sockets[0].open();
  sockets[0].frame(heartbeat);
  // Background: the socket closed while the network was gone; its reconnect is waiting for a timer.
  sockets[0].readyState = 3;
  sockets[0].onclose?.();
  const before = sockets.length;
  assert.equal(feed.status().reconnect_scheduled, true);
  assert.equal(feed.resume(), true);
  assert.equal(sockets.length, before + 1);
  assert.equal(feed.status().reconnect_scheduled, false);
});

test("without resume the replacement waits for the liveness timer and the backoff (pre-P654 timing)", () => {
  const { feed, sockets, advance } = harness();
  feed.connect();
  sockets[0].open();
  sockets[0].frame(heartbeat);
  advance(19_999);
  assert.equal(sockets.length, 1);
  advance(1);
  assert.equal(sockets[0].closed, true);
  advance(1_999);
  assert.equal(sockets.length, 1, "the reconnect waits for its delay");
  advance(1);
  assert.equal(sockets.length, 2);
});

test("the Chat page wires resume and retries a refused visit/acknowledgement once per revision", () => {
  const client = readFileSync(new URL("../dev/client/web-chat/src/oysterun/OysterunHostClient.ts", import.meta.url), "utf8");
  assert.match(client, /oysterunSessionCollectionFeed\.resume\(\)/);
  for (const event of ["visibilitychange", "focus", "pageshow", "online"]) {
    assert.match(client, new RegExp(`addEventListener\\('${event}', resumeOysterunSessionCollectionFeed\\)`));
  }
  // P635's native window focus (App Switcher / notification shade return) checks the feed too.
  assert.match(client, /addEventListener\(OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT,[\s\S]{0,160}focused === true\)[\s\S]{0,40}resumeOysterunSessionCollectionFeed\(\)/);
  const timeline = readFileSync(new URL("../dev/client/web-chat/src/app/features/room/RoomTimeline.tsx", import.meta.url), "utf8");
  assert.match(timeline, /readVisit\(hostSessionId\)\.catch\(refreshStaleCollection\)/);
  assert.match(timeline, /visit = undefined;\n\s+refreshStaleCollection\(error\);/);
  assert.match(timeline, /status !== 409 && status !== 403/);
  assert.match(timeline, /staleRefreshRevision === revision/);
});
