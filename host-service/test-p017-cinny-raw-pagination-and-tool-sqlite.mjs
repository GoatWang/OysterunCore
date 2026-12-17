// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";

import {
  ROUTEC_LARGE_TOOL_EVENT_THRESHOLD,
  ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
  createLargeToolCallStore,
  shouldResetRouteCToolRunAfterSemanticWrite,
} from "./large-tool-call-store.mjs";
import { DebugFixtureProviderSession } from "./adapters/debug-fixture-provider-adapter.mjs";
import {
  appendRouteCViewportGeometryDiagnostic,
  areRouteCViewportGeometryDiagnosticsEnabled,
  getRouteCViewportGeometryDiagnosticPath,
} from "./routec-viewport-geometry-diagnostics.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");

function identity(overrides = {}) {
  return {
    source_host_session_id: "session-p017",
    source_matrix_room_id: "!p017:oysterun.local",
    provider_turn_id: "turn-p017",
    target_turn_id: "turn-p017",
    grouping_key: "turn-p017",
    grouping_key_kind: "provider_turn_id",
    consecutive_run_index: 1,
    storage_generation: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
    ...overrides,
  };
}

function event(index, overrides = {}) {
  return {
    provider: "codex",
    type: index === 2 ? "tool.update" : "tool.result",
    tool_call_id: "call-p017",
    tool_name: "exec_command",
    tool_content: index === 2 ? `chunk-${index}` : { status: "completed" },
    routec_matrix_delivery: {
      provider_runtime_event_index: index,
      source_user_event_id: "$owner-p017",
    },
    ...overrides,
  };
}

function register(
  store,
  { runIdentity = identity(), retainedEventId = "$matrix-first" } = {},
) {
  return store.registerToolRun({
    identity: runIdentity,
    firstRetainedMatrixEventId: retainedEventId,
    provider: "codex",
  });
}

function append(
  store,
  {
    runIdentity = identity(),
    retainedEventId = "$matrix-first",
    index,
    semanticType = index === 2 ? "tool.update" : "tool.result",
    eventOverrides = {},
  },
) {
  return store.appendToolEvent({
    identity: runIdentity,
    firstRetainedMatrixEventId: retainedEventId,
    event: event(index, eventOverrides),
    semanticType,
    toolEventIndex: index,
  });
}

assert.equal(ROUTEC_LARGE_TOOL_EVENT_THRESHOLD, 1);
assert.equal(
  shouldResetRouteCToolRunAfterSemanticWrite({
    semanticType: "session_lifecycle",
    writeResult: {
      status: "provider_semantic_matrix_event_committed",
      event_id: "$turn-completed",
    },
  }),
  true,
);
assert.equal(
  shouldResetRouteCToolRunAfterSemanticWrite({
    semanticType: "session_lifecycle",
    writeResult: {
      status: "provider_semantic_matrix_event_not_committed",
    },
  }),
  false,
);

