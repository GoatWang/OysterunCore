// P336: the shared Host feed controller (dev/client/web/src/host-notification-feed.mjs)
// reconnects after any interruption once the Host is reachable again, and
// replaces an open socket that stops delivering (Host feed.heartbeat every
// 10 s) within 30 s. Based on the Sidebar Typing RCA harness F1/F2/F4/F5
// (fake WebSocket, manual clock), run for each feed that uses the controller,
// plus the sidebar Typing state through the real Session-collection service
// and the Chat's Session-data controller.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHostNotificationFeedController } from "../dev/client/web/src/host-notification-feed.mjs";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";
import { SessionCollectionService } from "./session-collection-service.mjs";

const HEARTBEAT_MS = 10_000;
const REQUIREMENT_MS = 30_000;
const FEEDS = [
  ["Chat Session collection", "/sessions/collection/stream", "sessions.collection.changed"],
  ["Chat / Dashboard Mail", "/notifications/mail", "mail_notification"],
  ["Dashboard complete-message", "/notifications/complete-message", "complete_message_notification"],
];

const flush = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

function manualClock() {
  let now = 0;
  const timers = new Map();
  let id = 0;
  return {
    now: () => now,
    setTimeout(fn, ms) {
      id += 1;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(t) {
      timers.delete(t);
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await flush();
      }
      now = end;
      await flush();
    },
    pending: () => timers.size,
  };
}

// A fake socket whose "server" sends the Host's connect status frame and then
// feed.heartbeat every 10 s while it is healthy. `silent` models a half-open
// socket: it stays OPEN but nothing arrives.
function fakeServer(clock, { heartbeats = true, autoOpen = true } = {}) {
  const sockets = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.silent = false;
      sockets.push(this);
      if (autoOpen) clock.setTimeout(() => this.serverOpen(), 50);
    }
    deliver(payload) {
      if (this.readyState !== FakeWebSocket.OPEN || this.silent) return;
      this.onmessage?.({ data: JSON.stringify(payload) });
    }
    serverOpen() {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
      this.deliver({ type: "status", active: true });
      if (!heartbeats) return;
      const beat = () => {
        if (this.readyState !== FakeWebSocket.OPEN) return;
        this.deliver({ type: "feed.heartbeat", interval_ms: HEARTBEAT_MS });
        clock.setTimeout(beat, HEARTBEAT_MS);
      };
      beat();
    }
    serverClose() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.();
    }
    close() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      clock.setTimeout(() => this.onclose?.(), 1);
    }
  }
  return { FakeWebSocket, sockets };
}

function feedScenario({ pathname, payloadType, managed = false, probe = () => true, heartbeats = true }) {
  const clock = manualClock();
  const server = fakeServer(clock, { heartbeats });
  const status = { managed_host_unavailable: false, managed_transport_enabled: managed };
  const opens = [];
  const probes = [];
  const feed = createHostNotificationFeedController({
    pathname,
    payloadType,
    getToken: () => "test-token",
    getManagedHostStatus: () => status,
    waitForManagedHostAvailability: () => {
      probes.push(clock.now());
      return Promise.resolve(probe());
    },
    onOpen: () => opens.push(clock.now()),
    onPayload: () => undefined,
    WebSocketCtor: server.FakeWebSocket,
    getLocation: () => ({ protocol: "https:", host: "h-test.tunnel.example" }),
    setTimeoutImpl: clock.setTimeout,
    clearTimeoutImpl: clock.clearTimeout,
  });
  return { clock, sockets: server.sockets, status, opens, probes, feed };
}

