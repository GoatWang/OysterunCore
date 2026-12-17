// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  acknowledgeCompletedSessionRead,
  assertCompletedSessionUnreadReady,
  createCompletedSessionUnreadReader,
  ensureCompletedSessionUnreadSchema,
  readCompletedSessionUnreadProjection,
} from "./completed-session-unread.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";
import { createSessionDataController } from "../dev/client/session-data/session-data-controller.mjs";
import {
  OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH,
  decideOysterunUnreadFavicon,
  renderCompletedUnreadFavicon,
} from "../dev/client/session-data/completed-unread-favicon.mjs";

function createFixture(label) {
  const root = mkdtempSync(join(tmpdir(), `oysterun-p236-${label}-`));
  const jsonStoragePath = join(root, "matrix", "homeserver.json");
  mkdirSync(dirname(jsonStoragePath), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  let sequence = 1;
  const room = (id) => {
    const binding = {
      host_session_id: `session-${id}`,
      matrix_room_id: `!room-${id}:oysterun.local`,
    };
    db.prepare(
      `INSERT INTO matrix_rooms(
         room_id, host_session_id, host_agent_id, matrix_user_id,
         actor_registry_version, actor_registry_source_of_truth,
         committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
       ) VALUES (?, ?, ?, ?, 'routec.v1', 'fixture', 'matrix_sender', 1, ?, 0)`
    ).run(
      binding.matrix_room_id,
      binding.host_session_id,
      `agent-${id}`,
      `@${id}:oysterun.local`,
      new Date(0).toISOString()
    );
    return binding;
  };
  const complete = (binding, turn) => {
    const eventId = `$answer-${turn}`;
    const answerSequence = sequence++;
    const insert = db.prepare(
      `INSERT INTO matrix_events(
         event_id, room_id, type, sender, stream_seq, state_key, is_state,
         origin_server_ts, semantic_type, search_text, content_json, unsigned_json
       ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
                 ?, ?, '', ?, ?)`
    );
    insert.run(
      eventId,
      binding.matrix_room_id,
      answerSequence,
      1_789_000_000_000 + answerSequence,
      "message.assistant",
      JSON.stringify({
        msgtype: "m.text",
        body: turn,
        "org.oysterun.semantic.v1": {
          semantic_type: "message.assistant",
          provider_turn_id: turn,
          provider_completion_marker:
            "oysterun_provider_complete_message_notification_v1",
          provider_completion_state: "pending_turn_completion",
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
        },
      }),
      JSON.stringify({ host_session_id: binding.host_session_id })
    );
    const completionSequence = sequence++;
    insert.run(
      `$completion-${turn}`,
      binding.matrix_room_id,
      completionSequence,
      1_789_000_000_000 + completionSequence,
      "status",
      JSON.stringify({
        msgtype: "m.text",
        body: `${turn} completed`,
        "org.oysterun.semantic.v1": {
          semantic_type: "status",
          provider_turn_id: turn,
          provider_completion_turn_id: turn,
          provider_completion_marker:
            "oysterun_provider_complete_message_notification_v1",
          provider_completion_state: "turn_completed",
          provider_completion_success: true,
          provider_completion_status: "completed",
          host_session_id: binding.host_session_id,
          matrix_room_id: binding.matrix_room_id,
        },
      }),
      JSON.stringify({ host_session_id: binding.host_session_id })
    );
    return { eventId, answerSequence };
  };
  return { root, jsonStoragePath, db, room, complete };
}

test("P236 U5 live ACK returns one complete projection and preserves B/History", () => {
  const fixture = createFixture("ack");
  const { db } = fixture;
  try {
    const a = fixture.room("a");
    const b = fixture.room("b");
    const history = fixture.room("history");
    ensureCompletedSessionUnreadSchema(db);
    const aEvent = fixture.complete(a, "a-new");
    fixture.complete(b, "b-new");
    fixture.complete(history, "history-new");
    const liveBindings = [a, b];
    const result = acknowledgeCompletedSessionRead(db, {
      hostSessionId: a.host_session_id,
      matrixRoomId: a.matrix_room_id,
      eventId: aEvent.eventId,
      bindings: liveBindings,
      unreadScope: "live",
      includeUnreadProjection: true,
    });
    assert.equal(result.advanced, true);
    assert.equal(result.unread_scope, "live");
    assert.equal(
      result.unread_projection_contract,
      "routec.p236_live_completed_session_unread_projection.v1"
    );
    assert.deepEqual(
      result.unread_sessions.map((entry) => [
        entry.session_id,
        entry.has_unread_completed_message,
      ]),
      [
        [a.host_session_id, false],
        [b.host_session_id, true],
      ]
    );
    assert.equal(result.unread_session_count, 1);
    assert.equal(result.session.has_unread_completed_message, false);
    assert.equal(
      readCompletedSessionUnreadProjection(db, { bindings: [history] })
        .unread_session_count,
      1
    );
    const bCursor = db
      .prepare(
        `SELECT * FROM matrix_completed_session_read_cursors
         WHERE host_session_id = ?`
      )
      .get(b.host_session_id);
    assert.equal(bCursor, undefined, "reading A must not clear B");

    const duplicate = acknowledgeCompletedSessionRead(db, {
      hostSessionId: a.host_session_id,
      matrixRoomId: a.matrix_room_id,
      eventId: aEvent.eventId,
      bindings: liveBindings,
      unreadScope: "live",
      includeUnreadProjection: true,
    });
    assert.equal(duplicate.advanced, false);
    assert.deepEqual(duplicate.cursor, result.cursor);
    const legacy = acknowledgeCompletedSessionRead(db, {
      hostSessionId: a.host_session_id,
      matrixRoomId: a.matrix_room_id,
      eventId: aEvent.eventId,
    });
    assert.equal(legacy.unread_session_count, 2);
    assert.equal("unread_scope" in legacy, false);
    assert.equal("unread_sessions" in legacy, false);
    const cursorBytes = JSON.stringify(
      db
        .prepare(
          "SELECT * FROM matrix_completed_session_read_cursors ORDER BY host_session_id"
        )
        .all()
    );
    assert.throws(
      () =>
        acknowledgeCompletedSessionRead(db, {
          hostSessionId: a.host_session_id,
          matrixRoomId: a.matrix_room_id,
          eventId: "$not-the-latest",
          bindings: liveBindings,
          unreadScope: "live",
          includeUnreadProjection: true,
        }),
      { code: "completed_session_unread_event_rejected" }
    );
    assert.equal(
      JSON.stringify(
        db
          .prepare(
            "SELECT * FROM matrix_completed_session_read_cursors ORDER BY host_session_id"
          )
          .all()
      ),
      cursorBytes,
      "failed ACK must roll back without cursor changes"
    );
  } finally {
    db.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("P236 U6 startup initializes atomically and request readiness is read-only", () => {
  const fixture = createFixture("readiness");
  const { db } = fixture;
  try {
    const a = fixture.room("a");
    fixture.complete(a, "before-activation");
    assert.throws(() => createCompletedSessionUnreadReader(db), {
      code: "completed_session_unread_not_ready",
    });
    assert.equal(
      db
        .prepare(
          `SELECT count(*) AS count FROM sqlite_schema
         WHERE name = 'matrix_completed_session_read_cursors'`
        )
        .get().count,
      0,
      "request readiness must not create schema"
    );
    const startup = ensureCompletedSessionUnreadSchema(db);
    assert.equal(startup.first_activation, true);
    const cursorBytes = JSON.stringify(
      db.prepare("SELECT * FROM matrix_completed_session_read_cursors").all()
    );
    const schemaVersion = db.pragma("schema_version", { simple: true });
    const totalChanges = db
      .prepare("SELECT total_changes() AS count")
      .get().count;
    db.pragma("query_only = ON");
    assert.equal(assertCompletedSessionUnreadReady(db).ready, true);
    assert.equal(
      readCompletedSessionUnreadProjection(db, { bindings: [a] })
        .unread_session_count,
      0
    );
    db.pragma("query_only = OFF");
    assert.equal(db.pragma("schema_version", { simple: true }), schemaVersion);
    assert.equal(
      db.prepare("SELECT total_changes() AS count").get().count,
      totalChanges
    );
    assert.equal(
      JSON.stringify(
        db.prepare("SELECT * FROM matrix_completed_session_read_cursors").all()
      ),
      cursorBytes
    );
    assert.equal(
      db
        .prepare(
          `SELECT count(*) AS count FROM sqlite_schema
         WHERE name IN (
           'idx_matrix_events_completed_turn_candidates',
           'idx_matrix_events_completed_turn_status'
         )`
        )
        .get().count,
      0,
      "optional navigation indexes are not readiness requirements"
    );

    db.prepare("DELETE FROM matrix_schema_meta WHERE key = ?").run(
      "completed_session_unread_baseline_version"
    );
    db.prepare("DELETE FROM matrix_completed_session_read_cursors").run();
    db.exec(
      `CREATE TRIGGER fail_p236_baseline BEFORE INSERT
       ON matrix_completed_session_read_cursors
       BEGIN SELECT RAISE(ABORT, 'fixture baseline failure'); END`
    );
    assert.throws(
      () => ensureCompletedSessionUnreadSchema(db),
      /fixture baseline failure/
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) AS count FROM matrix_completed_session_read_cursors"
        )
        .get().count,
      0
    );
    assert.equal(
      db
        .prepare("SELECT value FROM matrix_schema_meta WHERE key = ?")
        .get("completed_session_unread_baseline_version"),
      undefined,
      "failed startup baseline must not commit its marker"
    );
  } finally {
    db.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

function metadataRows() {
  return ["a", "b"].map((id) => ({
    kind: "running",
    running: true,
    session_id: id,
    agent_id: `agent-${id}`,
    session_name: id.toUpperCase(),
    agent_folder: null,
    runtime: "codex",
    model: "gpt-6-astra",
    started_at: null,
    last_active_at: null,
    resume_supported: false,
    resume_unavailable_reason: null,
  }));
}

function decoration(aUnread = true) {
  const rows = metadataRows().map((row) => ({
    ...row,
    matrix_room_id: `!${row.session_id}`,
  }));
  const previews = rows.map((row) => ({
    session_id: row.session_id,
    status: "ready",
    last_message_preview: `preview-${row.session_id}`,
    completed_unread_status: "ready",
    latest_completed_event_id: `$${row.session_id}`,
    latest_completed_stream_seq: 2,
    read_through_stream_seq: row.session_id === "a" && !aUnread ? 2 : 0,
    has_unread_completed_message: row.session_id === "a" ? aUnread : true,
  }));
  return {
    status: "session_list_previews",
    session_rows: rows,
    previews,
    session_count: 2,
    unread_session_count: aUnread ? 2 : 1,
    session_switcher_projection_batched: true,
    session_switcher_per_row_http_requests: 0,
    session_switcher_matrix_query_count: 0,
    unread_scope: "live",
    unread_projection_contract:
      "routec.p236_live_completed_session_unread_projection.v1",
  };
}

function ackProjection() {
  return {
    unread_scope: "live",
    unread_projection_contract:
      "routec.p236_live_completed_session_unread_projection.v1",
    unread_session_count: 1,
    unread_sessions: [
      {
        session_id: "a",
        matrix_room_id: "!a",
        latest_completed_event_id: "$a",
        latest_completed_stream_seq: 2,
        read_through_event_id: "$a",
        read_through_stream_seq: 2,
        has_unread_completed_message: false,
      },
      {
        session_id: "b",
        matrix_room_id: "!b",
        latest_completed_event_id: "$b",
        latest_completed_stream_seq: 2,
        read_through_event_id: null,
        read_through_stream_seq: 0,
        has_unread_completed_message: true,
      },
    ],
  };
}

test("P236 U5 controller reuses ACK, rejects stale generation, and fences older GET", async () => {
  let decorationReads = 0;
  let nextDecoration = Promise.resolve(decoration(true));
  const controller = createSessionDataController({
    scope: "host-a",
    readMetadata: async () => ({
      status: "session_list_metadata",
      session_switcher_metadata_contract:
        "routec.p236_live_session_metadata.v1",
      session_rows: metadataRows(),
      session_count: 2,
    }),
    readDecoration: () => {
      decorationReads += 1;
      return nextDecoration;
    },
  });
  await controller.refreshAll();
  assert.equal(decorationReads, 1);
  const generation = controller.getSnapshot().generation;
  let releaseOld;
  nextDecoration = new Promise((resolve) => {
    releaseOld = resolve;
  });
  const oldGet = controller.refreshDecoration({ changed: true });
  await Promise.resolve();
  const accepted = controller.acceptUnreadProjection(ackProjection(), {
    generation,
  });
  assert.equal(
    accepted.previews.find((row) => row.session_id === "a")
      .has_unread_completed_message,
    false
  );
  assert.equal(
    accepted.previews.find((row) => row.session_id === "a")
      .last_message_preview,
    "preview-a",
    "an unread-only ACK projection preserves ordinary preview truth"
  );
  assert.equal(
    decorationReads,
    2,
    "ACK acceptance performs no extra decoration GET"
  );
  releaseOld(decoration(true));
  await oldGet;
  assert.equal(
    controller.getSnapshot().previews.find((row) => row.session_id === "a")
      .has_unread_completed_message,
    false,
    "an older GET cannot overwrite the committed ACK projection"
  );
  controller.replaceScope("host-b");
  assert.equal(
    controller.acceptUnreadProjection(ackProjection(), { generation }),
    null,
    "old Host/auth generation is rejected"
  );
});

test("P236 U5 client opts in and limits summary GET to compatibility fallback", () => {
  const client = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunHostClient.ts",
      import.meta.url
    ),
    "utf8"
  );
  const start = client.indexOf(
    "export async function acknowledgeOysterunVisibleCompletedMessage"
  );
  const end = client.indexOf(
    "export async function getOysterunSessionSwitcherProjection",
    start
  );
  const source = client.slice(start, end);
  assert.match(source, /unread_scope: 'live'/);
  assert.match(source, /include_unread_projection: true/);
  assert.match(source, /acceptUnreadProjection/);
  assert.equal(
    (source.match(/await invalidateOysterunSessionDecoration\(\)/g) || [])
      .length,
    1
  );
  assert.match(
    source,
    /if \(!accepted\) await invalidateOysterunSessionDecoration\(\)/
  );

  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(
    server,
    /sessionListProjectionService\.liveBindings\(sessionManager\.list\(\)\)/
  );
  assert.match(server, /includeUnreadProjection && unreadScope !== "live"/);
});

test("P236 U2 retains candidate and unread invalidation without timeline materialization duplication", () => {
  const nonUi = readFileSync(
    new URL(
      "../dev/client/web-chat/src/app/pages/client/ClientNonUIFeatures.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const canonicalTimelineConsumer = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunCompletedTurnTimelineConsumer.mjs",
      import.meta.url
    ),
    "utf8"
  );
  const timeline = readFileSync(
    new URL(
      "../dev/client/web-chat/src/app/features/room/RoomTimeline.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const handlerStart = nonUi.indexOf("const handleNonCanonicalTimelineEvent");
  const handlerEnd = nonUi.indexOf("const timelineConsumer", handlerStart);
  const handler = nonUi.slice(handlerStart, handlerEnd);
  assert.equal(
    (handler.match(/invalidateOysterunSessionDecoration\(\)/g) || []).length,
    2,
    "legacy candidate and completion releases remain immediate invalidation signals"
  );
  assert.equal(
    (canonicalTimelineConsumer.match(/invalidate\(detail, releaseAllowed\);/g) || []).length,
    1,
    "the shared canonical projection consumer retains its immediate invalidation signal"
  );
  assert.doesNotMatch(
    nonUi,
    /invalidateOysterunSessionDecoration\(\)[\s\S]{0,120}\[roomToUnread\]/,
    "initial Matrix unread-map hydration reuses Host data"
  );
  assert.doesNotMatch(
    timeline,
    /\[eventsLength, routeCChatShell\][\s\S]{0,160}invalidateOysterunSessionDecoration/,
    "timeline render-count changes must not duplicate the canonical Matrix release invalidation"
  );
  assert.match(
    nonUi,
    /window\.setInterval\(triggerReconcile, 5000\)/,
    "the accepted Chat five-second reconciliation remains unchanged"
  );
});

// R1025-F14 replaced the document-specific scopes (Chat: its own Session; Sessions: aggregate) with one rule for
// every Oysterun page; the renderer stays shared and requests no data.
test("P236 R7/N2 uses one renderer and one unread rule with no data request", async () => {
  const previews = [
    { session_id: "a", has_unread_completed_message: false, latest_completed_stream_seq: 3 },
    { session_id: "b", has_unread_completed_message: true, latest_completed_stream_seq: 4 },
    { session_id: "history", completed_unread_status: "not_applicable" },
  ];
  assert.equal(
    decideOysterunUnreadFavicon({ decorationReady: true, previews, oysterunFocused: false }),
    true,
    "any live Session's unread reply counts on every page"
  );
  assert.equal(
    decideOysterunUnreadFavicon({
      decorationReady: true,
      previews: [previews[0], previews[2]],
      oysterunFocused: false,
    }),
    false,
    "History-only rows are excluded"
  );

  let decodeCount = 0;
  let dataRequestCount = 0;
  class ImageFixture {
    set src(value) {
      assert.equal(value, OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH);
    }
    async decode() {
      decodeCount += 1;
    }
  }
  const canvases = [];
  const documentRef = {
    createElement(tag) {
      assert.equal(tag, "canvas");
      const arcs = [];
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage() {},
          beginPath() {},
          arc(...args) {
            arcs.push(args);
          },
          fill() {},
          set fillStyle(value) {},
        }),
        toDataURL: () => `data:image/png;size=${canvas.width}x${canvas.height}`,
        arcs,
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  globalThis.fetch = () => {
    dataRequestCount += 1;
    throw new Error("renderer must not fetch data");
  };
  try {
    assert.equal(
      await renderCompletedUnreadFavicon(16, {
        ImageConstructor: ImageFixture,
        documentRef,
      }),
      "data:image/png;size=16x16"
    );
    assert.equal(
      await renderCompletedUnreadFavicon(32, {
        ImageConstructor: ImageFixture,
        documentRef,
      }),
      "data:image/png;size=32x32"
    );
  } finally {
    delete globalThis.fetch;
  }
  assert.deepEqual(
    canvases.map((canvas) => [canvas.width, canvas.height]),
    [
      [16, 16],
      [32, 32],
    ]
  );
  assert.equal(decodeCount, 2);
  assert.equal(dataRequestCount, 0);
});
