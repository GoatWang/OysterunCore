// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  MatrixEvent,
  Room,
  RoomEvent,
} from "../dev/client/web-chat/node_modules/matrix-js-sdk/lib/matrix.js";
import { attachOysterunCompletedTurnTimelineConsumer } from "../dev/client/web-chat/src/oysterun/OysterunCompletedTurnTimelineConsumer.mjs";

const ROOM_ID = "!p252-room:oysterun.local";
const OTHER_ROOM_ID = "!p252-other:oysterun.local";
const USER_ID = "@p252:oysterun.local";

function matrixClient() {
  return {
    supportsThreads: () => false,
    getPushActionsForEvent: () => ({}),
    getUserId: () => USER_ID,
    isInitialSyncComplete: () => true,
    store: {
      getPendingEvents: async () => [],
      setPendingEvents: async () => undefined,
    },
    fetchRoomEvent: async () => {
      throw new Error("P252 fixture has no relation parents.");
    },
  };
}

function createRoom(roomId = ROOM_ID) {
  return new Room(roomId, matrixClient(), USER_ID);
}

function projection(turnId, finalEventId, overrides = {}) {
  return {
    schema: "local_turn_completion.v1",
    provider_turn_id: turnId,
    outcome: "completed",
    successful: true,
    completion_event_id: `$completion-${turnId}`,
    final_notifiable_event_id: finalEventId,
    final_assistant_event_id: finalEventId,
    output_finalization_proof: "provider_final_output_observed",
    conflict: false,
    ...overrides,
  };
}

function event({
  id,
  roomId = ROOM_ID,
  turnId,
  semanticType,
  completedTurnProjection,
  malformedProjection = false,
}) {
  const semantic = turnId
    ? {
        semantic_type: semanticType,
        provider_turn_id: turnId,
        host_session_id: "p252-session",
        matrix_room_id: roomId,
      }
    : undefined;
  return new MatrixEvent({
    type: "m.room.message",
    event_id: id,
    room_id: roomId,
    sender: "@agent:oysterun.local",
    origin_server_ts: Date.now(),
    content: {
      msgtype: "m.text",
      body: semanticType || "fixture",
      ...(semantic ? { "org.oysterun.semantic.v1": semantic } : {}),
    },
    unsigned: malformedProjection
      ? { "org.oysterun.completed_turn.v1": "malformed" }
      : completedTurnProjection
        ? { "org.oysterun.completed_turn.v1": completedTurnProjection }
        : {},
  });
}

function readProjection(mEvent) {
  const value = mEvent.getUnsigned()["org.oysterun.completed_turn.v1"];
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      "Host completed-turn projection is missing required fields."
    );
  }
  return value;
}

function readCandidate(finalEvent, room) {
  const semantic = finalEvent.getContent()["org.oysterun.semantic.v1"];
  if (semantic?.semantic_type !== "message.assistant") return undefined;
  const eventId = finalEvent.getId();
  return {
    source: "matrix_committed_event",
    key: `${room.roomId}:${eventId}`,
    roomId: room.roomId,
    eventId,
    matrixEventId: eventId,
    matrixRoomId: semantic.matrix_room_id,
    sessionId: semantic.host_session_id,
    providerTurnId: semantic.provider_turn_id,
    title: "P252 fixture",
    body: finalEvent.getContent().body,
    url: "/app",
  };
}

function mount(roomOrEmitter, options = {}) {
  const released = options.released || [];
  const diagnostics = options.diagnostics || [];
  const consumer = attachOysterunCompletedTurnTimelineConsumer({
    emitter: roomOrEmitter,
    eventName: RoomEvent.Timeline,
    // P403 A: these cases model a page already past its startup catch-up.
    getSyncState: () => "SYNCING",
    getProjectionBinding: () => ({
      mode: "canonical",
      generation: "p252-generation",
    }),
    getProjection: options.getProjection || readProjection,
    getCandidate: options.getCandidate || readCandidate,
    onRelease:
      options.onRelease ||
      ((candidate) => {
        released.push(candidate);
      }),
    onInvalidate: options.onInvalidate || (() => undefined),
    reportDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });
  return { consumer, released, diagnostics };
}

async function add(room, events) {
  await room.addLiveEvents(events, {
    duplicateStrategy: "ignore",
    fromCache: false,
    timelineWasEmpty: room.getLiveTimeline().getEvents().length === 0,
    addToState: true,
  });
}

