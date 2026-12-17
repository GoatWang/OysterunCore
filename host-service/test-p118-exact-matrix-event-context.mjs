// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ownsFixtureRoot = !process.env.P118_FIXTURE_ROOT;
const sourceCommit =
  process.env.P118_SOURCE_COMMIT || "P118_WORKING_TREE_UNCOMMITTED";
const fixtureRoot =
  process.env.P118_FIXTURE_ROOT ||
  mkdtempSync(join(tmpdir(), "oysterun-p118-exact-context-"));
mkdirSync(fixtureRoot, { recursive: true, mode: 0o700 });
const configDir = join(fixtureRoot, "host");
const matrixDir = join(fixtureRoot, "matrix");
mkdirSync(configDir, { recursive: true, mode: 0o700 });
mkdirSync(matrixDir, { recursive: true, mode: 0o700 });
// Explicit metadata-only private fixture port; no listening Host/service.
if (!existsSync(join(configDir, "config.json"))) {
  writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 12223 }) + "\n", { mode: 0o600 });
}
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(
  matrixDir,
  "homeserver.db"
);

const importKey = `p118=${Date.now()}`;
const { writeDebugConfig } = await import(`./config.mjs?${importKey}`);
writeDebugConfig({ debug_routec_chat_liveness_diagnostics_enabled: true });
const { createRouteCMatrixRoomBinding } = await import(
  `./matrix-room-binding.mjs?${importKey}`
);
const {
  ensureRouteCMatrixRoomStorage,
  handleRouteCMatrixStorageRequest,
  runRouteCMatrixStorageWriteBatch,
} = await import(`./routec-matrix-storage-adapter.mjs?${importKey}`);
const { readMatrixTranscriptContext } = await import(
  `./matrix-transcript-read-adapter.mjs?${importKey}`
);
const { dispatchProductCommand } = await import(
  `./cli/product-cli.mjs?${importKey}`
);

// P702 verifies a loopback Host through its listener binding. This test checks the request each command sends, not
// the Host route, so it uses the CLI's in-process route seam (argv and the environment cannot reach it) to send the
// request to the given origin through the fake fetch.
const viaFetchRoute = {
  route: (spec, { fetchFn }) => ({ hostId: null, permanent: spec.origin, request: (path, init) => fetchFn(spec.origin + path, { ...init, redirect: "error" }) }),
};

const FIXTURE_EVENT_COUNT = 5250;
const FIXTURE_ANCHOR_INDEX = 5100;
const FIXTURE_RADIUS = 4;
const fixtureSessionId = "p118-fixture-l-session";
const fixtureAgentId = "p118-fixture-l-agent";
const binding = createRouteCMatrixRoomBinding({
  session: {
    id: fixtureSessionId,
    sessionName: "P118 Fixture L",
    provider: "debug-fixture",
  },
  agentId: fixtureAgentId,
});
ensureRouteCMatrixRoomStorage({ binding });

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

async function writeFixtureMessage(index) {
  const txnId = `p118-fixture-l-${String(index).padStart(5, "0")}`;
  const marker = `P118_FIXTURE_L_${String(index).padStart(5, "0")}`;
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(
    binding.matrix_room_id
  )}/send/m.room.message/${encodeURIComponent(txnId)}`;
  const result = await handleRouteCMatrixStorageRequest({
    req: { method: "PUT" },
    path,
    url: new URL(`http://routec.test${path}`),
    body: {
      msgtype: "m.text",
      body: marker,
      "org.oysterun.semantic.v1": {
        semantic_type: "message.user",
        semantic_category: "message.user",
        body: marker,
        text: marker,
        summary: marker,
      },
    },
    binding,
  });
  assert.equal(result.status, 200);
  assert.equal(typeof result.body.event_id, "string");
  return result.body.event_id;
}