const configDir = mkdtempSync(join(tmpdir(), "oysterun-p017-sqlite-"));
try {
  let store = createLargeToolCallStore({ configDir });
  assert.equal(
    store.getWriteGeneration(),
    ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
  );
  const registered = register(store);
  assert.equal(registered.run_state, "active");
  assert.equal(append(store, { index: 2 }).appended, true);
  assert.equal(append(store, { index: 3 }).appended, true);
  const duplicate = append(store, { index: 3 });
  assert.equal(duplicate.appended, false);
  assert.equal(duplicate.status, "tool_event_continuation_duplicate_ignored");
  assert.throws(
    () => append(store, { index: 5 }),
    /index gap.*expected 4, got 5/,
  );
  assert.throws(
    () =>
      store.resolveLargeToolRun({
        sessionId: "session-p017",
        matrixRoomId: "!p017:oysterun.local",
        retainedMatrixEventId: "$matrix-first",
      }),
    /tool storage generation must be sqlite_continuation_v1/,
  );

  const page = store.resolveLargeToolOutput({
    sessionId: "session-p017",
    matrixRoomId: "!p017:oysterun.local",
    storageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
    retainedMatrixEventId: "$matrix-first",
    page: 2,
  });
  assert.equal(page.status, "ok");
  assert.equal(page.matrix_retained_tool_event_count, 1);
  assert.equal(page.total_sqlite_tool_event_count, 2);
  assert.equal(page.total_tool_event_count, 3);
  assert.deepEqual(
    page.items.map((item) => [item.tool_event_index, item.semantic_type]),
    [
      [2, "tool.update"],
      [3, "tool.result"],
    ],
  );
  assert.equal(Object.hasOwn(page, "dbPath"), false);
  assert.equal(Object.hasOwn(page, "root"), false);
  store.close();

  store = createLargeToolCallStore({ configDir });
  const afterRestart = store.resolveLargeToolRun({
    sessionId: "session-p017",
    matrixRoomId: "!p017:oysterun.local",
    storageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
    retainedMatrixEventId: "$matrix-first",
  });
  assert.equal(afterRestart.status, "ok");
  assert.equal(afterRestart.summary.run_state, "closed");
  assert.deepEqual(
    afterRestart.continuation_records.map((item) => item.tool_event_index),
    [2, 3],
  );
  assert.equal(store.deleteSession("session-p017"), 3);
  assert.equal(
    store.resolveLargeToolRun({
      sessionId: "session-p017",
      matrixRoomId: "!p017:oysterun.local",
      storageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
      retainedMatrixEventId: "$matrix-first",
    }).status,
    "unavailable",
  );
  store.close();
} finally {
  rmSync(configDir, { recursive: true, force: true });
}

const cardinalityDir = mkdtempSync(
  join(tmpdir(), "oysterun-p017-cardinality-"),
);
try {
  const store = createLargeToolCallStore({ configDir: cardinalityDir });
  for (const totalEventCount of [1, 2, 3, 10, 11]) {
    const runIdentity = identity({
      source_host_session_id: `session-${totalEventCount}`,
      provider_turn_id: `turn-${totalEventCount}`,
      target_turn_id: `turn-${totalEventCount}`,
      grouping_key: `turn-${totalEventCount}`,
    });
    const retainedEventId = `$first-${totalEventCount}`;
    register(store, { runIdentity, retainedEventId });
    for (let index = 2; index <= totalEventCount; index += 1) {
      append(store, {
        runIdentity,
        retainedEventId,
        index,
        semanticType: index === totalEventCount ? "tool.result" : "tool.update",
        eventOverrides: { tool_call_id: `call-${totalEventCount}` },
      });
    }
    const resolved = store.resolveLargeToolRun({
      sessionId: `session-${totalEventCount}`,
      matrixRoomId: "!p017:oysterun.local",
      storageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
      retainedMatrixEventId: retainedEventId,
    });
    assert.equal(resolved.status, "ok");
    assert.equal(resolved.summary.matrix_retained_tool_event_count, 1);
    assert.equal(resolved.continuation_records.length, totalEventCount - 1);
    assert.equal(resolved.summary.total_tool_event_count, totalEventCount);
  }
  store.close();
} finally {
  rmSync(cardinalityDir, { recursive: true, force: true });
}

const legacyDir = mkdtempSync(join(tmpdir(), "oysterun-p017-legacy-"));
try {
  const legacyRunDir = join(legacyDir, "large_tool_calls", "legacy-session");
  mkdirSync(legacyRunDir, { recursive: true });
  writeFileSync(
    join(legacyRunDir, "legacy-run.index.json"),
    JSON.stringify({
      large_tool_ref: "ltc_legacy",
      source_host_session_id: "legacy-session",
      source_matrix_room_id: "!legacy:oysterun.local",
      matrix_retained_tool_event_count: 10,
      retained_matrix_event_ids: ["$legacy-first"],
    }),
  );
  writeFileSync(
    join(legacyRunDir, "legacy-run.jsonl"),
    `${JSON.stringify({ tool_event_index: 11, semantic_type: "tool.result" })}\n`,
  );
  const store = createLargeToolCallStore({ configDir: legacyDir });
  assert.equal(store.getSchemaStatus().legacy_jsonl_import, "disabled");
  assert.equal(
    store.resolveLargeToolRun({
      sessionId: "legacy-session",
      matrixRoomId: "!legacy:oysterun.local",
      storageGeneration: ROUTEC_TOOL_STORAGE_GENERATION_SQLITE,
      retainedMatrixEventId: "$legacy-first",
    }).status,
    "unavailable",
  );
  const db = new Database(join(legacyDir, "routec-tool-events.sqlite"), {
    readonly: true,
  });
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM tool_runs").get().count,
    0,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM tool_event_continuations").get()
      .count,
    0,
  );
  db.close();
  store.close();
} finally {
  rmSync(legacyDir, { recursive: true, force: true });
}

