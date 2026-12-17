// P398 part B: a stopped Session's Chat opens read-only (final draft
// section 4 "唯讀時不能送訊息，也不會顯示正在輸入或已讀"). The bootstrap issues a
// read-only facade token for a stopped Session with a Chat room; the token can
// read and search its room, and every write is refused.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "oysterun-p398-readonly-"));
after(() => rmSync(root, { recursive: true, force: true }));
for (const key of Object.keys(process.env)) if (key.startsWith("OYSTERUN_")) delete process.env[key];
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix", "homeserver.db");
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.OYSTERUN_CONFIG_DIR, "config.json"), JSON.stringify({ port: 39143 }));

const { createRouteCMatrixFacade, isRouteCReadOnlyFacadeRequestAllowed } = await import("./matrix-facade.mjs");
const { authenticateRouteCMatrixFacadeRequest } = await import("./matrix-credential-issuer.mjs");
const { getRouteCMatrixRoomBinding, getRouteCMatrixBindingStorePath } = await import("./matrix-room-binding.mjs");
const { handleRouteCMatrixStorageRequest } = await import("./routec-matrix-storage-adapter.mjs");

const session = { id: "p398-s1", agentId: "p398-agent", sessionName: "P398 Stopped", provider: "codex" };
const running = { id: "p398-s2", agentId: "p398-agent", sessionName: "P398 Running", provider: "codex" };
let live = true;
const facade = createRouteCMatrixFacade({
  sessionManager: {
    getSession: (id) => (live && id === session.id ? session : id === running.id ? running : null),
    list: () => [],
  },
  getStoppedSessionResume: (sessionId) => ({
    in_history: sessionId === session.id,
    resume_supported: true,
    resume_unavailable_reason: null,
  }),
});
let lastResponse = null;
const respond = (res, status, body) => (lastResponse = { status, body });
const res = () => ({ setHeader() {} });
const OWNER = { _dashboardAuth: true, user_id: "dashboard-admin", agent_ids: [] };
const bootstrap = async (claims = OWNER, sessionId = session.id) => {
  lastResponse = null;
  await facade.handleHostScopedCinnySessionBootstrap({
    req: { method: "POST", headers: { host: "p398.test" } },
    res: res(),
    claims,
    body: { route: "oysterun_host_scoped_cinny_session_bootstrap", session_route_source: "clean_session_path", session_id: sessionId },
    respond,
  });
  return lastResponse;
};

const liveBootstrap = await bootstrap();
assert.equal(liveBootstrap.status, 200, JSON.stringify(liveBootstrap.body));
const binding = getRouteCMatrixRoomBinding(session.id);
const roomPath = `/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}`;
const written = await handleRouteCMatrixStorageRequest({
  req: { method: "PUT" },
  path: `${roomPath}/send/m.room.message/p398-txn-1`,
  url: new URL(`http://p398.test${roomPath}/send/m.room.message/p398-txn-1`),
  binding,
  body: { msgtype: "m.text", body: "history before the stop" },
});
assert.equal(written.status, 200);
const liveToken = liveBootstrap.body.session.accessToken;
// Another, running Session with its own room and history.
assert.equal((await bootstrap(OWNER, running.id)).status, 200);
const otherBinding = getRouteCMatrixRoomBinding(running.id);
const otherRoomPath = `/_matrix/client/v3/rooms/${encodeURIComponent(otherBinding.matrix_room_id)}`;
const otherWritten = await handleRouteCMatrixStorageRequest({
  req: { method: "PUT" },
  path: `${otherRoomPath}/send/m.room.message/p398-txn-other`,
  url: new URL(`http://p398.test${otherRoomPath}/send/m.room.message/p398-txn-other`),
  binding: otherBinding,
  body: { msgtype: "m.text", body: "secret of the other Session" },
});
assert.equal(otherWritten.status, 200);
live = false;