test("mounted live Room listener preserves a real sequential completed turn and releases once", async () => {
  const room = createRoom();
  const finalEventId = "$p252-final";
  const turnId = "p252-turn";
  const completed = projection(turnId, finalEventId);
  const ordered = [
    event({ id: "$p252-user", turnId, semanticType: "message.user" }),
    event({
      id: "$p252-reasoning",
      turnId,
      semanticType: "thinking.reasoning",
      completedTurnProjection: completed,
    }),
    event({
      id: "$p252-tool",
      turnId,
      semanticType: "tool.result",
      completedTurnProjection: completed,
    }),
    event({
      id: finalEventId,
      turnId,
      semanticType: "message.assistant",
      completedTurnProjection: completed,
    }),
    event({
      id: "$p252-completion",
      turnId,
      semanticType: "session_lifecycle",
      completedTurnProjection: completed,
    }),
  ];
  const { consumer, released } = mount(room);
  let checkpoint = "routec_s1";

  await add(room, ordered);
  checkpoint = "routec_s9";

  assert.equal(checkpoint, "routec_s9");
  assert.deepEqual(
    room
      .getLiveTimeline()
      .getEvents()
      .map((item) => item.getId()),
    ordered.map((item) => item.getId())
  );
  assert.deepEqual(
    released.map((candidate) => candidate.eventId),
    [finalEventId]
  );
  assert.equal(consumer.getPendingCount(), 0);
  assert.equal(consumer.getSettledCount(), 1);
  consumer.dispose();
});

test("duplicate projections, an already-loaded final, and a later final release exactly once", async () => {
  const laterRoom = createRoom();
  const laterFinalId = "$later-final";
  const laterProjection = projection("later-turn", laterFinalId);
  const later = mount(laterRoom);
  await add(laterRoom, [
    event({
      id: "$later-reasoning",
      turnId: "later-turn",
      semanticType: "thinking.reasoning",
      completedTurnProjection: laterProjection,
    }),
    event({
      id: "$later-tool",
      turnId: "later-turn",
      semanticType: "tool.result",
      completedTurnProjection: laterProjection,
    }),
  ]);
  assert.equal(later.consumer.getPendingCount(), 1);
  await add(laterRoom, [
    event({
      id: laterFinalId,
      turnId: "later-turn",
      semanticType: "message.assistant",
    }),
  ]);
  assert.equal(later.released.length, 1);
  later.consumer.dispose();

  const loadedRoom = createRoom(OTHER_ROOM_ID);
  const loadedFinalId = "$loaded-final";
  await add(loadedRoom, [
    event({
      id: loadedFinalId,
      roomId: OTHER_ROOM_ID,
      turnId: "loaded-turn",
      semanticType: "message.assistant",
    }),
  ]);
  const loaded = mount(loadedRoom);
  const loadedProjection = projection("loaded-turn", loadedFinalId);
  await add(loadedRoom, [
    event({
      id: "$loaded-completion",
      roomId: OTHER_ROOM_ID,
      turnId: "loaded-turn",
      semanticType: "session_lifecycle",
      completedTurnProjection: loadedProjection,
    }),
    event({
      id: "$loaded-completion-duplicate",
      roomId: OTHER_ROOM_ID,
      turnId: "loaded-turn",
      semanticType: "session_lifecycle",
      completedTurnProjection: loadedProjection,
    }),
  ]);
  assert.equal(loaded.released.length, 1);
  loaded.consumer.dispose();
});

test("missing, wrong-room, wrong-turn, malformed, failed, and conflicted inputs stay harmless", async () => {
  const room = createRoom();
  const otherRoom = createRoom(OTHER_ROOM_ID);
  const matrixTimelineEmitter = new EventEmitter();
  const reemitTimeline = (...args) =>
    matrixTimelineEmitter.emit(RoomEvent.Timeline, ...args);
  room.on(RoomEvent.Timeline, reemitTimeline);
  otherRoom.on(RoomEvent.Timeline, reemitTimeline);
  const released = [];
  const diagnostics = [];
  const mounted = mount(matrixTimelineEmitter, { released, diagnostics });

  await add(room, [
    event({
      id: "$never-reasoning",
      turnId: "never-turn",
      semanticType: "thinking.reasoning",
      completedTurnProjection: projection("never-turn", "$never-final"),
    }),
    event({ id: "$malformed", malformedProjection: true }),
    event({
      id: "$failed",
      turnId: "failed-turn",
      semanticType: "session_lifecycle",
      completedTurnProjection: projection("failed-turn", "$failed-final", {
        successful: false,
      }),
    }),
    event({
      id: "$conflicted",
      turnId: "conflicted-turn",
      semanticType: "session_lifecycle",
      completedTurnProjection: projection(
        "conflicted-turn",
        "$conflicted-final",
        {
          conflict: true,
        }
      ),
    }),
  ]);
  await add(otherRoom, [
    event({
      id: "$never-final",
      roomId: OTHER_ROOM_ID,
      turnId: "never-turn",
      semanticType: "message.assistant",
    }),
  ]);
  assert.equal(
    released.length,
    0,
    "another room must not satisfy the pending exact final"
  );
  assert.equal(mounted.consumer.getPendingCount(), 1);

  await add(room, [
    event({
      id: "$never-final",
      turnId: "wrong-turn",
      semanticType: "message.assistant",
    }),
  ]);
  assert.equal(
    released.length,
    0,
    "a wrong-turn candidate must not be promoted"
  );
  assert.ok(
    diagnostics.some(
      (item) => item.code === "completed_turn_projection_invalid"
    )
  );
  assert.ok(
    diagnostics.some(
      (item) => item.code === "final_candidate_identity_mismatch"
    )
  );
  mounted.consumer.dispose();
  room.removeListener(RoomEvent.Timeline, reemitTimeline);
  otherRoom.removeListener(RoomEvent.Timeline, reemitTimeline);
});