function createDraftV1Database(configDir) {
  const db = new Database(join(configDir, "routec-tool-events.sqlite"));
  db.exec(`
    CREATE TABLE tool_event_store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO tool_event_store_meta VALUES ('schema_name', 'routec.tool_event_continuation_sqlite.v1');
    INSERT INTO tool_event_store_meta VALUES ('schema_version', '1');
    CREATE TABLE tool_event_continuations (
      run_ref TEXT NOT NULL,
      tool_event_index INTEGER NOT NULL,
      event_key TEXT NOT NULL
    );
    INSERT INTO tool_event_continuations VALUES ('legacy-imported-run', 11, 'legacy-event');
  `);
  db.close();
}

const cutoverDir = mkdtempSync(join(tmpdir(), "oysterun-p017-cutover-"));
try {
  createDraftV1Database(cutoverDir);
  const store = createLargeToolCallStore({ configDir: cutoverDir });
  assert.equal(store.getSchemaStatus().recovery_table_present, true);
  const db = new Database(join(cutoverDir, "routec-tool-events.sqlite"), {
    readonly: true,
  });
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM tool_event_continuations_recovery_v1",
      )
      .get().count,
    1,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM tool_event_continuations").get()
      .count,
    0,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM tool_runs").get().count,
    0,
  );
  const groupingIndex = db
    .prepare("PRAGMA index_list(tool_runs)")
    .all()
    .find((row) => row.name === "idx_tool_runs_grouping");
  assert.equal(groupingIndex.unique, 1);
  assert.deepEqual(
    db
      .prepare("PRAGMA index_info(idx_tool_runs_grouping)")
      .all()
      .map((row) => row.name),
    [
      "storage_generation",
      "source_host_session_id",
      "source_matrix_room_id",
      "grouping_key_kind",
      "grouping_key",
      "consecutive_run_index",
    ],
  );
  const completedAt = db
    .prepare(
      "SELECT value FROM tool_event_store_meta WHERE key = 'cutover_completed_at'",
    )
    .get().value;
  db.close();
  store.close();
  const second = createLargeToolCallStore({ configDir: cutoverDir });
  assert.equal(second.getSchemaStatus().schema_version, 2);
  second.close();
  const afterSecondStart = new Database(
    join(cutoverDir, "routec-tool-events.sqlite"),
    { readonly: true },
  );
  assert.equal(
    afterSecondStart
      .prepare(
        "SELECT value FROM tool_event_store_meta WHERE key = 'cutover_completed_at'",
      )
      .get().value,
    completedAt,
  );
  afterSecondStart.close();
} finally {
  rmSync(cutoverDir, { recursive: true, force: true });
}

const rollbackDir = mkdtempSync(join(tmpdir(), "oysterun-p017-rollback-"));
try {
  createDraftV1Database(rollbackDir);
  assert.throws(
    () =>
      createLargeToolCallStore({
        configDir: rollbackDir,
        onBeforeMigrationCommit: () => {
          throw new Error("injected migration interruption");
        },
      }),
    /injected migration interruption/,
  );
  const db = new Database(join(rollbackDir, "routec-tool-events.sqlite"), {
    readonly: true,
  });
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name),
  );
  assert(tables.has("tool_event_continuations"));
  assert.equal(tables.has("tool_event_continuations_recovery_v1"), false);
  assert.equal(
    db
      .prepare(
        "SELECT value FROM tool_event_store_meta WHERE key = 'schema_version'",
      )
      .get().value,
    "1",
  );
  db.close();
  const recovered = createLargeToolCallStore({ configDir: rollbackDir });
  recovered.close();
} finally {
  rmSync(rollbackDir, { recursive: true, force: true });
}

