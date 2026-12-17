// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import {
  FrpAgent,
  renderManagedFrpcToml,
  validateManagedRoute,
  validateManagedRouteReadback,
} from "./frp-agent.mjs";
import {
  ManagedWebRtcSignalingService,
  authenticatedManagedHostOrigin,
  managedStunHostname,
} from "./connectivity/webrtc-signaling-service.mjs";

// P484: a custom Managed address is a second name of the same route (Cloud contract v2, section 5).
const TOKEN = "abcd2345efgh5672";
const MANAGED = `https://h-${TOKEN}.tunnel.oysterun.com`;
const routePayload = (extra = {}) => ({
  host_id: "host-p484",
  route_id: "route-p484",
  route_token: TOKEN,
  route_epoch: 4,
  managed_endpoint: MANAGED,
  status: "healthy",
  healthy: true,
  ...extra,
});
const opts = { deviceId: "host-p484" };

test("a Cloud without the new fields means no custom name; public endpoint is the permanent address", () => {
  const route = validateManagedRoute(routePayload(), opts);
  assert.equal(route.customName, null);
  assert.equal(route.customHostname, null);
  assert.equal(route.publicEndpoint, MANAGED);
  assert.equal(route.managedEndpoint, MANAGED);
});

test("a custom name gives the custom endpoint as public endpoint; h-<token> stays the managed endpoint", () => {
  const route = validateManagedRoute(
    routePayload({
      custom_name: "my-mac",
      custom_endpoint: "https://my-mac.tunnel.oysterun.com",
      public_endpoint: "https://my-mac.tunnel.oysterun.com",
    }),
    opts,
  );
  assert.equal(route.customHostname, "my-mac.tunnel.oysterun.com");
  assert.equal(route.publicEndpoint, "https://my-mac.tunnel.oysterun.com");
  assert.equal(route.managedEndpoint, MANAGED);
  assert.equal(route.routeToken, TOKEN, "the route token is unchanged");
});

test("the rehearsal Managed domain is used for the custom hostname too", () => {
  const route = validateManagedRoute(
    routePayload({
      managed_endpoint: `https://h-${TOKEN}.m10-test.oysterun.com`,
      custom_name: "rehearsal-a",
      custom_endpoint: "https://rehearsal-a.m10-test.oysterun.com",
      public_endpoint: "https://rehearsal-a.m10-test.oysterun.com",
    }),
    { ...opts, managedDomain: "m10-test.oysterun.com" },
  );
  assert.equal(route.customHostname, "rehearsal-a.m10-test.oysterun.com");
});

test("inconsistent or invalid custom fields are refused", () => {
  assert.throws(() => validateManagedRoute(routePayload({ custom_endpoint: "https://x.tunnel.oysterun.com" }), opts), /has no custom name/);
  assert.throws(() => validateManagedRoute(routePayload({ public_endpoint: "https://other.tunnel.oysterun.com" }), opts), /public endpoint/);
  assert.throws(() => validateManagedRoute(routePayload({ custom_name: "Bad_Name" }), opts), /invalid/);
  assert.throws(() => validateManagedRoute(routePayload({ custom_name: "h-abc" }), opts), /invalid/);
  assert.throws(
    () => validateManagedRoute(routePayload({ custom_name: "my-mac", custom_endpoint: "https://evil.example.com" }), opts),
    /custom_endpoint does not match/,
  );
});

test("website links (route readback) use the public endpoint", () => {
  const payload = routePayload({
    custom_name: "my-mac",
    public_endpoint: "https://my-mac.tunnel.oysterun.com",
    connector_last_seen_at: new Date().toISOString(),
  });
  const activeRoute = validateManagedRoute(payload, opts);
  const readback = validateManagedRouteReadback(payload, { activeRoute, deviceId: "host-p484" });
  assert.equal(readback.canonical_origin, "https://my-mac.tunnel.oysterun.com");
});

