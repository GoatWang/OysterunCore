// P336 requirement 3 (unread): after the Chat Session-collection feed is lost
// (Managed hiccup) or goes silent, another Session's reply moves the Host
// collection revision and the open Session's read visit is rejected with 409.
// Once the feed recovers or is replaced, the visit and read ACK succeed and the
// Session clears within 30 s, without a reload. Before P336 it stayed unread.
// The Host part is the unread-reopen RCA repro (2026-10-19,
// unread reopen incident reproduction fixture):
// real completed-session-unread, SQLite store and Session-collection service,
// with the three Host endpoint fences mirrored from server.mjs. The document
// side uses the real Session-data controller and feed controller on a manual
// clock; the RoomTimeline read reconcile is mirrored as in the repro (DOM gates
// taken as satisfied). The P347 retry-on-409 is not used (deferred, appendix A.3).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const { openRouteCMatrixSQLiteStore } = await import("./routec-matrix-sqlite-store.mjs");
const unread = await import("./completed-session-unread.mjs");
const { SessionCollectionService } = await import("./session-collection-service.mjs");
const { createSessionDataController } = await import("../dev/client/session-data/session-data-controller.mjs");
const { createHostNotificationFeedController } = await import("../dev/client/web/src/host-notification-feed.mjs");

const REQUIREMENT_MS = 30_000;
const settle = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