const fixtureManifestPath = join(fixtureRoot, "fixture_l_private_manifest.json");
let fixtureManifest;
if (existsSync(fixtureManifestPath)) {
  fixtureManifest = JSON.parse(readFileSync(fixtureManifestPath, "utf8"));
} else {
  const eventIds = [];
  const batch = await runRouteCMatrixStorageWriteBatch(async () => {
    for (let index = 0; index < FIXTURE_EVENT_COUNT; index += 1) {
      eventIds.push(await writeFixtureMessage(index));
    }
    return { event_count: eventIds.length };
  });
  assert.equal(batch.result.event_count, FIXTURE_EVENT_COUNT);
  assert.equal(batch.durable_write_count, FIXTURE_EVENT_COUNT);
  fixtureManifest = {
    schema_version: "oysterun.p118.fixture_l.private.v1",
    source_commit: "647a3b7f0485bcf3c36650942da72df412a97819",
    session_id: fixtureSessionId,
    agent_id: fixtureAgentId,
    matrix_room_id: binding.matrix_room_id,
    event_count: eventIds.length,
    anchor_index_zero_based: FIXTURE_ANCHOR_INDEX,
    earlier_event_count: FIXTURE_ANCHOR_INDEX,
    anchor_event_id: eventIds[FIXTURE_ANCHOR_INDEX],
    expected_window_event_ids: eventIds.slice(
      FIXTURE_ANCHOR_INDEX - FIXTURE_RADIUS,
      FIXTURE_ANCHOR_INDEX + FIXTURE_RADIUS + 1
    ),
    all_event_ids: eventIds,
  };
  writeFileSync(
    fixtureManifestPath,
    `${JSON.stringify(fixtureManifest, null, 2)}\n`,
    { mode: 0o600 }
  );
}

assert.equal(fixtureManifest.event_count, FIXTURE_EVENT_COUNT);
assert.equal(fixtureManifest.earlier_event_count, FIXTURE_ANCHOR_INDEX);
assert.equal(fixtureManifest.session_id, fixtureSessionId);
assert.equal(fixtureManifest.agent_id, fixtureAgentId);
assert.equal(fixtureManifest.matrix_room_id, binding.matrix_room_id);
const anchorEventId = fixtureManifest.anchor_event_id;
assert.ok(anchorEventId.startsWith("$"));

const encodedRoomId = encodeURIComponent(binding.matrix_room_id);
const encodedEventId = encodeURIComponent(anchorEventId);
const contextPath = `/_matrix/client/v3/rooms/${encodedRoomId}/context/${encodedEventId}`;
const contextUrl = new URL(`http://routec.test${contextPath}`);
contextUrl.searchParams.set("limit", String(FIXTURE_RADIUS * 2));
const context = await handleRouteCMatrixStorageRequest({
  req: { method: "GET" },
  path: contextPath,
  url: contextUrl,
  body: null,
  binding,
});
assert.equal(context.status, 200);
assert.equal(context.body.event.event_id, anchorEventId);
assert.deepEqual(
  context.body.events_before.map((event) => event.event_id),
  fixtureManifest.expected_window_event_ids.slice(0, FIXTURE_RADIUS).reverse()
);
assert.deepEqual(
  context.body.events_after.map((event) => event.event_id),
  fixtureManifest.expected_window_event_ids.slice(FIXTURE_RADIUS + 1)
);
assert.equal(
  [
    ...context.body.events_before,
    context.body.event,
    ...context.body.events_after,
  ].filter((event) => event.event_id === anchorEventId).length,
  1
);
assert.equal(
  context.body.routec_context_focus_proof
    ?.host_session_room_binding_preserved,
  true
);
assert.equal(
  context.body.routec_context_focus_proof?.p131_projection_boundary_preserved,
  true
);
assert.deepEqual(
  context.body.routec_context_focus_proof?.exact_sqlite_query_shape,
  {
    bound_room_lookup: 1,
    target_event_lookup: 1,
    before_window_lookup: 1,
    after_window_lookup: 1,
    query_count_independent_of_room_size: true,
    full_room_reconstruction_used: false,
    global_room_iteration_used: false,
    sequential_messages_pagination_used: false,
  }
);