test("the agent's website-link readback names h- until the custom proxy is active", async () => {
  const payload = routePayload({
    custom_name: "my-mac",
    public_endpoint: "https://my-mac.tunnel.oysterun.com",
    connector_last_seen_at: new Date().toISOString(),
  });
  const agent = new FrpAgent({ deviceId: "host-p484", backendUrl: "https://api.oysterun.com", localPort: 9449, deviceToken: "device-token" });
  agent._alive = true;
  agent.route = validateManagedRoute(payload, opts);
  agent._requestJson = async () => payload;
  for (const [state, expected] of [
    ["starting", MANAGED],
    ["failed", MANAGED],
    ["active", "https://my-mac.tunnel.oysterun.com"],
  ]) {
    agent._customProxyState = state;
    assert.equal((await agent.readRegisteredManagedRoute()).canonical_origin, expected, state);
  }
});

const tomlBase = {
  deviceId: "host-p484",
  localPort: 9449,
  connectorCredential: "cred",
  connectorInstanceId: "inst-1",
  routeToken: TOKEN,
  trustedCaFile: "/tmp/ca.pem",
};

test("frp config: h-<token> proxy always, a second \"custom\" proxy only when a custom name is set", () => {
  const without = renderManagedFrpcToml(tomlBase);
  assert.match(without, new RegExp(`subdomain = "h-${TOKEN}"`));
  assert.equal(without.match(/\[\[proxies\]\]/g).length, 1);
  assert.doesNotMatch(without, /customDomains|name = "custom"/);
  const withName = renderManagedFrpcToml({ ...tomlBase, customHostname: "my-mac.tunnel.oysterun.com" });
  assert.equal(withName.match(/\[\[proxies\]\]/g).length, 2);
  assert.match(withName, new RegExp(`name = "bootstrap"\ntype = "http"\nsubdomain = "h-${TOKEN}"\n`));
  assert.match(withName, /name = "custom"\ntype = "http"\nsubdomain = "my-mac"\nlocalIP = "127\.0\.0\.1"\nlocalPort = 9449\n/);
  // frps refuses a customDomains entry under its own subDomainHost (P484 rehearsal canary).
  assert.doesNotMatch(withName, /customDomains/);
  assert.throws(() => renderManagedFrpcToml({ ...tomlBase, customHostname: "bad host" }), /customHostname is invalid/);
});

test("the Host is ready on its h- proxy alone; the custom proxy is reported separately", () => {
  const makeAgent = (route, publicUrl) => {
    const agent = new FrpAgent({ deviceId: "host-p484", backendUrl: "https://api.oysterun.com", localPort: 9449, deviceToken: "device-token" });
    agent._startHeartbeat = () => {};
    agent._sendHeartbeat = async () => {};
    agent.route = route;
    agent.publicUrl = publicUrl;
    agent._customProxyState = route.customHostname ? "starting" : null;
    const ready = [];
    agent.on("ready", (url) => ready.push(url));
    return { agent, ready };
  };
  const line = (proxy, text) => `2026-11-14 05:31:07.700 [I] [proxy_manager.go:173] [abc123] [${proxy}] ${text}`;
  const named = validateManagedRoute(routePayload({ custom_name: "my-mac", public_endpoint: "https://my-mac.tunnel.oysterun.com" }), opts);

  // The custom proxy is refused: the Host still becomes ready on h-<token>, the custom name shows failed.
  const refused = makeAgent(named, MANAGED);
  assert.equal(refused.agent.status.custom_endpoint_state, "starting");
  refused.agent._handleLogLine(line("bootstrap", "start proxy success"));
  assert.deepEqual(refused.ready, [MANAGED]);
  refused.agent._handleLogLine(line("custom", "start error: new proxy [host-p484.custom] error: proxy_route_mismatch"));
  assert.equal(refused.agent.status.custom_endpoint_state, "failed");
  assert.match(refused.agent.status.custom_endpoint_error, /\[custom\] start error/);
  // A refused custom proxy: QR, App, website and OYSTERUN_HOST_ORIGIN keep the working h- address.
  assert.equal(refused.agent.publicEndpoint, MANAGED);
  assert.equal(refused.agent.status.public_endpoint, MANAGED);

  // Both proxies start: ready once, the custom name active.
  const both = makeAgent(named, MANAGED);
  assert.equal(both.agent.publicEndpoint, MANAGED, "starting: the h- address is advertised");
  both.agent._handleLogLine(line("custom", "start proxy success"));
  assert.equal(both.agent.publicEndpoint, "https://my-mac.tunnel.oysterun.com", "active: the custom address is advertised");
  assert.deepEqual(both.ready, [], "the custom proxy alone is not readiness");
  assert.equal(both.agent.status.custom_endpoint_state, "active");
  both.agent._handleLogLine(line("bootstrap", "start proxy success"));
  assert.deepEqual(both.ready, [MANAGED]);

  // No custom name: unchanged behaviour, no custom state.
  const plain = makeAgent(validateManagedRoute(routePayload(), opts), MANAGED);
  plain.agent._handleLogLine(line("bootstrap", "start proxy success"));
  assert.deepEqual(plain.ready, [MANAGED]);
  assert.equal(plain.agent.status.custom_endpoint_state, null);
});