// ---------------------------------------------------------------- Host
function createHost() {
  const root = mkdtempSync(join(tmpdir(), "rca-unread-reopen-"));
  const jsonStoragePath = join(root, "matrix", "homeserver.json");
  mkdirSync(dirname(jsonStoragePath), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  let seq = 1;
  const sessions = new Map();
  function addSession(label) {
    const binding = {
      host_session_id: `rca-${label}-session`,
      matrix_room_id: `!rca-${label}:oysterun.local`,
      host_agent_id: `rca-${label}-agent`,
      updated_at: "2026-10-19T00:00:00.000Z",
    };
    db.prepare(
      `INSERT INTO matrix_rooms(room_id, host_session_id, host_agent_id, matrix_user_id,
         actor_registry_version, actor_registry_source_of_truth, committed_sender_truth,
         semantic_role_is_sender, created_at, created_at_ms)
       VALUES (?, ?, ?, ?, 'routec.v1', 'fixture', 'matrix_sender', 1, ?, 0)`
    ).run(binding.matrix_room_id, binding.host_session_id, binding.host_agent_id,
      `@${label}:oysterun.local`, new Date(0).toISOString());
    sessions.set(binding.host_session_id, {
      binding, label, last_active_at: new Date(Date.UTC(2026, 9, 19, 0, 0, seq)).toISOString(),
    });
    return binding;
  }
  const insert = db.prepare(
    `INSERT INTO matrix_events(event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json)
     VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0, ?, ?, '', ?, ?)`
  );
  function semantic(binding, extra) {
    return { host_session_id: binding.host_session_id, matrix_room_id: binding.matrix_room_id, ...extra };
  }
  // One successful provider turn: the final reply plus its completion row (same shape as test-p214).
  function completeTurn(binding, text) {
    const turnId = `turn-${seq}`;
    const finalSeq = seq++;
    const eventId = `$rca-final-${finalSeq}`;
    insert.run(eventId, binding.matrix_room_id, finalSeq, 1_789_000_000_000 + finalSeq, "message.assistant",
      JSON.stringify({ msgtype: "m.text", body: text, "org.oysterun.semantic.v1": semantic(binding, {
        semantic_type: "message.assistant", provider_turn_id: turnId,
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "pending_turn_completion" }) }),
      JSON.stringify({ host_session_id: binding.host_session_id }));
    const doneSeq = seq++;
    insert.run(`$rca-done-${doneSeq}`, binding.matrix_room_id, doneSeq, 1_789_000_000_000 + doneSeq, "status",
      JSON.stringify({ msgtype: "m.text", body: `${turnId} completed`, "org.oysterun.semantic.v1": semantic(binding, {
        semantic_type: "status", provider_turn_id: turnId, provider_completion_turn_id: turnId,
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "turn_completed", provider_completion_success: true,
        provider_completion_status: "completed" }) }),
      JSON.stringify({ host_session_id: binding.host_session_id }));
    // session-manager.mjs 4535-4540: message.assistant / turn.completed refresh lastActiveAt, and
    // server.mjs 4929 commits a collection change for the outbox event.
    sessions.get(binding.host_session_id).last_active_at = new Date(Date.UTC(2026, 9, 19, 1, 0, seq)).toISOString();
    collection.reconcile({ changeKinds: ["provider_lifecycle"], affectedSessionIds: [binding.host_session_id] });
    return eventId;
  }
  // Any other Session's reply (the production Host has 19 live Sessions, several of them team Sessions).
  function otherSessionActivity(binding) {
    sessions.get(binding.host_session_id).last_active_at = new Date(Date.UTC(2026, 9, 19, 2, 0, seq++)).toISOString();
    return collection.reconcile({ changeKinds: ["provider_lifecycle"], affectedSessionIds: [binding.host_session_id] });
  }
  const rows = () => [...sessions.values()].map(({ binding, label, last_active_at }) => ({
    kind: "running", session_id: binding.host_session_id, agent_id: binding.host_agent_id,
    session_name: label, tags: [], agent_folder: null, runtime: "claude", model: "opus",
    started_at: "2026-10-19T00:00:00.000Z", last_active_at, running: true,
    provider_lifecycle_active: false, resume_supported: false, resume_unavailable_reason: null,
  }));
  const collection = new SessionCollectionService({ readRows: rows, collectionId: "rca-collection" });
  const liveBindings = () => [...sessions.values()].map(({ binding }) => ({
    host_session_id: binding.host_session_id, matrix_room_id: binding.matrix_room_id,
  }));
  const fail = (status, code) => {
    const error = new Error(`Route C Host request failed ${status}: ${code}`);
    error.status = status;
    error.code = code;
    throw error;
  };
  const counters = { visit_409: 0, ack_403: 0, mark_409: 0, visit_ok: 0, ack_ok: 0 };
  const api = {
    // GET /sessions/collection (server.mjs 23879-23897): the read itself reconciles first.
    getCollection({ collectionId, sinceRevision } = {}) {
      collection.reconcile({ changeKinds: ["read_reconcile"] });
      if (sinceRevision === undefined) return collection.snapshot({ view: "running" });
      return collection.delta({ sinceRevision, collectionId, view: "running" });
    },
    // GET /sessions/previews?include_session_switcher=1&unread_scope=live (shape checked by the real
    // assertSessionDecorationResponse).
    getDecoration() {
      const projection = unread.readCompletedSessionUnreadProjection(db, { bindings: liveBindings() });
      const snapshot = collection.snapshot({ view: "running" });
      const sessionRows = snapshot.rows.map((row) => ({
        ...row, matrix_room_id: sessions.get(row.session_id).binding.matrix_room_id,
      }));
      return {
        status: "session_list_previews", unread_scope: "live",
        unread_projection_contract: "routec.p236_live_completed_session_unread_projection.v1",
        session_rows: sessionRows, session_count: sessionRows.length,
        previews: sessionRows.map((row) => ({
          session_id: row.session_id, status: "ready", completed_unread_status: "ready",
          matrix_room_id: row.matrix_room_id, ...projection.resultBySessionId.get(row.session_id),
        })),
        unread_session_count: projection.unread_session_count,
        session_switcher_projection_batched: true, session_switcher_per_row_http_requests: 0,
        session_switcher_matrix_query_count: 0,
      };
    },
    // POST /sessions/completed-message-read-visit (server.mjs 23612-23680).
    postVisit(body) {
      const entry = sessions.get(body.session_id);
      const current = collection.snapshot({ view: "running" });
      if (!entry || entry.binding.matrix_room_id !== body.matrix_room_id ||
          current.collection_id !== body.collection_id || current.revision !== body.collection_revision ||
          !current.rows.some((row) => row.session_id === body.session_id)) {
        counters.visit_409 += 1;
        fail(409, "completed_session_unread_visit_generation_mismatch");
      }
      counters.visit_ok += 1;
      return {
        ...unread.beginCompletedSessionChatVisit(db, {
          hostSessionId: body.session_id, matrixRoomId: body.matrix_room_id,
          documentVisitId: body.document_visit_id, hostGeneration: current.collection_id,
          collectionRevision: current.revision, bindingGeneration: entry.binding.updated_at,
          authScope: "dashboard-admin",
        }),
        collection_id: current.collection_id, collection_revision: current.revision,
      };
    },
    // POST /sessions/completed-message-read-ack (server.mjs 23768-23860).
    postAck(body) {
      const entry = sessions.get(body.session_id);
      const current = collection.snapshot({ view: "running" });
      if (!entry || entry.binding.matrix_room_id !== body.matrix_room_id ||
          current.collection_id !== body.collection_id || current.revision !== Number(body.collection_revision)) {
        counters.ack_403 += 1;
        fail(403, "completed_session_unread_binding_mismatch");
      }
      counters.ack_ok += 1;
      return {
        ...unread.acknowledgeCompletedSessionRead(db, {
          hostSessionId: body.session_id, matrixRoomId: body.matrix_room_id, eventId: body.event_id,
          bindings: liveBindings(), unreadScope: "live", includeUnreadProjection: true,
          visitProof: body.visit_proof, hostGeneration: body.host_generation,
          collectionRevision: Number(body.collection_revision), bindingGeneration: body.binding_generation,
          authScope: "dashboard-admin",
        }),
        collection_id: current.collection_id, collection_revision: current.revision,
      };
    },
    // POST /sessions/completed-message-mark-unread (server.mjs 23683-23718).
    postMark(body) {
      const entry = sessions.get(body.session_id);
      const current = collection.snapshot({ view: "running" });
      if (!entry || current.collection_id !== body.collection_id || current.revision !== body.collection_revision) {
        counters.mark_409 += 1;
        fail(409, "completed_session_mark_unread_generation_mismatch");
      }
      return unread.markLatestCompletedSessionUnread(db, {
        hostSessionId: body.session_id, matrixRoomId: body.matrix_room_id,
        bindings: liveBindings(), unreadScope: "live", includeUnreadProjection: true,
      });
    },
    hostUnread(binding) {
      return unread.readCompletedSessionUnreadProjection(db, { bindings: [binding] })
        .resultBySessionId.get(binding.host_session_id);
    },
  };
  unread.ensureCompletedSessionUnreadSchema(db);
  return { db, api, collection, addSession, completeTurn, otherSessionActivity, counters };
}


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
      await settle();
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}