const call = (token, method, path, body = null) =>
  facade.handleMatrixRequest({
    req: Object.assign(new EventEmitter(), {
      method,
      headers: { host: "p398.test", authorization: `Bearer ${token}`, "content-type": "application/json" },
    }),
    res: res(),
    url: new URL(`http://p398.test${path}`),
    path: path.split("?")[0],
    respond,
    readBody: async () => body,
    readRawBody: async () => Buffer.from(""),
  });

test("a stopped Session with a Chat room opens read-only; nothing is created", async () => {
  const before = JSON.stringify(getRouteCMatrixRoomBinding(session.id));
  const result = await bootstrap();
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.read_only, true);
  assert.equal(result.body.stopped_session, true);
  assert.equal(result.body.room.roomId, binding.matrix_room_id);
  assert.deepEqual(result.body.stopped_session_resume, {
    in_history: true,
    resume_supported: true,
    resume_unavailable_reason: null,
  });
  assert.equal(JSON.stringify(getRouteCMatrixRoomBinding(session.id)), before, "binding unchanged");
  const record = authenticateRouteCMatrixFacadeRequest(
    Object.assign(new EventEmitter(), { method: "GET", headers: { authorization: `Bearer ${result.body.session.accessToken}` } })
  ).token_record;
  assert.equal(record.read_only, true);
});

test("the read-only token reads the room: sync, messages, search", async () => {
  const token = (await bootstrap()).body.session.accessToken;
  const sync = await call(token, "GET", "/_matrix/client/v3/sync");
  assert.equal(sync.status, 200, JSON.stringify(sync.body).slice(0, 300));
  const bodies = sync.body.rooms.join[binding.matrix_room_id].timeline.events.map((event) => event.content?.body);
  assert.ok(bodies.includes("history before the stop"));
  const messages = await call(token, "GET", `${roomPath}/messages?dir=b&limit=10`);
  assert.equal(messages.status, 200);
  const search = await call(token, "POST", "/_matrix/client/v3/search", {
    search_categories: { room_events: { search_term: "history", filter: { limit: 5, rooms: [binding.matrix_room_id] } } },
  });
  assert.equal(search.status, 200, JSON.stringify(search.body).slice(0, 300));
});

test("every write is refused: send, typing, receipt, read markers, upload, pins", async () => {
  const token = (await bootstrap()).body.session.accessToken;
  for (const [method, path] of [
    ["PUT", `${roomPath}/send/m.room.message/p398-txn-2`],
    ["PUT", `${roomPath}/typing/${encodeURIComponent(binding.matrix_user_id)}`],
    ["POST", `${roomPath}/receipt/m.read/%24e`],
    ["POST", `${roomPath}/read_markers`],
    ["POST", "/_matrix/media/v3/upload"],
    ["PUT", `${roomPath}/state/m.room.pinned_events/`],
    ["DELETE", `${roomPath}/state/m.room.pinned_events/`],
  ]) {
    const result = await call(token, method, path, { msgtype: "m.text", body: "must not land" });
    assert.equal(result.status, 403, `${method} ${path}`);
    assert.equal(result.body.endpoint_classification.authorization, "read_only_stopped_session");
  }
  const messages = await call(token, "GET", `${roomPath}/messages?dir=b&limit=10`);
  assert.ok(!JSON.stringify(messages.body).includes("must not land"));
});

test("the allowlist itself", () => {
  assert.equal(isRouteCReadOnlyFacadeRequestAllowed("GET", "/_matrix/client/v3/sync"), true);
  assert.equal(isRouteCReadOnlyFacadeRequestAllowed("POST", "/_matrix/client/v3/search"), true);
  assert.equal(isRouteCReadOnlyFacadeRequestAllowed("POST", "/_matrix/client/v3/user/%40a%3Ax/filter"), true);
  assert.equal(isRouteCReadOnlyFacadeRequestAllowed("POST", "/_matrix/client/v3/rooms/x/read_markers"), false);
  assert.equal(isRouteCReadOnlyFacadeRequestAllowed("PUT", "/_matrix/client/v3/rooms/x/send/m.room.message/t"), false);
});

