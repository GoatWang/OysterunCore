// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { deriveManagedTunnelRuntimeStatus } from "./connectivity/managed-tunnel-runtime-status.mjs";

assert.deepEqual(
  deriveManagedTunnelRuntimeStatus({
    enabled: false,
    persistedStatus: "disabled",
  }),
  {
    status: "disabled",
    reason: "managed_tunnel_disabled",
    detail: "",
    endpoint: null,
    persisted_status: "disabled",
  },
);

const recovered = deriveManagedTunnelRuntimeStatus({
  enabled: true,
  persistedStatus: "pending",
  persistedEndpoint:
    "https://h-abcd2345efgh5672.tunnel.oysterun.com",
  tunnelStatus: {
    alive: true,
    public_url:
      "https://h-abcd2345efgh5672.tunnel.oysterun.com",
    route_id: "route-1",
    route_status: "healthy",
    credential_state: "valid",
  },
});
assert.equal(recovered.status, "ready");
assert.equal(recovered.reason, "connector_route_healthy");
assert.equal(recovered.persisted_status, "pending");

assert.equal(
  deriveManagedTunnelRuntimeStatus({
    enabled: true,
    persistedStatus: "pending",
    tunnelStatus: {},
  }).reason,
  "route_not_allocated",
);

assert.equal(
  deriveManagedTunnelRuntimeStatus({
    enabled: true,
    persistedStatus: "ready",
    persistedEndpoint:
      "https://h-abcd2345efgh5672.tunnel.oysterun.com",
    tunnelStatus: {
      route_id: "route-1",
      route_status: "healthy",
      credential_state: "expired",
    },
  }).reason,
  "credential_authority_failure",
);

assert.equal(
  deriveManagedTunnelRuntimeStatus({
    enabled: true,
    persistedStatus: "ready",
    persistedEndpoint:
      "https://h-abcd2345efgh5672.tunnel.oysterun.com",
    tunnelStatus: {
      route_id: "route-1",
      route_status: "healthy",
      credential_state: "valid",
      last_error: "Cloud request failed (503)",
    },
  }).reason,
  "cloud_unavailable",
);

console.log("P037 Managed Tunnel runtime status checks passed");
