// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

import { normalizeCompleteMessageNotificationTitle } from "./complete-message-notification-title.mjs";
import { ApnsCompleteMessageDispatcher } from "./apns-complete-message-dispatcher.mjs";
import { normalizeCommittedProviderOutputMatrixNotificationCandidate } from "./complete-message-notification-predicate.mjs";
import { normalizeOysterunCompleteMessageNotificationCandidateInput } from "../dev/client/web-chat/src/oysterun/OysterunCompleteMessageNotificationPredicate.js";
import {
  createCompleteMessageNotificationBroadcaster,
  observeCommittedCompletedTurn,
} from "./completed-turn-notification-observer.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";

const p218Fixture = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/p218-completed-turn-notification.json",
      import.meta.url
    ),
    "utf8"
  )
);

const semanticPayload = {
  semantic_type: "message.assistant",
  semantic_id: "p218-semantic",
  host_session_id: "p218-session",
  matrix_room_id: "!p218:oysterun.local",
  provider_turn_id: "p218-turn",
  provider_completion_marker:
    "oysterun_provider_complete_message_notification_v1",
  provider_completion_state: "pending_turn_completion",
};

function candidateInput(sessionName) {
  return {
    eventType: "m.room.message",
    matrixEventId: "$p218-answer",
    matrixRoomId: "!p218:oysterun.local",
    hostSessionId: "p218-session",
    contentBody: "P218 body stays unchanged.",
    semanticPayload,
    sessionName,
    requireNotificationTitle: true,
  };
}

function completedTurnSQLiteFixture({
  sessionName = p218Fixture.session_name,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p218-observer-"));
  const jsonStoragePath = join(root, "matrix", "homeserver.db");
  mkdirSync(join(root, "matrix"), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, 'p218-agent', '@p218:oysterun.local',
       'routec.v1', 'p218_fixture', 'matrix_sender', 1, ?, 0)`
  ).run(
    p218Fixture.room_id,
    p218Fixture.host_session_id,
    new Date(0).toISOString()
  );
  const insert = db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
       ?, ?, '', ?, '{}')`
  );
  const baseSemantic = {
    provider_completion_marker:
      "oysterun_provider_complete_message_notification_v1",
    host_session_id: p218Fixture.host_session_id,
    matrix_room_id: p218Fixture.room_id,
  };
  insert.run(
    p218Fixture.output_event_id,
    p218Fixture.room_id,
    1,
    1_790_000_000_001,
    "message.assistant",
    JSON.stringify({
      msgtype: "m.text",
      body: p218Fixture.body,
      "org.oysterun.semantic.v1": {
        ...baseSemantic,
        semantic_type: "message.assistant",
        provider_turn_id: p218Fixture.provider_turn_id,
        provider_completion_state: "pending_turn_completion",
      },
    })
  );
  const completionSemantic = {
    ...baseSemantic,
    semantic_type: "status",
    provider_completion_turn_id: p218Fixture.provider_turn_id,
    provider_completion_state: "turn_completed",
    provider_completion_success: true,
    provider_completion_status: "completed",
  };
  insert.run(
    p218Fixture.completion_event_id,
    p218Fixture.room_id,
    2,
    1_790_000_000_002,
    "status",
    JSON.stringify({
      msgtype: "m.text",
      body: "",
      "org.oysterun.semantic.v1": completionSemantic,
    })
  );
  return {
    root,
    db,
    session: {
      id: p218Fixture.host_session_id,
      sessionName,
      alive: true,
    },
    matrixEvent: {
      room_id: p218Fixture.room_id,
      content: { "org.oysterun.semantic.v1": completionSemantic },
    },
  };
}