test("cleanup removes the listener and clears a final-never-arrives entry", async () => {
  const room = createRoom();
  const baselineTimelineListenerCount = room.listenerCount(RoomEvent.Timeline);
  const mounted = mount(room);
  await add(room, [
    event({
      id: "$cleanup-reasoning",
      turnId: "cleanup-turn",
      semanticType: "thinking.reasoning",
      completedTurnProjection: projection("cleanup-turn", "$cleanup-final"),
    }),
  ]);
  assert.equal(mounted.consumer.getPendingCount(), 1);
  assert.equal(
    room.listenerCount(RoomEvent.Timeline),
    baselineTimelineListenerCount + 1
  );
  mounted.consumer.dispose();
  assert.equal(mounted.consumer.getPendingCount(), 0);
  assert.equal(
    room.listenerCount(RoomEvent.Timeline),
    baselineTimelineListenerCount
  );
  await add(room, [
    event({
      id: "$cleanup-final",
      turnId: "cleanup-turn",
      semanticType: "message.assistant",
    }),
  ]);
  assert.equal(mounted.released.length, 0);
});

test("candidate normalization and asynchronous delivery failures never escape timeline ingestion", async () => {
  const invalidRoom = createRoom();
  const invalid = mount(invalidRoom, { getCandidate: () => undefined });
  await add(invalidRoom, [
    event({
      id: "$invalid-final",
      turnId: "invalid-turn",
      semanticType: "message.assistant",
      completedTurnProjection: projection("invalid-turn", "$invalid-final"),
    }),
  ]);
  assert.equal(invalidRoom.getLiveTimeline().getEvents().length, 1);
  assert.ok(
    invalid.diagnostics.some(
      (item) => item.code === "final_candidate_identity_mismatch"
    )
  );
  invalid.consumer.dispose();

  const throwingCandidateRoom = createRoom(
    "!p252-throwing-candidate:oysterun.local"
  );
  const throwingCandidate = mount(throwingCandidateRoom, {
    getCandidate: () => {
      throw new TypeError("fixture malformed optional notification material");
    },
    onInvalidate: () => {
      throw new Error("fixture decoration invalidation failure");
    },
  });
  await add(throwingCandidateRoom, [
    event({
      id: "$throwing-candidate-final",
      roomId: throwingCandidateRoom.roomId,
      turnId: "throwing-candidate-turn",
      semanticType: "message.assistant",
      completedTurnProjection: projection(
        "throwing-candidate-turn",
        "$throwing-candidate-final"
      ),
    }),
  ]);
  assert.equal(throwingCandidateRoom.getLiveTimeline().getEvents().length, 1);
  assert.ok(
    throwingCandidate.diagnostics.some(
      (item) => item.code === "final_candidate_normalization_failed"
    )
  );
  assert.ok(
    throwingCandidate.diagnostics.some(
      (item) => item.code === "decoration_invalidation_failed"
    )
  );
  throwingCandidate.consumer.dispose();

  const failedDeliveryRoom = createRoom(OTHER_ROOM_ID);
  const failedDelivery = mount(failedDeliveryRoom, {
    onRelease: async () => {
      throw new Error("fixture delivery failure");
    },
  });
  await add(failedDeliveryRoom, [
    event({
      id: "$delivery-final",
      roomId: OTHER_ROOM_ID,
      turnId: "delivery-turn",
      semanticType: "message.assistant",
      completedTurnProjection: projection("delivery-turn", "$delivery-final"),
    }),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failedDeliveryRoom.getLiveTimeline().getEvents().length, 1);
  assert.ok(
    failedDelivery.diagnostics.some(
      (item) => item.code === "notification_release_failed"
    )
  );
  failedDelivery.consumer.dispose();
});

test("pending forward references remain bounded", async () => {
  const room = createRoom();
  const mounted = mount(room);
  const events = Array.from({ length: 505 }, (_, index) =>
    event({
      id: `$bounded-reasoning-${index}`,
      turnId: `bounded-turn-${index}`,
      semanticType: "thinking.reasoning",
      completedTurnProjection: projection(
        `bounded-turn-${index}`,
        `$bounded-final-${index}`
      ),
    })
  );
  await add(room, events);
  assert.equal(room.getLiveTimeline().getEvents().length, 505);
  assert.equal(mounted.consumer.getPendingCount(), 500);
  assert.ok(
    mounted.diagnostics.some(
      (item) => item.code === "pending_completed_turn_evicted"
    )
  );
  mounted.consumer.dispose();
});