function exactProductBody({ eventId, before, after }) {
  const exact = readMatrixTranscriptContext({
    binding,
    eventId,
    before,
    after,
  });
  const targetFound = exact !== null;
  const messagesBefore = exact?.messages_before || [];
  const messagesAfter = exact?.messages_after || [];
  return {
    status: targetFound
      ? "chat_messages_around"
      : "chat_messages_around_not_found",
    session_id: fixtureSessionId,
    session_ref: null,
    agent_id: fixtureAgentId,
    matrix_room_id: binding.matrix_room_id,
    target_event_id: eventId,
    target_identity_kind: "matrix_server_event_id",
    target_found: targetFound,
    before,
    after,
    target_message: exact?.target_message || null,
    messages_before: messagesBefore,
    messages_after: messagesAfter,
    messages: exact?.messages || [],
    committed_transcript_truth: "matrix_room_timeline",
    matrix_product_transcript_truth: true,
    host_db_transcript_product_truth: false,
    legacy_transcript_search_used: false,
    legacy_transcript_search_endpoint_used: false,
    cross_session_search: false,
    context_surface: "session_messages_matrix_current_session",
    lookup_strategy: "matrix_event_context",
    direct_event_lookup: true,
    product_endpoint: "/session/messages-around",
    matrix_context_authority: "host_owned",
    returned_before: messagesBefore.length,
    returned_after: messagesAfter.length,
    window_complete_before: exact?.context.window_complete_before || false,
    window_complete_after: exact?.context.window_complete_after || false,
    context_scan: {
      endpoint: "/session/messages-around",
      page_limit: null,
      max_pages: 0,
      scanned_pages: 0,
      scanned_messages: 0,
      bounded_scan_exhausted: false,
      returned_before: messagesBefore.length,
      returned_after: messagesAfter.length,
      window_complete_before: exact?.context.window_complete_before || false,
      window_complete_after: exact?.context.window_complete_after || false,
      lookup_strategy: "matrix_event_context",
      direct_event_lookup: true,
      sequential_page_scan_used: false,
    },
  };
}

const cliRequests = [];
const exactFetch = async (rawUrl) => {
  const url = new URL(rawUrl);
  cliRequests.push(url.toString());
  assert.equal(url.pathname, "/session/messages-around");
  assert.equal(url.searchParams.get("session_id"), fixtureSessionId);
  assert.equal(url.searchParams.get("agent_id"), fixtureAgentId);
  assert.equal(url.searchParams.has("after_seq"), false);
  assert.equal(url.searchParams.has("limit"), false);
  const eventId = url.searchParams.get("event_id");
  if (!eventId.startsWith("$")) {
    return response(422, {
      error: "Exact context requires a committed Matrix server event ID",
      reason: "unsupported_event_identity",
    });
  }
  return response(
    200,
    exactProductBody({
      eventId,
      before: Number(url.searchParams.get("before")),
      after: Number(url.searchParams.get("after")),
    })
  );
};

async function dispatchAround(overrides = {}) {
  const hasIdentityOverride = [
    "eventId",
    "matrixEventId",
    "messageId",
    "id",
  ].some((key) => Object.prototype.hasOwnProperty.call(overrides, key));
  return dispatchProductCommand({
    module: "chat",
    action: "messages-around",
    rest: [],
    options: {
      host: "http://127.0.0.1:39118",
      token: "p118-redacted-dashboard-token",
      sessionId: fixtureSessionId,
      agentId: fixtureAgentId,
      ...(hasIdentityOverride ? {} : { eventId: anchorEventId }),
      before: String(FIXTURE_RADIUS),
      after: String(FIXTURE_RADIUS),
      ...overrides,
    },
    env: {},
    transport: viaFetchRoute,
    fetchFn: exactFetch,
  });
}

