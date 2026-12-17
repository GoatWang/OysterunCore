// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildActionableOutboxSnapshot,
  buildSessionLifecycleRevision,
  paginateOutboxDiagnostics,
  pruneTerminalOutboxHistory,
} from "./session-lifecycle-snapshot.mjs";

const root = dirname(fileURLToPath(import.meta.url));

function deliveryProof(seed) {
  return {
    source_user_event_id: `$event_${seed}`,
    matrix_room_id: "!room:oysterun.local",
    provider_delivery_claimed: true,
    provider_delivery_attempted: true,
    provider_delivery_state: "committed",
    host2_intake_proof: {
      host2_intake_state: "host2_started",
      agent_turn_started: true,
      cancelable: false,
      delivery_proof_columns: {
        large_fixture: "x".repeat(7_000),
      },
    },
  };
}

function outboxMessage(index, state = "completed") {
  return {
    id: `message-${index}`,
    sequence: index,
    userId: "owner",
    nickname: "Owner",
    rawText: `message ${index}`,
    state,
    createdAt: "2026-07-30T00:00:00.000Z",
    completedAt:
      state === "completed" ? "2026-07-30T00:00:01.000Z" : null,
    routeCMatrixDelivery: deliveryProof(index),
  };
}

const serialization = {
  canonicalDeliveryState: (state) =>
    state === "completed" ? "committed" : state,
  canRetry: (state) => ["failed", "ambiguous", "stalled"].includes(state),
  canSkip: (state) => ["ambiguous", "stalled"].includes(state),
};

test("hot lifecycle outbox excludes completed history and strips full proof", () => {
  const outbox = Array.from({ length: 1_000 }, (_, index) =>
    outboxMessage(index)
  );
  outbox.push(outboxMessage(1_001, "running"));

  const actionable = buildActionableOutboxSnapshot(outbox, serialization);
  assert.equal(actionable.length, 1);
  assert.equal(actionable[0].message_id, "message-1001");
  assert.equal(
    Object.hasOwn(
      actionable[0].routec_matrix_delivery.host2_intake_proof,
      "delivery_proof_columns"
    ),
    false
  );

  const payload = {
    schema_version: "routec.session_lifecycle_snapshot.v2",
    session_id: "session-a",
    latest_committed_seq: 1_000,
    actionable_outbox: actionable,
    outbox: actionable,
    provider_lifecycle: {
      schema_version: "routec.provider_lifecycle.v1",
      state: "running",
      active: true,
    },
  };
  assert.ok(
    Buffer.byteLength(JSON.stringify(payload)) <= 4_096,
    "standard hot lifecycle fixture must remain within 4 KB"
  );
});

test("completed history does not change the hot lifecycle revision", () => {
  const active = outboxMessage(10, "running");
  const first = buildActionableOutboxSnapshot([active], serialization);
  const second = buildActionableOutboxSnapshot(
    [
      ...Array.from({ length: 1_000 }, (_, index) => outboxMessage(index)),
      active,
    ],
    serialization
  );
  const base = {
    schema_version: "routec.session_lifecycle_snapshot.v2",
    session_id: "session-a",
    latest_committed_seq: 10,
  };
  assert.equal(
    buildSessionLifecycleRevision({ ...base, actionable_outbox: first }),
    buildSessionLifecycleRevision({ ...base, actionable_outbox: second })
  );
  assert.notEqual(
    buildSessionLifecycleRevision({ ...base, actionable_outbox: first }),
    buildSessionLifecycleRevision({
      ...base,
      actionable_outbox: buildActionableOutboxSnapshot(
        [{ ...active, state: "failed" }],
        serialization
      ),
    })
  );
});

test("transcript progress does not change the hot lifecycle revision", () => {
  const lifecycleState = {
    schema_version: "routec.session_lifecycle_snapshot.v2",
    session_id: "session-a",
    provider_lifecycle: {
      schema_version: "routec.provider_lifecycle.v1",
      state: "running",
      active: true,
    },
    actionable_outbox: buildActionableOutboxSnapshot(
      [outboxMessage(10, "running")],
      serialization
    ),
  };
  assert.equal(
    buildSessionLifecycleRevision({
      ...lifecycleState,
      latest_committed_seq: 10,
      matrix_transcript_read: {
        committed_transcript_truth: "matrix_room_timeline",
      },
    }),
    buildSessionLifecycleRevision({
      ...lifecycleState,
      latest_committed_seq: 1_000,
      matrix_transcript_read: {
        committed_transcript_truth: "matrix_room_timeline",
        preview_read_only: true,
      },
    })
  );
});