const roomTimelineSource = readFileSync(
  join(repoRoot, "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"),
  "utf8",
);
const serverSource = readFileSync(join(__dirname, "server.mjs"), "utf8");
const storeSource = readFileSync(
  join(__dirname, "large-tool-call-store.mjs"),
  "utf8",
);
const matrixFacadeSource = readFileSync(
  join(__dirname, "matrix-facade.mjs"),
  "utf8",
);
const matrixWriterSource = readFileSync(
  join(__dirname, "matrix-event-writer.mjs"),
  "utf8",
);
const matrixStorageAdapterSource = readFileSync(
  join(__dirname, "routec-matrix-storage-adapter.mjs"),
  "utf8",
);
const semanticRendererSource = readFileSync(
  join(
    repoRoot,
    "dev/client/web-chat/src/oysterun/OysterunSemanticRenderer.tsx",
  ),
  "utf8",
);
const hostClientSource = readFileSync(
  join(repoRoot, "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"),
  "utf8",
);
const clientRootSource = readFileSync(
  join(repoRoot, "dev/client/web-chat/src/app/pages/client/ClientRoot.tsx"),
  "utf8",
);
const clientLayoutSource = readFileSync(
  join(repoRoot, "dev/client/web-chat/src/app/pages/client/ClientLayout.tsx"),
  "utf8",
);
const routeCRoomEntrySource = readFileSync(
  join(repoRoot, "dev/client/web-chat/src/app/pages/client/RouteCRoomEntry.ts"),
  "utf8",
);

for (const removedAuthority of [
  "RouteCDisplayTimelineModel",
  "compressed_tool_group",
  "displayIndexByEventId",
  "rawEventIndexToDisplayIndex",
  "remoteForwardUserIntentKey",
  "routeCViewportController",
]) {
  assert.equal(roomTimelineSource.includes(removedAuthority), false);
}
assert(roomTimelineSource.includes("getEventIdAbsoluteIndex"));
assert(
  roomTimelineSource.includes(
    "visibleEventIndexes.map(renderRawTimelineEvent)",
  ),
);
// be601249b keys each raw row by messageRenderKey so a local echo keeps its row.
assert(
  roomTimelineSource.includes(
    "<React.Fragment key={messageRenderKey(mEvent, routeCChatShell && mEvent.getType() === MessageEvent.RoomMessage)}>",
  ),
);
assert(
  roomTimelineSource.includes(
    "!routeCChatShell &&\n            !canPaginateBack &&",
  ),
);
assert(roomTimelineSource.includes("getRouteCProductVisibleEventCount"));
assert(roomTimelineSource.includes("routeCProductVisibleEventCount === 0"));
assert(
  roomTimelineSource.includes(
    "data-oysterun-routec-product-visible-event-count",
  ),
);
const liveEventArrivalStart = roomTimelineSource.indexOf(
  "useLiveEventArrive(\n    room",
);
const liveEventArrivalEnd = roomTimelineSource.indexOf(
  "const handleOpenEvent",
  liveEventArrivalStart,
);
assert(
  liveEventArrivalStart > 0 && liveEventArrivalEnd > liveEventArrivalStart,
);
const liveEventArrivalSource = roomTimelineSource.slice(
  liveEventArrivalStart,
  liveEventArrivalEnd,
);
assert.equal(
  liveEventArrivalSource.includes("scrollToBottomRef.current.count += 1"),
  false,
);
assert(
  liveEventArrivalSource.includes(
    "routeCLiveBottomTransactionRef.current = transaction",
  ),
);
assert(roomTimelineSource.includes("live_bottom_transaction_committed"));
assert(roomTimelineSource.includes("const behavior = 'instant';"));
assert(
  roomTimelineSource.includes(
    "scrollToBottomRef.current.smooth = false;\n      scrollToBottom(committedScrollElement, behavior);",
  ),
);
assert(clientRootSource.includes("const routeCRoomEntryPending ="));
assert(clientRootSource.includes("loading || !mx || routeCRoomEntryPending"));
assert(clientRootSource.includes("isRouteCRoomEntryTimelineUsable"));
assert(clientRootSource.includes("function RouteCRoomEntryTimelineBoundary"));
assert(clientRootSource.includes("RoomEvent.TimelineReset"));
assert(clientRootSource.includes("RoomEvent.TimelineRefresh"));
assert(
  clientRootSource.includes("liveTimelineRef.current === nextLiveTimeline"),
);
assert(clientLayoutSource.includes("isRouteCRoomEntryTimelineUsable"));
assert(routeCRoomEntrySource.includes("room.getUnfilteredTimelineSet()"));
assert(
  routeCRoomEntrySource.includes("liveTimeline.getRoomId() === matrixRoomId"),
);
assert(
  matrixStorageAdapterSource.includes(
    "const prevBatch = clientTimelineEvents.length > 0",
  ),
);
assert(
  matrixStorageAdapterSource.includes(
    "...(prevBatch ? { prev_batch: prevBatch } : {})",
  ),
);