// One Chat document (desktop page or App web view) on the manual clock.
function createDocument(host, clock, name) {
  const sockets = [];
  const managed = { unavailable: false, probe: true };
  class FakeSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor() {
      this.readyState = FakeSocket.CONNECTING;
      this.silent = false;
      sockets.push(this);
      this.unsubscribe = host.collection.subscribe((event) => this.deliver(event));
      clock.setTimeout(() => {
        if (this.readyState !== FakeSocket.CONNECTING) return;
        this.readyState = FakeSocket.OPEN;
        this.onopen?.();
        const beat = () => {
          if (this.readyState !== FakeSocket.OPEN) return;
          this.deliver({ type: "feed.heartbeat", interval_ms: 10_000 });
          clock.setTimeout(beat, 10_000);
        };
        beat();
      }, 50);
    }
    deliver(payload) {
      if (this.readyState === FakeSocket.OPEN && !this.silent) this.onmessage?.({ data: JSON.stringify(payload) });
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.unsubscribe();
      this.onclose?.();
    }
  }
  const asHttp = (fn) => Promise.resolve().then(fn);
  const controller = createSessionDataController({
    scope: `${name}:scope`,
    readCollectionSnapshot: () => asHttp(() => host.api.getCollection()),
    readCollectionDelta: ({ collectionId, sinceRevision }) =>
      asHttp(() => host.api.getCollection({ collectionId, sinceRevision })),
    readDecoration: () => asHttp(() => host.api.getDecoration()),
  });
  const feed = createHostNotificationFeedController({
    pathname: "/sessions/collection/stream",
    payloadType: "sessions.collection.changed",
    getToken: () => "token",
    getManagedHostStatus: () => ({ managed_host_unavailable: managed.unavailable }),
    waitForManagedHostAvailability: () => Promise.resolve(managed.probe),
    WebSocketCtor: FakeSocket,
    getLocation: () => ({ protocol: "https:", host: "h-p336.tunnel.oysterun.com" }),
    setTimeoutImpl: clock.setTimeout,
    clearTimeoutImpl: clock.clearTimeout,
    onOpen: () => void controller.reconcileCollection({ changed: true }).catch(() => undefined),
    onPayload: () => void controller.reconcileCollection({ changed: true }).catch(() => undefined),
  });
  feed.connect();
  // ClientNonUIFeatures.tsx: the 5-second refresh reads decoration only.
  let refreshing = true;
  const refresh = () => {
    if (!refreshing) return;
    void controller.refreshDecoration().catch(() => undefined);
    clock.setTimeout(refresh, 5_000);
  };
  clock.setTimeout(refresh, 5_000);

  let chat = null;
  const outcomes = [];
  // RoomTimeline read reconcile (same mirror as the RCA repro, without the P347 retry).
  function mountChat(binding) {
    const documentVisitId = `${name}-visit-${Math.random().toString(16).slice(2, 10)}`;
    const state = { binding, documentVisitId, acked: undefined, inFlight: undefined, visit: undefined, active: true };
    const reconcile = () => {
      if (!state.active) return;
      const snapshot = controller.getSnapshot();
      if (snapshot.decoration_status !== "ready") return;
      const preview = snapshot.previews.find((entry) => entry.session_id === binding.host_session_id);
      const latestEventId = preview?.latest_completed_event_id;
      if (!latestEventId || preview?.has_unread_completed_message !== true) return;
      if (state.inFlight || state.acked === latestEventId) return;
      state.inFlight = latestEventId;
      const readVisit = async () => {
        if (state.visit) return state.visit;
        const current = controller.getSnapshot();
        state.visit = host.api.postVisit({
          session_id: binding.host_session_id, matrix_room_id: binding.matrix_room_id,
          document_visit_id: documentVisitId, collection_id: current.collection_id,
          collection_revision: current.collection_revision,
        });
        return state.visit;
      };
      void Promise.resolve()
        .then(async () => {
          const visit = await readVisit();
          return host.api.postAck({
            session_id: binding.host_session_id, matrix_room_id: binding.matrix_room_id, event_id: latestEventId,
            visit_proof: visit.visit_proof, host_generation: visit.host_generation,
            binding_generation: visit.binding_generation, collection_id: visit.collection_id,
            collection_revision: visit.collection_revision,
          });
        })
        .catch((error) => {
          state.visit = undefined;
          throw error;
        })
        .then((response) => {
          if (state.active && response) state.acked = latestEventId;
          outcomes.push({ at: clock.now(), event: latestEventId, result: `ack_${response?.advanced ? "advanced" : "not_advanced"}` });
          try {
            controller.acceptUnreadProjection(response, { generation: controller.getSnapshot().generation });
          } catch {
            // OysterunHostClient.ts falls back to one decoration read.
          }
          return controller.refreshDecoration({ changed: true });
        })
        .catch((error) => outcomes.push({ at: clock.now(), event: latestEventId, result: `rejected_${error.status}` }))
        .finally(() => {
          if (state.inFlight === latestEventId) state.inFlight = undefined;
        });
    };
    state.unsubscribe = controller.subscribe(reconcile);
    chat = state;
    return state;
  }
  function unmountChat() {
    if (!chat) return;
    chat.active = false;
    chat.unsubscribe();
    chat = null;
  }
  return {
    controller, feed, sockets, managed, outcomes, mountChat, unmountChat,
    switcherLoad: async () => {
      await controller.refreshMetadata();
      await controller.refreshDecoration({ changed: true });
      await settle();
    },
    mark: async (binding) => {
      const snapshot = controller.getSnapshot();
      const result = host.api.postMark({
        session_id: binding.host_session_id, matrix_room_id: binding.matrix_room_id,
        collection_id: snapshot.collection_id, collection_revision: snapshot.collection_revision,
      });
      await controller.refreshDecoration({ changed: true });
      await settle();
      return result.changed ? "marked" : result.disabled_reason;
    },
    // Sidebar Typing RCA L5: the Tunnel hiccup closes the socket while the Managed transport is
    // marked Host-unavailable and the probe fails; then the Managed connection recovers.
    managedHiccup: async () => {
      managed.unavailable = true;
      managed.probe = false;
      sockets.at(-1).close();
      await clock.advance(3_000);
      managed.unavailable = false;
      managed.probe = true;
    },
    // Sidebar Typing RCA L2b: the socket stays open but stops delivering.
    goSilent: () => {
      sockets.at(-1).silent = true;
    },
    close: () => {
      refreshing = false;
      unmountChat();
      feed.close();
      controller.dispose();
    },
  };
}