test("A01-A04 shared title vectors are byte-identical in Host and React notification contract", () => {
  const vectors = [
    ["Daily Platform Review", "Daily-Platform-Review"],
    ["  Daily   Platform Review  ", "Daily-Platform-Review"],
    ["Daily-Platform Review", "Daily-Platform-Review"],
    ["每日 平台 檢查", "每日-平台-檢查"],
  ];
  for (const [sessionName, expected] of vectors) {
    const host = normalizeCommittedProviderOutputMatrixNotificationCandidate(
      candidateInput(sessionName)
    );
    const cinny = normalizeOysterunCompleteMessageNotificationCandidateInput({
      ...candidateInput(sessionName),
      roomId: "!p218:oysterun.local",
      url: "/app/sessions/p218-session/chat",
    });
    assert.equal(
      normalizeCompleteMessageNotificationTitle(sessionName),
      expected
    );
    assert.equal(host.accepted, true);
    assert.equal(cinny.accepted, true);
    assert.equal(host.candidate.title, expected);
    assert.equal(cinny.candidate.title, expected);
    assert.deepEqual(
      Buffer.from(host.candidate.title),
      Buffer.from(cinny.candidate.title)
    );
    assert.doesNotMatch(host.candidate.title, /^OYSTERUN-|^Oysterun-/);
  }

  const delivery = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunCompleteMessageNotification.ts",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(
    delivery,
    /normalizeOysterunCompleteMessageNotificationCandidateInput/
  );
  assert.match(delivery, /title: candidate\.title/);
  assert.doesNotMatch(delivery, /`Oysterun-\$\{normalized\}`/);
});

test("A12-A13 missing names fail closed in Host and Cinny without Host or brand fallback", () => {
  for (const sessionName of [undefined, "", "   "]) {
    const host = normalizeCommittedProviderOutputMatrixNotificationCandidate(
      candidateInput(sessionName)
    );
    const cinny = normalizeOysterunCompleteMessageNotificationCandidateInput({
      ...candidateInput(sessionName),
      roomId: "!p218:oysterun.local",
      url: "/app/sessions/p218-session/chat",
      windowHost: "example.test",
    });
    assert.deepEqual(host, {
      accepted: false,
      reason: "session_display_name_missing",
    });
    assert.deepEqual(cinny, {
      accepted: false,
      reason: "session_display_name_missing",
    });
  }
});

