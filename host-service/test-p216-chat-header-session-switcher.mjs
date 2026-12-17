// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  openRouteCMatrixSQLiteStore,
  readRouteCMatrixSQLiteTimelineSessionIds,
} from "./routec-matrix-sqlite-store.mjs";
import { buildSessionSwitcherRows } from "./session-switcher-projection.mjs";
import {
  assertSessionSwitcherProjection,
  deriveSessionSwitcherViewportBounds,
  hasOtherUnreadSession,
} from "../dev/client/connectivity/session-switcher-state.mjs";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const header = readFileSync(
  join(root, "dev/client/web-chat/src/app/features/room/RoomViewHeader.tsx"),
  "utf8"
);
const component = readFileSync(
  join(root, "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"),
  "utf8"
);
const styles = readFileSync(
  join(root, "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.css.ts"),
  "utf8"
);
const client = readFileSync(
  join(root, "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
  "utf8"
);
const server = readFileSync(join(root, "host-service/server.mjs"), "utf8");

assert.match(header, /routeCChatShell && oysterunSessionsPath/);
assert.match(header, /<OysterunSessionSwitcher/);
assert.doesNotMatch(header, /oysterun-routec-room-header-previous-page/);
assert.match(header, /screenSize === ScreenSize\.Mobile && !routeCChatShell/);
assert.match(
  header,
  /<BackRouteHandler>/,
  "ordinary Cinny mobile header remains unchanged"
);

// P421: the OYSTERUN block replaces the All Sessions row above Running Sessions.
const functionBlock = component.indexOf("<OysterunSidebarFunctionBlock");
const running = component.indexOf("Running Sessions</div>");
assert.ok(functionBlock >= 0 && functionBlock < running);
assert.ok(!component.includes("All Sessions"));
// P459: stopped Sessions are back as the Stopped category, not this old section.
assert.doesNotMatch(component, /History Sessions|Resuming/);
for (const state of [
  "Loading Sessions",
  "Could not load Sessions.",
  "Retry",
  "Current",
]) {
  assert.ok(component.includes(state), `missing switcher state: ${state}`);
}
for (const behavior of [
  "aria-current",
  "aria-disabled",
  "aria-modal",
  "aria-expanded",
  "event.key === 'Escape'",
  "event.key === 'Tab'",
  "focusVisibleSidebarToggle(triggerRef.current)",
  "row.session_id === currentSessionId",
  "requestGenerationRef.current !== generation",
  "onSelectSession(row.session_id)",
]) {
  assert.ok(component.includes(behavior), `missing behavior: ${behavior}`);
}
for (const runtimeLabel of [
  "if (normalized === 'debug-fixture') return 'Fake'",
  "if (normalized === 'debug-large-tool-spillover') return 'Spillover Fake'",
  "if (normalized === 'debug-p135-codex-replay') return 'P135 Codex Replay'",
]) {
  assert.ok(
    component.includes(runtimeLabel),
    `missing debug runtime switcher label: ${runtimeLabel}`
  );
}
// P400: the post-stop jump between selectRow and the context may open the
// "No sessions yet" screen; selecting a row itself never reloads the page.
assert.doesNotMatch(
  component.slice(
    component.indexOf("const selectRow"),
    component.indexOf("\n  };\n", component.indexOf("const selectRow"))
  ),
  /window\.location\.assign/
);
assert.match(styles, /width: 44/);
assert.match(styles, /height: 44/);
assert.match(styles, /width: 360/);
assert.match(styles, /width: '88vw'/);
assert.match(styles, /env\(safe-area-inset-bottom\)/);
assert.match(styles, /overscrollBehavior: 'contain'/);
assert.match(component, /css\.UnreadDot/);
assert.match(component, /css\.RuntimeDot/);
assert.match(component, /css\.AggregateDot/);

assert.match(client, /createSessionDataController/);
assert.doesNotMatch(client, /OYSTERUN_SESSION_SWITCHER_PROJECTION_MAX_AGE_MS/);
assert.match(client, /\/sessions\/previews\?include_session_switcher/);
assert.match(client, /subscribeOysterunCompletedSessionUnreadSummary/);
assert.match(client, /subscribeOysterunSessionData/);
assert.match(client, /refreshOysterunSessionMetadata/);
assert.match(client, /refreshOysterunSessionDecoration/);
assert.match(client, /new AbortController\(\)/);
assert.match(client, /5_000/);
assert.match(client, /cancelOysterunSessionSwitcherProjectionRequest/);
assert.doesNotMatch(component, /resumeOysterunHistorySession|resumeRequestRef/);
assert.doesNotMatch(component, /setInterval|setTimeout\([^)]*load/);
assert.doesNotMatch(
  component,
  /\/sessions\/matrix-transcripts|\/sessions\/history|\/sessions\?/
);

assert.match(server, /session_switcher_projection_contract/);
assert.match(server, /routec\.p217_live_session_switcher_projection\.v1/);
assert.match(server, /session_switcher_projection_batched: true/);
assert.match(server, /session_switcher_per_row_http_requests: 0/);
assert.match(server, /session_switcher_matrix_query_count/);
// P236 R4 moved the projection into its single assembly owner; the route
// delegates to it. Executable old/new response parity is covered by the route test.
assert.match(server, /sessionListProjectionService\.decorate/);
assert.match(
  readFileSync(new URL("./session-list-projection-service.mjs", import.meta.url), "utf8"),
  /has_unread_completed_message/
);
assert.match(component, /window\.visualViewport/);

const hundredHistoryRecords = Array.from({ length: 100 }, (_, index) => ({
  session_id: `history-${index + 1}`,
  agent_id: `history-agent-${index + 1}`,
  session_name: `History ${index + 1}`,
  agent_folder: `/tmp/p216-history-${index + 1}`,
  runtime: "codex",
  model: "gpt-test",
  created_at: new Date(100 - index).toISOString(),
}));
const projectedRows = buildSessionSwitcherRows({
  liveSessions: [
    {
      sessionId: "running-older",
      agentId: "running-agent-older",
      sessionName: "Running older",
      startedAt: new Date(1).toISOString(),
    },
    {
      sessionId: "running-newer",
      agentId: "running-agent-newer",
      sessionName: "Running newer",
      startedAt: new Date(2).toISOString(),
    },
  ],
  historyRecords: hundredHistoryRecords,
  previewBySessionId: new Map(),
  bindingBySessionId: new Map(),
  historySessionsWithTimeline: new Set(),
  buildResumeDisposition: () => ({
    resume_supported: false,
    resume_identity_kind: null,
    resume_unavailable_reason: "matrix_timeline_missing",
  }),
});
assert.deepEqual(
  projectedRows.slice(0, 2).map((row) => row.session_id),
  ["running-newer", "running-older"]
);
assert.equal(projectedRows.filter((row) => row.kind === "history").length, 0);
assert.equal(projectedRows.length, 2);

assert.equal(
  hasOtherUnreadSession({
    currentSessionId: "current",
    previews: [
      { session_id: "current", has_unread_completed_message: true },
      { session_id: "other", has_unread_completed_message: false },
    ],
  }),
  false
);
assert.equal(
  hasOtherUnreadSession({
    currentSessionId: "current",
    previews: [{ session_id: "other", has_unread_completed_message: true }],
  }),
  true
);

const validProjection = {
  status: "session_list_previews",
  session_switcher_projection_contract:
    "routec.p217_live_session_switcher_projection.v1",
  session_switcher_projection_batched: true,
  session_switcher_per_row_http_requests: 0,
  session_switcher_matrix_query_count: 0,
  session_count: 1,
  session_rows: [
    {
      kind: "running",
      session_id: "running-current",
      agent_id: "agent-current",
      session_name: "Current",
      agent_folder: "/tmp/p216-current",
      runtime: "codex",
      model: "gpt-test",
      started_at: new Date(0).toISOString(),
      last_active_at: new Date(1).toISOString(),
      matrix_room_id: "!p216-current:oysterun.local",
      running: true,
      resume_supported: false,
      resume_unavailable_reason: null,
    },
  ],
};
assert.equal(assertSessionSwitcherProjection(validProjection), validProjection);
for (const invalidProjection of [
  { ...validProjection, session_count: 2 },
  {
    ...validProjection,
    session_rows: [
      ...validProjection.session_rows,
      validProjection.session_rows[0],
    ],
    session_count: 2,
  },
  {
    ...validProjection,
    session_rows: [{ ...validProjection.session_rows[0], session_id: "" }],
  },
  {
    ...validProjection,
    session_rows: [
      { ...validProjection.session_rows[0], kind: "history", running: false },
    ],
  },
]) {
  assert.throws(
    () => assertSessionSwitcherProjection(invalidProjection),
    /projection is unavailable/
  );
}

assert.deepEqual(
  deriveSessionSwitcherViewportBounds({
    viewport: { offsetTop: 0, height: 844 },
    innerHeight: 844,
  }),
  { top: 56, height: 788, bottomInset: 0 }
);
assert.deepEqual(
  deriveSessionSwitcherViewportBounds({
    viewport: { offsetTop: 100, height: 400 },
    innerHeight: 844,
    bottomObstructionHeight: 72,
  }),
  { top: 100, height: 400, bottomInset: 72 }
);

const sqliteRoot = mkdtempSync(join(tmpdir(), "oysterun-p216-projection-"));
try {
  const jsonStoragePath = join(sqliteRoot, "matrix", "homeserver.json");
  mkdirSync(join(sqliteRoot, "matrix"), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  const insertRoom = db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, 'routec.v1', 'fixture', 'matrix_sender', 1, ?, 0)`
  );
  const insertEvent = db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
               ?, 'message.assistant', '', '{}', '{}')`
  );
  const roomIds = Array.from(
    { length: 100 },
    (_, index) => `!p216-history-${index + 1}:oysterun.local`
  );
  roomIds.forEach((roomId, index) => {
    insertRoom.run(
      roomId,
      `p216-history-${index + 1}`,
      `p216-agent-${index + 1}`,
      `@p216-${index + 1}:oysterun.local`,
      new Date(0).toISOString()
    );
    if (index % 2 === 0) {
      insertEvent.run(`$p216-${index + 1}`, roomId, index + 1, index + 1);
    }
  });
  const bindings = roomIds.map((roomId, index) => ({
    roomId,
    hostSessionId: `p216-history-${index + 1}`,
  }));
  const sessionsWithTimeline = readRouteCMatrixSQLiteTimelineSessionIds(db, {
    bindings,
  });
  assert.equal(sessionsWithTimeline.size, 50);
  assert.equal(sessionsWithTimeline.has("p216-history-1"), true);
  assert.equal(sessionsWithTimeline.has("p216-history-2"), false);
  assert.equal(
    readRouteCMatrixSQLiteTimelineSessionIds(db, {
      bindings: [
        {
          roomId: roomIds[0],
          hostSessionId: "p216-wrong-session",
        },
      ],
    }).size,
    0,
    "a room bound to a different Host Session must not appear resumable"
  );
  assert.throws(
    () =>
      readRouteCMatrixSQLiteTimelineSessionIds(db, {
        bindings: [
          ...bindings,
          {
            roomId: "!p216-over-bound:oysterun.local",
            hostSessionId: "p216-over-bound",
          },
        ],
      }),
    /bounded to 100 rooms/
  );
} finally {
  rmSync(sqliteRoot, { recursive: true, force: true });
}

console.log("P216 Chat header Session switcher focused contract checks passed");