assert(serverSource.includes("largeToolCallStore.registerToolRun"));
assert(serverSource.includes("largeToolCallStore.appendToolEvent"));
assert(
  serverSource.includes("tool_storage_generation: state.storageGeneration"),
);
assert(serverSource.includes("function routeCP82SemanticMatrixEventCommitted"));
assert(
  serverSource.includes(
    "const matchingEntries = [...routeCP82LargeToolRunStates.entries()]",
  ),
);
assert(serverSource.includes("state.sessionId === sessionId"));
assert(serverSource.includes("state.matrixRoomId === matrixRoomId"));
assert(
  serverSource.includes(
    'result?.status === "provider_semantic_matrix_event_committed"',
  ),
);
assert.equal(
  serverSource.includes(
    "result?.semantic_matrix_event_committed === true && result?.event_id",
  ),
  false,
);
assert.equal(serverSource.includes("routeCP82WriteNoticeIfNeeded"), false);
assert.equal(serverSource.includes("routeCP82BuildNoticeEvent"), false);
assert.equal(serverSource.includes("tool_event_count_label: ROUTEC"), false);
assert(serverSource.includes("actual_storage_generation"));
assert(
  serverSource.includes("legacy_jsonl_read_only_migration_fallback: false"),
);
assert(storeSource.includes("CREATE TABLE IF NOT EXISTS tool_runs"));
assert(
  storeSource.includes("CREATE TABLE IF NOT EXISTS tool_event_continuations"),
);
assert(storeSource.includes('setMeta.run("legacy_jsonl_import", "disabled")'));
assert.equal(storeSource.includes("readFileSync"), false);
assert.equal(storeSource.includes("large_tool_calls"), false);
assert(matrixFacadeSource.includes("tool_storage_generation:"));
assert(matrixWriterSource.includes("correlation.tool_storage_generation"));
assert(
  semanticRendererSource.includes(
    "toolStorageGeneration === OYSTERUN_TOOL_STORAGE_GENERATION_SQLITE",
  ),
);
assert(semanticRendererSource.includes("const toolEventDetailRequestKey ="));
assert(semanticRendererSource.includes("activeToolEventDetailRequestKeyRef"));
assert(semanticRendererSource.includes("toolEventDetailResponseCacheRef"));
assert(semanticRendererSource.includes("toolEventDetailRequestCacheRef"));
assert(
  semanticRendererSource.includes(
    "activeToolEventDetailRequestKeyRef.current !== toolEventDetailRequestKey",
  ),
);
assert.equal(
  semanticRendererSource.includes(
    "[canLoadToolEventDetail, retainedIdentity, toolEventDetailPage]",
  ),
  false,
);
assert(
  hostClientSource.includes(
    "params.set('tool_storage_generation', toolStorageGeneration)",
  ),
);

