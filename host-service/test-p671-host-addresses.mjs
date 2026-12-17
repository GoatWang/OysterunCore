// P671: one Host under several addresses. /health reports host_address (the
// address a user should open now) and host_origins (all of this Host's
// addresses); sessions url and chat search build links from host_address,
// not from the caller's OYSTERUN_HOST_ORIGIN.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import { buildHostAddresses } from "./host-addresses.mjs";
import { FrpAgent } from "./frp-agent.mjs";
import { dispatchProductCommand } from "./cli/product-cli.mjs";

const H = "https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com";
const L = "https://demo-host.tunnel.oysterun.com";

let passed = 0;
const check = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

function agent(customProxyState, { custom = true } = {}) {
  const a = Object.create(FrpAgent.prototype);
  a.publicUrl = H;
  a._customProxyState = customProxyState;
  a.route = {
    managedEndpoint: H,
    managedHostname: new URL(H).host,
    customHostname: custom ? new URL(L).host : null,
    customEndpoint: custom ? L : null,
    publicEndpoint: custom ? L : H,
    customName: custom ? "demo-host" : null,
    routeToken: "x",
  };
  return a;
}
const fromAgent = (a, configManagedEndpoint = H) =>
  buildHostAddresses({
    publicEndpoint: a?.publicEndpoint,
    configManagedEndpoint,
    publicUrl: a?.publicUrl,
    routeNames: a?.routeNames || null,
    port: 9729,
  });

await check("custom name active: host_address is the custom name; both addresses are this Host", () => {
  assert.deepEqual(fromAgent(agent("active")), {
    host_address: L,
    host_origins: [L, H, "http://localhost:9729", "http://127.0.0.1:9729"],
  });
});

await check("custom proxy not active yet: host_address is h-; the custom name is still this Host", () => {
  for (const state of [null, "starting", "failed"]) {
    assert.deepEqual(fromAgent(agent(state)), {
      host_address: H,
      host_origins: [H, L, "http://localhost:9729", "http://127.0.0.1:9729"],
    }, String(state));
  }
});

await check("no custom name: h- only", () => {
  assert.deepEqual(fromAgent(agent(null, { custom: false })), {
    host_address: H,
    host_origins: [H, "http://localhost:9729", "http://127.0.0.1:9729"],
  });
});

await check("before the Managed connector starts: the configured h- address", () => {
  const a = Object.create(FrpAgent.prototype);
  a.route = null;
  a.publicUrl = null;
  a._customProxyState = null;
  assert.deepEqual(fromAgent(a), {
    host_address: H,
    host_origins: [H, "http://localhost:9729", "http://127.0.0.1:9729"],
  });
});

await check("route-less local Host: no host_address, only its local port", () => {
  assert.deepEqual(fromAgent(null, null), {
    host_address: null,
    host_origins: ["http://localhost:9729", "http://127.0.0.1:9729"],
  });
});

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}
// The caller's Session started while only h- was known (OYSTERUN_HOST_ORIGIN = h-).
const sessionEnv = {
  OYSTERUN_HOST_ORIGIN: H,
  OYSTERUN_SESSION_ID: "caller",
  OYSTERUN_AGENT_ID: "a1",
  OYSTERUN_CAPABILITY_TOKEN: "runtime-token",
};
function hostFetch(health, body, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    if (new URL(url).pathname === "/health") return response(200, health);
    return response(200, typeof body === "function" ? body(url) : body);
  };
}

await check("sessions url uses the Host's current address, not OYSTERUN_HOST_ORIGIN", async () => {
  for (const [health, origin] of [
    [{ host_address: L }, L],
    [{ host_address: H }, H],
    // P702: no shareable address is reported as such, never the CLI connection.
    [{ host_address: null }, null],
  ]) {
    const calls = [];
    const result = await dispatchProductCommand({ transport: FETCH_ROUTE,
      module: "sessions",
      action: "url",
      rest: [],
      options: { sessionId: "s1" },
      env: sessionEnv,
      fetchFn: hostFetch(health, { session_id: "s1", agent_id: "a1" }, calls),
    });
    assert.equal(result.target_url, origin && `${origin}/app/sessions/s1/chat`);
    if (!origin) assert.equal(result.message, "This Host has no shareable address.");
    const healthCall = calls.find((c) => new URL(c.url).pathname === "/health");
    assert.equal(healthCall.url, `${H}/health`, "the CLI still reaches the Host at OYSTERUN_HOST_ORIGIN");
    assert.equal(healthCall.init.headers.Authorization, undefined, "/health needs no token");
  }
});

await check("chat search open_url uses the Host's current address (one Session)", async () => {
  const calls = [];
  const result = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "chat",
    action: "search",
    rest: [],
    options: { query: "needle" },
    env: sessionEnv,
    fetchFn: hostFetch(
      { host_address: L },
      { results: [{ event_id: "$e1", open_path: "/app/sessions/caller/chat?focus_event_id=%24e1" }] },
      calls
    ),
  });
  assert.equal(result.results[0].open_url, `${L}/app/sessions/caller/chat?focus_event_id=%24e1`);
});

await check("chat search --all-sessions open_url uses the Host's current address", async () => {
  const group = {
    session_id: "s2",
    session_name: "Two",
    hit_count: 1,
    hits: [{ event: { event_id: "$e2", content: { body: "x" } } }],
  };
  for (const options of [{ query: "needle", allSessions: true }, { query: "needle", allSessions: true, sessionId: "s2" }]) {
    const calls = [];
    const result = await dispatchProductCommand({ transport: FETCH_ROUTE,
      module: "chat",
      action: "search",
      rest: [],
      options,
      env: sessionEnv,
      fetchFn: hostFetch({ host_address: L }, options.sessionId ? { group } : { groups: [group] }, calls),
    });
    assert.equal(result.results[0].open_url, `${L}/app/sessions/s2/chat?focus_event_id=%24e2`, JSON.stringify(options));
  }
});

console.log(`# pass ${passed}`);
