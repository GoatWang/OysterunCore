import assert from "node:assert/strict";
import test from "node:test";

import { createSessionProfileDetailController } from "./session-profile-detail-controller.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function context(overrides = {}) {
  return {
    scope: "https://test.example:token-a",
    collectionId: "collection-a",
    sessionId: "session-a",
    ...overrides,
  };
}

test("coalesces one exact detail read and reuses the accepted generation", async () => {
  let active = context();
  let reads = 0;
  const pending = deferred();
  const controller = createSessionProfileDetailController({
    getContext: () => active,
    readDetail: async () => {
      reads += 1;
      return pending.promise;
    },
  });

  const first = controller.ensure();
  const second = controller.ensure();
  assert.equal(reads, 0, "the read starts in a microtask");
  await Promise.resolve();
  assert.equal(reads, 1);
  pending.resolve({ session_id: "session-a" });
  assert.equal((await first).accepted, true);
  assert.equal((await second).accepted, true);
  assert.equal((await controller.ensure()).reused, true);
  assert.equal(reads, 1);
});

test("same collection generation keeps ready detail across compact revisions", async () => {
  let active = context();
  let reads = 0;
  const controller = createSessionProfileDetailController({
    getContext: () => active,
    readDetail: async () => {
      reads += 1;
      return { session_id: active.sessionId };
    },
  });
  assert.equal((await controller.ensure()).accepted, true);
  controller.select(context());
  assert.equal(controller.getState().status, "ready");
  assert.equal((await controller.ensure()).reused, true);
  assert.equal(reads, 1);
});

test("rejects late detail after Session switch", async () => {
  let active = context();
  const pending = deferred();
  const controller = createSessionProfileDetailController({
    getContext: () => active,
    readDetail: () => pending.promise,
  });
  const request = controller.ensure();
  await Promise.resolve();
  active = context({ sessionId: "session-b" });
  controller.select(active);
  pending.resolve({ session_id: "session-a" });
  assert.deepEqual(await request, {
    accepted: false,
    reason: "stale_response",
  });
  assert.equal(controller.getState().sessionId, "session-b");
});

test("rejects late detail after auth, Host collection, stop, or logout fences", async () => {
  for (const next of [
    context({ scope: "https://other.example:token-b" }),
    context({ collectionId: "collection-b" }),
    context({ sessionId: "" }),
  ]) {
    let active = context();
    const pending = deferred();
    const controller = createSessionProfileDetailController({
      getContext: () => active,
      readDetail: () => pending.promise,
    });
    const request = controller.ensure();
    await Promise.resolve();
    active = next;
    controller.select(active);
    pending.resolve({ session_id: "session-a" });
    assert.equal((await request).accepted, false);
  }

  let active = context();
  const pending = deferred();
  const controller = createSessionProfileDetailController({
    getContext: () => active,
    readDetail: () => pending.promise,
  });
  const request = controller.ensure();
  await Promise.resolve();
  controller.invalidate();
  pending.resolve({ session_id: "session-a" });
  assert.equal((await request).reason, "stale_response");
});

test("canonical WebSocket or save detail wins over an older request", async () => {
  let active = context();
  const pending = deferred();
  const controller = createSessionProfileDetailController({
    getContext: () => active,
    readDetail: () => pending.promise,
  });
  controller.select(active);
  const request = controller.ensure();
  await Promise.resolve();
  controller.acceptCanonical(active);
  pending.resolve({ session_id: "session-a", stale: true });
  assert.equal((await request).accepted, false);
  assert.equal(controller.getState().status, "ready");
});

test("exposes bounded error state and retries successfully", async () => {
  let active = context();
  let reads = 0;
  const controller = createSessionProfileDetailController({
    getContext: () => active,
    readDetail: async () => {
      reads += 1;
      if (reads === 1) throw new Error("temporary failure");
      return { session_id: active.sessionId };
    },
  });
  assert.equal((await controller.ensure()).reason, "request_failed");
  assert.equal(controller.getState().status, "error");
  assert.equal(controller.getState().error, "temporary failure");
  assert.equal((await controller.ensure({ force: true })).accepted, true);
  assert.equal(controller.getState().status, "ready");
  assert.equal(reads, 2);
});

test("coalesces repeated forced retries while one retry is in flight", async () => {
  let active = context();
  let reads = 0;
  const pending = deferred();
  const controller = createSessionProfileDetailController({
    getContext: () => active,
    readDetail: async () => {
      reads += 1;
      return pending.promise;
    },
  });

  const first = controller.ensure({ force: true });
  const second = controller.ensure({ force: true });
  await Promise.resolve();
  assert.equal(reads, 1);
  pending.resolve({ session_id: active.sessionId });
  assert.equal((await first).accepted, true);
  assert.equal((await second).accepted, true);
});