test("A05-A08/A17 production observer broadcasts and dispatches one SQLite candidate", async () => {
  const value = completedTurnSQLiteFixture();
  const calls = [];
  const localPayloads = [];
  const subscribers = new Set([
    {
      readyState: 1,
      send(payload) {
        localPayloads.push(JSON.parse(payload));
      },
    },
  ]);
  const broadcastCandidate = createCompleteMessageNotificationBroadcaster({
    subscribers,
    isEnabled: () => true,
  });
  const scheduled = [];
  let callbackObservations = 0;
  let releaseFetch;
  const originalFetch = globalThis.fetch;
  const configDir = mkdtempSync(join(tmpdir(), "oysterun-p218-dispatch-"));
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    await new Promise((resolve) => {
      releaseFetch = resolve;
    });
    return {
      ok: true,
      status: 200,
      json: async () => ({ accepted: true, selected_token_count: 1 }),
    };
  };
  try {
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir,
      getHostConfig: () => ({
        backend_url: "https://cloud.example.test",
        device_token: "fixture-token",
      }),
      isSessionNotificationEnabled: () => true,
      logger: { log() {}, warn() {} },
    });
    const observed = observeCommittedCompletedTurn({
      matrixEvent: value.matrixEvent,
      matrixStore: value.db,
      getSession: () => value.session,
      broadcastCandidate,
      dispatchCandidate: (candidate, options) =>
        dispatcher.dispatchNotifiableProviderOutputNotificationCandidate(
          candidate,
          options
        ),
      callbackHostIntegration: {
        async observePendingForTarget(sessionId, options) {
          callbackObservations += 1;
          assert.equal(sessionId, p218Fixture.host_session_id);
          assert.deepEqual(options, { finalizeSuccessfulWithoutMessage: true });
        },
      },
      schedule(operation) {
        scheduled.push(Promise.resolve().then(operation));
      },
      logger: { warn() {} },
    });
    await observed.started;
    assert.equal(
      calls.length,
      1,
      "notification fetch started while still stalled"
    );
    assert.equal(
      callbackObservations,
      1,
      "callback started before prompt release"
    );
    releaseFetch();
    await observed.settled;
    await Promise.all(scheduled);

    assert.equal(observed.observed, true);
    assert.equal(observed.candidate.title, p218Fixture.title);
    assert.equal(observed.candidate.body, p218Fixture.body);
    assert.equal(
      observed.completion.projections.callback_body,
      p218Fixture.body
    );
    assert.equal(callbackObservations, 1);
    assert.equal(localPayloads.length, 1);
    assert.equal(localPayloads[0].type, "complete_message_notification");
    assert.equal(localPayloads[0].candidate.title, p218Fixture.title);
    assert.equal(localPayloads[0].candidate.body, p218Fixture.body);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.title, p218Fixture.title);
    assert.equal(calls[0].body.body, p218Fixture.body);
    assert.equal(calls[0].body.dedupe_key, p218Fixture.output_event_id);
    assert.equal(calls[0].body.focus_event_id, p218Fixture.output_event_id);
    assert.equal(calls[0].body.session_id, p218Fixture.host_session_id);
    assert.deepEqual(
      Buffer.from(localPayloads[0].candidate.title),
      Buffer.from(calls[0].body.title)
    );
  } finally {
    globalThis.fetch = originalFetch;
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("A12/A17 missing-name observer suppresses both fan-outs and isolates callback", async () => {
  const value = completedTurnSQLiteFixture({ sessionName: "   " });
  const scheduled = [];
  let callbackObservations = 0;
  let broadcastCount = 0;
  let dispatchCount = 0;
  let diagnosticCount = 0;
  try {
    const observed = observeCommittedCompletedTurn({
      matrixEvent: value.matrixEvent,
      matrixStore: value.db,
      getSession: () => value.session,
      broadcastCandidate: () => {
        broadcastCount += 1;
      },
      dispatchCandidate: async () => {
        dispatchCount += 1;
      },
      callbackHostIntegration: {
        async observePendingForTarget() {
          callbackObservations += 1;
        },
      },
      recordProjectionDiagnostic: () => {
        diagnosticCount += 1;
      },
      schedule(operation) {
        scheduled.push(Promise.resolve().then(operation));
      },
      logger: { warn() {} },
    });
    await Promise.all(scheduled);
    assert.equal(observed.candidate, null);
    assert.equal(
      observed.completion.diagnostics.notification_projection_reason,
      "session_display_name_missing"
    );
    assert.equal(
      observed.completion.projections.callback_body,
      p218Fixture.body
    );
    assert.equal(broadcastCount, 0);
    assert.equal(dispatchCount, 0);
    assert.equal(diagnosticCount, 1);
    assert.equal(callbackObservations, 1);
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("A09-A16 consumer paths retain title, body, focus, enablement, test-title, and Mail boundaries", () => {
  const delivery = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunCompleteMessageNotification.ts",
      import.meta.url
    ),
    "utf8"
  );
  const nonUi = readFileSync(
    new URL(
      "../dev/client/web-chat/src/app/pages/client/ClientNonUIFeatures.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const hostPage = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunHostPageNotifications.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const unifiedPipeline = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunWebNotifications.ts",
      import.meta.url
    ),
    "utf8"
  );
  const serviceWorker = readFileSync(
    new URL("../dev/client/web/notification-sw.js", import.meta.url),
    "utf8"
  );
  const mail = readFileSync(
    new URL("./mail-notification-dispatcher.mjs", import.meta.url),
    "utf8"
  );
  assert.match(delivery, /title: candidate\.title/);
  assert.match(delivery, /body: candidate\.body/);
  assert.match(delivery, /localNotificationActionPerformed/);
  assert.match(
    nonUi,
    /isOysterunCompleteMessageNotificationPolicyEnabled\(candidate\)/
  );
  // P403 E: the click opens the Session's Chat in-page (Session switcher route).
  assert.match(
    nonUi,
    /openNotificationInPage\(candidate\.sessionId, candidate\.matrixEventId\)/
  );
  assert.match(hostPage, /title: notification\.title/);
  assert.match(hostPage, /body: notification\.body/);
  assert.match(hostPage, /dispatchOysterunWebNotification\(/);
  assert.match(unifiedPipeline, /getOysterunNotificationSoundPreferences\(\)\.webSoundEnabled/);
  assert.doesNotMatch(hostPage, /settings\.showNotifications/);
  assert.doesNotMatch(hostPage, /isNotificationSounds/);
  assert.match(serviceWorker, /event\.notification\.data/);
  assert.match(mail, /title: mailNotificationTitle\(mail\)/);
  assert.doesNotMatch(mail, /normalizeCompleteMessageNotificationTitle/);
});

test("A10 service-worker notification click posts the exact warm route and focuses without reload", async () => {
  const source = readFileSync(
    new URL("../dev/client/web/notification-sw.js", import.meta.url),
    "utf8"
  );
  const listeners = new Map();
  const calls = [];
  // P403 E / P289: every warm /app client switches in-page.
  const client = {
    url: "https://p218.test/app/sessions",
    postMessage(message) {
      calls.push(["postMessage", message]);
    },
    async navigate(url) {
      calls.push(["navigate", url]);
      this.url = url;
    },
    async focus() {
      calls.push(["focus", this.url]);
      return this;
    },
  };
  const context = vm.createContext({
    URL,
    self: {
      location: { origin: "https://p218.test" },
      skipWaiting() {},
      clients: {
        claim() {},
        async matchAll() {
          return [client];
        },
        async openWindow(url) {
          calls.push(["openWindow", url]);
        },
      },
      addEventListener(name, listener) {
        listeners.set(name, listener);
      },
    },
  });
  vm.runInContext(source, context);
  let waited;
  let closed = false;
  listeners.get("notificationclick")({
    notification: {
      data: {
        url: "/app/sessions/p218-session/chat?focus_event_id=%24p218-answer",
      },
      close() {
        closed = true;
      },
    },
    waitUntil(promise) {
      waited = promise;
    },
  });
  await waited;
  assert.equal(closed, true);
  assert.equal(
    JSON.stringify(calls),
    JSON.stringify([
      [
        "postMessage",
        {
          type: "oysterunNotificationOpen",
          session_id: "p218-session",
          focus_event_id: "",
          url: "https://p218.test/app/sessions/p218-session/chat?focus_event_id=%24p218-answer",
        },
      ],
      ["focus", "https://p218.test/app/sessions"],
    ])
  );
});

test("P388 committed completion reports notification and callback started without waiting for hung delivery", async () => {
  const value = completedTurnSQLiteFixture();
  const order = [];
  let releaseNotification;
  let releaseCallback;
  try {
    const observed = observeCommittedCompletedTurn({
      matrixEvent: value.matrixEvent,
      matrixStore: value.db,
      getSession: () => value.session,
      broadcastCandidate: () => order.push("committed"),
      dispatchCandidate: async () => {
        order.push("notification-start");
        await new Promise((r) => (releaseNotification = r));
        order.push("notification-done");
      },
      callbackHostIntegration: {
        async observePendingForTarget() {
          order.push("callback-start");
          await new Promise((r) => (releaseCallback = r));
          order.push("callback-done");
        },
      },
    });
    await observed.started;
    order.push("next-prompt");
    assert.deepEqual(order, [
      "committed",
      "notification-start",
      "callback-start",
      "next-prompt",
    ]);
    releaseNotification();
    releaseCallback();
    await observed.settled;
    assert.deepEqual(order.slice(-2), ["notification-done", "callback-done"]);
  } finally {
    value.db.close();
    rmSync(value.root, { recursive: true, force: true });
  }
});