test("the live token of a stopped Session still loses access; other folders and unknown Sessions are refused", async () => {
  const sync = await call(liveToken, "GET", "/_matrix/client/v3/sync");
  assert.equal(sync.status, 403);
  assert.equal(sync.body.endpoint_classification.authorization, "bound_host_session_missing");
  const other = await bootstrap({ user_id: "device", client_key_id: "k", device_id: "d", agent_ids: ["someone-else"], agent_perms: {} });
  assert.equal(other.status, 403);
  const unknown = await bootstrap(OWNER, "p398-never-existed");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.stale_clean_chat_target, true);
});

test("the read-only token reads only its own room, not another Session's", async () => {
  const token = (await bootstrap()).body.session.accessToken;
  const otherToken = (await bootstrap(OWNER, running.id)).body.session.accessToken;
  const otherEventId = otherWritten.body.event_id;
  assert.ok(otherEventId);
  for (const path of [
    `${otherRoomPath}/messages?dir=b&limit=10`,
    `${otherRoomPath}/event/${encodeURIComponent(otherEventId)}`,
    `${otherRoomPath}/context/${encodeURIComponent(otherEventId)}?limit=5`,
    `${otherRoomPath}/members`,
  ]) {
    // The paths are real: the other Session's own token reads them.
    assert.equal((await call(otherToken, "GET", path)).status, 200, `own token GET ${path}`);
    const result = await call(token, "GET", path);
    assert.notEqual(result.status, 200, `GET ${path}`);
    assert.ok(!JSON.stringify(result.body).includes("secret of the other Session"), `GET ${path}`);
  }
  const sync = await call(token, "GET", "/_matrix/client/v3/sync");
  assert.equal(sync.status, 200);
  assert.deepEqual(Object.keys(sync.body.rooms.join), [binding.matrix_room_id]);
  const search = await call(token, "POST", "/_matrix/client/v3/search", {
    search_categories: { room_events: { search_term: "secret", filter: { limit: 5, rooms: [otherBinding.matrix_room_id] } } },
  });
  assert.ok(!JSON.stringify(search.body).includes("secret of the other Session"), JSON.stringify(search.body).slice(0, 300));
  const unfiltered = await call(token, "POST", "/_matrix/client/v3/search", {
    search_categories: { room_events: { search_term: "secret", filter: { limit: 5 } } },
  });
  assert.ok(!JSON.stringify(unfiltered.body).includes("secret of the other Session"));
});

test("after Resume, the earlier read-only token stays read-only; a new bootstrap is live", async () => {
  const readOnlyToken = (await bootstrap()).body.session.accessToken;
  live = true;
  try {
    const refused = await call(readOnlyToken, "PUT", `${roomPath}/send/m.room.message/p398-txn-after-resume`, {
      msgtype: "m.text",
      body: "must not land after resume",
    });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.endpoint_classification.authorization, "read_only_stopped_session");
    const resumed = await bootstrap();
    assert.equal(resumed.status, 200);
    assert.notEqual(resumed.body.read_only, true);
    const record = authenticateRouteCMatrixFacadeRequest(
      Object.assign(new EventEmitter(), { method: "GET", headers: { authorization: `Bearer ${resumed.body.session.accessToken}` } })
    ).token_record;
    assert.notEqual(record.read_only, true);
  } finally {
    live = false;
  }
});

test("a binding whose room belongs to another owner is refused with 403, not a retryable 503", async () => {
  const storePath = getRouteCMatrixBindingStorePath();
  const original = readFileSync(storePath, "utf8");
  const tampered = JSON.parse(original);
  tampered[session.id] = { ...tampered[session.id], host_agent_id: "p398-other-agent" };
  writeFileSync(storePath, JSON.stringify(tampered));
  try {
    const result = await bootstrap();
    assert.equal(result.status, 403, JSON.stringify(result.body));
    assert.equal(result.body.reason, "matrix_transcript_binding_owner_mismatch");
    assert.equal(result.body.session, undefined, "no token");
  } finally {
    writeFileSync(storePath, original);
  }
});