function fakeAgent(cloud) {
  const agent = new FrpAgent({
    deviceId: "host-p484",
    backendUrl: "https://api.oysterun.com",
    localPort: 9449,
    heartbeatInterval: 60_000,
    deviceToken: "device-token",
    credentialRefreshLeadMs: 10 * 60 * 1000,
    credentialRefreshRetryMs: 25,
  });
  const calls = [];
  agent._requestJson = async (apiPath, { method, body }) => {
    calls.push({ apiPath, method, body });
    return cloud(apiPath, method, body);
  };
  agent._writeConfig = async () => {
    calls.push({ wrote: agent.route.customHostname || null });
  };
  agent._sendHeartbeat = async () => {};
  agent._scheduleCredentialRefresh = () => {};
  agent.route = validateManagedRoute(routePayload(), opts);
  agent.publicUrl = MANAGED;
  agent.connectorCredential = "old";
  agent.credentialExpiresAtMs = Date.now() + 3_600_000;
  return { agent, calls };
}

test("the agent calls Cloud's custom-name endpoints with the Device bearer path", async () => {
  const { agent, calls } = fakeAgent((apiPath, method) => ({ ok: true, apiPath, method }));
  await agent.readCustomName();
  await agent.checkCustomNameAvailability("my mac?");
  await agent.setCustomName("my-mac");
  await agent.releaseCustomName();
  assert.deepEqual(
    calls.map((call) => [call.method, call.apiPath, call.body || null]),
    [
      ["GET", "/api/connectivity/host/custom-name", null],
      ["GET", "/api/connectivity/host/custom-name/availability?name=my+mac%3F", null],
      ["PUT", "/api/connectivity/host/custom-name", { name: "my-mac" }],
      ["DELETE", "/api/connectivity/host/custom-name", null],
    ],
  );
});

