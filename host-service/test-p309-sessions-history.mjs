// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

// P309: GET /sessions/history verifies runtime capability tokens like GET /sessions, and the read-only
// `sessions history` CLI lists retained stopped Sessions of every Agent, newest first, --limit 1..100.
for (const key of Object.keys(process.env)) if (key.startsWith("OYSTERUN_")) delete process.env[key];
const cli = await import("./cli/product-cli.mjs");
const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const base = execFileSync("git", ["show", "3e6cfa2dc:host-service/server.mjs"], { encoding: "utf8" });
const getFunction = (text, name) => {
  const start = text.indexOf(`function ${name}(`); assert(start >= 0, name);
  const end = text.indexOf("\n}\n", start); assert(end >= 0, name);
  return text.slice(start, end + 2);
};

const historyRows = [
  { session_id: "x-new", session_name: "X newest", agent_id: "agent-x", agent_folder: "/fx/x", runtime: "debug-fixture", model: "0.5s", last_active_at: "2026-10-16T12:00:00.000Z", tags: ["secret-tag"] },
  { session_id: "y-live", session_name: "Y running", agent_id: "agent-y", agent_folder: "/fx/y", runtime: "debug-fixture", model: "0.5s", last_active_at: "2026-10-16T11:00:00.000Z" },
  { session_id: "y-old", session_name: "Y older", agent_id: "agent-y", agent_folder: "/fx/y", runtime: "claude", model: "sonnet", last_active_at: "2026-10-16T10:00:00.000Z" },
  { session_id: "z-oldest", session_name: "Z oldest", agent_id: "agent-z", agent_folder: "/fx/z", runtime: "codex", model: "gpt", last_active_at: "2026-10-16T09:00:00.000Z" },
];
const canonical = [
  { kind: "history", session_id: "x-new", restore_failed: true, restore_failed_reason: "provider_runtime_exited_suspected_out_of_memory", resume_supported: false, resume_unavailable_reason: "agent_folder_missing", manual_start_supported: false, manual_start_setup_reason: null },
  { kind: "history", session_id: "y-old", resume_supported: true },
  { kind: "history", session_id: "z-oldest", resume_supported: true },
];
let verification;
let verifiedScopes = [];
const live = new Map([["reader-y", { id: "reader-y", agentId: "agent-y", runtimeCapabilityGrant: { token_hash: "current" } }], ["y-live", { id: "y-live", agentId: "agent-y" }]]);
const liveGrant = { grant_kind: "live_session", constraints: { session_id: "reader-y" }, agent_id: "agent-y", token_hash: "current" };
const ctx = {
  URL, Error,
  normalizeString: (v) => typeof v === "string" ? v.trim() : "",
  sessionManager: { getSession: (id) => live.get(id) },
  isHostBackedProductCapability: (scope) => scope === "session:list",
  mailStore: { verifyCapabilityToken: (_token, options) => { verifiedScopes.push(options.scope); return verification; } },
  getSchedulerRunCapabilityState: () => ({ ok: true, run: {}, schedule: {} }),
  respond: (res, status, body) => { res.status = status; res.body = body; },
  shouldIncludeSessionListPreviews: () => false,
  buildCanonicalSessionCollectionRows: () => canonical,
  getSessionHistory: () => historyRows,
  sessionListProjectionService: { previewOnly: () => assert.fail("previews are not requested") },
};
vm.createContext(ctx);
vm.runInContext(["isRuntimeCapabilityOnly", "respondRuntimeCapabilityDenied", "requireRuntimeCapability"].map((n) => getFunction(source, n)).join("\n"), ctx);
const routeFrom = (text) => {
  const start = text.indexOf('if (req.method === "GET" && path === "/sessions/history")');
  const end = text.indexOf("// ── GET /sessions/tags/recent", start);
  assert(start >= 0 && end > start);
  return vm.runInContext(`(async function(req, path, url, claims, res) { ${text.slice(start, end)} })`, ctx);
};
const candidateRoute = routeFrom(source);
const baseRoute = routeFrom(base);
const runtimeClaims = { _runtimeCapabilityAuth: true, _runtimeCapabilityToken: "presented", _runtimeCapabilityRequestMethod: "GET", _runtimeCapabilityRequestPath: "/sessions/history" };
const call = async (route, claims) => { const res = {}; await route({ method: "GET" }, "/sessions/history", new URL("http://127.0.0.1:9/sessions/history"), claims, res); return res; };

let count = 0;
async function check(label, test) { await test(); count++; console.log(`PASS ${label}`); }

await check("paired: Beta lists history for an unverified runtime token; P309 verifies it", async () => {
  verification = { ok: false, reason: "invalid_token" };
  const before = await call(baseRoute, runtimeClaims);
  assert.equal(before.status, 200); assert.equal(before.body.sessions.length, 4);
  console.log("BEFORE unverified runtime token ->", before.status, before.body.sessions.length, "rows");
  for (const reason of ["invalid_token", "revoked", "missing_token"]) {
    verification = { ok: false, reason };
    const after = await call(candidateRoute, runtimeClaims);
    assert.equal(after.status, reason === "missing_token" ? 401 : 403); assert.equal(after.body.reason, reason); assert.equal(after.body.sessions, undefined);
  }
  console.log("AFTER unverified runtime token -> 403 invalid_token, no rows");
});