const exactResult = await dispatchAround();
assert.equal(cliRequests.length, 1);
assert.equal(exactResult.status, "chat_messages_around");
assert.equal(exactResult.target_found, true);
assert.equal(exactResult.target_message.matrix_event_id, anchorEventId);
assert.deepEqual(
  exactResult.messages.map((message) => message.matrix_event_id),
  fixtureManifest.expected_window_event_ids
);
assert.equal(
  exactResult.messages.filter(
    (message) => message.matrix_event_id === anchorEventId
  ).length,
  1
);
assert.equal(exactResult.lookup_strategy, "matrix_event_context");
assert.equal(exactResult.direct_event_lookup, true);
assert.equal(exactResult.product_endpoint, "/session/messages-around");
assert.equal(exactResult.context_scan.scanned_pages, 0);
assert.equal(exactResult.context_scan.scanned_messages, 0);
assert.equal(exactResult.context_scan.bounded_scan_exhausted, false);

for (const [before, after, expectedCount] of [
  [0, 0, 1],
  [5, 5, 11],
  [25, 25, 51],
  [25, 0, 26],
  [0, 25, 26],
]) {
  const exact = readMatrixTranscriptContext({
    binding,
    eventId: anchorEventId,
    before,
    after,
  });
  assert.equal(exact.messages.length, expectedCount);
  assert.equal(exact.messages_before.length, before);
  assert.equal(exact.messages_after.length, after);
  assert.equal(exact.context.window_complete_before, true);
  assert.equal(exact.context.window_complete_after, true);
  assert.equal(
    exact.messages.filter(
      (message) => message.matrix_event_id === anchorEventId
    ).length,
    1
  );
  assert.deepEqual(
    exact.messages.map((message) => message.seq),
    exact.messages.map((message) => message.seq).slice().sort((a, b) => a - b)
  );
}

const firstContext = readMatrixTranscriptContext({
  binding,
  eventId: fixtureManifest.all_event_ids[0],
  before: 25,
  after: 5,
});
assert.equal(firstContext.messages_before.length, 0);
assert.equal(firstContext.context.window_complete_before, false);
assert.equal(firstContext.messages_after.length, 5);
const lastContext = readMatrixTranscriptContext({
  binding,
  eventId: fixtureManifest.all_event_ids.at(-1),
  before: 5,
  after: 25,
});
assert.equal(lastContext.messages_before.length, 5);
assert.equal(lastContext.messages_after.length, 0);
assert.equal(lastContext.context.window_complete_after, false);
assert.throws(
  () =>
    readMatrixTranscriptContext({
      binding,
      eventId: anchorEventId,
      before: 26,
      after: 0,
    }),
  /before must be an integer from 0 to 25/
);
const injectedStorageFailure = Object.assign(
  new Error("P118 injected storage unavailable"),
  { code: "P118_STORAGE_UNAVAILABLE" }
);
assert.throws(
  () =>
    readMatrixTranscriptContext({
      binding,
      eventId: anchorEventId,
      before: 4,
      after: 4,
      readContext: () => {
        throw injectedStorageFailure;
      },
    }),
  (error) => error === injectedStorageFailure
);
assert.throws(
  () =>
    readMatrixTranscriptContext({
      binding,
      eventId: anchorEventId,
      before: 4,
      after: 4,
      readContext: () => ({
        event: { event_id: "$wrong-projected-target" },
        events_before: [],
        events_after: [],
      }),
    }),
  (error) => error?.code === "MATRIX_CONTEXT_PROJECTION_INVALID"
);
assert.equal(
  readMatrixTranscriptContext({
    binding,
    eventId: anchorEventId,
    before: 4,
    after: 4,
  }).messages.filter((message) => message.matrix_event_id === anchorEventId)
    .length,
  1
);
const requestsBeforeInvalidCliRadius = cliRequests.length;
await assert.rejects(() => dispatchAround({ before: "26" }), /between 0 and 25/);
assert.equal(cliRequests.length, requestsBeforeInvalidCliRadius);