test("delivery diagnostics retain full proof with bounded pagination", () => {
  const outbox = Array.from({ length: 125 }, (_, index) =>
    outboxMessage(index)
  );
  const serialize = (row) => ({
    message_id: row.id,
    routec_matrix_delivery: row.routeCMatrixDelivery,
  });
  const page = paginateOutboxDiagnostics(outbox, {
    limit: 20,
    serialize,
  });
  assert.equal(page.items.length, 20);
  assert.equal(page.has_more, true);
  assert.equal(page.next_before, "105");
  assert.equal(
    page.items[0].routec_matrix_delivery.host2_intake_proof
      .delivery_proof_columns.large_fixture.length,
    7_000
  );

  const exact = paginateOutboxDiagnostics(outbox, {
    messageId: "message-3",
    serialize,
  });
  assert.equal(exact.items.length, 1);
  assert.equal(exact.items[0].message_id, "message-3");
});

test("live outbox retains actionable rows and only the latest terminal history", () => {
  const actionable = outboxMessage(1_000, "failed");
  const outbox = [
    ...Array.from({ length: 300 }, (_, index) => outboxMessage(index)),
    actionable,
  ];
  assert.equal(pruneTerminalOutboxHistory(outbox), 44);
  assert.equal(outbox.length, 257);
  assert.equal(outbox[0].id, "message-44");
  assert.equal(outbox.at(-1), actionable);
});

test("Host and web-chat expose the revisioned lifecycle contract", () => {
  const serverSource = readFileSync(join(root, "server.mjs"), "utf8");
  const clientSource = readFileSync(
    join(
      root,
      "../dev/client/web-chat/src/oysterun/OysterunHostClient.ts"
    ),
    "utf8"
  );
  const cacheSource = readFileSync(
    join(
      root,
      "../dev/client/web-chat/src/oysterun/OysterunMessageLifecycleCache.ts"
    ),
    "utf8"
  );
  assert.match(serverSource, /routec\.session_lifecycle_snapshot\.v2/);
  const statusRouteStart = serverSource.indexOf('path === "/session/status"');
  const statusRouteEnd = serverSource.indexOf(
    '// ── PATCH /session/profile-config',
    statusRouteStart
  );
  const statusRoute = serverSource.slice(statusRouteStart, statusRouteEnd);
  assert.match(
    statusRoute,
    /sessionManager\.getRouteCProviderLifecycle\(/,
    "session/status must project the canonical SessionManager lifecycle"
  );
  assert.match(
    statusRoute,
    /provider_lifecycle: providerLifecycle/,
    "session/status must expose the canonical lifecycle object"
  );
  assert.match(
    statusRoute,
    /status_observed_at: new Date\(\)\.toISOString\(\)/,
    "session/status must expose current observation time"
  );
  assert.match(serverSource, /known_revision/);
  assert.match(serverSource, /\/session\/outbox-diagnostics/);
  assert.match(clientSource, /params\.set\('known_revision', knownRevision\)/);
  assert.match(cacheSource, /response\.unchanged === true/);
  assert.match(cacheSource, /semanticActivityRef\.current/);
  assert.match(cacheSource, /semanticPollingWakeKeyRef/);
  assert.match(cacheSource, /optimisticPollingWakeKeyRef/);
  assert.equal(
    (
      cacheSource.match(
        /\[room\.roomId, routeCChatShell, routeCSessionId, semanticActivity\]/g
      ) || []
    ).length,
    1,
    "semantic timeline updates may update the ref but must not restart the polling effect"
  );
  assert.match(
    cacheSource,
    /document\.removeEventListener\('visibilitychange', handleVisibilityChange\);\s+\};\s+\}, \[\s+lifecyclePollingWakeVersion,\s+room\.roomId,\s+routeCChatShell,\s+routeCSessionId,\s+\]\);/
  );
});
