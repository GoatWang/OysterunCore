// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS,
  HOST_CONNECTION_LOST_DELAY_MS,
  createHostConnectionFeedbackController,
} from "../dev/client/connectivity/host-connection-feedback.mjs";
assert.equal(HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS, 5000);
assert.equal(HOST_CONNECTION_LOST_DELAY_MS, 30000);
function clock() {
  let now = 0,
    id = 0;
  const pending = new Map(),
    queued = [];
  return {
    now: () => now,
    setTimeout(f, d) {
      pending.set(++id, { f, at: now + d });
      queued.push(f);
      return id;
    },
    clearTimeout: (i) => pending.delete(i),
    advance(ms) {
      now += ms;
      for (const [i, t] of [...pending])
        if (t.at <= now) {
          pending.delete(i);
          t.f();
        }
    },
    pending,
    queued,
  };
}
const connected = { origin_kind: "managed_endpoint", connection_state: "connected" },
  recovering = {
    origin_kind: "managed_endpoint",
    last_request_failed: true,
    connection_state: "recovering",
  };
function mount(c) {
  const seen = [];
  return {
    seen,
    controller: createHostConnectionFeedbackController({
      onPresentation: (p) => seen.push(p),
      now: c.now,
      setTimeoutImpl: c.setTimeout,
      clearTimeoutImpl: c.clearTimeout,
    }),
  };
}
for (let cycle = 0; cycle < 3; cycle++) {
  const c = clock(),
    { seen, controller: f } = mount(c);
  f.handleStatus(connected);
  assert.equal(seen.at(-1).state, "connected");
  assert.equal(c.pending.size, 0);
  f.handleStatus(recovering);
  assert.equal(seen.at(-1).visible, false);
  c.advance(1500);
  f.handleStatus(recovering);
  assert.equal(
    seen.at(-1).visible,
    false,
    "subscription replay preserves suppression"
  );
  c.advance(3499);
  assert.equal(seen.at(-1).visible, false);
  f.handleStatus(connected);
  assert.equal(c.pending.size, 0);
  const recovered = seen.length;
  c.queued.forEach((fn) => fn());
  assert.equal(
    seen.length,
    recovered,
    "cancelled warning cannot reappear after recovery"
  );
  f.handleStatus(recovering);
  c.advance(4999);
  assert.equal(seen.at(-1).visible, false);
  c.advance(1);
  assert.equal(seen.at(-1).state, "reconnecting");
  c.advance(24999);
  assert.equal(seen.at(-1).state, "reconnecting");
  c.advance(1);
  assert.equal(seen.at(-1).state, "lost");
  f.handleStatus(connected);
  assert.equal(
    seen.at(-1).state,
    "connected",
    "visible warning clears without dwell"
  );
  f.handleStatus(recovering);
  f.close();
  const closed = seen.length;
  c.advance(30000);
  c.queued.forEach((fn) => fn());
  f.handleStatus(recovering);
  f.render();
  assert.equal(
    seen.length,
    closed,
    "closed controller ignores timers and subscription callbacks"
  );
  assert.equal(c.pending.size, 0);
  const fresh = mount(c);
  fresh.controller.handleStatus(recovering);
  assert.equal(
    fresh.seen.at(-1).visible,
    false,
    "remount starts own suppression window"
  );
  fresh.controller.close();
}
// A queued timer from an old recovery must not erase the new timer handle.
const c = clock(),
  { controller: f, seen } = mount(c);
f.handleStatus(recovering);
const old = c.queued[0];
c.advance(100);
f.handleStatus(connected);
f.handleStatus(recovering);
old();
f.close();
assert.equal(
  c.pending.size,
  0,
  "old callback cannot make new warning timer uncleanable"
);
console.log(
  "P285 controller: connected, replay, quick recovery, 5000/30000 boundaries, immediate recovery, repeated mount and stale callback checks PASS"
);