const liveTailSession = new DebugFixtureProviderSession({
  id: "p017-live-tail",
  cwd: "/tmp/p017-live-tail",
  agentId: "p017-live-tail-agent",
  model: "0.5s",
});
liveTailSession.clearTimers();
const liveTailSchedule = [];
const liveTailEmitted = [];
liveTailSession.queueTimer = (callback, delayMs) => {
  liveTailSchedule.push({ callback, delayMs });
  return null;
};
liveTailSession.on("event", (event) => liveTailEmitted.push(event));
liveTailSession.send({
  rawText: "P017_LIVE_TAIL_3S",
  text: "P017_LIVE_TAIL_3S",
});
assert.equal(liveTailSchedule.length, 22);
assert.deepEqual(
  liveTailSchedule.slice(1, 21).map((entry) => entry.delayMs),
  Array.from({ length: 20 }, (_, index) => (index + 1) * 3_000),
);
assert.equal(liveTailSchedule[21].delayMs, 63_000);
for (const entry of [...liveTailSchedule].sort(
  (a, b) => a.delayMs - b.delayMs,
)) {
  entry.callback();
}
const liveTailMessages = liveTailEmitted.filter(
  (event) => event.type === "message.assistant",
);
assert.equal(liveTailMessages.length, 20);
assert.deepEqual(
  liveTailMessages.map((event) => event.p017_live_tail_sequence),
  Array.from({ length: 20 }, (_, index) => index + 1),
);
assert(
  liveTailMessages.every(
    (event) =>
      event.debug_fixture_pattern_id === "P017_LIVE_TAIL_3S" &&
      event.p017_live_tail_interval_ms === 3_000 &&
      event.delta === false,
  ),
);
assert.equal(liveTailEmitted.at(-1)?.type, "turn.completed");
assert.equal(liveTailEmitted.at(-1)?.status, "completed");

const viewportDiagnosticDir = mkdtempSync(
  join(tmpdir(), "oysterun-p017-viewport-diagnostic-"),
);
try {
  const disabledConfig = {
    debug_host_artifact_writes_enabled: true,
    debug_routec_viewport_geometry_diagnostics_enabled: false,
  };
  assert.equal(
    areRouteCViewportGeometryDiagnosticsEnabled(disabledConfig),
    false,
  );
  const diagnosticPath = getRouteCViewportGeometryDiagnosticPath(
    viewportDiagnosticDir,
  );
  assert.equal(
    appendRouteCViewportGeometryDiagnostic({
      hostSessionId: "session-p017",
      matrixRoomId: "!p017:oysterun.local",
      sample: { trigger: "disabled" },
      config: disabledConfig,
      configDir: viewportDiagnosticDir,
    }).written,
    false,
  );
  assert.equal(existsSync(diagnosticPath), false);

  const enabledConfig = {
    debug_host_artifact_writes_enabled: true,
    debug_routec_viewport_geometry_diagnostics_enabled: true,
    debug_routec_facade_transcript_max_bytes: 262_144,
    debug_routec_facade_transcript_max_files: 3,
  };
  assert.equal(
    areRouteCViewportGeometryDiagnosticsEnabled(enabledConfig),
    true,
  );
  const diagnosticResult = appendRouteCViewportGeometryDiagnostic({
    hostSessionId: "session-p017",
    matrixRoomId: "!p017:oysterun.local",
    sample: {
      trigger: "live_event_raf_2",
      scroll_top: 120.125,
      distance_from_bottom: 0,
      at_bottom: true,
      live_bottom_transaction_phase: "committed",
      live_bottom_transaction_revision: 3,
      live_bottom_transaction_event_id: "$event-p017",
      live_bottom_previous_max_scroll_top: 805,
      live_bottom_current_max_scroll_top: 625,
      live_bottom_transaction_behavior: "instant",
      ignored_message_body: "must not be stored",
    },
    config: enabledConfig,
    configDir: viewportDiagnosticDir,
  });
  assert.equal(diagnosticResult.written, true);
  const diagnostic = JSON.parse(readFileSync(diagnosticPath, "utf8").trim());
  assert.equal(diagnostic.trigger, "live_event_raf_2");
  assert.equal(diagnostic.scroll_top, 120.13);
  assert.equal(diagnostic.at_bottom, true);
  assert.equal(diagnostic.live_bottom_transaction_phase, "committed");
  assert.equal(diagnostic.live_bottom_transaction_revision, 3);
  assert.equal(diagnostic.live_bottom_transaction_event_id, "$event-p017");
  assert.equal(diagnostic.live_bottom_previous_max_scroll_top, 805);
  assert.equal(diagnostic.live_bottom_current_max_scroll_top, 625);
  assert.equal(diagnostic.live_bottom_transaction_behavior, "instant");
  assert.equal(diagnostic.message_body_recorded, false);
  assert.equal(Object.hasOwn(diagnostic, "ignored_message_body"), false);
} finally {
  rmSync(viewportDiagnosticDir, { recursive: true, force: true });
}

console.log(
  "PASS P017 Cinny raw pagination and generation-gated SQLite continuation",
);