test("after a change: route read again, new credential (old one revoked), custom proxy written, frpc restarted", async () => {
  let restarted = 0;
  const { agent, calls } = fakeAgent((apiPath) => {
    if (apiPath === "/api/connectivity/host/route") {
      return routePayload({ custom_name: "my-mac", public_endpoint: "https://my-mac.tunnel.oysterun.com" });
    }
    if (apiPath === "/api/connectivity/host/connector-credential") {
      return {
        credential_kind: "connector",
        credential: "new-credential-with-name",
        credential_id: "cred-2",
        host_id: "host-p484",
        route_id: "route-p484",
        route_epoch: 4,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      };
    }
    throw new Error(`unexpected ${apiPath}`);
  });
  agent.proc = { pid: 1 };
  agent._restartWithCurrentCredential = async () => {
    restarted += 1;
  };
  const events = [];
  agent.on("route_names_changed", (names) => events.push(names));
  const names = await agent.applyCustomNameChange();
  assert.equal(agent.connectorCredential, "new-credential-with-name");
  assert.deepEqual(calls.map((call) => call.apiPath || `write:${call.wrote}`), [
    "/api/connectivity/host/route",
    "/api/connectivity/host/connector-credential",
    "write:my-mac.tunnel.oysterun.com",
  ]);
  assert.equal(restarted, 1);
  // Until the custom proxy runs, the Host keeps advertising its permanent h- address.
  assert.equal(names.public_endpoint, MANAGED);
  assert.equal(names.custom_endpoint, "https://my-mac.tunnel.oysterun.com");
  assert.equal(names.route_token, TOKEN, "the page gets the route token from the Host");
  assert.equal(agent.publicEndpoint, MANAGED);
  agent._handleLogLine("2026-11-14 05:31:08.000 [I] [proxy_manager.go:173] [abc123] [custom] start proxy success");
  assert.equal(agent.publicEndpoint, "https://my-mac.tunnel.oysterun.com");
  assert.equal(agent.routeNames.public_endpoint, "https://my-mac.tunnel.oysterun.com");
  assert.equal(events.length, 1);
});

// P484 rehearsal r3: a Host that re-read its route during a rollback window
// (previous Cloud, no custom names) gets its restored name back at its next
// SCHEDULED credential refresh, without a Host restart.
function scheduledRefreshAgent(cloudRoute) {
  let restarts = 0;
  const { agent, calls } = fakeAgent((apiPath) => {
    if (apiPath === "/api/connectivity/host/route") return cloudRoute;
    if (apiPath === "/api/connectivity/host/connector-credential") {
      return {
        credential_kind: "connector",
        credential: "refreshed-credential",
        credential_id: "cred-3",
        host_id: "host-p484",
        route_id: "route-p484",
        route_epoch: 4,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      };
    }
    throw new Error(`unexpected ${apiPath}`);
  });
  agent.proc = { pid: 1 };
  agent._restartWithCurrentCredential = async () => {
    restarts += 1;
  };
  const events = [];
  agent.on("route_names_changed", (names) => events.push(names));
  return { agent, calls, events, restarts: () => restarts };
}

test("the scheduled refresh re-reads the route: a restored custom name returns and frpc restarts once", async () => {
  const { agent, calls, events, restarts } = scheduledRefreshAgent(
    routePayload({ custom_name: "my-mac", public_endpoint: "https://my-mac.tunnel.oysterun.com" }),
  );
  assert.equal(agent.route.customHostname, null, "the Host lost its name during the rollback window");
  await agent._scheduledRouteAndCredentialRefresh();
  assert.deepEqual(calls.map((call) => call.apiPath || `write:${call.wrote}`), [
    "/api/connectivity/host/route",
    "/api/connectivity/host/connector-credential",
    "write:my-mac.tunnel.oysterun.com",
  ]);
  assert.equal(agent.route.customHostname, "my-mac.tunnel.oysterun.com");
  assert.equal(agent.connectorCredential, "refreshed-credential");
  assert.equal(restarts(), 1, "frpc restarts with the custom proxy, as after a rename");
  assert.equal(events.length, 1);
});

test("the scheduled refresh keeps frpc running when the route names are unchanged", async () => {
  const { agent, events, restarts } = scheduledRefreshAgent(routePayload());
  await agent._scheduledRouteAndCredentialRefresh();
  assert.equal(agent.connectorCredential, "refreshed-credential");
  assert.equal(restarts(), 0, "P340: a plain credential refresh never restarts frpc");
  assert.equal(events.length, 0);
});

test("the scheduled refresh drops a custom name the Cloud no longer has", async () => {
  const { agent, calls, restarts } = scheduledRefreshAgent(routePayload());
  agent.route = validateManagedRoute(
    routePayload({ custom_name: "my-mac", public_endpoint: "https://my-mac.tunnel.oysterun.com" }),
    opts,
  );
  await agent._scheduledRouteAndCredentialRefresh();
  assert.equal(agent.route.customHostname, null);
  assert.deepEqual(calls.filter((call) => "wrote" in call), [{ wrote: null }]);
  assert.equal(restarts(), 1);
});

