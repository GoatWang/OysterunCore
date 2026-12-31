#!/usr/bin/env node
/**
 * P901 Host Backend Verification Suite (Host Preferences & Pairing QR Setup Fixes):
 * - R5 (Owner 1059666 A): monotonic remote_access_setup_completed_once flag + upgrade backfill + never resets on disable/unbind
 * - Dual-mode pending/suspended Relay no-fallback + expected_target_url/kind 409 mismatch guard
 * - Atomic one-time QR redemption (POST /auth/qr/redeem-one-time) for unchecked QR & keystore-unavailable fallback (source="one_time_qr", no key, no push)
 * - R6 (Owner 1059908 A): immediate invalidation on uncheck for BOTH routine Pairing QR (POST /auth/pairing-qr/cancel)
 *   and first-time Binding QR (POST /setup/phone-pair/cancel -> local proof + per-bind-code poller stop + Cloud POST /v1/account/bind/cancel),
 *   including Cloud failure reporting (partial_cancel_failed) and concurrent-QR isolation
 * - Owner 1059819 A: Web Passkey backend endpoints preserved (/auth/passkey/register/options, /auth/devices, revoke)
 */
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { hashDashboardPassword } from "./dashboard-password.mjs";
import { buildCanonicalAuthPayload } from "./p851-zero-trust-auth.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

async function allocatePort() {
  return await new Promise((resolvePort, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolvePort(addr.port)));
    });
  });
}

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function startMockCloudServer() {
  const state = {
    bindCounter: 0,
    activeBindCodes: new Map(),
    cancelCalls: [],
    statusPolls: [],
    failNextCancelStatus: null,
    bound: false,
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname;
    const send = (code, payload) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.method === "POST" && path === "/api/device/register") {
      return send(200, {
        device_id: "host-p901-cloud-id",
        host_id: "host-p901-cloud-id",
        device_token: "tok-p901-cloud-device",
        host_credential: "tok-p901-cloud-device",
      });
    }
    if (req.method === "POST" && path === "/v1/account/bind-code") {
      state.bindCounter += 1;
      const bindCode = `bind-p901-${state.bindCounter}`;
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      state.activeBindCodes.set(bindCode, { status: "pending", expires_at: expiresAt });
      return send(200, {
        bind_code: bindCode,
        host_id: "host-p901-cloud-id",
        host_display_name: "P901 Host",
        expires_at: expiresAt,
        expires_in_seconds: 600,
        login_url: `https://cloud.test/bind/${bindCode}`,
      });
    }
    if (req.method === "GET" && path === "/v1/account/bind-code/status") {
      const bindCode = url.searchParams.get("bind_code") || "";
      state.statusPolls.push(bindCode);
      const entry = state.activeBindCodes.get(bindCode);
      if (!entry) return send(404, { detail: { error_code: "bind_code_not_found", message: "Not found" } });
      return send(200, {
        status: entry.status,
        host_id: "host-p901-cloud-id",
        expires_at: entry.expires_at,
        bound: entry.status === "bound",
      });
    }
    if (req.method === "POST" && path === "/v1/account/bind/cancel") {
      const body = await readJsonBody(req);
      state.cancelCalls.push({
        auth: req.headers.authorization || "",
        bind_code: body.bind_code || null,
      });
      if (state.failNextCancelStatus) {
        const failCode = state.failNextCancelStatus;
        state.failNextCancelStatus = null;
        return send(failCode, {
          detail: {
            error_code: "cloud_bind_cancel_unavailable",
            message: "Simulated Cloud bind cancel failure",
          },
        });
      }
      const entry = state.activeBindCodes.get(body.bind_code);
      if (entry) entry.status = "cancelled";
      return send(200, { status: "cancelled", host_id: "host-p901-cloud-id" });
    }
    if (req.method === "GET" && path === "/v1/account/host-binding") {
      return send(200, {
        bound: state.bound,
        remote_eligible: state.bound,
        remote_ineligible_reason: state.bound ? null : "account_required_for_managed_tunnel",
        ...(state.bound
          ? {
              bound_user_id: "usr-p901",
              bound_provider: "google",
              bound_email_display: "p901@example.com",
              claimed_at: "2026-12-31T00:00:00Z",
            }
          : {}),
      });
    }
    if (req.method === "POST" && path === "/v1/account/unbind") {
      state.bound = false;
      return send(200, { status: "unbound", host_id: "host-p901-cloud-id", was_bound: true });
    }
    return send(404, { detail: `Unhandled mock Cloud path: ${req.method} ${path}` });
  });
  return { server, state };
}