async function clearedWithin(host, clock, binding, limitMs) {
  const start = clock.now();
  for (let t = 0; t < limitMs; t += 1_000) {
    await clock.advance(1_000);
    if (host.api.hostUnread(binding).has_unread_completed_message === false) return clock.now() - start;
  }
  return null;
}

async function setup() {
  const host = createHost();
  const clock = manualClock();
  const temp = host.addSession("temp");
  const other = host.addSession("other");
  const team = host.addSession("team");
  host.completeTurn(temp, "first reply");
  host.completeTurn(team, "team reply");
  const doc = createDocument(host, clock, "chat-doc");
  await doc.switcherLoad();
  await clock.advance(1_000);
  return { host, clock, doc, temp, other, team };
}

for (const failure of ["managed_hiccup", "silent_socket"]) {
  test(`P336 unread (${failure}): an ordinary unread Session clears within 30 s after the feed recovers`, async () => {
    const { host, clock, doc, temp, other, team } = await setup();
    doc.mountChat(other);
    await clock.advance(1_000);
    assert.equal(host.api.hostUnread(temp).has_unread_completed_message, true, "temp has an unread reply");
    if (failure === "managed_hiccup") await doc.managedHiccup();
    else doc.goSilent();
    host.otherSessionActivity(team); // the collection revision moves while the feed is down
    host.completeTurn(temp, "second reply");
    await clock.advance(1_000);
    doc.unmountChat();
    doc.mountChat(temp); // the Owner opens temp: a new visit
    const clearedAfter = await clearedWithin(host, clock, temp, 60_000);
    const rejected = doc.outcomes.filter((entry) => entry.result === "rejected_409").length;
    assert.ok(clearedAfter !== null && clearedAfter <= REQUIREMENT_MS,
      `cleared after ${clearedAfter} ms (409 rejections before recovery: ${rejected})`);
    assert.ok(doc.sockets.length >= 2, "the feed was reopened");
    doc.close();
  });

  test(`P336 unread (${failure}): a Session marked unread, left and reopened clears within 30 s`, async () => {
    const { host, clock, doc, temp, other, team } = await setup();
    doc.mountChat(temp);
    await clock.advance(6_000);
    assert.equal(host.api.hostUnread(temp).has_unread_completed_message, false, "baseline: viewing temp reads it");
    assert.equal(await doc.mark(temp), "marked");
    await clock.advance(6_000);
    assert.equal(host.api.hostUnread(temp).has_unread_completed_message, true, "P250: stays unread in the same visit");
    doc.unmountChat();
    doc.mountChat(other);
    if (failure === "managed_hiccup") await doc.managedHiccup();
    else doc.goSilent();
    host.otherSessionActivity(team);
    await clock.advance(1_000);
    doc.unmountChat();
    doc.mountChat(temp); // re-entry: a new visit
    const clearedAfter = await clearedWithin(host, clock, temp, 60_000);
    assert.ok(clearedAfter !== null && clearedAfter <= REQUIREMENT_MS, `cleared after ${clearedAfter} ms`);
    doc.close();
  });
}

test("P336 unread: with a live feed the reopened Session clears at once (no regression)", async () => {
  const { host, clock, doc, temp, other, team } = await setup();
  doc.mountChat(other);
  await clock.advance(1_000);
  host.otherSessionActivity(team);
  host.completeTurn(temp, "second reply");
  await clock.advance(1_000);
  doc.unmountChat();
  doc.mountChat(temp);
  const clearedAfter = await clearedWithin(host, clock, temp, 10_000);
  assert.ok(clearedAfter !== null && clearedAfter <= 5_000, `cleared after ${clearedAfter} ms (one decoration refresh)`);
  assert.equal(doc.sockets.length, 1);
  doc.close();
});
