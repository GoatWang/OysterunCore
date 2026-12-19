// P676 (Verifier finding): the restart trigger a Session-data timeout reports keeps its decision and round trip from
// the browser report through the Host normalizer into the Host log line ("[managed-webrtc] ..."), so the Host log can
// tell a kept connection from a rebuilt one and why. Real Host, browser diagnostics endpoint (P467 method).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = mkdtempSync(join(tmpdir(), "p676-log-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
const { writeCloudIdentity, writeConfig } = await import("./config.mjs");
const { hashDashboardPassword } = await import("./dashboard-password.mjs");
const { normalizeBrowserTransportDiagnostic } = await import("./connectivity/webrtc-signaling-service.mjs");
const { sanitizeBrowserTransportDiagnostic } = await import("../dev/client/connectivity/managed-host-browser.mjs");

// The record managed-host-browser.mjs sends after a Session-data timeout.
const trigger = {
  event_type: "managed_webrtc_restart_trigger",
  reason: "session_data_timeout",
  initiator: "network",
  result: "preserved",
  decision: "keep_host_working",
  duration_ms: 1840,
  rtt_ms: 212,
  selected_path: "webrtc",
  connection_id: "rtc-p676",
  page_visibility_state: "visible",
  app_state: "active",
  page_section: "chat",
  peer_state: "connected",
  ice_state: "connected",
};

test("P676 decision and rtt_ms survive the browser report and the Host normalizer, bounded like the other fields", () => {
  const reported = normalizeBrowserTransportDiagnostic(sanitizeBrowserTransportDiagnostic(trigger));
  assert.equal(reported.decision, "keep_host_working");
  assert.equal(reported.rtt_ms, 212);
  const bad = normalizeBrowserTransportDiagnostic({ ...trigger, decision: { x: 1 }, rtt_ms: -5 });
  assert.equal(bad.decision, undefined);
  assert.equal(bad.rtt_ms, undefined);
  assert.equal(normalizeBrowserTransportDiagnostic({ ...trigger, rtt_ms: 12.5 }).rtt_ms, undefined, "integer only");
  assert.equal(normalizeBrowserTransportDiagnostic({ ...trigger, rtt_ms: 2_678_400_001 }).rtt_ms, undefined);
});

test("P676 the Host log line of a restart trigger carries decision and rtt_ms", async () => {
  const port = await new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port: free } = server.address();
      server.close(() => resolve(free));
    });
  });
  const password = "p676-isolated-test";
  writeConfig({
    port,
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(password),
    managed_tunnel_enabled: true,
    default_browse_path: root,
  });
  writeCloudIdentity({
    device_id: "p676-host",
    host_id: "p676-host",
    device_token: "p676-isolated-token",
    host_credential: "p676-isolated-token",
    backend_url: "http://127.0.0.1:1",
    cloud_registration_state: "registered",
  });
  const env = { ...process.env, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1", OYSTERUN_REPO_ROOT: join(here, "..") };
  const child = spawn(process.execPath, ["server.mjs"], { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const logLines = () => logs.split("\n").filter((line) => line.includes("managed_webrtc_restart_trigger"));
  try {
    let ready = false;
    for (let attempt = 0; attempt < 150 && !ready; attempt += 1) {
      try { ready = (await fetch(`${base}/health`)).ok; } catch {}
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, logs);
    const login = await (await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password }),
    })).json();
    assert.ok(login.token, "dashboard login");
    const accepted = await fetch(`${base}/connectivity/webrtc/diagnostic`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${login.token}`, origin: base },
      body: JSON.stringify({ client_instance_id: "p676-client", event: sanitizeBrowserTransportDiagnostic(trigger) }),
    });
    assert.equal(accepted.status, 202, await accepted.clone().text());
    for (let attempt = 0; attempt < 50 && logLines().length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const line = logLines()[0];
    assert.ok(line?.startsWith("[managed-webrtc] "), logs);
    const record = JSON.parse(line.slice("[managed-webrtc] ".length));
    assert.equal(record.event_type, "managed_webrtc_restart_trigger");
    assert.equal(record.result, "preserved");
    assert.equal(record.decision, "keep_host_working");
    assert.equal(record.rtt_ms, 212);
    assert.equal(record.reason, "session_data_timeout");
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    rmSync(root, { recursive: true, force: true });
  }
});