for (const [label, pathname, payloadType] of FEEDS) {
  test(`P336 F1 ${label}: closed while the Managed Host is marked unavailable, it reopens and resyncs after recovery`, async () => {
    const s = feedScenario({ pathname, payloadType, managed: true, probe: () => false });
    s.feed.connect();
    await s.clock.advance(1_000);
    assert.equal(s.opens.length, 1);
    s.status.managed_host_unavailable = true;
    s.sockets[0].serverClose();
    await flush();
    await s.clock.advance(5_000);
    s.status.managed_host_unavailable = false;
    const recoveredAt = s.clock.now();
    await s.clock.advance(REQUIREMENT_MS);
    assert.equal(s.sockets.length, 2, "one new socket after recovery");
    assert.equal(s.opens.length, 2, "the reopen resyncs once");
    assert.ok(s.opens[1] - recoveredAt <= REQUIREMENT_MS, `reopened ${s.opens[1] - recoveredAt} ms after recovery`);
    await s.clock.advance(10 * 60_000);
    assert.equal(s.sockets.length, 2, "a healthy socket is kept");
  });

  test(`P336 F2 ${label}: closed while the one availability probe fails, it reopens once the Host answers`, async () => {
    let probe = false;
    const s = feedScenario({ pathname, payloadType, managed: true, probe: () => probe });
    s.feed.connect();
    await s.clock.advance(1_000);
    s.sockets[0].serverClose();
    await flush();
    s.status.managed_host_unavailable = true;
    await s.clock.advance(1);
    s.status.managed_host_unavailable = false;
    probe = true;
    const recoveredAt = s.clock.now();
    await s.clock.advance(REQUIREMENT_MS);
    assert.equal(s.sockets.length, 2);
    assert.equal(s.opens.length, 2);
    assert.ok(s.opens[1] - recoveredAt <= REQUIREMENT_MS);
  });

  test(`P336 F4 ${label}: a visible Direct close still reconnects after 2 s and resyncs`, async () => {
    const s = feedScenario({ pathname, payloadType });
    s.feed.connect();
    await s.clock.advance(1_000);
    const closedAt = s.clock.now();
    s.sockets[0].serverClose();
    await flush();
    await s.clock.advance(2_100);
    assert.equal(s.sockets.length, 2);
    assert.equal(s.opens.length, 2);
    assert.ok(s.opens[1] - closedAt <= 2_100);
  });

  test(`P336 F5 ${label}: an open socket that goes silent is replaced and resynced within 30 s`, async () => {
    const s = feedScenario({ pathname, payloadType });
    s.feed.connect();
    await s.clock.advance(15_000);
    assert.equal(s.feed.status().heartbeat_seen, true);
    s.sockets[0].silent = true;
    const silentAt = s.clock.now();
    await s.clock.advance(REQUIREMENT_MS);
    assert.equal(s.sockets.length, 2, "the silent socket is replaced");
    assert.equal(s.sockets[0].readyState, 3, "the silent socket is closed");
    assert.equal(s.opens.length, 2, "the replacement resyncs once");
    assert.ok(s.opens[1] - silentAt <= REQUIREMENT_MS, `replaced ${s.opens[1] - silentAt} ms after going silent`);
  });

  test(`P336 ${label}: regular heartbeats or data keep the socket`, async () => {
    const s = feedScenario({ pathname, payloadType });
    s.feed.connect();
    await s.clock.advance(60 * 60_000);
    assert.equal(s.sockets.length, 1);
    assert.equal(s.opens.length, 1);
  });
}

test("P336 a Host without feed.heartbeat (older Host) gets no liveness timer and keeps its socket", async () => {
  const s = feedScenario({ pathname: "/sessions/collection/stream", payloadType: "sessions.collection.changed", heartbeats: false });
  s.feed.connect();
  await s.clock.advance(60 * 60_000);
  assert.equal(s.sockets.length, 1);
  assert.equal(s.feed.status().liveness_armed, false);
  assert.equal(s.clock.pending(), 0);
});

test("P336 reconnects back off while the Host stays unreachable (no connection storm)", async () => {
  const s = feedScenario({ pathname: "/sessions/collection/stream", payloadType: "sessions.collection.changed", managed: true, probe: () => false });
  s.feed.connect();
  await s.clock.advance(1_000);
  s.status.managed_host_unavailable = true;
  s.sockets[0].serverClose();
  await flush();
  await s.clock.advance(10 * 60_000);
  assert.equal(s.sockets.length, 1, "no socket while the Host is unavailable");
  assert.ok(s.probes.length <= 10 * 6 + 5, `${s.probes.length} probes in 10 minutes`);
  const gaps = s.probes.slice(1).map((at, index) => at - s.probes[index]);
  assert.ok(gaps.every((gap) => gap <= 10_000), "re-checks at most 10 s apart");
  assert.ok(gaps.slice(-5).every((gap) => gap === 10_000), "capped at 10 s");
  s.status.managed_host_unavailable = false;
  await s.clock.advance(REQUIREMENT_MS);
  assert.equal(s.sockets.length, 2);
});

test("P336 a page that slept past the liveness window replaces its silent socket when timers run again", async () => {
  const s = feedScenario({ pathname: "/sessions/collection/stream", payloadType: "sessions.collection.changed" });
  s.feed.connect();
  await s.clock.advance(15_000);
  s.sockets[0].silent = true; // the OS suspended the page; nothing arrives
  await s.clock.advance(5 * 60_000);
  assert.equal(s.sockets.length, 2);
  assert.equal(s.opens.length, 2);
});

test("P336 a Host marked unavailable through handleManagedHostStatus still reopens only on its recovery status", async () => {
  const s = feedScenario({ pathname: "/notifications/mail", payloadType: "mail_notification", managed: true, probe: () => false });
  s.feed.connect();
  await s.clock.advance(1_000);
  s.feed.handleManagedHostStatus({ managed_host_unavailable: true });
  await s.clock.advance(5 * 60_000);
  assert.equal(s.sockets.length, 1);
  assert.equal(s.clock.pending(), 0, "no polling while recovery is signalled by status");
  s.feed.handleManagedHostStatus({ managed_host_unavailable: false });
  await s.clock.advance(1_000);
  assert.equal(s.sockets.length, 2);
});