const missingEventId = "$p118_exact_missing_event";
const missingResult = await dispatchAround({ eventId: missingEventId });
assert.equal(missingResult.status, "chat_messages_around_not_found");
assert.equal(missingResult.target_found, false);
assert.equal(missingResult.target_message, null);
assert.deepEqual(missingResult.messages, []);
assert.equal(missingResult.context_scan.bounded_scan_exhausted, false);

const isolationBinding = createRouteCMatrixRoomBinding({
  session: {
    id: "p118-fixture-i-session-b",
    sessionName: "P118 Fixture I B",
    provider: "debug-fixture",
  },
  agentId: "p118-fixture-i-agent-b",
});
ensureRouteCMatrixRoomStorage({ binding: isolationBinding });
assert.equal(
  readMatrixTranscriptContext({
    binding: isolationBinding,
    eventId: anchorEventId,
    before: 4,
    after: 4,
  }),
  null
);

for (const alias of ["eventId", "matrixEventId", "messageId", "id"]) {
  const aliasResult = await dispatchAround({ [alias]: anchorEventId });
  assert.equal(aliasResult.target_event_id, anchorEventId);
  assert.equal(aliasResult.target_found, true);
}
await assert.rejects(
  () => dispatchAround({ eventId: "local-echo-p118" }),
  /unsupported_event_identity/
);
assert.ok(cliRequests.every((rawUrl) => !rawUrl.includes("/session/messages?")));
assert.ok(
  cliRequests.every(
    (rawUrl) =>
      !rawUrl.includes("/session/transcript/search") &&
      !rawUrl.includes("/sessions/search")
  )
);

console.log(
  JSON.stringify(
    {
      schema_version: "oysterun.p118.focused_acceptance_receipt.v1",
      source_commit: sourceCommit,
      fixture: {
        family: "L",
        session_id_hash: sha256(fixtureSessionId),
        room_id_hash: sha256(binding.matrix_room_id),
        event_count: fixtureManifest.event_count,
        anchor_index_zero_based: FIXTURE_ANCHOR_INDEX,
        earlier_event_count: FIXTURE_ANCHOR_INDEX,
        anchor_event_id: anchorEventId,
        requested_before: FIXTURE_RADIUS,
        requested_after: FIXTURE_RADIUS,
        expected_window_event_ids: fixtureManifest.expected_window_event_ids,
      },
      C01: {
        classification: "PASS",
        authority: "P154 Host-owned Matrix context",
        product_local_scan_used: false,
        exact_target_returned: context.body.event.event_id === anchorEventId,
        returned_before: context.body.events_before.length,
        returned_after: context.body.events_after.length,
        target_occurrences: 1,
        room_binding_preserved:
          context.body.routec_context_focus_proof
            ?.host_session_room_binding_preserved === true,
        projection_preserved:
          context.body.routec_context_focus_proof
            ?.p131_projection_boundary_preserved === true,
      },
      F01: {
        classification: "PASS",
        product_endpoint: exactResult.product_endpoint,
        exact_request_count: 1,
        target_found: exactResult.target_found,
        returned_before: exactResult.messages_before.length,
        returned_after: exactResult.messages_after.length,
        target_occurrences: 1,
        sequential_page_requests: 0,
        bounded_scan_exhausted: false,
      },
      F02_N01_N02_F04_N05: {
        classification: "PASS",
        radius_and_edge_matrix: true,
        invalid_radius_rejected_before_fetch: true,
        exact_missing_typed: true,
        wrong_room_non_enumerating: true,
        aliases_exact_and_url_encoded: true,
        unsupported_local_identity_typed: true,
        legacy_or_global_fallback_observed: false,
      },
      N04_X04: {
        classification: "PASS",
        storage_failure_preserved_as_operational: true,
        malformed_projection_typed: true,
        healthy_retry_target_occurrences: 1,
        exact_sqlite_query_shape:
          context.body.routec_context_focus_proof.exact_sqlite_query_shape,
      },
      verdict: "P118_FOCUSED_EXACT_CONTEXT_PASS",
    },
    null,
    2
  )
);
if (ownsFixtureRoot) {
  rmSync(fixtureRoot, { recursive: true, force: true });
}