// P568: after a Cloud rollback and redeploy, Cloud revokes the credential of a Host whose
// restored custom name its credential lacks. The next heartbeat answers revoked; the Host
// re-reads its route there (not only at the ~50-min scheduled refresh), so the name returns
// within one heartbeat, with the same single frpc restart a rename makes.
function heartbeatRefused(agent, status, code) {
  const answer = agent._requestJson;
  agent._requestJson = async (apiPath, options) => {
    if (apiPath === "/api/connectivity/connector/heartbeat") {
      const error = new Error(`${apiPath} returned ${status}: ${code}`);
      error.httpStatus = status;
      error.responseCode = code;
      throw error;
    }
    return answer(apiPath, options);
  };
  agent._sendHeartbeat = FrpAgent.prototype._sendHeartbeat;
}

test("P568: a revoked heartbeat re-reads the route; a restored name returns with one frpc restart", async () => {
  const { agent, calls, events, restarts } = scheduledRefreshAgent(
    routePayload({ custom_name: "my-mac", public_endpoint: "https://my-mac.tunnel.oysterun.com" }),
  );
  heartbeatRefused(agent, 403, "connectivity_credential_revoked");
  await agent._sendHeartbeat();
  assert.deepEqual(calls.map((call) => call.apiPath || `write:${call.wrote}`), [
    "/api/connectivity/host/route",
    "/api/connectivity/host/connector-credential",
    "write:my-mac.tunnel.oysterun.com",
  ]);
  assert.equal(agent.route.customHostname, "my-mac.tunnel.oysterun.com");
  assert.equal(agent.connectorCredential, "refreshed-credential");
  assert.equal(restarts(), 1);
  assert.equal(events.length, 1);
});

test("P568: a revoked heartbeat with unchanged names renews the credential without a restart", async () => {
  const { agent, calls, restarts } = scheduledRefreshAgent(routePayload());
  heartbeatRefused(agent, 403, "connectivity_credential_revoked");
  await agent._sendHeartbeat();
  assert.deepEqual(calls.map((call) => call.apiPath || "write"), [
    "/api/connectivity/host/route",
    "/api/connectivity/host/connector-credential",
    "write",
  ]);
  assert.equal(agent.connectorCredential, "refreshed-credential");
  assert.equal(restarts(), 0, "P340: open pages keep the running connector");
});

test("P568: an authority-changed heartbeat takes the same route re-read", async () => {
  const { agent, restarts } = scheduledRefreshAgent(
    routePayload({ custom_name: "my-mac", public_endpoint: "https://my-mac.tunnel.oysterun.com" }),
  );
  heartbeatRefused(agent, 409, "connectivity_credential_authority_changed");
  await agent._sendHeartbeat();
  assert.equal(agent.route.customHostname, "my-mac.tunnel.oysterun.com");
  assert.equal(restarts(), 1);
});

test("P568: other heartbeat failures do not re-read the route", async () => {
  for (const [status, code] of [[503, "upstream_unavailable"], [409, "connectivity_route_busy"], [401, "unauthorized"]]) {
    const { agent, calls, restarts } = scheduledRefreshAgent(routePayload());
    heartbeatRefused(agent, status, code);
    await agent._sendHeartbeat();
    assert.deepEqual(calls, [], `${status} ${code}`);
    assert.equal(restarts(), 0);
  }
});

test("Cloud error codes reach the caller unchanged", async () => {
  const { agent } = fakeAgent(() => {
    const error = new Error("/api/connectivity/host/custom-name returned 409: custom_name_taken");
    error.httpStatus = 409;
    error.responseCode = "custom_name_taken";
    throw error;
  });
  await assert.rejects(agent.setCustomName("taken"), (error) => error.responseCode === "custom_name_taken" && error.httpStatus === 409);
});