// Sidebar level: the Chat's Session-data controller on the real collection
// service. A row shows Typing when provider_lifecycle_active (as the switcher
// renders it); the feed delivers sessions.collection.changed for each commit.
function sidebarScenario() {
  const clock = manualClock();
  const server = fakeServer(clock);
  const rows = new Map([
    ["a", { active: false }],
    ["b", { active: false }],
  ]);
  const readRows = () =>
    [...rows].map(([id, row]) => ({
      kind: "running", session_id: id, agent_id: `agent-${id}`, session_name: id, tags: [],
      agent_folder: null, runtime: "claude", model: "sonnet", started_at: "2026-10-20T00:00:00.000Z",
      last_active_at: "2026-10-20T00:00:00.000Z", running: true, provider_lifecycle_active: row.active,
      resume_supported: false, resume_unavailable_reason: null,
    }));
  const collection = new SessionCollectionService({ readRows, collectionId: "p336-collection" });
  const http = (fn) => Promise.resolve().then(fn);
  const controller = createSessionDataController({
    scope: "p336",
    readCollectionSnapshot: () => http(() => { collection.reconcile({ changeKinds: ["read_reconcile"] }); return collection.snapshot({ view: "running" }); }),
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      http(() => { collection.reconcile({ changeKinds: ["read_reconcile"] }); return collection.delta({ collectionId, sinceRevision, view: "running" }); }),
    readDecoration: async () => { throw new Error("decoration is not used here"); },
  });
  const feed = createHostNotificationFeedController({
    pathname: "/sessions/collection/stream",
    payloadType: "sessions.collection.changed",
    getToken: () => "test-token",
    getManagedHostStatus: () => ({ managed_host_unavailable: false }),
    waitForManagedHostAvailability: () => Promise.resolve(true),
    onOpen: () => void controller.reconcileCollection({ changed: true }).catch(() => undefined),
    onPayload: () => void controller.reconcileCollection({ changed: true }).catch(() => undefined),
    WebSocketCtor: server.FakeWebSocket,
    getLocation: () => ({ protocol: "https:", host: "h-test.tunnel.example" }),
    setTimeoutImpl: clock.setTimeout,
    clearTimeoutImpl: clock.clearTimeout,
  });
  collection.subscribe((event) => {
    for (const socket of server.sockets) socket.deliver(event);
  });
  const typing = (id) => controller.getSnapshot().rows.find((row) => row.session_id === id)?.provider_lifecycle_active === true;
  const setActive = (id, active) => {
    rows.get(id).active = active;
    collection.reconcile({ changeKinds: ["provider_lifecycle"], affectedSessionIds: [id] });
  };
  return { clock, server, controller, feed, typing, setActive };
}

test("P336 sidebar: a turn start missed by a silent feed shows Typing within 30 s; a missed turn end clears it within 30 s", async () => {
  const s = sidebarScenario();
  await s.controller.refreshMetadata().catch(() => undefined);
  s.feed.connect();
  await s.clock.advance(15_000);
  s.setActive("b", true);
  await s.clock.advance(1_000);
  assert.equal(s.typing("b"), true, "healthy feed shows Typing at once");
  s.setActive("b", false);
  await s.clock.advance(1_000);
  assert.equal(s.typing("b"), false);

  s.server.sockets.at(-1).silent = true;
  s.setActive("b", true); // turn start, its event is not delivered
  const startedAt = s.clock.now();
  let shownAfter = null;
  for (let t = 0; t <= REQUIREMENT_MS; t += 500) {
    await s.clock.advance(500);
    if (s.typing("b")) { shownAfter = s.clock.now() - startedAt; break; }
  }
  assert.ok(shownAfter !== null && shownAfter <= REQUIREMENT_MS, `Typing shown after ${shownAfter} ms`);

  s.server.sockets.at(-1).silent = true;
  s.setActive("b", false); // turn end, its event is not delivered
  const endedAt = s.clock.now();
  let clearedAfter = null;
  for (let t = 0; t <= REQUIREMENT_MS; t += 500) {
    await s.clock.advance(500);
    if (!s.typing("b")) { clearedAfter = s.clock.now() - endedAt; break; }
  }
  assert.ok(clearedAfter !== null && clearedAfter <= REQUIREMENT_MS, `Typing cleared after ${clearedAfter} ms`);
  assert.equal(s.typing("a"), false);
});

test("P336 sidebar: one delta carries two rows changing together (RCA L3)", async () => {
  const s = sidebarScenario();
  await s.controller.refreshMetadata().catch(() => undefined);
  s.feed.connect();
  await s.clock.advance(5_000);
  s.setActive("a", true);
  await s.clock.advance(1_000);
  s.server.sockets.at(-1).silent = true;
  s.setActive("a", false);
  s.setActive("b", true);
  await s.clock.advance(REQUIREMENT_MS);
  assert.equal(s.typing("a"), false);
  assert.equal(s.typing("b"), true);
});
