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
import { chromium } from "playwright";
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
    overrideNextCancelResponse: null,
    heldStatusPolls: new Map(),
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
      // P901 blind-spot fix: deliberately give outer bind_code a DIFFERENT expiry (+900s)
      // from local_enrollment (+600s) so local enrollment tests MUST sign local_enrollment.expires_at!
      const expiresAt = new Date(Date.now() + 900_000).toISOString();
      state.activeBindCodes.set(bindCode, { status: "pending", expires_at: expiresAt });
      return send(200, {
        bind_code: bindCode,
        host_id: "host-p901-cloud-id",
        host_display_name: "P901 Host",
        expires_at: expiresAt,
        expires_in_seconds: 900,
        login_url: `https://cloud.test/bind/${bindCode}`,
      });
    }
    if (req.method === "GET" && path === "/v1/account/bind-code/status") {
      const bindCode = url.searchParams.get("bind_code") || "";
      state.statusPolls.push(bindCode);
      const hold = state.heldStatusPolls.get(bindCode);
      if (hold && !hold.consumed) {
        hold.consumed = true;
        hold.onArrived?.();
        const delayedPayload = await hold.promise;
        return send(200, delayedPayload);
      }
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
      if (state.overrideNextCancelResponse) {
        const override = state.overrideNextCancelResponse;
        state.overrideNextCancelResponse = null;
        return send(override.status ?? 200, override.body);
      }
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
  // P901 blind-spot fix: prioritize local_enrollment.expires_at over outer bind_code expires_at!
  const expiresAtMs = Date.parse(qrPayload.local_enrollment?.expires_at || qrPayload.expires_at);
  const enrId = qrPayload.local_enrollment?.enrollment_id || qrPayload.enrollment_id;
  const enrSecret = qrPayload.local_enrollment?.enrollment_secret || qrPayload.enrollment_secret;
  const hostFp = qrPayload.local_enrollment?.host_fingerprint || qrPayload.host_fingerprint;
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
  assert.ok(
    String(enrollBlocked.json.error || "").includes("Update the app to add this phone."),
    `X01: 403 message must include upgrade guidance, got: ${enrollBlocked.json.error}`
  );
  assert.match(
    String(enrollBlocked.json.error || ""),
    /Host password/i,
    "X01: 403 message must include Host password fallback"
  );
  const devicesAfterBlocked = await host1.api("/auth/devices");
  assert.equal(devicesAfterBlocked.status, 200);
  assert.equal(
    (devicesAfterBlocked.json.devices || []).length,
    0,
    "X01: rejected one-time QR enrollment must leave zero registered device keys"
  );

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
  //     + same-window positive enrollment control (distinct outer vs local_enrollment expiry!)
  //     + concurrent Binding QR isolation + H03/H04 strict Cloud cancel enforcement (R6)
  const bindPos = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: { allow_device_key: true },
  });
  const bindA = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: { allow_device_key: true },
  });
  const bindB = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: { allow_device_key: true },
  });
  assert.equal(bindPos.status, 200);
  assert.equal(bindA.status, 200);
  assert.equal(bindB.status, 200);
  assert.notEqual(
    bindPos.json.qr_payload.expires_at,
    bindPos.json.qr_payload.local_enrollment.expires_at,
    "Blind-spot guard: outer bind_code expires_at must differ from local_enrollment.expires_at"
  );
  // Same-window positive control: BEFORE cancel, a valid Binding QR local enrollment succeeds (200)
  const enrollBindPos = await host1.api("/auth/devices/enroll", {
    method: "POST",
    auth: false,
    body: await makeNativeEnrollRequest(bindPos.json.qr_payload),
  });
  assert.equal(enrollBindPos.status, 200, "Same-window positive control enrollment must succeed");
  const posDeviceCheck = await fetch(`${host1.baseUrl}/auth/devices`, {
    headers: { Authorization: `Bearer ${enrollBindPos.json.token}` },
  });
  assert.equal(posDeviceCheck.status, 200);
  // Clean up bindPos Cloud code
  await host1.api("/setup/phone-pair/cancel", {
    method: "POST",
    body: { bind_code: bindPos.json.bind_code },
  });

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
  // Local enrollment proof of bindA is rejected immediately on BOTH enroll and one-time redeem (not expiry!)
  const scanBindA = await host1.api("/auth/devices/enroll", {
    method: "POST",
    auth: false,
    body: await makeNativeEnrollRequest(bindA.json.qr_payload),
  });
  assert.equal(scanBindA.status, 401);
  const redeemBindA = await host1.api("/auth/qr/redeem-one-time", {
    method: "POST",
    auth: false,
    body: {
      enrollment_id: bindA.json.qr_payload.local_enrollment.enrollment_id,
      enrollment_secret: bindA.json.qr_payload.local_enrollment.enrollment_secret,
      host_id: bindA.json.qr_payload.host_id,
      host_fingerprint: bindA.json.qr_payload.host_fingerprint,
    },
  });
  assert.equal(redeemBindA.status, 401);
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

  // H01 backend: multi-ID replace_enrollment_ids invalidates ALL retained offline IDs on reissue
  const qrOff1 = await host1.api("/auth/pairing-qr", { method: "POST", body: { allow_device_key: true } });
  const qrOff2 = await host1.api("/auth/pairing-qr", { method: "POST", body: { allow_device_key: true } });
  assert.equal(qrOff1.status, 201);
  assert.equal(qrOff2.status, 201);
  const qrReissue = await host1.api("/auth/pairing-qr", {
    method: "POST",
    body: {
      allow_device_key: false,
      replace_enrollment_id: qrOff1.json.enrollment_id,
      replace_enrollment_ids: [qrOff1.json.enrollment_id, qrOff2.json.enrollment_id],
    },
  });
  assert.equal(qrReissue.status, 201);
  for (const oldQr of [qrOff1, qrOff2]) {
    const oldEnroll = await host1.api("/auth/devices/enroll", {
      method: "POST",
      auth: false,
      body: await makeNativeEnrollRequest(oldQr.json.qr_payload),
    });
    assert.equal(oldEnroll.status, 401, "H01: replaced QR must fail enroll with 401");
    const oldRedeem = await host1.api("/auth/qr/redeem-one-time", {
      method: "POST",
      auth: false,
      body: {
        enrollment_id: oldQr.json.qr_payload.enrollment_id,
        enrollment_secret: oldQr.json.qr_payload.enrollment_secret,
        host_id: oldQr.json.qr_payload.host_id,
        host_fingerprint: oldQr.json.qr_payload.host_fingerprint,
      },
    });
    assert.equal(oldRedeem.status, 401, "H01: replaced QR must fail one-time redeem with 401");
  }

  // H03: Cloud failure on /setup/phone-pair/cancel AND on /setup/phone-pair/start replacement MUST fail closed!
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
  assert.equal(mockCloud.state.activeBindCodes.get(bindFail.json.bind_code)?.status, "pending");

  // H03 direct replacement failure: POST /setup/phone-pair/start with replace_bind_code when Cloud cancel returns 503
  // MUST NOT swallow the failure or mint a new code!
  mockCloud.state.failNextCancelStatus = 503;
  const replaceFail = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: {
      allow_device_key: false,
      replace_enrollment_id: bindFail.json.enrollment_id,
      replace_bind_code: bindFail.json.bind_code,
    },
  });
  assert.equal(replaceFail.status, 503);
  assert.equal(replaceFail.json.status, "partial_cancel_failed");
  assert.equal(replaceFail.json.cancelled_cloud_bind, false);
  assert.equal(mockCloud.state.activeBindCodes.get(bindFail.json.bind_code)?.status, "pending");

  // Once Cloud recovers, retrying POST /setup/phone-pair/start with the SAME replace_bind_code succeeds AND cancels old Cloud code!
  const replaceRecovered = await host1.api("/setup/phone-pair/start", {
    method: "POST",
    body: {
      allow_device_key: false,
      replace_enrollment_id: bindFail.json.enrollment_id,
      replace_bind_code: bindFail.json.bind_code,
    },
  });
  assert.equal(replaceRecovered.status, 200);
  assert.equal(mockCloud.state.activeBindCodes.get(bindFail.json.bind_code)?.status, "cancelled");
  await host1.api("/setup/phone-pair/cancel", {
    method: "POST",
    body: { bind_code: replaceRecovered.json.bind_code, enrollment_id: replaceRecovered.json.enrollment_id },
  });

  // H04: Malformed / unconfirmed Cloud cancel responses (200 {}, pending, wrong host_id) MUST fail closed with 502 partial_cancel_failed!
  for (const [label, malformedBody] of [
    ["empty-object", {}],
    ["still-pending", { status: "pending", host_id: "host-p901-cloud-id" }],
    ["wrong-host-id", { status: "cancelled", host_id: "wrong-host-999" }],
  ]) {
    const bindBad = await host1.api("/setup/phone-pair/start", {
      method: "POST",
      body: { allow_device_key: true },
    });
    assert.equal(bindBad.status, 200);
    mockCloud.state.overrideNextCancelResponse = { status: 200, body: malformedBody };
    const badCancelRes = await host1.api("/setup/phone-pair/cancel", {
      method: "POST",
      body: { enrollment_id: bindBad.json.enrollment_id, bind_code: bindBad.json.bind_code },
    });
    assert.equal(badCancelRes.status, 502, `H04 (${label}): Host must reject unconfirmed Cloud cancel with 502`);
    assert.equal(badCancelRes.json.status, "partial_cancel_failed", `H04 (${label})`);
    assert.equal(badCancelRes.json.cancelled_cloud_bind, false, `H04 (${label})`);
    assert.equal(
      mockCloud.state.activeBindCodes.get(bindBad.json.bind_code)?.status,
      "pending",
      `H04 (${label}): Cloud bind code stays pending`
    );
    // Positive control: valid Cloud cancel succeeds and transitions to cancelled
    const retryOk = await host1.api("/setup/phone-pair/cancel", {
      method: "POST",
      body: { enrollment_id: bindBad.json.enrollment_id, bind_code: bindBad.json.bind_code },
    });
    assert.equal(retryOk.status, 200, `H04 (${label}): retry with valid Cloud ACK must succeed`);
    assert.equal(retryOk.json.cancelled_cloud_bind, true);
    assert.equal(mockCloud.state.activeBindCodes.get(bindBad.json.bind_code)?.status, "cancelled");
  }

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
  await host2.stop();
  host2 = null;

  // ── H05: Late in-flight poll response for cancelled flow MUST NOT persist binding,
  //         flip remote_access_setup_completed_once, or stop sibling flow B's poller! ──
  mockCloud.state.bound = false;
  const portH05 = await allocatePort();
  const sitePortH05 = await allocatePort();
  const hostH05 = await startHost({
    configDir: join(workDir, "h05-late-poll-host"),
    port: portH05,
    sitePort: sitePortH05,
    cloudUrl,
  });
  try {
    assert.equal((await hostH05.api("/setup/status")).json.remote_access_setup_completed_once, false);
    const flowA = await hostH05.api("/setup/phone-pair/start", { method: "POST", body: { allow_device_key: true } });
    const flowB = await hostH05.api("/setup/phone-pair/start", { method: "POST", body: { allow_device_key: true } });
    assert.equal(flowA.status, 200);
    assert.equal(flowB.status, 200);

    // Hold flow A's next Cloud status poll in-flight
    let releaseHoldA;
    let markArrivedA;
    const arrivedA = new Promise((r) => { markArrivedA = r; });
    const holdPromiseA = new Promise((r) => { releaseHoldA = r; });
    mockCloud.state.heldStatusPolls.set(flowA.json.bind_code, {
      consumed: false,
      onArrived: markArrivedA,
      promise: holdPromiseA,
    });

    // Trigger flow A status poll (which stays in-flight inside mockCloud)
    const latePollReq = hostH05.api(`/setup/phone-pair/status?bind_code=${encodeURIComponent(flowA.json.bind_code)}`);
    await arrivedA;

    // While A's poll is in-flight, cancel A cleanly and verify Cloud confirms cancellation
    const cancelFlowA = await hostH05.api("/setup/phone-pair/cancel", {
      method: "POST",
      body: { enrollment_id: flowA.json.enrollment_id, bind_code: flowA.json.bind_code },
    });
    assert.equal(cancelFlowA.status, 200);
    assert.equal(cancelFlowA.json.cancelled_cloud_bind, true);

    const pollsBBefore = mockCloud.state.statusPolls.filter((c) => c === flowB.json.bind_code).length;

    // Release the late, out-of-order `bound: true` response for already-cancelled flow A!
    releaseHoldA({
      status: "bound",
      host_id: "host-p901-cloud-id",
      expires_at: flowA.json.expires_at,
      bound: true,
      bound_user_id: "usr-late-stale",
      bound_provider: "google",
      bound_email_display: "late-stale@example.com",
      claimed_at: "2026-12-31T00:00:00Z",
    });
    const latePollRes = await latePollReq;
    assert.equal(latePollRes.status, 200);
    assert.equal(latePollRes.json.status, "cancelled");
    assert.equal(latePollRes.json.bound, false);

    // remote_access_setup_completed_once & account.bound MUST BOTH remain false!
    const setupAfterLate = await hostH05.api("/setup/status");
    const prefsAfterLate = await hostH05.api("/dev/preferences");
    assert.equal(setupAfterLate.json.remote_access_setup_completed_once, false, "H05: late poll must NOT flip setup flag");
    assert.equal(prefsAfterLate.json.remote_access_setup_completed_once, false, "H05: late poll must NOT flip prefs flag");
    assert.equal(prefsAfterLate.json.account?.bound, false, "H05: late poll must NOT persist account binding");

    // Sibling flow B's background poller MUST stay alive (poll count rises) and its local proof still enrolls 200!
    await new Promise((r) => setTimeout(r, 900));
    const pollsBAfter = mockCloud.state.statusPolls.filter((c) => c === flowB.json.bind_code).length;
    assert.ok(pollsBAfter > pollsBBefore, `H05: sibling flow B poller must stay alive (before=${pollsBBefore}, after=${pollsBAfter})`);
    const enrollFlowB = await hostH05.api("/auth/devices/enroll", {
      method: "POST",
      auth: false,
      body: await makeNativeEnrollRequest(flowB.json.qr_payload),
    });
    assert.equal(enrollFlowB.status, 200, "H05: sibling flow B enrollment must still work");
    await hostH05.api("/setup/phone-pair/cancel", {
      method: "POST",
      body: { bind_code: flowB.json.bind_code },
    });
  } finally {
    await hostH05.stop();
  }

  // ── H06: Legacy Self-Hosted backfill, disabled/blank non-backfill, & monotonic persistence on PUT/disable/clear ──
  const portH06Legacy = await allocatePort();
  const hostH06Legacy = await startHost({
    configDir: join(workDir, "h06-legacy-sh"),
    port: portH06Legacy,
    sitePort: await allocatePort(),
    cloudUrl,
    initialConfig: {
      self_hosted_enabled: true,
      self_hosted_url: "https://legacy-sh.example.com",
    },
  });
  try {
    assert.equal((await hostH06Legacy.api("/setup/status")).json.remote_access_setup_completed_once, true, "H06: active legacy self-hosted backfills true");
    assert.equal((await hostH06Legacy.api("/dev/preferences")).json.remote_access_setup_completed_once, true, "H06: prefs backfills true");
  } finally {
    await hostH06Legacy.stop();
  }

  const portH06Draft = await allocatePort();
  const hostH06Draft = await startHost({
    configDir: join(workDir, "h06-draft-sh"),
    port: portH06Draft,
    sitePort: await allocatePort(),
    cloudUrl,
    initialConfig: {
      self_hosted_enabled: false,
      self_hosted_url: "https://inactive-draft.example.com",
    },
  });
  try {
    assert.equal((await hostH06Draft.api("/setup/status")).json.remote_access_setup_completed_once, false, "H06: disabled draft stays false");
    // Saving valid enabled Self-Hosted flips monotonic flag to true
    const saveValidSh = await hostH06Draft.api("/dev/self-hosted", {
      method: "PUT",
      body: { self_hosted_enabled: true, self_hosted_url: "https://active-sh.example.com" },
    });
    assert.equal(saveValidSh.status, 200);
    assert.equal((await hostH06Draft.api("/setup/status")).json.remote_access_setup_completed_once, true, "H06: saving valid enabled self-hosted sets true");
    // Disabling & clearing Self-Hosted MUST NOT revert flag to false!
    await hostH06Draft.api("/dev/self-hosted", { method: "PUT", body: { self_hosted_enabled: false } });
    await hostH06Draft.api("/dev/self-hosted/clear", { method: "POST", body: {} });
    assert.equal((await hostH06Draft.api("/setup/status")).json.remote_access_setup_completed_once, true, "H06: flag remains true after disable & clear");
    assert.equal((await hostH06Draft.api("/dev/preferences")).json.remote_access_setup_completed_once, true);
  } finally {
    await hostH06Draft.stop();
  }

  // ── H07: Dual-mode with stale persisted managed_tunnel_status="ready" but live runtime pending
  //         MUST return 400 managed_tunnel_unavailable (matching GET /dev/preferences) ──
  const portH07 = await allocatePort();
  const hostH07 = await startHost({
    configDir: join(workDir, "h07-stale-ready"),
    port: portH07,
    sitePort: await allocatePort(),
    cloudUrl,
    initialConfig: {
      managed_tunnel_enabled: true,
      managed_tunnel_status: "ready",
      managed_endpoint: "https://h-stale-ready.tunnel.oysterun.com",
      self_hosted_enabled: true,
      self_hosted_url: "https://sh-h07.example.com",
      self_hosted_qr_target_preference: "managed_tunnel",
    },
  });
  try {
    const prefsH07 = await hostH07.api("/dev/preferences");
    assert.equal(prefsH07.status, 200);
    assert.equal(prefsH07.json.managed_tunnel_status, "pending");
    const staleReadyQr = await hostH07.api("/auth/pairing-qr", {
      method: "POST",
      body: {
        allow_device_key: false,
        expected_target_kind: "managed_tunnel",
        expected_target_url: "https://h-stale-ready.tunnel.oysterun.com",
      },
    });
    assert.equal(staleReadyQr.status, 400, "H07: pending runtime must reject Pairing QR even when persisted status=ready");
    assert.equal(staleReadyQr.json.code, "managed_tunnel_unavailable");

    // Disabling Relay lets Self-Hosted-only Pairing QR succeed cleanly
    const offRelay = await hostH07.api("/dev/preferences/remote-access", { method: "POST", body: { enabled: false } });
    assert.equal(offRelay.status, 200);
    const shOnlyQr = await hostH07.api("/auth/pairing-qr", {
      method: "POST",
      body: { allow_device_key: false, expected_target_kind: "self_hosted", expected_target_url: "https://sh-h07.example.com" },
    });
    assert.equal(shOnlyQr.status, 201);
    assert.equal(shOnlyQr.json.target_kind, "self_hosted");
  } finally {
    await hostH07.stop();
  }

  // ── H08: Real Chromium 4-Viewport Long-URL Wrap Proof (340/375/390/1280px) on BOTH
  //         HostPreferencesSurface & OysterunSetupSurface for 119-char HTTP URL ──
  const longHttpUrl = `http://${"x".repeat(50)}.${"y".repeat(44)}.example.com:8443`;
  assert.equal(longHttpUrl.length, 119);
  const portH08 = await allocatePort();
  const hostH08 = await startHost({
    configDir: join(workDir, "h08-long-http-wrap"),
    port: portH08,
    sitePort: await allocatePort(),
    cloudUrl,
    initialConfig: {
      self_hosted_enabled: true,
      self_hosted_url: longHttpUrl,
      self_hosted_qr_target_preference: "self_hosted",
    },
  });
  let browserH08 = null;
  try {
    browserH08 = await chromium.launch({ headless: true });
    for (const [vw, vh] of [
      [340, 844],
      [375, 844],
      [390, 844],
      [1280, 860],
    ]) {
      const ctx = await browserH08.newContext({ viewport: { width: vw, height: vh } });
      const page = await ctx.newPage();
      await page.goto(`${hostH08.baseUrl}/app/settings`, { waitUntil: "domcontentloaded" });
      await page.locator("#oysterun-host-login-password").fill("p901-test-password");
      await page.getByRole("button", { name: "Open Oysterun" }).click();
      await page.locator("#host-login-qr-btn").waitFor({ state: "visible", timeout: 10000 });
      // Wait for preferences hydration so button is enabled
      await page.waitForFunction(() => {
        const btn = document.getElementById("host-login-qr-btn");
        return Boolean(btn && !btn.disabled);
      }, { timeout: 10000 });
      await page.locator("#host-login-qr-btn").click();
      const prefOverlay = page.locator('[data-testid="oysterun-http-pairing-qr-confirm-overlay"]');
      await prefOverlay.waitFor({ state: "visible", timeout: 5000 });
      const prefMetrics = await prefOverlay.evaluate((dialog) => {
        const dRect = dialog.getBoundingClientRect();
        const p = dialog.querySelector("p");
        const strong = dialog.querySelector("strong");
        const btns = Array.from(dialog.querySelectorAll("button"));
        return {
          scrollWidth: dialog.scrollWidth,
          clientWidth: dialog.clientWidth,
          dialogRight: dRect.right,
          pRight: p ? p.getBoundingClientRect().right : 0,
          strongRight: strong ? strong.getBoundingClientRect().right : 0,
          strongText: strong?.textContent || "",
          allButtonsInside: btns.every((b) => {
            const r = b.getBoundingClientRect();
            return r.left >= dRect.left - 1 && r.right <= dRect.right + 1 && r.right <= window.innerWidth + 1;
          }),
        };
      });
      assert.ok(
        prefMetrics.scrollWidth <= prefMetrics.clientWidth + 1,
        `H08 HostPrefs ${vw}px dialog must not overflow horizontally: ${JSON.stringify(prefMetrics)}`
      );
      assert.ok(prefMetrics.pRight <= prefMetrics.dialogRight + 1, `H08 HostPrefs ${vw}px p clipped: ${JSON.stringify(prefMetrics)}`);
      assert.ok(prefMetrics.strongRight <= prefMetrics.dialogRight + 1, `H08 HostPrefs ${vw}px URL clipped: ${JSON.stringify(prefMetrics)}`);
      assert.equal(prefMetrics.strongText, longHttpUrl);
      assert.equal(prefMetrics.allButtonsInside, true, `H08 HostPrefs ${vw}px buttons out of bounds`);
      await page.locator('[data-testid="oysterun-http-pairing-qr-cancel"]').click();

      // Now verify OysterunSetupSurface direct_pair:
      // H10 State 1 (BEFORE QR generation) + H08 State 2 (HTTP overlay) + H10 State 3 (AFTER QR generation)
      // measuring card scrollWidth/clientWidth, text Range bounds vs card & viewport, prefix, port, and buttons!
      await page.goto(`${hostH08.baseUrl}/app/setup?step=phone&intent=direct_pair`, { waitUntil: "domcontentloaded" });
      await page.locator("#setup-phone-next-btn").waitFor({ state: "visible", timeout: 10000 });
      await page.locator("#setup-phone-next-btn").click();
      await page.locator("#setup-pair-generate-btn").waitFor({ state: "visible", timeout: 10000 });

      const measureSetupCardState = async (stageLabel, targetSelector, buttonSelector, expectedUrl) => {
        const metrics = await page.evaluate(({ tSel, bSel }) => {
          const card = document.querySelector(".oysterun-setup-card");
          const qrBox = document.querySelector(".oysterun-setup-qr-box");
          const targetEl = document.querySelector(tSel);
          const btnEl = document.querySelector(bSel);
          const cardRect = card ? card.getBoundingClientRect() : null;
          const boxRect = qrBox ? qrBox.getBoundingClientRect() : null;
          const btnRect = btnEl ? btnEl.getBoundingClientRect() : null;
          const rangeRects = [];
          if (targetEl) {
            const range = document.createRange();
            range.selectNodeContents(targetEl);
            for (const r of Array.from(range.getClientRects())) {
              if (r.width > 0 && r.height > 0) {
                rangeRects.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
              }
            }
          }
          const minRangeLeft = rangeRects.length ? Math.min(...rangeRects.map((r) => r.left)) : 0;
          const maxRangeRight = rangeRects.length ? Math.max(...rangeRects.map((r) => r.right)) : 0;
          return {
            viewportWidth: window.innerWidth,
            cardScrollWidth: card ? card.scrollWidth : 0,
            cardClientWidth: card ? card.clientWidth : 0,
            boxScrollWidth: qrBox ? qrBox.scrollWidth : 0,
            boxClientWidth: qrBox ? qrBox.clientWidth : 0,
            cardLeft: cardRect ? cardRect.left : 0,
            cardRight: cardRect ? cardRect.right : 0,
            boxLeft: boxRect ? boxRect.left : 0,
            boxRight: boxRect ? boxRect.right : 0,
            minRangeLeft,
            maxRangeRight,
            lineCount: rangeRects.length,
            targetText: targetEl?.textContent || "",
            btnInside: Boolean(
              btnRect &&
                cardRect &&
                btnRect.width > 0 &&
                btnRect.left >= cardRect.left - 1 &&
                btnRect.right <= cardRect.right + 1 &&
                btnRect.right <= window.innerWidth + 1
            ),
          };
        }, { tSel: targetSelector, bSel: buttonSelector });
        assert.ok(
          metrics.cardScrollWidth <= metrics.cardClientWidth + 1,
          `H10 ${stageLabel} ${vw}px card overflow: ${JSON.stringify(metrics)}`
        );
        assert.ok(
          metrics.boxScrollWidth <= metrics.boxClientWidth + 1,
          `H10 ${stageLabel} ${vw}px qr-box overflow: ${JSON.stringify(metrics)}`
        );
        assert.ok(
          metrics.minRangeLeft >= metrics.cardLeft - 1 && metrics.minRangeLeft >= -1,
          `H10 ${stageLabel} ${vw}px text left out of card/viewport: ${JSON.stringify(metrics)}`
        );
        assert.ok(
          metrics.maxRangeRight <= metrics.cardRight + 1 && metrics.maxRangeRight <= metrics.viewportWidth + 1,
          `H10 ${stageLabel} ${vw}px text right out of card/viewport: ${JSON.stringify(metrics)}`
        );
        assert.ok(metrics.targetText.includes(expectedUrl), `H10 ${stageLabel} ${vw}px must preserve full URL`);
        assert.equal(metrics.btnInside, true, `H10 ${stageLabel} ${vw}px button must stay inside card & viewport`);
      };

      // H10 State 1: BEFORE QR generation (119-char HTTP)
      await measureSetupCardState("HTTP-before", '[data-testid="setup-pair-idle-target"]', "#setup-pair-generate-btn", longHttpUrl);

      // H08 State 2: Pair over HTTP? confirmation overlay
      await page.locator("#setup-pair-generate-btn").click();
      const setupOverlay = page.locator('[data-testid="setup-http-pairing-qr-confirm-overlay"]');
      await setupOverlay.waitFor({ state: "visible", timeout: 5000 });
      const setupMetrics = await setupOverlay.evaluate((dialog) => {
        const dRect = dialog.getBoundingClientRect();
        const p = dialog.querySelector("p");
        const strong = dialog.querySelector("strong");
        const btns = Array.from(dialog.querySelectorAll("button"));
        return {
          scrollWidth: dialog.scrollWidth,
          clientWidth: dialog.clientWidth,
          dialogRight: dRect.right,
          pRight: p ? p.getBoundingClientRect().right : 0,
          strongRight: strong ? strong.getBoundingClientRect().right : 0,
          strongText: strong?.textContent || "",
          allButtonsInside: btns.every((b) => {
            const r = b.getBoundingClientRect();
            return r.left >= dRect.left - 1 && r.right <= dRect.right + 1 && r.right <= window.innerWidth + 1;
          }),
        };
      });
      assert.ok(
        setupMetrics.scrollWidth <= setupMetrics.clientWidth + 1,
        `H08 Setup ${vw}px dialog must not overflow horizontally: ${JSON.stringify(setupMetrics)}`
      );
      assert.ok(setupMetrics.pRight <= setupMetrics.dialogRight + 1, `H08 Setup ${vw}px p clipped: ${JSON.stringify(setupMetrics)}`);
      assert.ok(setupMetrics.strongRight <= setupMetrics.dialogRight + 1, `H08 Setup ${vw}px URL clipped: ${JSON.stringify(setupMetrics)}`);
      assert.equal(setupMetrics.strongText, longHttpUrl);
      assert.equal(setupMetrics.allButtonsInside, true, `H08 Setup ${vw}px buttons out of bounds`);

      // H10 State 3: AFTER QR generation (119-char HTTP)
      await page.locator('[data-testid="setup-http-pairing-qr-continue"]').click();
      await page.locator("#setup-pair-qr-image").waitFor({ state: "visible", timeout: 10000 });
      await measureSetupCardState("HTTP-after", '[data-testid="setup-pair-qr-target"]', "#setup-pair-refresh-btn", longHttpUrl);
      await ctx.close();
    }

    // H10 120-char HTTPS across all 4 viewports (before & after QR generation, zero HTTP overlay)
    const longHttpsUrl = `https://${"x".repeat(50)}.${"y".repeat(44)}.example.com:8443`;
    assert.equal(longHttpsUrl.length, 120);
    const saveLongHttps = await hostH08.api("/dev/self-hosted", {
      method: "PUT",
      body: { self_hosted_enabled: true, self_hosted_url: longHttpsUrl, self_hosted_qr_target_preference: "self_hosted" },
    });
    assert.equal(saveLongHttps.status, 200);
    for (const [vw, vh] of [
      [340, 844],
      [375, 844],
      [390, 844],
      [1280, 860],
    ]) {
      const ctx = await browserH08.newContext({ viewport: { width: vw, height: vh } });
      const page = await ctx.newPage();
      await page.goto(`${hostH08.baseUrl}/app/setup?step=phone&intent=direct_pair`, { waitUntil: "domcontentloaded" });
      await page.locator("#oysterun-host-login-password").fill("p901-test-password");
      await page.getByRole("button", { name: "Open Oysterun" }).click();
      await page.locator("#setup-phone-next-btn").waitFor({ state: "visible", timeout: 10000 });
      await page.locator("#setup-phone-next-btn").click();
      await page.locator("#setup-pair-generate-btn").waitFor({ state: "visible", timeout: 10000 });
      for (const [stage, tSel, bSel] of [
        ["HTTPS-before", '[data-testid="setup-pair-idle-target"]', "#setup-pair-generate-btn"],
        ["HTTPS-after", '[data-testid="setup-pair-qr-target"]', "#setup-pair-refresh-btn"],
      ]) {
        if (stage === "HTTPS-after") {
          await page.locator("#setup-pair-generate-btn").click();
          await page.locator("#setup-pair-qr-image").waitFor({ state: "visible", timeout: 10000 });
        }
        const m = await page.evaluate(({ t, b }) => {
          const card = document.querySelector(".oysterun-setup-card");
          const qrBox = document.querySelector(".oysterun-setup-qr-box");
          const targetEl = document.querySelector(t);
          const btnEl = document.querySelector(b);
          const cardRect = card.getBoundingClientRect();
          const btnRect = btnEl.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(targetEl);
          const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
          return {
            vw: window.innerWidth,
            cardScrollWidth: card.scrollWidth,
            cardClientWidth: card.clientWidth,
            boxScrollWidth: qrBox.scrollWidth,
            boxClientWidth: qrBox.clientWidth,
            cardLeft: cardRect.left,
            cardRight: cardRect.right,
            minLeft: Math.min(...rects.map((r) => r.left)),
            maxRight: Math.max(...rects.map((r) => r.right)),
            text: targetEl.textContent || "",
            btnInside: btnRect.left >= cardRect.left - 1 && btnRect.right <= cardRect.right + 1,
          };
        }, { t: tSel, b: bSel });
        assert.ok(m.cardScrollWidth <= m.cardClientWidth + 1, `H10 ${stage} ${vw}px card overflow: ${JSON.stringify(m)}`);
        assert.ok(m.boxScrollWidth <= m.boxClientWidth + 1, `H10 ${stage} ${vw}px box overflow: ${JSON.stringify(m)}`);
        assert.ok(m.minLeft >= m.cardLeft - 1 && m.maxRight <= m.cardRight + 1 && m.maxRight <= m.vw + 1, `H10 ${stage} ${vw}px range overflow: ${JSON.stringify(m)}`);
        assert.ok(m.text.includes(longHttpsUrl));
        assert.equal(m.btnInside, true);
      }
      await ctx.close();
    }

    // ── H09: Real-Chromium Setup direct_pair Target Change Guards (HTTPS->HTTP & HTTP :8443->:9443 + Cancel & Same-URL) ──
    {
      // 1. HTTPS -> HTTP cross-tab change: stale Setup tab MUST get 409 (0 QR issued), update Target to HTTP,
      //    and require explicit Pair over HTTP? confirmation before issuing 201!
      await hostH08.api("/dev/self-hosted", {
        method: "PUT",
        body: { self_hosted_enabled: true, self_hosted_url: "https://test.example:8443", self_hosted_qr_target_preference: "self_hosted" },
      });
      const ctxA = await browserH08.newContext({ viewport: { width: 390, height: 844 } });
      const pageA = await ctxA.newPage();
      const qrResponses = [];
      pageA.on("response", async (res) => {
        if (new URL(res.url()).pathname === "/auth/pairing-qr" && res.request().method() === "POST") {
          const json = await res.json().catch(() => null);
          qrResponses.push({ status: res.status(), json });
        }
      });
      await pageA.goto(`${hostH08.baseUrl}/app/setup?step=phone&intent=direct_pair`, { waitUntil: "domcontentloaded" });
      await pageA.locator("#oysterun-host-login-password").fill("p901-test-password");
      await pageA.getByRole("button", { name: "Open Oysterun" }).click();
      await pageA.locator("#setup-phone-next-btn").waitFor({ state: "visible", timeout: 10000 });
      await pageA.locator("#setup-phone-next-btn").click();
      await pageA.locator('[data-testid="setup-pair-idle-target"]').waitFor({ state: "visible", timeout: 10000 });
      assert.ok((await pageA.locator('[data-testid="setup-pair-idle-target"]').textContent())?.includes("https://test.example:8443"));

      // Another tab saves HTTP on the same host:port!
      const flipToHttp = await hostH08.api("/dev/self-hosted", {
        method: "PUT",
        body: { self_hosted_enabled: true, self_hosted_url: "http://test.example:8443", self_hosted_qr_target_preference: "self_hosted" },
      });
      assert.equal(flipToHttp.status, 200);

      // Clicking Generate on stale HTTPS tab MUST NOT issue QR (Host returns 409 pairing_qr_target_changed),
      // updates Target to http://test.example:8443, and shows P449 error notice!
      await pageA.locator("#setup-pair-generate-btn").click();
      await pageA.waitForFunction(
        () => document.querySelector('[data-testid="setup-pair-idle-target"]')?.textContent?.includes("http://test.example:8443"),
        undefined,
        { timeout: 10000 }
      );
      assert.equal(await pageA.locator("#setup-pair-qr-image").count(), 0, "H09 HTTPS->HTTP must NOT issue QR on stale click");
      assert.equal(qrResponses.length, 1);
      assert.equal(qrResponses[0].status, 409);
      assert.equal(qrResponses[0].json?.code, "pairing_qr_target_changed");

      // Next click MUST open Pair over HTTP? for http://test.example:8443; Cancel emits ZERO new POSTs!
      await pageA.locator("#setup-pair-generate-btn").click();
      await pageA.locator('[data-testid="setup-http-pairing-qr-confirm-overlay"]').waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await pageA.locator('[data-testid="setup-http-pairing-qr-url"]').textContent(), "http://test.example:8443");
      await pageA.locator('[data-testid="setup-http-pairing-qr-cancel"]').click();
      assert.equal(qrResponses.length, 1, "H09 Cancel must emit zero QR requests");

      // 2. HTTP :8443 -> :9443 while paused on Pair over HTTP? confirmation overlay!
      await pageA.locator("#setup-pair-generate-btn").click();
      await pageA.locator('[data-testid="setup-http-pairing-qr-confirm-overlay"]').waitFor({ state: "visible", timeout: 5000 });
      const flipPort = await hostH08.api("/dev/self-hosted", {
        method: "PUT",
        body: { self_hosted_enabled: true, self_hosted_url: "http://test.example:9443", self_hosted_qr_target_preference: "self_hosted" },
      });
      assert.equal(flipPort.status, 200);

      // Clicking Continue anyway on stale :8443 modal MUST get 409 (ZERO QR issued!), close modal, & update Target to :9443!
      await pageA.locator('[data-testid="setup-http-pairing-qr-continue"]').click();
      await pageA.waitForFunction(
        () => document.querySelector('[data-testid="setup-pair-idle-target"]')?.textContent?.includes("http://test.example:9443"),
        undefined,
        { timeout: 10000 }
      );
      assert.equal(await pageA.locator("#setup-pair-qr-image").count(), 0, "H09 :8443->:9443 must NOT issue QR on stale modal confirmation");
      assert.equal(qrResponses.length, 2);
      assert.equal(qrResponses[1].status, 409);
      assert.equal(qrResponses[1].json?.code, "pairing_qr_target_changed");

      // Re-clicking Generate opens NEW modal showing :9443; confirming issues ONCE (201) with host_url=:9443!
      await pageA.locator("#setup-pair-generate-btn").click();
      await pageA.locator('[data-testid="setup-http-pairing-qr-confirm-overlay"]').waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await pageA.locator('[data-testid="setup-http-pairing-qr-url"]').textContent(), "http://test.example:9443");
      await pageA.locator('[data-testid="setup-http-pairing-qr-continue"]').click();
      await pageA.locator("#setup-pair-qr-image").waitFor({ state: "visible", timeout: 10000 });
      assert.equal(qrResponses.length, 3);
      assert.equal(qrResponses[2].status, 201);
      assert.equal(qrResponses[2].json?.host_url, "http://test.example:9443");
      assert.equal(qrResponses[2].json?.qr_payload?.host_url, "http://test.example:9443");
      await ctxA.close();
    }

    // ── H09a: Real-Chromium Fail-Closed Empty/Failed Target Tests (all 3 failure timings + 2 controls) ──
    {
      // Disable self-hosted so /setup/status returns remote_url=null, remote_target_kind=null
      await hostH08.api("/dev/self-hosted", {
        method: "PUT",
        body: { self_hosted_enabled: false, self_hosted_url: "http://test.example:8443" },
      });
      const ctxEmpty = await browserH08.newContext({ viewport: { width: 390, height: 844 } });
      const pageEmpty = await ctxEmpty.newPage();
      let postCount = 0;
      const postPayloads = [];
      pageEmpty.on("request", (req) => {
        if (new URL(req.url()).pathname === "/auth/pairing-qr" && req.method() === "POST") {
          postCount += 1;
        }
      });
      pageEmpty.on("response", async (res) => {
        if (new URL(res.url()).pathname === "/auth/pairing-qr" && res.request().method() === "POST") {
          const json = await res.json().catch(() => null);
          postPayloads.push({ status: res.status(), json });
        }
      });

      await pageEmpty.goto(`${hostH08.baseUrl}/app/setup?step=phone&intent=direct_pair`, { waitUntil: "domcontentloaded" });
      await pageEmpty.locator("#oysterun-host-login-password").fill("p901-test-password");
      await pageEmpty.getByRole("button", { name: "Open Oysterun" }).click();
      await pageEmpty.locator("#setup-phone-next-btn").waitFor({ state: "visible", timeout: 10000 });
      await pageEmpty.locator("#setup-phone-next-btn").click();
      await pageEmpty.locator("#setup-pair-generate-btn").waitFor({ state: "visible", timeout: 10000 });

      // Case 3a: GET /setup/status returns 200 with remote_url=null while Host stays disabled -> 0 POST /auth/pairing-qr!
      await pageEmpty.locator("#setup-pair-generate-btn").click();
      await pageEmpty.waitForTimeout(400);
      assert.equal(postCount, 0, "H09a Case 3a: empty remote_url (still disabled) MUST send 0 POST /auth/pairing-qr");
      assert.equal(await pageEmpty.locator("#setup-pair-qr-image").count(), 0);

      // Case 1: GET /setup/status returns 200 with remote_url=null, delivery delayed while Tab B saves HTTP 9443 -> STILL 0 POST!
      let releaseDelayedStatus;
      let statusIntercepted;
      const statusHeld = new Promise((r) => { statusIntercepted = r; });
      const holdStatus = new Promise((r) => { releaseDelayedStatus = r; });
      const delayedRouteHandler = async (route) => {
        const resp = await route.fetch();
        const body = await resp.text();
        statusIntercepted();
        await holdStatus;
        await route.fulfill({ status: resp.status(), headers: resp.headers(), body });
      };
      await pageEmpty.route("**/setup/status*", delayedRouteHandler);
      await pageEmpty.locator("#setup-pair-generate-btn").click();
      await statusHeld;
      // While the empty 200 response is held, Tab B enables HTTP 9443!
      await hostH08.api("/dev/self-hosted", {
        method: "PUT",
        body: { self_hosted_enabled: true, self_hosted_url: "http://test.example:9443", self_hosted_qr_target_preference: "self_hosted" },
      });
      releaseDelayedStatus();
      await pageEmpty.waitForTimeout(400);
      await pageEmpty.unroute("**/setup/status*", delayedRouteHandler);
      assert.equal(postCount, 0, "H09a Case 1: delayed empty 200 + concurrent HTTP 9443 save MUST send 0 POST /auth/pairing-qr");
      assert.equal(await pageEmpty.locator("#setup-pair-qr-image").count(), 0);

      // Case 2: GET /setup/status fails (HTTP 500) while HTTP 9443 is saved -> STILL 0 POST!
      const failStatusHandler = async (route) => {
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "status unavailable" }) });
      };
      await pageEmpty.route("**/setup/status*", failStatusHandler);
      await pageEmpty.locator("#setup-pair-generate-btn").click();
      await pageEmpty.waitForTimeout(400);
      await pageEmpty.unroute("**/setup/status*", failStatusHandler);
      assert.equal(postCount, 0, "H09a Case 2: GET /setup/status 500 failure MUST send 0 POST /auth/pairing-qr");
      assert.equal(await pageEmpty.locator("#setup-pair-qr-image").count(), 0);

      // Case 4 (Control): Now allow normal GET /setup/status (which sees HTTP 9443) ->
      // MUST show Pair over HTTP? for 9443; Cancel -> 0 POST; Continue anyway -> 1 POST 201 for 9443, redeemable once + replay 401!
      await pageEmpty.locator("#setup-pair-generate-btn").click();
      await pageEmpty.locator('[data-testid="setup-http-pairing-qr-confirm-overlay"]').waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await pageEmpty.locator('[data-testid="setup-http-pairing-qr-url"]').textContent(), "http://test.example:9443");
      assert.equal(postCount, 0, "H09a Case 4: HTTP overlay open must still have 0 POST");
      await pageEmpty.locator('[data-testid="setup-http-pairing-qr-cancel"]').click();
      await pageEmpty.waitForTimeout(200);
      assert.equal(postCount, 0, "H09a Case 4: Cancel must keep 0 POST");

      await pageEmpty.locator("#setup-pair-generate-btn").click();
      await pageEmpty.locator('[data-testid="setup-http-pairing-qr-confirm-overlay"]').waitFor({ state: "visible", timeout: 5000 });
      await pageEmpty.locator('[data-testid="setup-http-pairing-qr-continue"]').click();
      await pageEmpty.locator("#setup-pair-qr-image").waitFor({ state: "visible", timeout: 10000 });
      assert.equal(postCount, 1, "H09a Case 4: Continue anyway must issue exactly 1 POST");
      assert.equal(postPayloads.length, 1);
      assert.equal(postPayloads[0].status, 201);
      assert.equal(postPayloads[0].json?.qr_payload?.host_url, "http://test.example:9443");
      const h09aPayload = postPayloads[0].json.qr_payload;
      const redeemOnce = await hostH08.api("/auth/qr/redeem-one-time", {
        method: "POST",
        auth: false,
        body: {
          enrollment_id: h09aPayload.enrollment_id,
          enrollment_secret: h09aPayload.enrollment_secret,
          host_id: h09aPayload.host_id,
          host_fingerprint: h09aPayload.host_fingerprint,
        },
      });
      assert.equal(redeemOnce.status, 200, "H09a Case 4: issued QR must redeem once");
      const redeemReplay = await hostH08.api("/auth/qr/redeem-one-time", {
        method: "POST",
        auth: false,
        body: {
          enrollment_id: h09aPayload.enrollment_id,
          enrollment_secret: h09aPayload.enrollment_secret,
          host_id: h09aPayload.host_id,
          host_fingerprint: h09aPayload.host_fingerprint,
        },
      });
      assert.equal(redeemReplay.status, 401, "H09a Case 4: replay must return 401");
      await ctxEmpty.close();
    }
  } finally {
    await browserH08?.close();
    await hostH08.stop();
  }

  console.log("P901 Host backend verification suite PASS (T1..T6 + H01..H10 + H09a all green)");
} finally {
  if (host1) await host1.stop();
  if (host2) await host2.stop();
  await new Promise((r) => mockCloud.server.close(r));
  rmSync(workDir, { recursive: true, force: true });
}
process.exit(0);
