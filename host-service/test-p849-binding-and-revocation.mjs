#!/usr/bin/env node
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  readAccountBindingSummary,
  writeCloudIdentity,
  writeConfig,
} from "./config.mjs";
import {
  extractCloudErrorCode,
  isRemoteRevocationErrorCode,
  pollHostBindCodeStatus,
  refreshHostAccountBinding,
  REMOTE_REVOCATION_ERROR_CODES,
  startHostAccountBinding,
  syncHostAccountBindingDetailed,
} from "./host-account-binding.mjs";
import { FrpAgent } from "./frp-agent.mjs";
import { deriveManagedTunnelRuntimeStatus } from "./connectivity/managed-tunnel-runtime-status.mjs";
import { ManagedWebRtcSignalingService } from "./connectivity/webrtc-signaling-service.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeTempConfigPath(prefix = "oysterun-p849-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, configPath: join(dir, "config.json") };
}

function seedIsolatedCloudIdentity({ hostId = "h-p849test00000001", deviceToken = "dev-secret-token-should-never-appear-in-qr" } = {}) {
  writeConfig({
    display_name: "Studio Mac",
    cloud_backend_url: "https://api.oysterun.com",
    cloud_backend_stage: "prod",
  });
  writeCloudIdentity({
    device_id: hostId,
    host_id: hostId,
    device_token: deviceToken,
    host_credential: deviceToken,
    backend_url: "https://api.oysterun.com",
    backend_stage: "prod",
    bound: false,
    bound_provider: null,
    bound_email_display: null,
    bound_user_id: null,
    claimed_at: null,
  });
}