await check("verified live Session reads the list with session:list; stale / unbound grants rejected", async () => {
  verifiedScopes = []; verification = { ok: true, grant: liveGrant };
  const ok = await call(candidateRoute, runtimeClaims);
  assert.equal(ok.status, 200); assert.deepEqual(ok.body.sessions.map((s) => s.session_id), ["x-new", "y-live", "y-old", "z-oldest"]);
  assert.deepEqual(verifiedScopes, ["session:list"]);
  verification = { ok: true, grant: { ...liveGrant, token_hash: "stale" } };
  assert.equal((await call(candidateRoute, runtimeClaims)).body.reason, "stale_live_session_runtime_token");
  verification = { ok: true, grant: { ...liveGrant, constraints: {} } };
  assert.equal((await call(candidateRoute, runtimeClaims)).status, 403);
});

await check("unchanged: verified Scheduler-run grant (CLI resume lookup) and dashboard callers", async () => {
  verification = { ok: true, grant: { grant_kind: "scheduler_run", constraints: {}, token_hash: "run" } };
  assert.equal((await call(candidateRoute, runtimeClaims)).status, 200);
  verifiedScopes = [];
  const dashboard = await call(candidateRoute, { _dashboardAuth: true });
  assert.equal(dashboard.status, 200); assert.equal(dashboard.body.sessions.length, 4); assert.deepEqual(verifiedScopes, []);
  assert.equal(dashboard.body.sessions[0].restore_failed, true);
});

// CLI: real dispatch against the candidate route through a fetch mock (GET only, two paths).
verification = { ok: true, grant: liveGrant };
const env = { OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:9", OYSTERUN_CAPABILITY_TOKEN: "presented", OYSTERUN_SESSION_ID: "reader-y", OYSTERUN_AGENT_ID: "agent-y" };
let requests = [];
const fetchFn = async (url, init = {}) => {
  const u = new URL(url); requests.push(`${init.method || "GET"} ${u.pathname}`);
  assert.equal(init.method || "GET", "GET");
  if (u.pathname === "/sessions/history") { const res = await call(candidateRoute, runtimeClaims); return { ok: res.status === 200, status: res.status, text: async () => JSON.stringify(res.body) }; }
  if (u.pathname === "/sessions") return { ok: true, status: 200, text: async () => JSON.stringify({ sessions: [...live.values()].map((s) => ({ id: s.id, sessionId: s.id, agentId: s.agentId })) }) };
  assert.fail(`unexpected request ${u.pathname}`);
};
const history = async (...argv) => {
  const parsed = cli.parseCliArgv(["sessions", "history", ...argv]);
  return cli.dispatchProductCommand({ transport: FETCH_ROUTE, module: parsed.positionals[0], action: parsed.positionals[1], rest: [], options: parsed.options, env, fetchFn });
};

await check("sessions history: all Agents, newest first, running excluded, exact fields, read-only", async () => {
  requests = [];
  const result = await history();
  assert.equal(result.status, "sessions_history"); assert.equal(result.order, "newest_first");
  assert.deepEqual(result.sessions.map((s) => [s.session_id, s.agent_id]), [["x-new", "agent-x"], ["y-old", "agent-y"], ["z-oldest", "agent-z"]]);
  assert.equal(result.retained_stopped_count, 3); assert.equal(result.returned, 3); assert.equal(result.limit, 100);
  assert.deepEqual(Object.keys(result.sessions[0]), ["session_id", "session_name", "agent_id", "agent_folder", "runtime", "model", "last_active_at", "restore_failed", "restore_failed_reason", "resume_supported", "resume_unavailable_reason", "manual_start_supported", "manual_start_setup_reason", "stopped_reason_text"]);
  assert.equal(result.sessions[0].restore_failed, true); assert.equal(result.sessions[0].resume_unavailable_reason, "agent_folder_missing");
  assert.equal(result.sessions[0].stopped_reason_text, "Provider process was killed by a signal; suspected out of memory.");
  assert.deepEqual(requests, ["GET /sessions/history", "GET /sessions"]);
});

await check("sessions history --limit boundaries 1 and 100 accepted; 0, 101, 1.5, abc rejected before any request", async () => {
  assert.deepEqual((await history("--limit", "1")).sessions.map((s) => s.session_id), ["x-new"]);
  assert.equal((await history("--limit", "100")).returned, 3);
  for (const bad of ["0", "101", "1.5", "abc", "-1"]) {
    requests = [];
    await assert.rejects(history("--limit", bad), (error) => error.exitCode === 2 && /sessions history --limit/.test(error.message));
    assert.deepEqual(requests, [], `${bad} must fail before contacting the Host`);
  }
});

await check("sessions history fails fast on a malformed Host response", async () => {
  const brokenFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({}) });
  const parsed = cli.parseCliArgv(["sessions", "history"]);
  await assert.rejects(cli.dispatchProductCommand({ transport: FETCH_ROUTE, module: "sessions", action: "history", rest: [], options: parsed.options, env, fetchFn: brokenFetch }), /missing sessions/);
});

console.log(`P309 sessions history checks passed (${count})`);