async function startHost({
  configDir,
  port,
  sitePort,
  cloudUrl,
  initialConfig = {},
  initialCloudIdentity = null,
}) {
  mkdirSync(configDir, { recursive: true });
  const password = "p901-test-password";
  const cfg = {
    port,
    display_name: "P901 Test Host",
    dashboard_user: "owner",
    dashboard_password_hash: hashDashboardPassword(password),
    default_browse_path: configDir,
    managed_tunnel_enabled: false,
    managed_tunnel_status: "disabled",
    managed_endpoint: null,
    ...initialConfig,
  };
  writeFileSync(join(configDir, "config.json"), JSON.stringify(cfg, null, 2), { mode: 0o600 });
  if (initialCloudIdentity) {
    writeFileSync(
      join(configDir, "cloud_identity.json"),
      JSON.stringify(initialCloudIdentity, null, 2),
      { mode: 0o600 }
    );
  }

  const tempHome = join(configDir, "home");
  mkdirSync(tempHome, { recursive: true });
  const child = spawn(process.execPath, [join(REPO_ROOT, "host-service/server.mjs")], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOME: tempHome,
      OYSTERUN_CONFIG_DIR: configDir,
      OYSTERUN_PORT: String(port),
      OYSTERUN_SITE_PORT: String(sitePort),
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
      OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
      OYSTERUN_BOUNDARY_TEST: "1",
      OYSTERUN_REPO_ROOT: REPO_ROOT,
      OYSTERUN_DISABLE_AUTO_UPDATE_CHECK: "1",
      OYSTERUN_DISABLE_MANAGED_TUNNEL_CONNECTOR: "1",
      OYSTERUN_BACKEND_URL: cloudUrl,
      OYSTERUN_EXPECTED_CLOUD_ORIGIN: cloudUrl,
      OYSTERUN_PHONE_PAIR_POLL_INTERVAL_MS: "200",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  child.stdout.on("data", (d) => (logs += d.toString()));
  child.stderr.on("data", (d) => (logs += d.toString()));

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Host exited early (${child.exitCode}):\n${logs}`);
    }
    try {
      const r = await fetch(`${baseUrl}/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200, `Host failed to start:\n${logs}`);

  // Sign in via dashboard password to obtain session token
  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "owner", password }),
  });
  assert.equal(loginRes.status, 200, `Login failed: ${await loginRes.clone().text()}`);
  const loginData = await loginRes.json();
  const token = loginData.token;
  assert.ok(token, "Expected dashboard session token");

  const api = async (path, { method = "GET", body = undefined, auth = true, headers = {} } = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(auth ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  };

  const stop = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((r) => {
        const t = setTimeout(r, 3000);
        child.once("exit", () => {
          clearTimeout(t);
          r();
        });
      });
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  };

  return { baseUrl, api, stop, getLogs: () => logs };
}

function makeNativeEnrollRequest(qrPayload) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spkiB64 = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const expiresAtMs = Date.parse(qrPayload.expires_at || qrPayload.local_enrollment?.expires_at);
  const enrId = qrPayload.enrollment_id || qrPayload.local_enrollment?.enrollment_id;
  const enrSecret = qrPayload.enrollment_secret || qrPayload.local_enrollment?.enrollment_secret;
  const hostFp = qrPayload.host_fingerprint || qrPayload.local_enrollment?.host_fingerprint;
  // Compute keyFingerprint using node:crypto SHA-256 of DER SPKI
  return import("node:crypto").then(({ createHash }) => {
    const keyFingerprint = createHash("sha256")
      .update(Buffer.from(spkiB64, "base64"))
      .digest("hex");
    const canonical = buildCanonicalAuthPayload({
      operation: "device-enrollment",
      hostId: qrPayload.host_id,
      hostFingerprint: hostFp,
      credentialId: keyFingerprint,
      transactionId: enrId,
      nonce: enrSecret,
      expiresAtMs,
      extra: { public_key_fingerprint: keyFingerprint },
    });
    const sig = cryptoSign("sha256", Buffer.from(canonical, "utf8"), {
      key: privateKey,
      dsaEncoding: "der",
    }).toString("base64");
    return {
      enrollment_id: enrId,
      enrollment_secret: enrSecret,
      host_id: qrPayload.host_id,
      host_fingerprint: hostFp,
      public_key_spki_b64: spkiB64,
      signature_b64: sig,
      platform: "ios",
      label: "P901 Test iPhone",
      hardware_backed: true,
    };
  });
}

