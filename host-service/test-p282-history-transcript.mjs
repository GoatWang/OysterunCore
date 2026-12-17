// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

// All fixture capabilities are explicit and private, before any product import.
for (const key of Object.keys(process.env)) if (key.startsWith("OYSTERUN_")) delete process.env[key];
const root = mkdtempSync(join(tmpdir(), "oysterun-p282-source-"));
console.log("P282 owned fixture", root);
const config = join(root, "host"); mkdirSync(config, { mode: 0o700 });
process.env.OYSTERUN_CONFIG_DIR = config;
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "matrix.db");
writeFileSync(join(config, "config.json"), JSON.stringify({ port: 12282 }) + "\n", { mode: 0o600 });
const targets = await import("./session-transcript-target.mjs");
const storage = await import("./routec-matrix-storage-adapter.mjs");
const transcript = await import("./matrix-transcript-read-adapter.mjs");
const bindings = await import("./matrix-room-binding.mjs");
const history = await import("./session-history.mjs");
const cli = await import("./cli/product-cli.mjs");
const sqliteStore = await import("./routec-matrix-sqlite-store.mjs");
let fixtureDB;
const closeRouteCMatrixSQLiteStores = () => { if (fixtureDB?.open) fixtureDB.close(); };
const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const original = execFileSync("git", ["show", "d320c4585:host-service/server.mjs"], { encoding: "utf8" });
const getFunction = (text, name) => {
  const start = text.indexOf(`function ${name}(`); assert(start >= 0, name);
  const end = text.indexOf("\n}\n", start); assert(end >= 0, name);
  return text.slice(start, end + 2);
};
const live = new Map([
  ["reader", { id: "reader", agentId: "owner", sessionName: "Reader", runtimeCapabilityGrant: { token_hash: "current" } }],
  ["peer", { id: "peer", agentId: "other", sessionName: "Peer" }],
]);
const rows = [
  { session_id: "stopped", agent_id: "owner", session_name: "Historical", tags: [] },
  { session_id: "foreign", agent_id: "other", session_name: "Foreign", tags: [] },
  { session_id: "bad-owner", session_name: "Invalid", tags: [] },
];
writeFileSync(join(config, "session-history.json"), JSON.stringify(rows), { mode: 0o600 });
writeFileSync(join(config, "desired-open-sessions.json"), '{"stopped":true}', { mode: 0o600 });
const binding = bindings.createRouteCMatrixRoomBinding({ session: { id: "stopped", sessionName: "Historical", provider: "debug-fixture" }, agentId: "owner" });
const empty = bindings.createRouteCMatrixRoomBinding({ session: { id: "empty", sessionName: "Empty", provider: "debug-fixture" }, agentId: "owner" });
rows.push({ session_id: "empty", agent_id: "owner", session_name: "Empty" });
writeFileSync(join(config, "session-history.json"), JSON.stringify(rows), { mode: 0o600 });
storage.ensureRouteCMatrixRoomStorage({ binding }); storage.ensureRouteCMatrixRoomStorage({ binding: empty });
// P309: a retained stopped Session of another Agent, readable by any verified live Session.
const foreignBinding = bindings.createRouteCMatrixRoomBinding({ session: { id: "foreign", sessionName: "Foreign", provider: "debug-fixture" }, agentId: "other" });
storage.ensureRouteCMatrixRoomStorage({ binding: foreignBinding });
{
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(foreignBinding.matrix_room_id)}/send/m.room.message/p309-foreign`;
  const response = await storage.handleRouteCMatrixStorageRequest({ req: { method: "PUT" }, path, url: new URL(`http://127.0.0.1:9${path}`), binding: foreignBinding, body: { msgtype: "m.text", body: "P309 foreign needle", "org.oysterun.semantic.v1": { semantic_type: "message.user", body: "P309 foreign needle", text: "P309 foreign needle" } } });
  assert.equal(response.status, 200);
}
const events = [];
for (let i = 0; i < 5; i++) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(binding.matrix_room_id)}/send/m.room.message/p282-${i}`;
  const response = await storage.handleRouteCMatrixStorageRequest({ req: { method: "PUT" }, path, url: new URL(`http://127.0.0.1:9${path}`), binding, body: { msgtype: "m.text", body: `P282 needle ${i}`, "org.oysterun.semantic.v1": { semantic_type: "message.user", body: `P282 needle ${i}`, text: `P282 needle ${i}` } } });
  assert.equal(response.status, 200); events.push(response.body.event_id);
}
fixtureDB = sqliteStore.openRouteCMatrixSQLiteStore({ jsonStoragePath: process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH });
closeRouteCMatrixSQLiteStores();
const hashTree = () => {
  const files = {};
  function walk(path, prefix = "") { for (const entry of readdirSync(path, { withFileTypes: true })) { const p = join(path, entry.name); const key = prefix + entry.name; if (entry.isDirectory()) walk(p, key + "/"); else if (!key.endsWith("-shm") && !key.endsWith("-wal")) files[key] = createHash("sha256").update(readFileSync(p)).digest("hex"); } }
  walk(root); return files;
};
let verifiedOptions = null;
let grant = { grant_kind: "live_session", constraints: { session_id: "reader" }, agent_id: "owner", token_hash: "current" };
let verification = { ok: true, grant };
let providerCalls = 0;
const ctx = {
  ...targets, ...storage, ...transcript, ...bindings,
  createHmac, randomBytes, timingSafeEqual, Buffer, URL, Error,
  normalizeString: (v) => typeof v === "string" ? v.trim() : "",
  normalizeSessionName: (v) => typeof v === "string" ? v.trim().toLowerCase() : "",
  sessionManager: { getSession: (id) => live.get(id), list: () => [...live.values()].map((s) => ({ sessionId: s.id, agentId: s.agentId, sessionName: s.sessionName })), start: () => providerCalls++, restore: () => providerCalls++ },
  getSessionHistory: history.getSessionHistory,
  requireAgentCapability: (claims, agentId, capability, res) => { if (claims.allowed?.includes(agentId) && claims.can_chat !== false) return true; ctx.respond(res, 403, { reason: "agent_access_denied" }); return false; },
  isHostBackedProductCapability: (s) => s === "session:read_transcript",
  mailStore: { verifyCapabilityToken: (_token, options) => { verifiedOptions = options; return verification; } },
  getSchedulerRunCapabilityState: () => ({ ok: true, run: {}, schedule: {} }),
  respond: (res, status, body) => { res.status = status; res.body = body; },
  TRANSCRIPT_PAGE_DEFAULT_LIMIT: 20, TRANSCRIPT_PAGE_MAX_LIMIT: 100,
  TRANSCRIPT_RECENT_DEFAULT_LIMIT: 10, TRANSCRIPT_RECENT_MAX_LIMIT: 100,
  TRANSCRIPT_CONTEXT_DEFAULT_RADIUS: 5, TRANSCRIPT_CONTEXT_MAX_RADIUS: 25,
};
vm.createContext(ctx);
const functions = ["buildSessionRefResolution", "sessionRefResolutionResponseFields", "resolveLiveSessionReferenceOrRespond", "requireSessionCapability", "requireRuntimeCapability", "requireSessionCapabilityOrRuntimeScope", "isRuntimeCapabilityOnly", "respondRuntimeCapabilityDenied", "parseTranscriptPageLimit", "parseTranscriptAfterSeq", "parseTranscriptRecentLimit", "parseTranscriptContextSide", "parseTranscriptSearchLimit", "isRouteCMatrixBindingNotFoundError", "matrixSearchCursorFilter", "matrixSearchCursorSignature", "encodeMatrixSearchCursor", "decodeMatrixSearchCursor", "matrixSearchResultPreview", "resolveTranscriptTargetOrRespond", "readTranscriptTarget", "respondTranscriptSourceError"];
vm.runInContext('const historyTranscriptPager = createHistoryTranscriptPager(); const MATRIX_SEARCH_CURSOR_PREFIX="p133_v1"; const MATRIX_SEARCH_CURSOR_SECRET=randomBytes(32);\n' + functions.map((n) => getFunction(source, n)).join("\n"), ctx);
function routeFrom(text, path, next) {
  const start = text.indexOf(`if (req.method === "GET" && path === "${path}")`); const end = text.indexOf(next, start);
  assert(start >= 0 && end > start);
  return vm.runInContext(`(async function(req, path, url, claims, res) { ${text.slice(start, end)} })`, ctx);
}
const routes = {
  messages: routeFrom(source, "/session/messages", "// ── POST /sessions/completed-message-read-visit"),
  around: routeFrom(source, "/session/messages-around", "// ── GET /session/messages?"),
  search: routeFrom(source, "/session/messages/search", "// ── GET /session/messages-around"),
};
const runtimeClaims = { _runtimeCapabilityAuth: true, _runtimeCapabilityToken: "synthetic" };
const call = async (kind, query, claims = runtimeClaims) => {
  const path = kind === "search" ? "/session/messages/search" : kind === "around" ? "/session/messages-around" : "/session/messages";
  const res = {}; await routes[kind]({ method: "GET" }, path, new URL(`http://127.0.0.1:9${path}?${new URLSearchParams(query)}`), claims, res); return res;
};
let count = 0;
// P671: chat search first reads GET /health for the Host address; none here, so the CLI keeps its own origin.
const health = () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) });
async function check(label, test) { await test(); count++; console.log(`PASS ${label}`); }
try {
  await check("paired original actual stopped route FAIL / candidate PASS", async () => {
    const old = routeFrom(original, "/session/messages", "// ── POST /sessions/completed-message-read-visit"); const res = {};
    await old({ method: "GET" }, "/session/messages", new URL("http://127.0.0.1:9/session/messages?session_id=stopped&recent_tail=true"), runtimeClaims, res);
    assert.equal(res.status, 404); console.log("BEFORE", JSON.stringify(res));
    const after = await call("messages", { session_id: "stopped", recent_tail: "true" }); assert.equal(after.status, 200); assert.equal(after.body.messages.length, 5); assert.equal(after.body.target_state, "stopped"); console.log("AFTER", after.status, after.body.target_state, after.body.target_source);
  });
  await check("CLI omitted target keeps current Session and explicit Agent stays assertion", async () => {
    for (const argv of [["chat", "recent"], ["chat", "messages"], ["chat", "messages-around", "--event-id", "$fixture"], ["chat", "search", "--query", "needle"]]) {
      const parsed = cli.parseCliArgv(argv);
      const result = await cli.dispatchProductCommand({ transport: FETCH_ROUTE, module: parsed.positionals[0], action: parsed.positionals[1], rest: [], options: parsed.options,
        env: { OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9", OYSTERUN_CAPABILITY_TOKEN: "synthetic", OYSTERUN_SESSION_ID: "reader", OYSTERUN_AGENT_ID: "owner" },
        fetchFn: async (url) => { if (new URL(url).pathname === "/health") return health(); const u = new URL(url); assert.equal(u.searchParams.get("session_id"), "reader"); assert.equal(u.searchParams.get("agent_id"), "owner"); return { ok: true, status: 200, text: async () => JSON.stringify({ session_id: "reader", agent_id: "owner", target_state: "live", results: [] }) }; } });
      assert.equal(result.target_state, "live");
    }
  });

  await check("four actual read route consumers + product CLI argv mock", async () => {
    for (const argv of [["chat", "recent"], ["chat", "messages", "--limit", "2"], ["chat", "messages-around", "--event-id", events[2]], ["chat", "search", "--query", "needle"]]) {
      let requests = 0;
      const parsed = cli.parseCliArgv([...argv, "--session-id", "stopped"]);
      const result = await cli.dispatchProductCommand({ transport: FETCH_ROUTE, module: parsed.positionals[0], action: parsed.positionals[1], rest: [], options: parsed.options, env: { OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9", OYSTERUN_CAPABILITY_TOKEN: "synthetic", OYSTERUN_SESSION_ID: "reader", OYSTERUN_AGENT_ID: "owner" }, fetchFn: async (url) => {
        if (new URL(url).pathname === "/health") return health(); requests++; const u = new URL(url); assert.notEqual(u.pathname, "/session/status"); assert.equal(u.searchParams.get("agent_id"), null);
        const kind = u.pathname.endsWith("search") ? "search" : u.pathname.endsWith("around") ? "around" : "messages";
        const res = await call(kind, Object.fromEntries(u.searchParams)); return { ok: res.status === 200, status: res.status, text: async () => JSON.stringify(res.body) };
      } });
      assert.equal(requests, 1); assert.equal(result.target_state, "stopped"); assert.equal(result.target_source, "session_history");
    }
  });
  await check("opaque history messages multi-page order / tamper / scope / numeric limit rejection", async () => {
    const one = await call("messages", { session_id: "stopped", limit: "2" }); assert.equal(one.status, 200); assert.equal(one.body.page.has_more, true);
    const two = await call("messages", { session_id: "stopped", limit: "2", next_batch: one.body.next_batch }); const three = await call("messages", { session_id: "stopped", limit: "2", next_batch: two.body.next_batch });
    assert.equal(three.body.next_batch, null); assert.deepEqual([...one.body.messages, ...two.body.messages, ...three.body.messages].map((m) => m.matrix_event_id), events);
    for (const q of [{ next_batch: one.body.next_batch + "x" }, { next_batch: one.body.next_batch, limit: "3" }, { next_batch: one.body.next_batch, session_id: "empty" }, { after_seq: "0" }, { limit: "101" }, { limit: "1.5" }]) assert.equal((await call("messages", { session_id: "stopped", limit: "2", ...q })).status, 400);
    const pager = targets.createHistoryTranscriptPager({ secret: Buffer.alloc(32), now: () => 1000 }); const page = pager.read({ binding, rawLimit: "2", readAfter: () => ({ messages: [], sync: { has_more: true, next_after_seq: 2 } }) });
    const expired = targets.createHistoryTranscriptPager({ secret: Buffer.alloc(32), now: () => 1000000 }); assert.throws(() => expired.read({ binding, rawLimit: "2", cursor: page.next_batch, readAfter: () => assert.fail() }), /expired/);
  });
  await check("search opaque cursor target/query/filter/limit/tamper rejection", async () => {
    const first = await call("search", { session_id: "stopped", q: "needle", limit: "2" }); assert.equal(first.status, 200); assert(first.body.next_batch);
    const second = await call("search", { session_id: "stopped", q: "needle", limit: "2", next_batch: first.body.next_batch }); assert.equal(second.status, 200); assert.equal(second.body.results.length, 2);
    for (const q of [{ q: "other" }, { limit: "3" }, { sender: "@other:fixture" }, { session_id: "empty" }, { next_batch: first.body.next_batch + "x" }]) assert.equal((await call("search", { session_id: "stopped", q: "needle", limit: "2", next_batch: first.body.next_batch, ...q })).status, 400);
  });
  await check("context exact event and empty/missing event distinction", async () => {
    const context = await call("around", { session_id: "stopped", event_id: events[2], before: "1", after: "1" }); assert.equal(context.status, 200); assert.equal(context.body.target_message.matrix_event_id, events[2]); assert.equal(context.body.messages.length, 3);
    assert.equal((await call("around", { session_id: "empty", event_id: "$missing" })).body.target_found, false);
    assert.equal((await call("around", { session_id: "stopped", event_id: "local" })).status, 422);
    assert.equal((await call("around", { session_id: "stopped", event_id: events[2], before: "26" })).status, 400);
    assert.equal((await call("messages", { session_id: "stopped", recent_tail: "true", limit: "101" })).status, 400);
    assert.equal((await call("search", { session_id: "stopped", q: "needle", limit: "101" })).status, 400);
    assert.equal((await call("messages", { session_id: "empty" })).body.messages.length, 0);
  });
  await check("live ID/name/ambiguity and live cross-Agent compatibility", async () => {
    const args = { runtimeOnly: true, verifyRuntimeActor: () => ctx.requireRuntimeCapability(runtimeClaims, {}, { scope: "session:read_transcript" }), verifyLiveTarget: (id, agentId) => ctx.requireRuntimeCapability(runtimeClaims, {}, { scope: "session:read_transcript", sessionId: id, agentId }), resolveLiveRef: (ref) => ctx.resolveLiveSessionReferenceOrRespond({ sessionRef: ref, res: {} }), getLive: (id) => live.get(id), getHistory: () => assert.fail("live must win"), authorizeAgent: () => true };
    assert.equal(targets.resolveSessionTranscriptTarget({ ...args, sessionId: "peer" }).target_state, "live");
    assert.equal(targets.resolveSessionTranscriptTarget({ ...args, sessionRef: "Peer" }).sessionId, "peer");
    live.set("duplicate", { id: "duplicate", agentId: "other", sessionName: "Peer" }); const res = {}; assert.equal(ctx.resolveLiveSessionReferenceOrRespond({ sessionRef: "Peer", res }), null); assert.equal(res.status, 409); live.delete("duplicate");
    const historicalName = await call("messages", { session_ref: "Historical" }); assert.equal(historicalName.status, 404);
  });
  await check("history cross-Agent read (P309), explicit assertion and dashboard membership/can_chat", async () => {
    // P309 replaces P282's unrelated-Agent 403: the live reader (Agent owner) reads Agent other's stopped Session.
    for (const [kind, query] of [["messages", {}], ["messages", { recent_tail: "true" }], ["search", { q: "foreign" }], ["around", { event_id: "$missing" }]]) {
      const res = await call(kind, { session_id: "foreign", ...query });
      assert.equal(res.status, 200, `${kind} cross-Agent stopped read`);
      assert.equal(res.body.target_state, "stopped"); assert.equal(res.body.target_source, "session_history");
    }
    const foreignMessages = (await call("messages", { session_id: "foreign" })).body.messages;
    assert.equal(foreignMessages.length, 1); assert.match(JSON.stringify(foreignMessages[0]), /P309 foreign needle/);
    assert.equal((await call("messages", { session_id: "foreign", agent_id: "owner" })).body.reason, "target_session_agent_mismatch");
    assert.equal((await call("messages", { session_id: "stopped", agent_id: "other" })).body.reason, "target_session_agent_mismatch");
    assert.equal((await call("messages", { session_id: "stopped" }, { allowed: ["owner"] })).status, 200);
    assert.equal((await call("messages", { session_id: "stopped" }, { allowed: ["other"] })).status, 403);
    assert.equal((await call("messages", { session_id: "stopped" }, { allowed: ["owner"], can_chat: false })).status, 403);
  });
  await check("actual live-grant expiry refresh contract / invalid revoked stale unbound stopped actors", async () => {
    await call("messages", { session_id: "stopped" }); assert.deepEqual(Array.from(verifiedOptions.allowExpiredGrantKinds), ["live_session", "scheduler_run"]);
    for (const reason of ["invalid_token", "revoked"]) { verification = { ok: false, reason }; const result = await call("messages", { session_id: "missing" }); assert.equal(result.status, 403); assert.equal(result.body.reason, reason); }
    verification = { ok: true, grant };
    for (const constraints of [{}, { session_id: "stopped" }]) { verification = { ok: true, grant: { ...grant, constraints } }; assert.equal((await call("messages", { session_id: "stopped" })).status, 403); }
    verification = { ok: true, grant: { ...grant, token_hash: "stale" } }; assert.equal((await call("messages", { session_id: "stopped" })).body.reason, "stale_live_session_runtime_token");
    verification = { ok: true, grant };
    verification = { ok: true, grant: { ...grant, grant_kind: "scheduler_run" } }; assert.equal((await call("messages", { session_id: "stopped" })).body.reason, "history_runtime_actor_not_live"); verification = { ok: true, grant };
  });
  await check("missing row / invalid ownership / missing binding / missing durable room", async () => {
    assert.equal((await call("messages", { session_id: "missing" })).body.reason, "session_history_row_not_found");
    assert.equal((await call("messages", { session_id: "bad-owner" })).body.reason, "session_history_owner_invalid");
    rows.push({ session_id: "unbound", agent_id: "owner" }, { session_id: "room-missing", agent_id: "owner" }); writeFileSync(join(config, "session-history.json"), JSON.stringify(rows), { mode: 0o600 });
    const noRoom = bindings.createRouteCMatrixRoomBinding({ session: { id: "room-missing", sessionName: "No room", provider: "debug-fixture" }, agentId: "owner" });
    assert.equal((await call("messages", { session_id: "unbound" })).body.reason, "matrix_transcript_binding_unavailable");
    for (const [kind, query] of [["messages", {}], ["search", { q: "needle" }], ["around", { event_id: "$missing" }]]) assert.equal((await call(kind, { session_id: noRoom.host_session_id, ...query })).body.reason, "matrix_transcript_room_unavailable");
    rows.splice(-2); writeFileSync(join(config, "session-history.json"), JSON.stringify(rows), { mode: 0o600 });
  });
  // This diagnostic fixture adds/removes metadata; reset baseline after its
  // preparation. Subsequent all-four reads must not modify any persistent bytes.
  await check("owning route diagnostics for missing storage, actual corrupt DB and binding mismatch", async () => {
    const originalPath = process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH;
    process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root, "missing-storage", "homeserver.db");
    const noCreate = hashTree();
    for (const [kind, extra] of [["messages", {}], ["search", { q: "needle" }], ["around", { event_id: events[2] }]]) {
      const res = await call(kind, { session_id: "stopped", ...extra }); assert.equal(res.status, 503); assert.equal(res.body.reason, "matrix_transcript_storage_unavailable");
    }
    assert.deepEqual(hashTree(), noCreate);
    const corruptPath = join(root, "corrupt-storage", "homeserver.db"); mkdirSync(join(root, "corrupt-storage"));
    writeFileSync(sqliteStore.getRouteCMatrixSQLiteStoragePath(corruptPath), "not a SQLite database", { mode: 0o600 });
    process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = corruptPath;
    const corruptSnapshot = hashTree(); const failed = await call("messages", { session_id: "stopped" }); assert.equal(failed.status, 503); assert.equal(failed.body.retryable, true); assert.deepEqual(hashTree(), corruptSnapshot);
    process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = originalPath;
    for (const invalidBinding of [{ ...binding, host_agent_id: "other" }, { ...binding, host_session_id: "wrong" }]) {
      assert.throws(() => storage.withRouteCMatrixTranscriptReadOnly({ binding: invalidBinding }, () => assert.fail("mismatched durable room must not be read")), (error) => error.code === "MATRIX_TRANSCRIPT_BINDING_MISMATCH");
    }
    const getter = ctx.requireRouteCMatrixRoomBinding;
    ctx.requireRouteCMatrixRoomBinding = () => ({ ...binding, host_agent_id: "other" });
    for (const [kind, extra] of [["messages", {}], ["search", { q: "needle" }], ["around", { event_id: events[2] }]]) assert.equal((await call(kind, { session_id: "stopped", ...extra })).status, 403);
    ctx.requireRouteCMatrixRoomBinding = getter;
    const metadataPath = join(config, "session-history.json"); const metadata = readFileSync(metadataPath); writeFileSync(metadataPath, "{");
    assert.equal((await call("messages", { session_id: "stopped" })).body.reason, "session_history_metadata_unavailable"); writeFileSync(metadataPath, metadata);
  });
  await check("filtered empty-body history page advances bounded raw checkpoint", async () => {
    const filtered = bindings.createRouteCMatrixRoomBinding({ session: { id: "filtered", sessionName: "Filtered", provider: "debug-fixture" }, agentId: "owner" });
    storage.ensureRouteCMatrixRoomStorage({ binding: filtered });
    rows.push({ session_id: "filtered", agent_id: "owner" }); writeFileSync(join(config, "session-history.json"), JSON.stringify(rows));
    for (const [index, body] of ["", "after empty"].entries()) {
      const path = `/_matrix/client/v3/rooms/${encodeURIComponent(filtered.matrix_room_id)}/send/m.room.message/filter-${index}`;
      const res = await storage.handleRouteCMatrixStorageRequest({ req: { method: "PUT" }, path, url: new URL(`http://127.0.0.1:9${path}`), binding: filtered, body: { msgtype: "m.text", body } }); assert.equal(res.status, 200);
    }
    // Fixture preparation uses the writable owning adapter, then closes it;
    // the route itself is exclusively read-only.
    sqliteStore.openRouteCMatrixSQLiteStore({ jsonStoragePath: process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH }).close();
    const snapshot = hashTree(); const first = await call("messages", { session_id: "filtered", limit: "1" }); assert.equal(first.status, 200); assert.equal(first.body.messages.length, 0); assert(first.body.next_batch);
    const next = await call("messages", { session_id: "filtered", limit: "1", next_batch: first.body.next_batch }); assert.equal(next.status, 200); assert.equal(next.body.messages[0].content, "after empty"); assert.deepEqual(hashTree(), snapshot);
  });
  const prepared = hashTree();
  await check("read-side hashes/provider spies + durable connection reopen", async () => {
    for (let i = 0; i < 2; i++) {
      if (i) closeRouteCMatrixSQLiteStores();
      await call("messages", { session_id: "stopped", recent_tail: "true" }); await call("messages", { session_id: "stopped" }); await call("search", { session_id: "stopped", q: "needle" }); await call("around", { session_id: "stopped", event_id: events[2] });
      assert.deepEqual(hashTree(), prepared); assert.equal(providerCalls, 0); assert.equal(live.has("stopped"), false);
    }
  });
  await check("unchanged actual shared mutation consumers reject stopped targets", async () => {
    for (const n of ["requireSessionCapability", "requireRuntimeCapability", "requireSessionCapabilityOrRuntimeScope", "resolveLiveSessionReferenceOrRespond"]) assert.equal(getFunction(source, n), getFunction(original, n), n);
    const dashboard = {}; assert.equal(ctx.requireSessionCapability({ allowed: ["owner"] }, "stopped", "can_chat", dashboard), null); assert.equal(dashboard.status, 404);
    for (const scope of ["session:send", "session:loop", "session:profile", "session:stop", "session:interrupt", "session:restart"]) {
      const res = {}; ctx.isHostBackedProductCapability = () => true;
      assert.equal(ctx.requireRuntimeCapability(runtimeClaims, res, { scope, sessionId: "stopped", agentId: "owner" }), null); assert.equal(res.body.reason, "target_session_not_running");
    }
    ctx.isHostBackedProductCapability = (s) => s === "session:read_transcript";
  });
  await check("absent DB read-only opener does not create/migrate source", async () => {
    const db = await import("./routec-matrix-sqlite-store.mjs"); const absent = join(root, "absent", "homeserver.db"); const snapshot = hashTree();
    assert.throws(() => db.openRouteCMatrixSQLiteReadOnlyStore({ jsonStoragePath: absent }), (e) => e.code === "MATRIX_TRANSCRIPT_STORAGE_UNAVAILABLE"); assert.deepEqual(hashTree(), snapshot);
  });
  console.log(`P282 ${count}/${count} source/actual-consumer checks PASS; no listening Host or installed-Agent/runtime claim`);
} finally {
  closeRouteCMatrixSQLiteStores(); rmSync(root, { recursive: true }); console.log("P282 exact private fixture removed", root);
}