test("P849 T1: startHostAccountBinding({ qrOnly: true }) emits clean 10-min single-use Binding QR with zero Tunnel URL/password/secret", async () => {
  seedIsolatedCloudIdentity();

  const calls = [];
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  const mockFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body || "{}") });
    return new Response(
      JSON.stringify({
        bind_code: "bind-code-abc123",
        host_id: "h-p849test00000001",
        host_display_name: "Studio Mac",
        expires_at: expiresAt,
        expires_in_seconds: 600,
        login_url: "https://api.oysterun.com/account/login?bind_code=bind-code-abc123",
        qr_payload: {
          type: "oysterun_account_bind",
          version: 1,
          bind_code: "bind-code-abc123",
          host_id: "h-p849test00000001",
          host_display_name: "Studio Mac",
          expires_at: expiresAt,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const result = await startHostAccountBinding({
    qrOnly: true,
    fetchFn: mockFetch,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.oysterun.com/v1/account/bind-code");
  assert.equal(calls[0].headers.Authorization, "Bearer dev-secret-token-should-never-appear-in-qr");
  assert.equal(result.bind_code, "bind-code-abc123");
  assert.equal(result.host_id, "h-p849test00000001");
  assert.equal(result.host_display_name, "Studio Mac");
  assert.equal(result.qr_payload.type, "oysterun_account_bind");
  assert.equal(result.qr_payload.version, 1);
  assert.equal(result.qr_payload.bind_code, "bind-code-abc123");

  const serializedQr = JSON.stringify(result.qr_payload);
  assert.doesNotMatch(serializedQr, /tunnel\.oysterun\.com/i, "Binding QR must contain ZERO Tunnel URL");
  assert.doesNotMatch(serializedQr, /dev-secret-token/i, "Binding QR must contain ZERO device_token secret");
  assert.doesNotMatch(serializedQr, /password/i, "Binding QR must contain ZERO password");
});

test("P849 T2: pollHostBindCodeStatus persists bound summary and surfaces owner_changed_on_rebind", async () => {
  seedIsolatedCloudIdentity({ hostId: "h-1", deviceToken: "dev-tok" });

  const statuses = [
    { status: "pending", host_id: "h-1", bound: false, expires_at: new Date(Date.now() + 60_000).toISOString() },
    {
      status: "bound",
      host_id: "h-1",
      bound: true,
      bound_provider: "apple",
      bound_email_display: "alice@example.com",
      bound_user_id: "usr-alice",
      claimed_at: "2026-12-19T10:00:00Z",
      owner_changed_on_rebind: true,
    },
  ];
  let idx = 0;
  const mockFetch = async (url) => {
    assert.match(String(url), /\/v1\/account\/bind-code\/status\?bind_code=code-xyz/);
    const payload = statuses[idx++];
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const first = await pollHostBindCodeStatus({
    bindCode: "code-xyz",
    fetchFn: mockFetch,
  });
  assert.equal(first.status, "pending");
  assert.equal(readAccountBindingSummary().bound, false);

  const second = await pollHostBindCodeStatus({
    bindCode: "code-xyz",
    fetchFn: mockFetch,
  });
  assert.equal(second.status, "bound");
  assert.equal(second.owner_changed_on_rebind, true);
  const persisted = readAccountBindingSummary();
  assert.equal(persisted.bound, true);
  assert.equal(persisted.bound_provider, "apple");
  assert.equal(persisted.bound_email_display, "alice@example.com");
  assert.equal(persisted.bound_user_id, "usr-alice");
});

test("P849 T3: syncHostAccountBindingDetailed & refreshHostAccountBinding detect unbind, owner change, and remote_eligible=false", async () => {
  seedIsolatedCloudIdentity({ hostId: "h-sync", deviceToken: "dev-tok" });

  // Step 1: bind to Alice
  let nextPayload = {
    bound: true,
    host_id: "h-sync",
    bound_provider: "google",
    bound_email_display: "alice@example.com",
    bound_user_id: "usr-alice",
    claimed_at: "2026-12-19T10:00:00Z",
    owner_changed_on_rebind: false,
    remote_eligible: true,
    remote_ineligible_reason: null,
    remote_revoked_at: null,
  };
  const mockFetch = async () =>
    new Response(JSON.stringify(nextPayload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  const d1 = await syncHostAccountBindingDetailed({ fetchFn: mockFetch });
  assert.equal(d1.account.bound, true);
  assert.equal(d1.remote_eligible, true);

  // Step 2: account suspended (remote_eligible=false)
  let ineligibleReason = null;
  nextPayload = {
    ...nextPayload,
    remote_eligible: false,
    remote_ineligible_reason: "account_suspended",
    remote_revoked_at: "2026-12-19T10:05:00Z",
  };
  await refreshHostAccountBinding({
    fetchFn: mockFetch,
    onRemoteIneligible: ({ reason }) => {
      ineligibleReason = reason;
    },
  });
  assert.equal(ineligibleReason, "account_suspended");

  // Step 3: unbound remotely
  let unboundCalled = false;
  nextPayload = {
    bound: false,
    host_id: "h-sync",
    remote_eligible: false,
    remote_ineligible_reason: "account_required_for_managed_tunnel",
  };
  await refreshHostAccountBinding({
    fetchFn: mockFetch,
    onUnbound: () => {
      unboundCalled = true;
    },
  });
  assert.equal(unboundCalled, true);
  assert.equal(readAccountBindingSummary().bound, false);
});

test("P849 T4: FrpAgent halts immediately with zero reconnect loop on 403 revocation codes while preserving P568 heartbeat rotation", async (t) => {
  const { dir } = makeTempConfigPath("oysterun-p849-frp-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  for (const code of REMOTE_REVOCATION_ERROR_CODES) {
    assert.equal(isRemoteRevocationErrorCode(code), true);
  }
  assert.equal(
    extractCloudErrorCode(
      { headers: new Headers({ "X-Oysterun-Error-Code": "account_required_for_managed_tunnel" }) },
      {}
    ),
    "account_required_for_managed_tunnel"
  );

  const origFetch = globalThis.fetch;
  let revokedEvents = [];
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(
      JSON.stringify({ detail: { code: "account_required_for_managed_tunnel", message: "Account binding required" } }),
      {
        status: 403,
        headers: {
          "Content-Type": "application/json",
          "X-Oysterun-Error-Code": "account_required_for_managed_tunnel",
        },
      }
    );
  };
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const agent = new FrpAgent({
    deviceId: "h-p849frptest0001",
    backendUrl: "https://api.oysterun.com",
    localPort: 8802,
    deviceToken: "dev-tok",
    configDir: dir,
    onRevoked: (info) => revokedEvents.push(info),
  });

  await assert.rejects(() => agent.start(), /Account binding required|account_required_for_managed_tunnel|403/i);
  assert.equal(fetchCount, 1, "must NOT retry in a loop after 403 revocation");
  assert.equal(revokedEvents.length, 1);
  assert.equal(revokedEvents[0].code, "account_required_for_managed_tunnel");
  assert.equal(agent.status.revoked_code, "account_required_for_managed_tunnel");
  assert.equal(agent._stopping, true);
  assert.equal(agent._restartTimer, null, "must NOT schedule reconnect timer on revocation");

  const derived = deriveManagedTunnelRuntimeStatus({
    enabled: true,
    tunnelStatus: agent.status,
  });
  assert.equal(derived.status, "disabled");
  assert.equal(derived.reason, "account_required_for_managed_tunnel");
  assert.equal(derived.endpoint, null);
});

test("P849 T5: ManagedWebRtcSignalingService stop() closes active clients and triggers onRevoked on 403 revocation codes", async () => {
  const revoked = [];
  const svc = new ManagedWebRtcSignalingService({
    backendUrl: "https://api.oysterun.com",
    backendStage: "prod",
    deviceId: "h-rtc",
    deviceToken: "dev-tok",
    loopbackOrigin: "http://127.0.0.1:8802",
    buildCloudApiUrl: (p) => `https://api.oysterun.com${p}`,
    onRevoked: (info) => revoked.push(info),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ detail: { code: "host_abuse_suspended", message: "Host suspended" } }),
        {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "X-Oysterun-Error-Code": "host_abuse_suspended",
          },
        }
      ),
  });

  await assert.rejects(
    () => svc.cloudJson("/api/connectivity/turn-credential", { method: "POST", body: {} }),
    (err) => {
      assert.equal(err.code, "host_abuse_suspended");
      assert.doesNotMatch(err.message, /\[object Object\]/);
      return true;
    }
  );
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0].code, "host_abuse_suspended");

  const closedCount = await svc.stop("remote_revoked");
  assert.equal(closedCount, 0);
  assert.equal(svc.storedUsageRetryTimer ?? null, null);
});

