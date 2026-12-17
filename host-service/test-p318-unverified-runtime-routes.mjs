// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { isHostBackedProductCapability } from "./runtime-capability-catalog.mjs";

// P318: GET /providers, GET /agents/catalog and the four chat-binding routes verify a runtime-capability marker
// before any side effect or Session-existence signal. The real route code of the candidate and of Beta 23a559f1c
// runs side by side with recorded dependencies.
const candidateSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const baseSource = execFileSync("git", ["show", "23a559f1c:host-service/server.mjs"], { encoding: "utf8" });

const functionText = (text, name) => {
  const start = text.indexOf(`function ${name}(`);
  assert(start >= 0, name);
  return text.slice(start, text.indexOf("\n}\n", start) + 2);
};
// The `if (...) { ... }` route block that starts at `marker`, by brace matching.
const blockText = (text, marker) => {
  const start = text.indexOf(marker);
  assert(start >= 0, marker);
  let depth = 0;
  for (let i = text.indexOf("{", start + marker.length - 1); i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    if (text[i] === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`unterminated ${marker}`);
};

const ROUTES = {
  providers: { method: "GET", path: "/providers", marker: 'if (req.method === "GET" && path === "/providers") {', scope: "session:create" },
  catalog: { method: "GET", path: "/agents/catalog?refresh_browser_root=1", marker: 'if (req.method === "GET" && path === "/agents/catalog") {', scope: "session:list" },
  binding: { method: "GET", path: "/routec/matrix/binding", marker: 'if (req.method === "GET" && path === "/routec/matrix/binding") {', scope: "session:read_status", facade: "handleBindingRead" },
  preview: { method: "GET", path: "/routec/matrix/session-transcript-preview", marker: 'if (\n      req.method === "GET" &&\n      path === "/routec/matrix/session-transcript-preview"\n    ) {', scope: "session:read_transcript", facade: "handleSessionSetupTranscriptPreview" },
  chatBinding: { method: "GET", path: "/session/chat-binding", marker: 'if (req.method === "GET" && path === "/session/chat-binding") {', scope: "session:read_status", facade: "handleCleanSessionChatBindingRead" },
  semanticEvents: { method: "POST", path: "/routec/matrix/semantic-events", marker: 'if (req.method === "POST" && path === "/routec/matrix/semantic-events") {', scope: "session:send", facade: "handleSemanticEventWrite" },
};

function harness(source) {
  const calls = { versionProbes: 0, rootRefreshes: 0, bodyReads: 0, facade: [], verifiedScopes: [] };
  const state = { verification: { ok: false, reason: "invalid_token" } };
  const live = new Map([["actor", { id: "actor", agentId: "agent-a", runtimeCapabilityGrant: { token_hash: "current" } }]]);
  const bindings = new Map([["existing", { host_session_id: "existing", host_agent_id: "agent-a" }]]);
  // Beta facade order: binding lookup (404 when missing) before the Agent check (403).
  const facadeHandler = (name) => ({ url, res, claims, body, respond }) => {
    calls.facade.push(name);
    const sessionId = url?.searchParams.get("session_id") || body?.session_id;
    const binding = bindings.get(sessionId);
    if (!binding) return respond(res, 404, { error: "routec_matrix_binding_missing", live_session_present: false });
    if (claims._dashboardAuth !== true && !(claims.agent_ids || []).includes(binding.host_agent_id)) {
      return respond(res, 403, { error: "Agent not authorized" });
    }
    return respond(res, 200, { binding_ok: true, session_id: sessionId });
  };
  const ctx = {
    URL, Error,
    normalizeString: (v) => (typeof v === "string" ? v.trim() : ""),
    isHostBackedProductCapability,
    mailStore: {
      verifyCapabilityToken: (_token, options) => {
        calls.verifiedScopes.push(options.scope);
        return state.verification;
      },
    },
    sessionManager: { getSession: (id) => live.get(id) },
    getSchedulerRunCapabilityState: () => ({ ok: true, run: { id: "run-1" }, schedule: { id: "schedule-1" } }),
    respond: (res, status, body) => { res.status = status; res.body = body; },
    readConfig: () => ({ fixture: true }),
    // P455 option B: /providers first builds empty model lists of installed providers.
    providerModelRefreshRunner: { buildEmptyCatalogsForInstalledProviders: async () => [] },
    PROVIDERS_EMPTY_CATALOG_WAIT_MS: 0,
    setTimeout,
    detectProviderInstallations: async () => {
      calls.versionProbes += 1;
      return {};
    },
    listProviders: ({ probeCommandVersions }) => {
      if (probeCommandVersions) calls.versionProbes += 1;
      return [{ id: "debug-fixture" }];
    },
    serializeProvider: (provider) => ({ id: provider.id, models: ["0.5s"] }),
    serializeProviderCatalogEntry: (provider) => ({ id: provider.id, models: ["0.5s"] }),
    browserRootProjectIndex: { refresh: () => { calls.rootRefreshes += 1; } },
    buildAgentCatalog: (claims) => (claims._dashboardAuth ? [{ agent_id: "agent-a" }] : []),
    buildAgentWebsiteCatalog: (agents) => agents.map((agent) => ({ agent_id: agent.agent_id })),
    buildBrowserRootProjectRegistrationIssues: () => [],
    buildBrowseRoots: () => ({ default: "/fixture/root", home: "/fixture/home" }),
    readBody: async () => { calls.bodyReads += 1; return JSON.stringify({ session_id: "existing" }); },
    routeCMatrixFacade: Object.fromEntries(
      ["handleBindingRead", "handleSessionSetupTranscriptPreview", "handleCleanSessionChatBindingRead", "handleSemanticEventWrite"]
        .map((name) => [name, facadeHandler(name)])
    ),
  };
  vm.createContext(ctx);
  const helpers = ["isRuntimeCapabilityOnly", "respondRuntimeCapabilityDenied", "requireRuntimeCapability"];
  if (source.includes("function rejectUnverifiedRuntimeCapability(")) helpers.push("rejectUnverifiedRuntimeCapability");
  vm.runInContext(helpers.map((name) => functionText(source, name)).join("\n"), ctx);
  const routes = Object.fromEntries(Object.entries(ROUTES).map(([name, route]) => [
    name,
    vm.runInContext(`(async function(req, path, url, claims, res) { ${blockText(source, route.marker)} })`, ctx),
  ]));
  const call = async (name, claims, sessionId = "existing") => {
    const route = ROUTES[name];
    const url = new URL(`http://fixture.invalid${route.path}${route.path.includes("?") ? "&" : "?"}session_id=${sessionId}`);
    const res = {};
    await routes[name]({ method: route.method }, url.pathname, url, claims, res);
    // Plain JSON: each harness runs in its own VM context (distinct prototypes).
    return JSON.parse(JSON.stringify({ status: res.status, body: res.body }));
  };
  return { calls, state, call };
}

const runtimeClaims = (method = "GET") => ({
  _runtimeCapabilityAuth: true, _runtimeCapabilityToken: "made-up", agent_ids: [],
  _runtimeCapabilityRequestMethod: method, _runtimeCapabilityRequestPath: "/fixture",
});
const dashboardClaims = { _dashboardAuth: true, agent_ids: [] };
const deviceClaims = { agent_ids: ["agent-a"], user_id: "device" };
const liveGrant = { grant_kind: "live_session", constraints: { session_id: "actor" }, agent_id: "agent-a", token_hash: "current" };
const schedulerGrant = { grant_kind: "scheduler_run", agent_id: "agent-a", token_hash: "scheduler" };

test("P318 Beta answers a made-up runtime token: 200 with side effects and an existence signal (paired baseline)", async () => {
  const h = harness(baseSource);
  assert.equal((await h.call("providers", runtimeClaims())).status, 200);
  assert.equal(h.calls.versionProbes, 1);
  assert.equal((await h.call("catalog", runtimeClaims())).status, 200);
  assert.equal(h.calls.rootRefreshes, 1);
  for (const name of ["binding", "preview", "chatBinding"]) {
    assert.equal((await h.call(name, runtimeClaims(), "existing")).status, 403);
    assert.equal((await h.call(name, runtimeClaims(), "missing")).status, 404);
  }
});

test("P318 a made-up runtime token is refused before the version probe, the Browse Root refresh, the body read or any lookup", async () => {
  for (const reason of ["invalid_token", "unknown_token", "revoked", "missing_token"]) {
    const h = harness(candidateSource);
    h.state.verification = { ok: false, reason };
    for (const name of Object.keys(ROUTES)) {
      const result = await h.call(name, runtimeClaims(ROUTES[name].method));
      assert.equal(result.status, reason === "missing_token" ? 401 : 403, `${name} ${reason}`);
      assert.equal(result.body.reason, reason);
      assert.equal(result.body.runtime_capability_auth, true);
    }
    assert.deepEqual(
      { versionProbes: h.calls.versionProbes, rootRefreshes: h.calls.rootRefreshes, bodyReads: h.calls.bodyReads, facade: h.calls.facade },
      { versionProbes: 0, rootRefreshes: 0, bodyReads: 0, facade: [] }
    );
  }
});

test("P318 an unverified token gets the identical refusal for an existing and a missing Session ID", async () => {
  const h = harness(candidateSource);
  for (const name of ["binding", "preview", "chatBinding"]) {
    assert.deepEqual(await h.call(name, runtimeClaims(), "existing"), await h.call(name, runtimeClaims(), "missing"));
  }
});

test("P318 each route verifies with an existing Host-backed product scope", async () => {
  for (const [name, route] of Object.entries(ROUTES)) {
    const h = harness(candidateSource);
    await h.call(name, runtimeClaims(route.method));
    assert.deepEqual(h.calls.verifiedScopes, [route.scope], name);
    assert.equal(isHostBackedProductCapability(route.scope), true);
  }
});

for (const [label, grant] of [["live Session", liveGrant], ["Scheduler run", schedulerGrant]]) {
  test(`P318 a verified ${label} gets exactly Beta's results on all six routes`, async () => {
    for (const name of Object.keys(ROUTES)) {
      for (const sessionId of ["existing", "missing"]) {
        const base = harness(baseSource);
        const candidate = harness(candidateSource);
        candidate.state.verification = { ok: true, grant };
        const claims = runtimeClaims(ROUTES[name].method);
        assert.deepEqual(await candidate.call(name, claims, sessionId), await base.call(name, claims, sessionId), `${name} ${sessionId}`);
        assert.deepEqual(
          [candidate.calls.versionProbes, candidate.calls.rootRefreshes, candidate.calls.facade],
          [base.calls.versionProbes, base.calls.rootRefreshes, base.calls.facade]
        );
      }
    }
  });
}

test("P318 dashboard and other non-runtime callers are unchanged and never consult the token verifier", async () => {
  for (const claims of [dashboardClaims, deviceClaims]) {
    for (const name of Object.keys(ROUTES)) {
      for (const sessionId of ["existing", "missing"]) {
        const base = harness(baseSource);
        const candidate = harness(candidateSource);
        assert.deepEqual(await candidate.call(name, claims, sessionId), await base.call(name, claims, sessionId));
        assert.deepEqual(candidate.calls.verifiedScopes, []);
        assert.deepEqual(
          [candidate.calls.versionProbes, candidate.calls.rootRefreshes, candidate.calls.bodyReads, candidate.calls.facade],
          [base.calls.versionProbes, base.calls.rootRefreshes, base.calls.bodyReads, base.calls.facade]
        );
      }
    }
  }
});