const workDir = mkdtempSync(join(tmpdir(), "oysterun-p901-backend-"));
const mockCloud = startMockCloudServer();
let host1 = null;
let host2 = null;

try {
  const cloudPort = await allocatePort();
  await new Promise((r) => mockCloud.server.listen(cloudPort, "127.0.0.1", r));
  const cloudUrl = `http://127.0.0.1:${cloudPort}`;

  // ── T1 + T2 + T3 + T4 + T5 + T6 on Fresh Host ─────────────────────────────
  const port1 = await allocatePort();
  const sitePort1 = await allocatePort();
  host1 = await startHost({
    configDir: join(workDir, "fresh-host"),
    port: port1,
    sitePort: sitePort1,
    cloudUrl,
  });

  // T1a: Fresh Host starts with remote_access_setup_completed_once=false in BOTH /setup/status & /dev/preferences
  const setupStatusFresh = await host1.api("/setup/status");
  assert.equal(setupStatusFresh.status, 200);
  assert.equal(setupStatusFresh.json.remote_access_setup_completed_once, false);
  const prefsFresh = await host1.api("/dev/preferences");
  assert.equal(prefsFresh.status, 200);
  assert.equal(prefsFresh.json.remote_access_setup_completed_once, false);

  // Configure Self-Hosted URL (account-free) for routine Pairing QR tests
  const saveSh = await host1.api("/dev/self-hosted", {
    method: "PUT",
    body: {
      self_hosted_enabled: true,
      self_hosted_url: "https://desk.example.com",
      self_hosted_qr_target_preference: "self_hosted",
    },
  });
  assert.equal(saveSh.status, 200);

  // T2a: Target mismatch fails closed with 409 pairing_qr_target_changed
  const mismatchUrl = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: {
      allow_device_key: false,
      expected_target_url: "https://wrong.example.com",
      expected_target_kind: "self_hosted",
    },
  });
  assert.equal(mismatchUrl.status, 409);
  assert.equal(mismatchUrl.json.code, "pairing_qr_target_changed");

  const mismatchKind = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: {
      allow_device_key: false,
      expected_target_url: "https://desk.example.com",
      expected_target_kind: "managed_tunnel",
    },
  });
  assert.equal(mismatchKind.status, 409);
  assert.equal(mismatchKind.json.code, "pairing_qr_target_changed");

  // T2b + T3a: Unchecked Pairing QR (allow_device_key=false) omits cloud_push, rejects /auth/devices/enroll,
  // and redeems ONCE via /auth/qr/redeem-one-time with source="one_time_qr", no device key, no push eligibility!
  const oneTimeQrRes = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: {
      allow_device_key: false,
      expected_target_url: "https://desk.example.com",
      expected_target_kind: "self_hosted",
    },
  });
  assert.equal(oneTimeQrRes.status, 201);
  assert.equal(oneTimeQrRes.json.allow_device_key, false);
  assert.equal(oneTimeQrRes.json.cloud_push_available, false);
  assert.equal(oneTimeQrRes.json.qr_payload.allow_device_key, false);
  assert.equal(oneTimeQrRes.json.qr_payload.cloud_push, undefined);

  const enrollBlockedBody = await makeNativeEnrollRequest(oneTimeQrRes.json.qr_payload);
  const enrollBlocked = await host1.api("/auth/devices/enroll", {
    method: "POST",
    auth: false,
    body: enrollBlockedBody,
  });
  assert.equal(enrollBlocked.status, 403);
  assert.equal(enrollBlocked.json.code, "one_time_qr_enrollment_not_allowed");

  const redeemOneTime = await host1.api("/auth/qr/redeem-one-time", {
    method: "POST",
    auth: false,
    body: {
      enrollment_id: oneTimeQrRes.json.qr_payload.enrollment_id,
      enrollment_secret: oneTimeQrRes.json.qr_payload.enrollment_secret,
      host_id: oneTimeQrRes.json.qr_payload.host_id,
      host_fingerprint: oneTimeQrRes.json.qr_payload.host_fingerprint,
    },
  });
  assert.equal(redeemOneTime.status, 200);
  assert.equal(redeemOneTime.json.auth_source, "one_time_qr");
  assert.equal(redeemOneTime.json.credential_id, null);
  assert.equal(redeemOneTime.json.push_eligible, false);
  assert.ok(redeemOneTime.json.token, "One-time QR must issue dashboard session token");

  // Verify the issued one_time_qr token works on authenticated endpoint AND created ZERO authorized devices
  const oneTimeAuthCheck = await fetch(`${host1.baseUrl}/auth/devices`, {
    headers: { Authorization: `Bearer ${redeemOneTime.json.token}` },
  });
  assert.equal(oneTimeAuthCheck.status, 200);
  const devicesAfterOneTime = await oneTimeAuthCheck.json();
  assert.equal(devicesAfterOneTime.devices.length, 0, "One-time QR must NOT create an authorized device");

  // Replay of redeemed one-time QR must fail with 401
  const replayOneTime = await host1.api("/auth/qr/redeem-one-time", {
    method: "POST",
    auth: false,
    body: {
      enrollment_id: oneTimeQrRes.json.qr_payload.enrollment_id,
      enrollment_secret: oneTimeQrRes.json.qr_payload.enrollment_secret,
      host_id: oneTimeQrRes.json.qr_payload.host_id,
      host_fingerprint: oneTimeQrRes.json.qr_payload.host_fingerprint,
    },
  });
  assert.equal(replayOneTime.status, 401);
  assert.equal(replayOneTime.json.code, "enrollment_proof_invalid");

  // T3b: Checked QR (allow_device_key=true) ALSO supports one-time fallback (Owner 1059675 A)
  const checkedFallbackQr = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: { allow_device_key: true },
  });
  assert.equal(checkedFallbackQr.status, 201);
  assert.equal(checkedFallbackQr.json.allow_device_key, true);
  const fallbackRedeem = await host1.api("/auth/qr/redeem-one-time", {
    method: "POST",
    auth: false,
    body: {
      enrollment_id: checkedFallbackQr.json.qr_payload.enrollment_id,
      enrollment_secret: checkedFallbackQr.json.qr_payload.enrollment_secret,
      host_id: checkedFallbackQr.json.qr_payload.host_id,
      host_fingerprint: checkedFallbackQr.json.qr_payload.host_fingerprint,
    },
  });
  assert.equal(fallbackRedeem.status, 200);
  assert.equal(fallbackRedeem.json.auth_source, "one_time_qr");
  assert.equal(fallbackRedeem.json.push_eligible, false);
  // After one-time fallback redemption, hardware key enrollment with the same proof MUST fail
  const enrollAfterFallback = await host1.api("/auth/devices/enroll", {
    method: "POST",
    auth: false,
    body: await makeNativeEnrollRequest(checkedFallbackQr.json.qr_payload),
  });
  assert.equal(enrollAfterFallback.status, 401);

  // T4: Immediate invalidation on uncheck for routine Pairing QR + concurrent QR isolation (R6)
  const qrA = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: { allow_device_key: true },
  });
  const qrB = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: { allow_device_key: true },
  });
  assert.equal(qrA.status, 201);
  assert.equal(qrB.status, 201);

  const cancelA = await host1.api("/auth/pairing-qr/cancel", {
    method: "POST",
    body: { enrollment_id: qrA.json.enrollment_id },
  });
  assert.equal(cancelA.status, 200);
  assert.equal(cancelA.json.cancelled_enrollment, true);

  // Cancelled QR A rejected immediately on BOTH enroll & redeem-one-time BEFORE any new QR is generated!
  const scanCancelledAEnroll = await host1.api("/auth/devices/enroll", {
    method: "POST",
    auth: false,
    body: await makeNativeEnrollRequest(qrA.json.qr_payload),
  });
  assert.equal(scanCancelledAEnroll.status, 401);
  const scanCancelledARedeem = await host1.api("/auth/qr/redeem-one-time", {
    method: "POST",
    auth: false,
    body: {
      enrollment_id: qrA.json.qr_payload.enrollment_id,
      enrollment_secret: qrA.json.qr_payload.enrollment_secret,
      host_id: qrA.json.qr_payload.host_id,
      host_fingerprint: qrA.json.qr_payload.host_fingerprint,
    },
  });
  assert.equal(scanCancelledARedeem.status, 401);

  // Independent concurrent QR B is completely unaffected and enrolls cleanly!
  const enrollB = await host1.api("/auth/devices/enroll", {
    method: "POST",
    auth: false,
    body: await makeNativeEnrollRequest(qrB.json.qr_payload),
  });
  assert.equal(enrollB.status, 200);
  assert.equal(enrollB.json.status, "enrolled");

  // Replacing QR C with QR D invalidates QR C
  const qrC = await host1.api("/auth/pairing-qr", { method: "POST", body: { allow_device_key: true } });
  const qrD = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: { allow_device_key: false, replace_enrollment_id: qrC.json.enrollment_id },
  });
  assert.equal(qrD.status, 201);
  const scanReplacedC = await host1.api("/auth/qr/redeem-one-time", {
    method: "POST",
    auth: false,
    body: {
      enrollment_id: qrC.json.qr_payload.enrollment_id,
      enrollment_secret: qrC.json.qr_payload.enrollment_secret,
      host_id: qrC.json.qr_payload.host_id,
      host_fingerprint: qrC.json.qr_payload.host_fingerprint,
    },
  });
  assert.equal(scanReplacedC.status, 401);

  // T5: First-time Binding QR immediate cancel (local proof + per-bind-code poller + Cloud POST /v1/account/bind/cancel)
  //     + concurrent Binding QR isolation + Cloud failure reporting (R6)
  const bindA = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: { allow_device_key: true },
  });
  const bindB = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: { allow_device_key: true },
  });
  assert.equal(bindA.status, 200);
  assert.equal(bindB.status, 200);
  assert.equal(bindA.json.allow_device_key, true);
  assert.equal(bindA.json.qr_payload.local_enrollment.allow_device_key, true);

  const cancelBindA = await host1.api("/setup/phone-pair/cancel", {
    method: "POST",
    body: {
      enrollment_id: bindA.json.enrollment_id,
      bind_code: bindA.json.bind_code,
    },
  });
  assert.equal(cancelBindA.status, 200);
  assert.equal(cancelBindA.json.cancelled_enrollment, true);
  assert.equal(cancelBindA.json.cancelled_cloud_bind, true);
  assert.equal(cancelBindA.json.stopped_poller, true);
  assert.ok(
    mockCloud.state.cancelCalls.some(
      (c) => c.bind_code === bindA.json.bind_code && c.auth === "Bearer tok-p901-cloud-device"
    ),
    "Host MUST call Cloud POST /v1/account/bind/cancel with Bearer device token"
  );
  // Local enrollment proof of bindA is rejected immediately
  const scanBindA = await host1.api("/auth/devices/enroll", {
    method: "POST",
    auth: false,
    body: await makeNativeEnrollRequest(bindA.json.qr_payload),
  });
  assert.equal(scanBindA.status, 401);
  // Concurrent bindB is untouched (still pending on Cloud & valid local enrollment)
  assert.equal(mockCloud.state.activeBindCodes.get(bindB.json.bind_code)?.status, "pending");
  const redeemBindB = await host1.api("/auth/qr/redeem-one-time", {
    method: "POST",
    auth: false,
    body: {
      enrollment_id: bindB.json.qr_payload.local_enrollment.enrollment_id,
      enrollment_secret: bindB.json.qr_payload.local_enrollment.enrollment_secret,
      host_id: bindB.json.qr_payload.host_id,
      host_fingerprint: bindB.json.qr_payload.host_fingerprint,
    },
  });
  assert.equal(redeemBindB.status, 200);
  // Clean up bindB poller
  await host1.api("/setup/phone-pair/cancel", {
    method: "POST",
    body: { bind_code: bindB.json.bind_code },
  });

  // Cloud failure on /setup/phone-pair/cancel MUST return non-2xx partial_cancel_failed (never falsely claim both cancelled!)
  const bindFail = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: { allow_device_key: true },
  });
  assert.equal(bindFail.status, 200);
  mockCloud.state.failNextCancelStatus = 503;
  const cancelBindFail = await host1.api("/setup/phone-pair/cancel", {
    method: "POST",
    body: {
      enrollment_id: bindFail.json.enrollment_id,
      bind_code: bindFail.json.bind_code,
    },
  });
  assert.equal(cancelBindFail.status, 503);
  assert.equal(cancelBindFail.json.status, "partial_cancel_failed");
  assert.equal(cancelBindFail.json.cancelled_enrollment, true);
  assert.equal(cancelBindFail.json.cancelled_cloud_bind, false);
  assert.equal(cancelBindFail.json.stopped_poller, true);

  // T6: Web Passkey backend endpoints remain intact (Owner 1059819 A)
  const passkeyOpts = await host1.api("/auth/passkey/register/options", {
    method: "POST",
    headers: { Origin: `http://localhost:${port1}`, Host: `localhost:${port1}` },
    body: { label: "Legacy Browser" },
  });
  assert.equal(passkeyOpts.status, 200);
  assert.ok(passkeyOpts.json.ceremony_id);

  await host1.stop();
  host1 = null;

  // ── T1b + T2c: Upgraded Host Backfill, Monotonicity Across Unbind, & Pending Relay No-Fallback ──
  const port2 = await allocatePort();
  const sitePort2 = await allocatePort();
  mockCloud.state.bound = true;
  host2 = await startHost({
    configDir: join(workDir, "upgraded-host"),
    port: port2,
    sitePort: sitePort2,
    cloudUrl,
    initialConfig: {
      // Simulate pre-P901 Host with managed_tunnel_status="pending" + cached managed_endpoint + active self-hosted
      // and NO remote_access_setup_completed_once key yet.
      managed_tunnel_enabled: true,
      managed_tunnel_status: "pending",
      managed_endpoint: "https://h-upgraded901.tunnel.oysterun.com",
      self_hosted_enabled: true,
      self_hosted_url: "https://self.example.com",
      self_hosted_qr_target_preference: "managed_tunnel",
    },
    initialCloudIdentity: {
      host_id: "host-p901-cloud-id",
      host_credential: "tok-p901-cloud-device",
      device_id: "host-p901-cloud-id",
      device_token: "tok-p901-cloud-device",
      bound_user_id: "usr-p901",
      bound_provider: "google",
      bound_email_display: "p901@example.com",
      claimed_at: "2026-12-31T00:00:00Z",
    },
  });

  // Auto-backfill true on upgrade
  const prefsUpgraded = await host2.api("/dev/preferences");
  assert.equal(prefsUpgraded.status, 200);
  assert.equal(prefsUpgraded.json.remote_access_setup_completed_once, true);
  const setupUpgraded = await host2.api("/setup/status");
  assert.equal(setupUpgraded.status, 200);
  assert.equal(setupUpgraded.json.remote_access_setup_completed_once, true);

  // Dual-mode with qr_target_preference=managed_tunnel while Relay is pending MUST refuse QR (NO silent fallback to self_hosted!)
  const pendingRelayQr = await host2.api("/auth/pairing-qr", {
    method: "POST",
    body: { allow_device_key: false },
  });
  assert.equal(pendingRelayQr.status, 400);
  assert.equal(pendingRelayQr.json.code, "managed_tunnel_unavailable");

  // Disable Remote Access & Unbind -> remote_access_setup_completed_once MUST remain true!
  const disableRemote = await host2.api("/dev/preferences/remote-access", {
    method: "POST",
    body: { enabled: false },
  });
  assert.equal(disableRemote.status, 200);
  const unbindRes = await host2.api("/dev/preferences/account/unbind", {
    method: "POST",
    body: {},
  });
  assert.equal(unbindRes.status, 200);

  const prefsAfterUnbind = await host2.api("/dev/preferences");
  assert.equal(prefsAfterUnbind.status, 200);
  assert.equal(prefsAfterUnbind.json.remote_access_setup_completed_once, true);
  const setupAfterUnbind = await host2.api("/setup/status");
  assert.equal(setupAfterUnbind.status, 200);
  assert.equal(setupAfterUnbind.json.remote_access_setup_completed_once, true);

  console.log("P901 Host backend verification suite PASS (T1..T6 all green)");
} finally {
  if (host1) await host1.stop();
  if (host2) await host2.stop();
  await new Promise((r) => mockCloud.server.close(r));
  rmSync(workDir, { recursive: true, force: true });
}
process.exit(0);