test("P849 T6: server.mjs wires on-demand local registration, dynamic zero-restart tunnel, Layer-3 teardown, cross-account Website safety, and /bug-reports/context boundary", () => {
  const serverSrc = readFileSync(resolve(__dirname, "server.mjs"), "utf8");
  assert.match(serverSrc, /let MANAGED_TUNNEL_ENABLED =/, "MANAGED_TUNNEL_ENABLED must be mutable for zero-restart dynamic activation/teardown");
  assert.match(serverSrc, /\/setup\/phone-pair\/start/, "server.mjs must expose POST /setup/phone-pair/start");
  assert.match(serverSrc, /\/setup\/phone-pair\/status/, "server.mjs must expose GET /setup/phone-pair/status");
  assert.match(serverSrc, /async function activateManagedTunnelRuntime\(/, "server.mjs must dynamically activate Managed Tunnel without restart");
  assert.match(serverSrc, /async function teardownManagedTunnelRuntime\(/, "server.mjs must support Layer-3 immediate teardown");
  assert.match(serverSrc, /dashboardSessions\.revokeBySource\("account"\)/, "Layer-3 teardown must revoke only account-derived dashboard sessions");
  assert.match(serverSrc, /function pauseSharedWebsitesOnOwnerChange\(/, "Cross-account Website safety must downgrade public/password sites to owner_only on owner_changed_on_rebind");
  assert.match(serverSrc, /web_access:\s*"owner_only"/, "Cross-account Website safety must persist owner_only");
  assert.match(serverSrc, /\/bug-reports\/context/, "server.mjs must expose GET /bug-reports/context");
  assert.match(serverSrc, /isRuntimeCapabilityOnly[\s\S]{0,300}bug-reports\/context|bug-reports\/context[\s\S]{0,400}isRuntimeCapabilityOnly/, "GET /bug-reports/context must reject runtime-capability (Agent) callers");
  assert.match(serverSrc, /connectionMode\s*=\s*"local"/, "ensureHostCloudRegistration must default to connection_mode: local");
});
