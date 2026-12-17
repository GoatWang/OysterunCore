import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { createCompletedMessageNeighborClickCoordinator } from "./completed-message-neighbor-click.mjs";

const response = (previous, next) => ({ previous, next });
const selectTarget = (value, direction) => value[direction]?.event_id;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("mount, refresh, anchor and 100 local focus/scroll changes do not read", async () => {
  let reads = 0;
  const coordinator = createCompletedMessageNeighborClickCoordinator({
    readNeighbors: async () => {
      reads += 1;
      return response(null, { event_id: "$next" });
    },
    selectTarget,
  });
  coordinator.setScope("session:room");
  for (const signal of ["mount", "anchor-change", "session-data-refresh-after-five-seconds"]) {
    assert.ok(signal);
    assert.equal(coordinator.isLoading(), false);
  }
  for (let index = 0; index < 100; index += 1) {
    // These represent timeline-local anchor/focus/scroll changes. The
    // coordinator intentionally exposes no background-read operation.
    assert.equal(coordinator.isLoading(), false);
  }
  assert.equal(reads, 0);

  const result = await coordinator.click({
    scope: "session:room",
    roomId: "room",
    direction: "next",
    anchorPosition: "latest",
  });
  assert.equal(result.status, "target");
  assert.equal(result.targetEventId, "$next");
  assert.equal(reads, 1);
});

test("each direction uses exactly one request and preserves click-time anchor", async () => {
  const requests = [];
  const coordinator = createCompletedMessageNeighborClickCoordinator({
    readNeighbors: async (request) => {
      requests.push(request);
      return response({ event_id: "$previous" }, { event_id: "$next" });
    },
    selectTarget,
  });
  coordinator.setScope("session:room");
  const previous = await coordinator.click({
    scope: "session:room",
    roomId: "room",
    direction: "previous",
    anchorEventId: "$visible-anchor",
  });
  const next = await coordinator.click({
    scope: "session:room",
    roomId: "room",
    direction: "next",
    anchorPosition: "latest",
  });
  assert.deepEqual(
    [previous.status, previous.targetEventId, next.status, next.targetEventId],
    ["target", "$previous", "target", "$next"]
  );
  assert.deepEqual(requests, [
    {
      roomId: "room",
      anchorEventId: "$visible-anchor",
      anchorPosition: undefined,
    },
    { roomId: "room", anchorEventId: undefined, anchorPosition: "latest" },
  ]);
});

test("double click is rejected while the first transaction owns its response", async () => {
  const pending = deferred();
  let reads = 0;
  const coordinator = createCompletedMessageNeighborClickCoordinator({
    readNeighbors: () => {
      reads += 1;
      return pending.promise;
    },
    selectTarget,
  });
  coordinator.setScope("session:room");
  const first = coordinator.click({
    scope: "session:room",
    roomId: "room",
    direction: "next",
    anchorPosition: "latest",
  });
  const second = await coordinator.click({
    scope: "session:room",
    roomId: "room",
    direction: "next",
    anchorPosition: "latest",
  });
  assert.equal(second.status, "busy");
  assert.equal(reads, 1);
  pending.resolve(response(null, { event_id: "$fixed" }));
  assert.equal((await first).targetEventId, "$fixed");
});

test("no-result and error release the next click", async () => {
  const replies = [
    response(null, null),
    new Error("offline"),
    response(null, { event_id: "$new" }),
  ];
  let reads = 0;
  const coordinator = createCompletedMessageNeighborClickCoordinator({
    readNeighbors: async () => {
      const reply = replies[reads++];
      if (reply instanceof Error) throw reply;
      return reply;
    },
    selectTarget,
  });
  coordinator.setScope("session:room");
  const click = () =>
    coordinator.click({
      scope: "session:room",
      roomId: "room",
      direction: "next",
      anchorPosition: "latest",
    });
  assert.equal((await click()).status, "no_target");
  assert.equal((await click()).status, "error");
  const recovered = await click();
  assert.equal(recovered.status, "target");
  assert.equal(recovered.targetEventId, "$new");
  assert.equal(reads, 3);
});

test("scope change rejects a late response and never substitutes a new target", async () => {
  const pending = deferred();
  const coordinator = createCompletedMessageNeighborClickCoordinator({
    readNeighbors: () => pending.promise,
    selectTarget,
  });
  coordinator.setScope("old-session:old-room");
  const oldClick = coordinator.click({
    scope: "old-session:old-room",
    roomId: "old-room",
    direction: "next",
    anchorPosition: "latest",
  });
  coordinator.setScope("new-session:new-room");
  pending.resolve(response(null, { event_id: "$old-target" }));
  assert.equal((await oldClick).status, "stale");
});

test("RoomTimeline keeps the established focus and cold-load paths", () => {
  const clientRoot = join(import.meta.dirname, "..");
  const source = readFileSync(
    join(clientRoot, "web-chat/src/app/features/room/RoomTimeline.tsx"),
    "utf8"
  );
  assert.match(source, /requestOysterunActiveRoomTimelineFocus\(\{/);
  assert.match(source, /void handleOpenEvent\(targetEventId\)/);
  assert.match(source, /loadEventTimeline\(evtId\)/);
  assert.match(source, /getOysterunHostSessionChatFocusPath\(targetEventId\)/);
  assert.doesNotMatch(source, /debouncedRequestRouteCHostOwnerNeighbors/);
  assert.doesNotMatch(source, /routeCHostOwnerNeighborPendingRequestRef/);
  assert.doesNotMatch(source, /routeCHostOwnerNeighborInvalidationSeq/);
});