test("WebRTC accepts a page on the custom name or the permanent name, nothing else", () => {
  const managed = `h-${TOKEN}.tunnel.oysterun.com`;
  assert.equal(authenticatedManagedHostOrigin(`https://${managed}/`, managed, "my-mac.tunnel.oysterun.com"), `https://${managed}`);
  assert.equal(
    authenticatedManagedHostOrigin("https://my-mac.tunnel.oysterun.com/", managed, "my-mac.tunnel.oysterun.com"),
    "https://my-mac.tunnel.oysterun.com",
  );
  assert.throws(() => authenticatedManagedHostOrigin("https://my-mac.tunnel.oysterun.com/", managed, null), /does not match/);
  assert.throws(() => authenticatedManagedHostOrigin("https://other.tunnel.oysterun.com/", managed, "my-mac.tunnel.oysterun.com"), /does not match/);
});

// P484: the browser's ICE servers use the STUN name of the Host's own Managed domain, beside its TURN names.
async function browserIceServersFor(managedDomain) {
  const service = new ManagedWebRtcSignalingService({
    backendUrl: "https://cloud.invalid",
    backendStage: "prod",
    deviceId: "host-p484",
    deviceToken: "host-p484-token",
    loopbackOrigin: "http://127.0.0.1:9",
    buildCloudApiUrl: (base, path) => `${base}${path}`,
    stunHostname: managedStunHostname(managedDomain),
    transportUsageReportingEnabled: false,
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      if (url.pathname.endsWith("/host/quota")) {
        return Response.json({
          host_id: "host-p484",
          managed_hostname: `h-${TOKEN}.${managedDomain}`,
          period_start: "2026-11-01",
          relay_egress_bytes: 0,
          monthly_limit_bytes: 10 * 1024 * 1024 * 1024,
          warning_threshold_bytes: 8 * 1024 * 1024 * 1024,
          percent_used: 0,
          state: "normal",
          bootstrap_relay_allowed: true,
          turn_credential_allowed: true,
          stun_direct_allowed: true,
          explicit_direct_allowed: true,
          residual_turn_credential_max_seconds: 3600,
          transport_policy: {
            schema_version: "oysterun.connectivity.transport_policy.v1",
            rollout_mode: "public",
            rollout_cohort: "public",
            bootstrap_enabled: true,
            webrtc_enabled: true,
            turn_enabled: true,
            protocol_min_version: 1,
            protocol_max_version: 1,
          },
        });
      }
      if (url.pathname.endsWith("/host/turn-credential")) {
        return Response.json({
          urls: [
            `turn:turn.${managedDomain}:3478?transport=udp`,
            `turns:turn.${managedDomain}:443?transport=tcp`,
          ],
          username: "p484-turn-user",
          credential: "p484-turn-password",
          expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        });
      }
      throw new Error(`Unexpected Cloud request: ${url.pathname}`);
    },
  });
  const configuration = await service.browserConfiguration();
  assert.equal(configuration.status, "managed_webrtc_available");
  return configuration.ice_servers;
}

test("browser ICE servers use stun.<Managed domain>: production keeps its name, a rehearsal domain gets its own", async () => {
  for (const domain of ["tunnel.oysterun.com", "m10-test.oysterun.com"]) {
    assert.deepEqual(await browserIceServersFor(domain), [
      { urls: [`stun:stun.${domain}:3478`] },
      {
        urls: [`turn:turn.${domain}:3478?transport=udp`, `turns:turn.${domain}:443?transport=tcp`],
        username: "p484-turn-user",
        credential: "p484-turn-password",
      },
    ]);
  }
});

test("the STUN name needs a Managed domain", () => {
  assert.equal(managedStunHostname(" M10-Test.Oysterun.com "), "stun.m10-test.oysterun.com");
  assert.throws(() => managedStunHostname(""), /Managed tunnel domain is required/);
});
