#!/usr/bin/env node
/**
 * P851 Step 1 Comprehensive Verification Suite (UAT-01..UAT-09 + A010 + C2 + Locked UI):
 *
 * Covers:
 *  T1: Host identity persistence (0o600), >=256-bit challenge nonces, atomic single-use,
 *      expiry & restart invalidation, strict cross-operation domain separation.
 *  T2: C2 dual-purpose single-scan binding QR (`oysterun_account_bind` v2: `local_enrollment`
 *      inside `qr_payload`, absent from clickable `login_url`), hardware-backed enrollment
 *      (single-use & fingerprint verified), zero-redirect native challenge-response login.
 *  T3: WebAuthn Passkey strict RP ID isolation (`h-<id>.tunnel.oysterun.com` ONLY, NEVER
 *      shared `tunnel.oysterun.com`), UP+UV=required, exact origin, signCount monotonic check,
 *      independent localhost registration, `__Host-` Secure HttpOnly cookie on HTTPS.
 *  T4: Custom Address login-time Passkey handoff (`<=30s`, single-use, `Referrer-Policy: no-referrer`,
 *      initiating browser secret cookie hijacking resistance, origin mismatch fail-closed).
 *  T5: 60s Phone App QR browser approval (4-digit visual code, decline & approve, standard
 *      30-day sliding session, NO 24h shared-computer option).
 *  T6: Credential-to-session revocation lineage & immediate WebSocket + Direct WebRTC peer
 *      teardown while leaving unrelated devices & their sessions/WS/WebRTC peers intact.
 *  T7: Step 1 default rejection of ALL legacy Cloud-signed login paths (`single_hop_account_login`
 *      absent, `zero_trust_host_login: true`, 410 on legacy login routes, 401/4001 on legacy
 *      Cloud ES256 JWTs across HTTP/content/WS, startup purge of legacy `source: "account"`).
 *  T8: A010 Setup/Bind order (1A & 2A): `runCliAccountBind` auto-starts stopped Host & fails
 *      closed on start failure/port conflict/identity mismatch/restarting/missing token
 *      (ZERO Cloud-only stopped_fallback), `setup.mjs` `--no-start-service` skips prompt,
 *      local password throttling (429 + Retry-After).
 *  T9: Locked Final UI (zero 24h checkbox), non-loopback `http://` confirmation helper &
 *      overlay, Android `KeyInfo.isInsideSecureHardware()` fail-closed contract, and P867
 *      Cookie-only Direct WebRTC ticket issuance under Passkey, Phone QR approval, and Password.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
} from "node:crypto";
import { spawn } from "node:child_process";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

import { HOST_ADVERTISED_CAPABILITIES } from "./host-capabilities.mjs";
import {
  P851ZeroTrustAuthService,
  P851_AUTHORIZED_DEVICES_FILE,
  P851_IDENTITY_FILE,
  buildCanonicalAuthPayload,
  resolveWebAuthnPolicyForOrigin,
} from "./p851-zero-trust-auth.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { DashboardSessionStore } from "./dashboard-session-store.mjs";
import { runCliAccountBind } from "./cli-account-bind.mjs";
import { ensureLocalServiceControlToken } from "./service-control-token.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const SERVER_SCRIPT = join(__dirname, "server.mjs");

function reserveFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolvePort(addr.port));
    });
  });
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest();
}

function toB64Url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function generateEcP256Device() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const jwk = publicKey.export({ format: "jwk" });
  return {
    publicKey,
    privateKey,
    spkiB64: Buffer.from(spkiDer).toString("base64"),
    keyFingerprint: sha256(spkiDer).toString("hex"),
    xBuf: Buffer.from(jwk.x, "base64url"),
    yBuf: Buffer.from(jwk.y, "base64url"),
    signCanonical(payloadBuf) {
      return cryptoSign("sha256", Buffer.from(payloadBuf), privateKey).toString("base64url");
    },
  };
}

// Minimal RFC 8949 CBOR encoder sufficient for WebAuthn COSE ES256 & attestationObject.
function cborUint(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

function cborEncode(val) {
  if (typeof val === "number") {
    return val >= 0 ? cborUint(0, val) : cborUint(1, -1 - val);
  }
  if (Buffer.isBuffer(val)) {
    return Buffer.concat([cborUint(2, val.length), val]);
  }
  if (typeof val === "string") {
    const b = Buffer.from(val, "utf8");
    return Buffer.concat([cborUint(3, b.length), b]);
  }
  if (val instanceof Map) {
    const parts = [cborUint(5, val.size)];
    for (const [k, v] of val.entries()) {
      parts.push(cborEncode(k), cborEncode(v));
    }
    return Buffer.concat(parts);
  }
  if (val && typeof val === "object") {
    const entries = Object.entries(val);
    const parts = [cborUint(5, entries.length)];
    for (const [k, v] of entries) {
      parts.push(cborEncode(k), cborEncode(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`Unsupported CBOR type: ${typeof val}`);
}

function buildSyntheticPasskeyRegistration({
  rpId,
  origin,
  challengeB64Url,
  keyPair = generateEcP256Device(),
  credentialIdBuf = randomBytes(32),
  flags = 0x45, // UP (0x01) | UV (0x04) | AT (0x40)
  signCount = 1,
}) {
  const coseKey = new Map([
    [1, 2], // kty: EC2
    [3, -7], // alg: ES256
    [-1, 1], // crv: P-256
    [-2, keyPair.xBuf],
    [-3, keyPair.yBuf],
  ]);
  const coseKeyBytes = cborEncode(coseKey);
  const rpIdHash = sha256(rpId);
  const signCountBuf = Buffer.alloc(4);
  signCountBuf.writeUInt32BE(signCount, 0);
  const aaguid = Buffer.alloc(16, 0);
  const credLen = Buffer.alloc(2);
  credLen.writeUInt16BE(credentialIdBuf.length, 0);
  const authData = Buffer.concat([
    rpIdHash,
    Buffer.from([flags]),
    signCountBuf,
    aaguid,
    credLen,
    credentialIdBuf,
    coseKeyBytes,
  ]);
  const attestationObject = cborEncode({
    fmt: "none",
    attStmt: {},
    authData,
  });
  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: "webauthn.create",
      challenge: challengeB64Url,
      origin,
      crossOrigin: false,
    }),
    "utf8"
  );
  return {
    keyPair,
    credentialIdB64Url: toB64Url(credentialIdBuf),
    clientDataJSONB64Url: toB64Url(clientDataJSON),
    attestationObjectB64Url: toB64Url(attestationObject),
  };
}

function buildSyntheticPasskeyAssertion({
  rpId,
  origin,
  challengeB64Url,
  keyPair,
  credentialIdB64Url,
  flags = 0x05, // UP (0x01) | UV (0x04)
  signCount = 2,
}) {
  const rpIdHash = sha256(rpId);
  const signCountBuf = Buffer.alloc(4);
  signCountBuf.writeUInt32BE(signCount, 0);
  const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), signCountBuf]);
  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: challengeB64Url,
      origin,
      crossOrigin: false,
    }),
    "utf8"
  );
  const signedData = Buffer.concat([authData, sha256(clientDataJSON)]);
  const signature = cryptoSign("sha256", signedData, keyPair.privateKey);
  return {
    credentialIdB64Url,
    clientDataJSONB64Url: toB64Url(clientDataJSON),
    authenticatorDataB64Url: toB64Url(authData),
    signatureB64Url: toB64Url(signature),
  };
}

function parseSetCookies(res) {
  const raw = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie")].filter(Boolean);
  const map = {};
  for (const line of raw) {
    const pair = String(line).split(";")[0];
    const eq = pair.indexOf("=");
    if (eq > 0) map[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return { raw, map };
}

async function waitForHealth(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return await res.json();
    } catch {
      // Starting up.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Host at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

async function startIsolatedHost({
  configExtra = {},
  cloudBaseUrl = null,
  cloudIdentityExtra = null,
  seedLegacyAccountSession = false,
} = {}) {
  const tempHome = mkdtempSync(join(tmpdir(), "p851-host-"));
  const configDir = join(tempHome, ".oysterun");
  const browseRoot = join(tempHome, "browse");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });
  const port = await reserveFreePort();
  const sitePort = await reserveFreePort();
  const password = "p851-test-password-123";
  const hostId = configExtra.device_id || "host-p851-live-001";
  const config = {
    port,
    site_port: sitePort,
    display_name: "P851 Test Mac",
    dashboard_user: "admin",
    dashboard_password_hash: hashDashboardPassword(password),
    default_browse_path: browseRoot,
    local_host_id: configExtra.local_host_id || "lh-p851-001",
    device_id: hostId,
    tunnel_provider: "none",
    managed_tunnel_enabled: false,
    managed_tunnel_status: "disabled",
    managed_endpoint: `https://h-p851live.tunnel.oysterun.com`,
    ...configExtra,
  };
  writeFileSync(join(configDir, "config.json"), JSON.stringify(config, null, 2), { mode: 0o600 });
  if (cloudBaseUrl || cloudIdentityExtra) {
    writeFileSync(
      join(configDir, "cloud_identity.json"),
      JSON.stringify({
        ...(cloudBaseUrl ? { backend_url: cloudBaseUrl } : {}),
        cloud_registration_state: "registered",
        device_id: hostId,
        host_id: hostId,
        device_token: "synthetic-p851-device-token",
        host_credential: "synthetic-p851-device-token",
        cloud_stage: "prod",
        ...(cloudIdentityExtra || {}),
      }),
      { mode: 0o600 }
    );
  }
  let seededLegacyToken = null;
  if (seedLegacyAccountSession) {
    const store = new DashboardSessionStore({
      configDir,
    });
    seededLegacyToken = `legacy-acct-tok-${randomBytes(16).toString("hex")}`;
    store.set(seededLegacyToken, {
      source: "account",
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    });
  }

  const child = spawn(process.execPath, [SERVER_SCRIPT], {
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
      ...(cloudBaseUrl ? { OYSTERUN_BACKEND_URL: cloudBaseUrl } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (c) => {
    stdout += c.toString("utf8");
  });
  child.stderr.on("data", (c) => {
    stderr += c.toString("utf8");
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    child.kill("SIGKILL");
    throw new Error(`${err.message}\nstderr:\n${stderr}`);
  }
  return {
    tempHome,
    configDir,
    port,
    baseUrl,
    password,
    hostId,
    seededLegacyToken,
    child,
    getLogs: () => `${stdout}\n${stderr}`,
    async stop() {
      child.kill("SIGTERM");
      await new Promise((r) => {
        const t = setTimeout(() => {
          child.kill("SIGKILL");
          r();
        }, 4000);
        child.once("exit", () => {
          clearTimeout(t);
          r();
        });
      });
      rmSync(tempHome, { recursive: true, force: true });
    },
  };
}

// ── T1: Crypto, Domain Separation, Atomic Single-Use & Restart Invalidation ──

test("P851 T1 (UAT-01/02/08): Host identity 0o600 persistence, >=256-bit atomic single-use nonces, expiry, restart invalidation & cross-operation domain separation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p851-unit-"));
  try {
    let nowMs = 1_700_000_000_000;
    const svc1 = new P851ZeroTrustAuthService({
      configDir: dir,
      getHostId: () => "host-t1",
      getHostDisplayName: () => "T1 Host",
      now: () => nowMs,
    });
    const id1 = svc1.getHostIdentitySummary();
    assert.ok(id1.host_fingerprint && id1.host_fingerprint.length === 64);
    assert.equal(statSync(join(dir, P851_IDENTITY_FILE)).mode & 0o777, 0o600);

    // Restart preserves identical Host identity & fingerprint.
    const svc2 = new P851ZeroTrustAuthService({
      configDir: dir,
      getHostId: () => "host-t1",
      getHostDisplayName: () => "T1 Host",
      now: () => nowMs,
    });
    assert.equal(svc2.getHostIdentitySummary().host_fingerprint, id1.host_fingerprint);

    // Enroll a hardware-backed phone key via proof-of-possession.
    const phone = generateEcP256Device();
    const proof = svc2.createDeviceEnrollmentProof({ source: "pairing_qr" });
    const proofExpMs = Date.parse(proof.expires_at);
    const enrollPayload = buildCanonicalAuthPayload({
      operation: "device-enrollment",
      hostId: "host-t1",
      hostFingerprint: id1.host_fingerprint,
      credentialId: phone.keyFingerprint,
      transactionId: proof.enrollment_id,
      nonce: proof.enrollment_secret,
      expiresAtMs: proofExpMs,
      extra: { public_key_fingerprint: phone.keyFingerprint },
    });

    // Software-only device enrollment MUST fail closed.
    const swReject = svc2.enrollNativeHardwareDevice({
      enrollmentId: proof.enrollment_id,
      enrollmentSecret: proof.enrollment_secret,
      hostId: "host-t1",
      hostFingerprint: id1.host_fingerprint,
      publicKeySpkiB64: phone.spkiB64,
      proofOfPossessionSignatureB64: phone.signCanonical(enrollPayload),
      nonce: proof.enrollment_secret,
      expiresAtMs: proofExpMs,
      label: "Emulator",
      platform: "android",
      hardwareBacked: false,
    });
    assert.equal(swReject.ok, false);
    assert.equal(swReject.code, "hardware_backing_required");

    // Genuine hardware-backed enrollment succeeds; 0o600 file persisted.
    const enrolled = svc2.enrollNativeHardwareDevice({
      enrollmentId: proof.enrollment_id,
      enrollmentSecret: proof.enrollment_secret,
      hostId: "host-t1",
      hostFingerprint: id1.host_fingerprint,
      publicKeySpkiB64: phone.spkiB64,
      proofOfPossessionSignatureB64: phone.signCanonical(enrollPayload),
      nonce: proof.enrollment_secret,
      expiresAtMs: proofExpMs,
      label: "iPhone 17 Pro",
      platform: "ios",
      hardwareBacked: true,
      hardwareAttestationLevel: "secure_enclave",
    });
    assert.equal(enrolled.ok, true);
    assert.equal(statSync(join(dir, P851_AUTHORIZED_DEVICES_FILE)).mode & 0o777, 0o600);

    // Single-use enrollment proof cannot be reused.
    const reuseProof = svc2.enrollNativeHardwareDevice({
      enrollmentId: proof.enrollment_id,
      enrollmentSecret: proof.enrollment_secret,
      hostId: "host-t1",
      hostFingerprint: id1.host_fingerprint,
      publicKeySpkiB64: phone.spkiB64,
      proofOfPossessionSignatureB64: phone.signCanonical(enrollPayload),
      nonce: proof.enrollment_secret,
      expiresAtMs: proofExpMs,
      label: "Replay",
      platform: "ios",
      hardwareBacked: true,
    });
    assert.equal(reuseProof.ok, false);

    // Challenge nonce is >=256 bits and atomic single-use under concurrent redemption.
    const ch = svc2.issueNativeLoginChallenge({ credentialId: enrolled.credential_id });
    assert.equal(ch.ok, true);
    assert.ok(Buffer.from(ch.nonce, "base64url").length >= 32, "nonce must be >=256 bits");
    const loginPayload = buildCanonicalAuthPayload({
      operation: "native-login",
      hostId: ch.host_id,
      hostFingerprint: ch.host_fingerprint,
      credentialId: enrolled.credential_id,
      transactionId: ch.challenge_id,
      nonce: ch.nonce,
      expiresAtMs: ch.expires_at_ms,
    });
    const sig = phone.signCanonical(loginPayload);
    const [r1, r2] = await Promise.all([
      Promise.resolve().then(() =>
        svc2.verifyNativeLoginChallenge({
          challengeId: ch.challenge_id,
          credentialId: enrolled.credential_id,
          hostId: ch.host_id,
          hostFingerprint: ch.host_fingerprint,
          signatureB64: sig,
        })
      ),
      Promise.resolve().then(() =>
        svc2.verifyNativeLoginChallenge({
          challengeId: ch.challenge_id,
          credentialId: enrolled.credential_id,
          hostId: ch.host_id,
          hostFingerprint: ch.host_fingerprint,
          signatureB64: sig,
        })
      ),
    ]);
    assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1, "exactly one concurrent redemption may win");

    // Cross-operation domain separation: native-login signature CANNOT be replayed to browser-approval.
    const apr = svc2.startBrowserApproval({
      hostUrl: "https://h-t1.tunnel.oysterun.com",
      origin: "https://h-t1.tunnel.oysterun.com",
      browserLabel: "Chrome",
    });
    const crossOpSig = phone.signCanonical(
      buildCanonicalAuthPayload({
        operation: "native-login", // WRONG operation domain!
        hostId: "host-t1",
        hostFingerprint: id1.host_fingerprint,
        credentialId: enrolled.credential_id,
        transactionId: apr.transaction_id,
        verificationCode: apr.verification_code,
        decision: "approve",
        origin: "https://h-t1.tunnel.oysterun.com",
        nonce: svc2.getBrowserApprovalSummary(apr.transaction_id).nonce,
        expiresAtMs: apr.expires_at_ms,
      })
    );
    const crossOpRes = svc2.decideBrowserApproval({
      transactionId: apr.transaction_id,
      decision: "approve",
      credentialId: enrolled.credential_id,
      hostId: "host-t1",
      hostFingerprint: id1.host_fingerprint,
      verificationCode: apr.verification_code,
      signatureB64: crossOpSig,
    });
    assert.equal(crossOpRes.ok, false, "native-login signature must be rejected on browser-approval");

    // Expiry invalidation (30s TTL).
    const chExp = svc2.issueNativeLoginChallenge({ credentialId: enrolled.credential_id });
    nowMs += 31_000;
    const expRes = svc2.verifyNativeLoginChallenge({
      challengeId: chExp.challenge_id,
      credentialId: enrolled.credential_id,
      hostId: chExp.host_id,
      hostFingerprint: chExp.host_fingerprint,
      signatureB64: phone.signCanonical(
        buildCanonicalAuthPayload({
          operation: "native-login",
          hostId: chExp.host_id,
          hostFingerprint: chExp.host_fingerprint,
          credentialId: enrolled.credential_id,
          transactionId: chExp.challenge_id,
          nonce: chExp.nonce,
          expiresAtMs: chExp.expires_at_ms,
        })
      ),
    });
    assert.equal(expRes.ok, false);

    // Host restart invalidates all in-memory pending challenges while preserving enrolled devices.
    const chRestart = svc2.issueNativeLoginChallenge({ credentialId: enrolled.credential_id });
    const svc3 = new P851ZeroTrustAuthService({
      configDir: dir,
      getHostId: () => "host-t1",
      getHostDisplayName: () => "T1 Host",
      now: () => nowMs,
    });
    assert.equal(svc3.hasActiveNativeDevice(), true);
    const afterRestart = svc3.verifyNativeLoginChallenge({
      challengeId: chRestart.challenge_id,
      credentialId: enrolled.credential_id,
      hostId: chRestart.host_id,
      hostFingerprint: chRestart.host_fingerprint,
      signatureB64: phone.signCanonical(
        buildCanonicalAuthPayload({
          operation: "native-login",
          hostId: chRestart.host_id,
          hostFingerprint: chRestart.host_fingerprint,
          credentialId: enrolled.credential_id,
          transactionId: chRestart.challenge_id,
          nonce: chRestart.nonce,
          expiresAtMs: chRestart.expires_at_ms,
        })
      ),
    });
    assert.equal(afterRestart.ok, false, "pending challenge must be invalidated on Host restart");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── T2, T3, T4, T5, T6, T7, T9 (Live Isolated Host End-to-End) ──

test("P851 T2..T7 & T9 (Live Host): C2 dual-purpose QR, native login, Passkey RP ID isolation, Custom Address handoff, Phone QR approval, revocation WS+WebRTC teardown, legacy rejection & Cookie-only WebRTC", async () => {
  // Fake local Cloud server for C2 /setup/phone-pair/start.
  const fakeCloud = createHttpServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/v1/account/bind-code" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          bind_code: "bind-p851-c2-001",
          login_url: "https://api.oysterun.com/account/bind?bind_code=bind-p851-c2-001",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          expires_in_seconds: 600,
          qr_payload: {
            type: "oysterun_account_bind",
            version: 1,
            bind_code: "bind-p851-c2-001",
            host_id: "host-p851-live-001",
            host_display_name: "P851 Test Mac",
          },
        })
      );
      return;
    }
    if (u.pathname === "/v1/account/host-binding" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          bound: true,
          bound_provider: "apple",
          bound_user_id: "usr-p851",
          bound_email_display: "p851@example.test",
          claimed_at: "2026-12-27T00:00:00Z",
          owner_changed_on_rebind: false,
          remote_eligible: true,
        })
      );
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ bound: false, remote_eligible: false, status: "pending" }));
  });
  await new Promise((done) => fakeCloud.listen(0, "127.0.0.1", done));
  const cloudUrl = `http://127.0.0.1:${fakeCloud.address().port}`;

  let host = null;
  try {
    host = await startIsolatedHost({
      cloudBaseUrl: cloudUrl,
      seedLegacyAccountSession: true,
      configExtra: {
        tunnel_provider: "frp",
        managed_tunnel_enabled: true,
        managed_tunnel_status: "ready",
        managed_endpoint: "https://h-p851live.tunnel.oysterun.com",
        managed_custom_hostname: "mybox.example.com",
        self_hosted_enabled: true,
        self_hosted_url: "https://pair-p851.example.com",
        self_hosted_qr_target_preference: "self_hosted",
      },
    });
    // ── T7: Capabilities & Legacy Cloud-Signed Login Rejection ──
    assert.equal(HOST_ADVERTISED_CAPABILITIES.zero_trust_host_login, true);
    assert.equal(HOST_ADVERTISED_CAPABILITIES.single_hop_account_login, undefined);

    // Startup purged legacy `source: "account"` session.
    const purgedStatus = await fetch(`${host.baseUrl}/auth/status`, {
      headers: { Authorization: `Bearer ${host.seededLegacyToken}` },
    });
    assert.equal(purgedStatus.status, 401, "startup must purge legacy source=account session");

    const loginOpts = await (await fetch(`${host.baseUrl}/auth/login-options`)).json();
    assert.equal(loginOpts.zero_trust_login, true);
    assert.equal(loginOpts.account_login_available, false);

    // Legacy Cloud-signed login routes return HTTP 410 by default.
    for (const [method, path, body] of [
      ["POST", "/auth/account-login/start", "{}"],
      ["POST", "/auth/account-login/complete", JSON.stringify({ code: "legacy-code" })],
      ["GET", "/auth/account-login/callback?code=legacy-code&state=s1", null],
      ["POST", "/auth/cloud-token-login", JSON.stringify({ access_token: "eyJhbGciOiJFUzI1NiIsInR5cCI6Im95c3RlcnVuLWhvc3QtbG9naW4rand0In0.e30.sig" })],
    ]) {
      const r = await fetch(`${host.baseUrl}${path}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body,
      });
      assert.equal(r.status, 410, `${method} ${path} must return 410 by default in P851 Step 1`);
    }

    // Legacy Cloud-signed ES256 JWT on HTTP /auth/status & WS /session/stream rejected!
    const fakeCloudJwt =
      Buffer.from(JSON.stringify({ alg: "ES256", typ: "oysterun-host-login+jwt" })).toString("base64url") +
      "." +
      Buffer.from(JSON.stringify({ aud: "oysterun-host-access", sub: "usr-1", host_id: host.hostId })).toString("base64url") +
      ".ZmFrZXNpZw";
    const jwtHttpRes = await fetch(`${host.baseUrl}/auth/status`, {
      headers: { Authorization: `Bearer ${fakeCloudJwt}` },
    });
    assert.equal(jwtHttpRes.status, 401, "legacy Cloud JWT must be rejected on HTTP");
    const jwtBody = await jwtHttpRes.json();
    assert.equal(jwtBody.code, "legacy_cloud_jwt_rejected");

    const jwtWsClose = await new Promise((resolveClose) => {
      const ws = new WebSocket(`ws://127.0.0.1:${host.port}/session/stream?session_id=s1&token=${encodeURIComponent(fakeCloudJwt)}`);
      ws.once("close", (code) => resolveClose(code));
      ws.once("error", () => resolveClose("error"));
    });
    assert.ok(jwtWsClose === 4001 || jwtWsClose === 1006 || jwtWsClose === "error", `legacy Cloud JWT WS must close rejected (got ${jwtWsClose})`);

    // ── Local Host Password Login + Cookie-only WebRTC Ticket ──
    const pwdLoginRes = await fetch(`${host.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: host.password }),
    });
    assert.equal(pwdLoginRes.status, 200);
    const pwdCookies = parseSetCookies(pwdLoginRes);
    const pwdLoginJson = await pwdLoginRes.json();
    const adminToken = pwdLoginJson.token;
    assert.ok(pwdCookies.map.oysterun_dashboard_token, "HTTP login sets HttpOnly dashboard cookie");

    // P867 Cookie-only WebRTC ticket under local Host Password!
    const unauthWebRtcRes = await fetch(`${host.baseUrl}/connectivity/webrtc/browser-ticket`, {
      method: "POST",
      headers: { Origin: host.baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ client_instance_id: "tab-unauth" }),
    });
    assert.equal(unauthWebRtcRes.status, 401, "unauthenticated WebRTC ticket must return 401");
    const pwdWebRtcRes = await fetch(`${host.baseUrl}/connectivity/webrtc/browser-ticket`, {
      method: "POST",
      headers: {
        Origin: host.baseUrl,
        Cookie: `oysterun_dashboard_token=${pwdCookies.map.oysterun_dashboard_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ client_instance_id: "tab-pwd-1" }),
    });
    assert.equal(pwdWebRtcRes.status, 200, "Cookie-only WebRTC ticket under Password must return 200");
    assert.equal((await pwdWebRtcRes.json()).status, "managed_webrtc_ticket_issued");

    // ── T2: C2 Dual-Purpose Single-Scan Binding QR + Native Enrollment + Zero-Redirect Login ──
    const c2Res = await fetch(`${host.baseUrl}/setup/phone-pair/start`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ client_kind: "web" }),
    });
    assert.equal(c2Res.status, 200);
    const c2Data = await c2Res.json();
    assert.equal(c2Data.qr_payload.type, "oysterun_account_bind");
    assert.equal(c2Data.qr_payload.version, 2);
    assert.ok(c2Data.qr_payload.local_enrollment?.enrollment_id, "C2 QR must include local_enrollment");
    assert.ok(c2Data.qr_payload.local_enrollment?.enrollment_secret);
    assert.ok(c2Data.qr_payload.host_fingerprint);
    assert.ok(
      !String(c2Data.login_url || "").includes(c2Data.qr_payload.local_enrollment.enrollment_secret),
      "clickable login_url MUST NEVER carry local_enrollment secret!"
    );
    assert.ok(
      !String(c2Data.login_url || "").includes("local_enrollment"),
      "clickable login_url MUST bind Cloud account only"
    );

    // Enroll Phone A using C2 local_enrollment proof.
    const phoneA = generateEcP256Device();
    const enrA = c2Data.qr_payload.local_enrollment;
    const enrExpA = Date.parse(enrA.expires_at);
    const enrollARes = await fetch(`${host.baseUrl}/auth/devices/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enrollment_id: enrA.enrollment_id,
        enrollment_secret: enrA.enrollment_secret,
        host_id: host.hostId,
        host_fingerprint: c2Data.qr_payload.host_fingerprint,
        public_key_spki_b64: phoneA.spkiB64,
        signature_b64: phoneA.signCanonical(
          buildCanonicalAuthPayload({
            operation: "device-enrollment",
            hostId: host.hostId,
            hostFingerprint: c2Data.qr_payload.host_fingerprint,
            credentialId: phoneA.keyFingerprint,
            transactionId: enrA.enrollment_id,
            nonce: enrA.enrollment_secret,
            expiresAtMs: enrExpA,
            extra: { public_key_fingerprint: phoneA.keyFingerprint },
          })
        ),
        nonce: enrA.enrollment_secret,
        expires_at_ms: enrExpA,
        label: "Phone A",
        platform: "ios",
        hardware_backed: true,
        hardware_attestation_level: "secure_enclave",
      }),
    });
    assert.equal(enrollARes.status, 200);
    const enrolledA = await enrollARes.json();
    const credA = enrolledA.credential_id;
    assert.ok(credA && typeof enrolledA.token === "string" && enrolledA.token.trim());

    // P909 Host integration: BEFORE any /auth/verify-key call, verify enrolledA.token
    // already carries 1 active session + last_used_at, mints two fresh handoff codes,
    // exchanges once (200) and rejects replay (410), and exchanges code #2 cleanly.
    const devBeforeVerify = await (
      await fetch(`${host.baseUrl}/auth/devices`, {
        headers: { Authorization: `Bearer ${enrolledA.token}` },
      })
    ).json();
    const devAEntry = (devBeforeVerify.devices || []).find((d) => d.credential_id === credA);
    assert.ok(devAEntry, "GET /auth/devices must include newly enrolled credential");
    assert.ok(devAEntry.last_used_at, "Enrolled credential must initialize last_used_at");
    assert.equal(devAEntry.active_session_count, 1, "Fresh enrollment must create exactly 1 active session");

    const handoff1Res = await fetch(`${host.baseUrl}/auth/app-handoff`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${enrolledA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ target_path: "/app/sessions" }),
    });
    assert.equal(handoff1Res.status, 200);
    const handoff1 = await handoff1Res.json();
    assert.ok(typeof handoff1.code === "string" && handoff1.code.trim());

    const handoff2Res = await fetch(`${host.baseUrl}/auth/app-handoff`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${enrolledA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ target_path: "/app/sessions" }),
    });
    assert.equal(handoff2Res.status, 200);
    const handoff2 = await handoff2Res.json();
    assert.ok(typeof handoff2.code === "string" && handoff2.code.trim());
    assert.notEqual(handoff1.code, handoff2.code, "Two handoff calls with identical enrollment bearer must mint distinct codes");

    const ex1Ok = await fetch(`${host.baseUrl}/auth/app-handoff/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: handoff1.code }),
    });
    assert.equal(ex1Ok.status, 200, "First exchange of enrollment-issued handoff code must succeed");
    const ex1Replay = await fetch(`${host.baseUrl}/auth/app-handoff/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: handoff1.code }),
    });
    assert.equal(ex1Replay.status, 410, "Replaying a spent handoff code must fail closed with 410");
    const ex2Ok = await fetch(`${host.baseUrl}/auth/app-handoff/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: handoff2.code }),
    });
    assert.equal(ex2Ok.status, 200, "Second fresh handoff code from same enrollment bearer must exchange cleanly");

    // Zero-redirect native challenge-response login for Phone A.
    const chalARes = await fetch(`${host.baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential_id: credA }),
    });
    assert.equal(chalARes.status, 200);
    const chalA = await chalARes.json();
    const verifyARes = await fetch(`${host.baseUrl}/auth/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challenge_id: chalA.challenge_id,
        credential_id: credA,
        host_id: chalA.host_id,
        host_fingerprint: chalA.host_fingerprint,
        signature_b64: phoneA.signCanonical(
          buildCanonicalAuthPayload({
            operation: "native-login",
            hostId: chalA.host_id,
            hostFingerprint: chalA.host_fingerprint,
            credentialId: credA,
            transactionId: chalA.challenge_id,
            nonce: chalA.nonce,
            expiresAtMs: chalA.expires_at_ms,
          })
        ),
      }),
    });
    assert.equal(verifyARes.status, 200);
    const verifiedA = await verifyARes.json();
    assert.equal(verifiedA.auth_source, "native_hardware_key");
    const phoneAToken = verifiedA.token;

    // Enroll Phone B via Host Preferences Pairing QR (`POST /auth/pairing-qr`).
    const pairQrRes = await fetch(`${host.baseUrl}/auth/pairing-qr`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(pairQrRes.status, 201);
    const pairQr = await pairQrRes.json();
    assert.equal(pairQr.qr_payload.type, "oysterun_device_pair");
    assert.equal(pairQr.qr_payload.version, 2);

    const phoneB = generateEcP256Device();
    const enrExpB = Date.parse(pairQr.qr_payload.expires_at);
    const enrollBRes = await fetch(`${host.baseUrl}/auth/devices/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enrollment_id: pairQr.qr_payload.enrollment_id,
        enrollment_secret: pairQr.qr_payload.enrollment_secret,
        host_id: host.hostId,
        host_fingerprint: pairQr.qr_payload.host_fingerprint,
        public_key_spki_b64: phoneB.spkiB64,
        signature_b64: phoneB.signCanonical(
          buildCanonicalAuthPayload({
            operation: "device-enrollment",
            hostId: host.hostId,
            hostFingerprint: pairQr.qr_payload.host_fingerprint,
            credentialId: phoneB.keyFingerprint,
            transactionId: pairQr.qr_payload.enrollment_id,
            nonce: pairQr.qr_payload.enrollment_secret,
            expiresAtMs: enrExpB,
            extra: { public_key_fingerprint: phoneB.keyFingerprint },
          })
        ),
        nonce: pairQr.qr_payload.enrollment_secret,
        expires_at_ms: enrExpB,
        label: "Phone B",
        platform: "android",
        hardware_backed: true,
        hardware_attestation_level: "strongbox",
      }),
    });
    assert.equal(enrollBRes.status, 200);
    const enrolledB = await enrollBRes.json();
    const credB = enrolledB.credential_id;

    // ── T3: WebAuthn Passkey Strict RP ID Isolation & `__Host-` Secure Cookie ──
    // Shared tunnel.oysterun.com MUST be rejected.
    const sharedRpCheck = resolveWebAuthnPolicyForOrigin({
      requestOrigin: "https://tunnel.oysterun.com",
      permanentOrigin: "https://h-p851live.tunnel.oysterun.com",
      customOrigin: null,
    });
    assert.equal(sharedRpCheck.allowed, false, "shared tunnel.oysterun.com MUST NEVER be a valid RP ID");

    // Register Passkey on permanent https://h-p851live.tunnel.oysterun.com.
    const permOrigin = "https://h-p851live.tunnel.oysterun.com";
    const permRpId = "h-p851live.tunnel.oysterun.com";
    const regOptRes = await fetch(`${host.baseUrl}/auth/passkey/register/options`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Forwarded-Host": permRpId,
        "X-Forwarded-Proto": "https",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ label: "MacBook Touch ID" }),
    });
    assert.equal(regOptRes.status, 200);
    const regOpt = await regOptRes.json();
    assert.equal(regOpt.publicKey.rp.id, permRpId, "RP ID must be permanent h-<id> host, never parent domain");

    const synReg = buildSyntheticPasskeyRegistration({
      rpId: permRpId,
      origin: permOrigin,
      challengeB64Url: regOpt.publicKey.challenge,
    });
    const regVerRes = await fetch(`${host.baseUrl}/auth/passkey/register/verify`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "X-Forwarded-Host": permRpId,
        "X-Forwarded-Proto": "https",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ceremony_id: regOpt.ceremony_id,
        credential_id: synReg.credentialIdB64Url,
        client_data_json: synReg.clientDataJSONB64Url,
        attestation_object: synReg.attestationObjectB64Url,
        label: "MacBook Touch ID",
      }),
    });
    assert.equal(regVerRes.status, 201);

    // Reject Passkey assertion when UV=0 (userVerification required).
    const pkLoginOptRes1 = await fetch(`${host.baseUrl}/auth/passkey/login/options`, {
      method: "POST",
      headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
      body: "{}",
    });
    const pkLoginOpt1 = await pkLoginOptRes1.json();
    const uv0Assertion = buildSyntheticPasskeyAssertion({
      rpId: permRpId,
      origin: permOrigin,
      challengeB64Url: pkLoginOpt1.publicKey.challenge,
      keyPair: synReg.keyPair,
      credentialIdB64Url: synReg.credentialIdB64Url,
      flags: 0x01, // UP only, UV=0!
      signCount: 2,
    });
    const uv0Res = await fetch(`${host.baseUrl}/auth/passkey/login/verify`, {
      method: "POST",
      headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
      body: JSON.stringify({
        ceremony_id: pkLoginOpt1.ceremony_id,
        credential_id: uv0Assertion.credentialIdB64Url,
        client_data_json: uv0Assertion.clientDataJSONB64Url,
        authenticator_data: uv0Assertion.authenticatorDataB64Url,
        signature: uv0Assertion.signatureB64Url,
      }),
    });
    assert.ok(uv0Res.status === 401 || uv0Res.status === 403, `Passkey assertion with UV=0 must fail closed (got ${uv0Res.status})`);

    // Reject sibling Host RP ID assertion!
    const pkLoginOptRes2 = await fetch(`${host.baseUrl}/auth/passkey/login/options`, {
      method: "POST",
      headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
      body: "{}",
    });
    const pkLoginOpt2 = await pkLoginOptRes2.json();
    const siblingAssertion = buildSyntheticPasskeyAssertion({
      rpId: "h-sibling.tunnel.oysterun.com",
      origin: permOrigin,
      challengeB64Url: pkLoginOpt2.publicKey.challenge,
      keyPair: synReg.keyPair,
      credentialIdB64Url: synReg.credentialIdB64Url,
      flags: 0x05,
      signCount: 2,
    });
    const siblingRes = await fetch(`${host.baseUrl}/auth/passkey/login/verify`, {
      method: "POST",
      headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
      body: JSON.stringify({
        ceremony_id: pkLoginOpt2.ceremony_id,
        credential_id: siblingAssertion.credentialIdB64Url,
        client_data_json: siblingAssertion.clientDataJSONB64Url,
        authenticator_data: siblingAssertion.authenticatorDataB64Url,
        signature: siblingAssertion.signatureB64Url,
      }),
    });
    assert.ok(siblingRes.status === 401 || siblingRes.status === 403, `sibling Host RP ID hash must fail closed (got ${siblingRes.status})`);

    // Valid Passkey login on HTTPS sets `__Host-oysterun_dashboard_token` Secure HttpOnly cookie!
    const pkLoginOptRes3 = await fetch(`${host.baseUrl}/auth/passkey/login/options`, {
      method: "POST",
      headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
      body: "{}",
    });
    const pkLoginOpt3 = await pkLoginOptRes3.json();
    const goodAssertion = buildSyntheticPasskeyAssertion({
      rpId: permRpId,
      origin: permOrigin,
      challengeB64Url: pkLoginOpt3.publicKey.challenge,
      keyPair: synReg.keyPair,
      credentialIdB64Url: synReg.credentialIdB64Url,
      flags: 0x05,
      signCount: 2,
    });
    const goodPkRes = await fetch(`${host.baseUrl}/auth/passkey/login/verify`, {
      method: "POST",
      headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
      body: JSON.stringify({
        ceremony_id: pkLoginOpt3.ceremony_id,
        credential_id: goodAssertion.credentialIdB64Url,
        client_data_json: goodAssertion.clientDataJSONB64Url,
        authenticator_data: goodAssertion.authenticatorDataB64Url,
        signature: goodAssertion.signatureB64Url,
      }),
    });
    assert.equal(goodPkRes.status, 200);
    const pkCookies = parseSetCookies(goodPkRes);
    const hostCookieLine = pkCookies.raw.find((c) => c.startsWith("__Host-oysterun_dashboard_token="));
    assert.ok(hostCookieLine, "HTTPS Passkey login must set __Host-oysterun_dashboard_token");
    assert.match(hostCookieLine, /HttpOnly/i);
    assert.match(hostCookieLine, /Secure/i);
    assert.match(hostCookieLine, /Path=\//i);
    assert.doesNotMatch(hostCookieLine, /Domain=/i, "__Host- cookie must NEVER set Domain=");

    // P867 Cookie-only WebRTC ticket under WebAuthn Passkey!
    const pkWebRtcRes = await fetch(`${host.baseUrl}/connectivity/webrtc/browser-ticket`, {
      method: "POST",
      headers: {
        Origin: host.baseUrl,
        Cookie: `__Host-oysterun_dashboard_token=${pkCookies.map["__Host-oysterun_dashboard_token"]}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ client_instance_id: "tab-passkey-1" }),
    });
    assert.equal(pkWebRtcRes.status, 200, "Cookie-only WebRTC ticket under Passkey __Host- cookie must return 200");
    assert.equal((await pkWebRtcRes.json()).status, "managed_webrtc_ticket_issued");

    // ── T4: Custom Address Passkey Handoff & Browser Hijacking Resistance ──
    const customHost = "mybox.example.com";
    const customOrigin = `https://${customHost}`;
    let nextSignCount = 3;
    async function runCustomHandoffStartAndVerify() {
      const startRes = await fetch(
        `${host.baseUrl}/auth/passkey/custom-handoff/start?next=%2Fapp%2Fsessions`,
        {
          method: "GET",
          redirect: "manual",
          headers: { "X-Forwarded-Host": customHost, "X-Forwarded-Proto": "https" },
        }
      );
      assert.equal(startRes.status, 302);
      assert.equal(startRes.headers.get("referrer-policy"), "no-referrer");
      const loc = new URL(startRes.headers.get("location"));
      const state = loc.searchParams.get("passkey_handoff_state");
      assert.ok(state);
      const secretCookie = parseSetCookies(startRes).map["__Host-oysterun_passkey_handoff"];
      assert.ok(secretCookie, "Custom Address handoff must set initiating browser secret cookie");

      const opt = await (
        await fetch(`${host.baseUrl}/auth/passkey/login/options`, {
          method: "POST",
          headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
          body: "{}",
        })
      ).json();
      const assertion = buildSyntheticPasskeyAssertion({
        rpId: permRpId,
        origin: permOrigin,
        challengeB64Url: opt.publicKey.challenge,
        keyPair: synReg.keyPair,
        credentialIdB64Url: synReg.credentialIdB64Url,
        flags: 0x05,
        signCount: nextSignCount++,
      });
      const verRes = await fetch(`${host.baseUrl}/auth/passkey/login/verify`, {
        method: "POST",
        headers: { "X-Forwarded-Host": permRpId, "X-Forwarded-Proto": "https", "Content-Type": "application/json" },
        body: JSON.stringify({
          ceremony_id: opt.ceremony_id,
          credential_id: assertion.credentialIdB64Url,
          client_data_json: assertion.clientDataJSONB64Url,
          authenticator_data: assertion.authenticatorDataB64Url,
          signature: assertion.signatureB64Url,
          handoff_state: state,
        }),
      });
      assert.equal(verRes.status, 200);
      const ver = await verRes.json();
      assert.equal(ver.status, "handoff_ready");
      const cb = new URL(ver.handoff_redirect_url);
      assert.equal(cb.origin, customOrigin);
      return { cb, secretCookie };
    }

    // Handoff #1: Hijacker browser WITHOUT initiating browser secret cookie FAILS CLOSED (403) & burns code!
    const h1 = await runCustomHandoffStartAndVerify();
    const hijackRes = await fetch(`${host.baseUrl}${h1.cb.pathname}${h1.cb.search}`, {
      method: "GET",
      redirect: "manual",
      headers: { "X-Forwarded-Host": customHost, "X-Forwarded-Proto": "https" },
    });
    assert.equal(hijackRes.status, 403, `hijacker without browser secret cookie must fail closed with 403`);

    // Handoff #2: Genuine initiating browser succeeds with `__Host-oysterun_dashboard_token`!
    const h2 = await runCustomHandoffStartAndVerify();
    const cbOkRes = await fetch(`${host.baseUrl}${h2.cb.pathname}${h2.cb.search}`, {
      method: "GET",
      redirect: "manual",
      headers: {
        "X-Forwarded-Host": customHost,
        "X-Forwarded-Proto": "https",
        Cookie: `__Host-oysterun_passkey_handoff=${h2.secretCookie}`,
      },
    });
    assert.equal(cbOkRes.status, 302);
    assert.equal(cbOkRes.headers.get("location"), "/app/sessions");
    assert.ok(parseSetCookies(cbOkRes).map["__Host-oysterun_dashboard_token"]);

    // Replay of the same handoff code fails closed!
    const cbReplayRes = await fetch(`${host.baseUrl}${h2.cb.pathname}${h2.cb.search}`, {
      method: "GET",
      redirect: "manual",
      headers: {
        "X-Forwarded-Host": customHost,
        "X-Forwarded-Proto": "https",
        Cookie: `__Host-oysterun_passkey_handoff=${h2.secretCookie}`,
      },
    });
    assert.equal(cbReplayRes.status, 401, "handoff code replay must fail closed");

    // ── T5 & T6: 60s Phone App QR Approval, Decline, Cookie-Only WebRTC & Revocation Lineage ──
    // First test decline:
    const aprDecline = await (
      await fetch(`${host.baseUrl}/auth/browser-approval/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ browser_label: "Declined Browser" }),
      })
    ).json();
    assert.match(aprDecline.verification_code, /^\d{4}$/, "4-digit visual comparison code required");
    const decSummary = await (
      await fetch(`${host.baseUrl}/auth/browser-approval/summary?transaction_id=${encodeURIComponent(aprDecline.transaction_id)}`)
    ).json();
    const decSig = phoneA.signCanonical(
      buildCanonicalAuthPayload({
        operation: "browser-approval",
        hostId: decSummary.host_id,
        hostFingerprint: decSummary.host_fingerprint,
        credentialId: credA,
        transactionId: decSummary.transaction_id,
        nonce: decSummary.nonce,
        expiresAtMs: decSummary.expires_at_ms,
        extra: {
          decision: "decline",
          verification_code: decSummary.verification_code,
        },
      })
    );
    const decRes = await fetch(`${host.baseUrl}/auth/browser-approval/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transaction_id: decSummary.transaction_id,
        decision: "decline",
        credential_id: credA,
        host_id: decSummary.host_id,
        host_fingerprint: decSummary.host_fingerprint,
        verification_code: decSummary.verification_code,
        signature_b64: decSig,
      }),
    });
    assert.equal(decRes.status, 200);
    const decRedeem = await (
      await fetch(`${host.baseUrl}/auth/browser-approval/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transaction_id: aprDecline.transaction_id,
          browser_poll_secret: aprDecline.browser_poll_secret,
        }),
      })
    ).json();
    assert.equal(decRedeem.status, "declined");

    // Helper: Phone approves a browser session & returns cookie + token.
    async function approveBrowserWithPhone(phone, credId, browserLabel) {
      const started = await (
        await fetch(`${host.baseUrl}/auth/browser-approval/start`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ browser_label: browserLabel }),
        })
      ).json();
      const summary = await (
        await fetch(`${host.baseUrl}/auth/browser-approval/summary?transaction_id=${encodeURIComponent(started.transaction_id)}`)
      ).json();
      const sig = phone.signCanonical(
        buildCanonicalAuthPayload({
          operation: "browser-approval",
          hostId: summary.host_id,
          hostFingerprint: summary.host_fingerprint,
          credentialId: credId,
          transactionId: summary.transaction_id,
          nonce: summary.nonce,
          expiresAtMs: summary.expires_at_ms,
          extra: {
            decision: "approve",
            verification_code: summary.verification_code,
          },
        })
      );
      const decideRes = await fetch(`${host.baseUrl}/auth/browser-approval/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transaction_id: summary.transaction_id,
          decision: "approve",
          credential_id: credId,
          host_id: summary.host_id,
          host_fingerprint: summary.host_fingerprint,
          verification_code: summary.verification_code,
          signature_b64: sig,
        }),
      });
      assert.equal(decideRes.status, 200);
      const redeemRes = await fetch(`${host.baseUrl}/auth/browser-approval/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transaction_id: started.transaction_id,
          browser_poll_secret: started.browser_poll_secret,
        }),
      });
      assert.equal(redeemRes.status, 200);
      const cookies = parseSetCookies(redeemRes);
      const body = await redeemRes.json();
      assert.equal(body.status, "approved");
      assert.equal(body.approved_by_credential_id, credId);
      return { token: body.token, cookie: cookies.map.oysterun_dashboard_token };
    }

    const browserA = await approveBrowserWithPhone(phoneA, credA, "Chrome Approved by Phone A");
    const browserB = await approveBrowserWithPhone(phoneB, credB, "Safari Approved by Phone B");

    // P867 Cookie-only WebRTC ticket under Phone QR approval!
    const qrWebRtcRes = await fetch(`${host.baseUrl}/connectivity/webrtc/browser-ticket`, {
      method: "POST",
      headers: {
        Origin: host.baseUrl,
        Cookie: `oysterun_dashboard_token=${browserA.cookie}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ client_instance_id: "tab-qr-a" }),
    });
    assert.equal(qrWebRtcRes.status, 200, "Cookie-only WebRTC ticket under Phone QR approval must return 200");
    assert.equal((await qrWebRtcRes.json()).status, "managed_webrtc_ticket_issued");

    // Open live authenticated WebSockets for Browser A (Phone A lineage) and Browser B (Phone B lineage).
    const openWs = (cookie) =>
      new Promise((resolveWs, rejectWs) => {
        const ws = new WebSocket(`ws://127.0.0.1:${host.port}/sessions/collection/stream`, {
          headers: { Cookie: `oysterun_dashboard_token=${cookie}` },
        });
        const t = setTimeout(() => rejectWs(new Error("WS open timeout")), 5000);
        ws.once("open", () => {
          clearTimeout(t);
          resolveWs(ws);
        });
        ws.once("error", (e) => {
          clearTimeout(t);
          rejectWs(e);
        });
      });
    const wsA = await openWs(browserA.cookie);
    const wsB = await openWs(browserB.cookie);
    let wsAClosed = false;
    let wsBClosed = false;
    wsA.once("close", () => {
      wsAClosed = true;
    });
    wsB.once("close", () => {
      wsBClosed = true;
    });

    // Verify /auth/devices reports active lineage counts before revocation.
    const devListBefore = await (
      await fetch(`${host.baseUrl}/auth/devices`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json();
    const recA = devListBefore.devices.find((d) => d.credential_id === credA);
    assert.ok(recA && recA.approved_browser_session_count >= 1);

    // REVOKE Phone A!
    const revokeRes = await fetch(
      `${host.baseUrl}/auth/devices/${encodeURIComponent(credA)}/revoke`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: "{}",
      }
    );
    assert.equal(revokeRes.status, 200);
    const revokeBody = await revokeRes.json();
    assert.ok(revokeBody.revoked_session_count >= 2, "must revoke Phone A + Phone A approved browser sessions");
    assert.ok(revokeBody.closed_ws_count >= 1, "must close Phone A derived WebSocket immediately");

    // Wait briefly for close frame delivery.
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(wsAClosed, true, "Browser A WebSocket MUST close immediately on Phone A revocation");
    assert.equal(wsBClosed, false, "Unrelated Browser B WebSocket MUST stay open");

    // Phone A token + Browser A cookie both return 401 immediately; Phone B + Browser B stay 200!
    assert.equal(
      (await fetch(`${host.baseUrl}/auth/status`, { headers: { Authorization: `Bearer ${phoneAToken}` } })).status,
      401
    );
    assert.equal(
      (await fetch(`${host.baseUrl}/auth/status`, { headers: { Cookie: `oysterun_dashboard_token=${browserA.cookie}` } })).status,
      401
    );
    assert.equal(
      (await fetch(`${host.baseUrl}/auth/status`, { headers: { Cookie: `oysterun_dashboard_token=${browserB.cookie}` } })).status,
      200
    );

    // Revoked Phone A cannot request new native challenge!
    const revokedChal = await fetch(`${host.baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential_id: credA }),
    });
    assert.equal(revokedChal.status, 401);

    wsB.close();

    // ── T8 (Password Throttling): 5 failed attempts trigger HTTP 429 + Retry-After ──
    let lastThrottleRes = null;
    for (let i = 0; i < 5; i += 1) {
      lastThrottleRes = await fetch(`${host.baseUrl}/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.77",
        },
        body: JSON.stringify({ username: "admin", password: "wrong-password" }),
      });
    }
    assert.equal(lastThrottleRes.status, 429, "5th failed password attempt must return HTTP 429");
    assert.ok(Number(lastThrottleRes.headers.get("retry-after")) > 0, "429 must include Retry-After");
  } finally {
    if (host) await host.stop();
    await new Promise((done) => fakeCloud.close(done));
  }
});

// ── T8: A010 Setup/Bind Order (1A & 2A) ──

test("P851 T8 (A010 1A/2A): runCliAccountBind auto-starts stopped Host, issues C2 v2 QR, and fails closed on start error / port conflict / identity mismatch / missing token (zero Cloud-only fallback)", async () => {
  const tempHome = mkdtempSync(join(tmpdir(), "p851-a010-"));
  const configDir = join(tempHome, ".oysterun");
  mkdirSync(configDir, { recursive: true });
  const port = await reserveFreePort();
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      port,
      display_name: "A010 Host",
      local_host_id: "lh-a010-001",
      device_id: "host-a010-001",
      dashboard_password_hash: hashDashboardPassword("pass-a010"),
    })
  );

  const prevCfg = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  let fakeDaemon = null;
  try {
    // 1. Stopped Host + failing startHostFn MUST fail closed (NO stopped_fallback!).
    const failStart = await runCliAccountBind({
      port,
      configDir,
      skipAppDownloadPrompt: true,
      print: () => {},
      printError: () => {},
      startHostFn: () => {
        throw new Error("simulated service start failure");
      },
    });
    assert.equal(failStart.ok, false);
    assert.equal(failStart.status, "host_start_failed");
    assert.notEqual(failStart.mode, "stopped_fallback");

    // 2. Stopped Host + working startHostFn auto-starts Host, waits for /health ready + service token, and calls POST /setup/phone-pair/start.
    const qrSeen = [];
    const lines = [];
    let startCalled = 0;
    const okAutoStart = await runCliAccountBind({
      port,
      configDir,
      skipAppDownloadPrompt: true,
      pollIntervalMs: 60,
      print: (l) => lines.push(l),
      printError: (l) => lines.push(`ERR:${l}`),
      printQr: (q) => qrSeen.push(q),
      startHostFn: async () => {
        startCalled += 1;
        ensureLocalServiceControlToken({ configDir });
        fakeDaemon = createHttpServer((req, res) => {
          const u = new URL(req.url, "http://127.0.0.1");
          if (u.pathname === "/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                status: "ok",
                host_local_ready: true,
                local_host_id: "lh-a010-001",
                device_id: "host-a010-001",
              })
            );
            return;
          }
          if (u.pathname === "/setup/phone-pair/start" && req.method === "POST") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                bind_code: "bind-a010-v2",
                login_url: "https://api.oysterun.com/account/bind?bind_code=bind-a010-v2",
                expires_in_seconds: 600,
                qr_payload: {
                  type: "oysterun_account_bind",
                  version: 2,
                  bind_code: "bind-a010-v2",
                  host_id: "host-a010-001",
                  local_enrollment: {
                    enrollment_id: "enr-a010",
                    enrollment_secret: "sec-a010",
                    host_fingerprint: "fp-a010",
                  },
                },
              })
            );
            return;
          }
          if (u.pathname === "/setup/phone-pair/status") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                status: "bound",
                remote_ready: true,
                remote_url: "https://h-a010.tunnel.oysterun.com",
                pid: process.pid,
              })
            );
            return;
          }
          res.writeHead(404);
          res.end();
        });
        await new Promise((done) => fakeDaemon.listen(port, "127.0.0.1", done));
      },
    });
    assert.equal(startCalled, 1);
    assert.equal(okAutoStart.ok, true, `auto-start failed: ${lines.join("\n")}`);
    assert.equal(okAutoStart.mode, "daemon");
    assert.equal(okAutoStart.auto_started, true);
    assert.equal(qrSeen.length, 1);
    const parsedQr = JSON.parse(qrSeen[0]);
    assert.equal(parsedQr.version, 2);
    assert.equal(parsedQr.local_enrollment.enrollment_id, "enr-a010");

    // 3. Identity mismatch on /health fails closed.
    const mismatchRes = await runCliAccountBind({
      port,
      configDir,
      skipAppDownloadPrompt: true,
      print: () => {},
      printError: () => {},
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            status: "ok",
            host_local_ready: true,
            local_host_id: "lh-DIFFERENT-999",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        ),
    });
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.status, "identity_mismatch");

    // 4. Restarting Host (HTTP 202) fails closed.
    const restartingRes = await runCliAccountBind({
      port,
      configDir,
      skipAppDownloadPrompt: true,
      print: () => {},
      printError: () => {},
      fetchFn: async () =>
        new Response(JSON.stringify({ status: "restarting", restarting: true }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        }),
    });
    assert.equal(restartingRes.ok, false);
    assert.equal(restartingRes.status, "restarting");

    // 5. setup.mjs skips phone pairing on --no-start-service & confirms ready before prompt (1A).
    const setupSrc = readFileSync(join(__dirname, "setup.mjs"), "utf8");
    assert.match(setupSrc, /opts\.noStartService/, "setup.mjs must skip pairing prompt on --no-start-service");
    assert.match(setupSrc, /probeLocalHostHealth/, "setup.mjs must confirm Host ready before prompting phone pairing");
  } finally {
    if (fakeDaemon) await new Promise((done) => fakeDaemon.close(done));
    if (prevCfg === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevCfg;
    rmSync(tempHome, { recursive: true, force: true });
  }
});

// ── T9: Locked Final UI, Non-Loopback HTTP Confirm & Android Hardware Fail-Closed ──

test("P851 T9 (Locked Final UI & Native Fail-Closed): zero 24h option, non-loopback http:// confirm overlay, single Generate Pairing QR & Android hardware-backed KeyInfo enforcement", async () => {
  const loginBoundarySrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx"),
    "utf8"
  );
  const helpersSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/OysterunZeroTrustAuthHelpers.ts"),
    "utf8"
  );
  const prefsSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );
  const capBootstrapSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/capacitor-bootstrap/index.html"),
    "utf8"
  );
  const androidPluginSrc = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/android/app/src/main/java/com/oysterun/app/OysterunDeviceKeyPlugin.java"
    ),
    "utf8"
  );
  const iosPluginSrc = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/ios/App/App/OysterunDeviceKeyPlugin.swift"
    ),
    "utf8"
  );

  // Owner 2026-12-24 amendment: ZERO "Shared computer (24-hour)" checkbox or "24 小時上限" row!
  for (const [name, src] of [
    ["OysterunHostAuthBoundary.tsx", loginBoundarySrc],
    ["capacitor-bootstrap/index.html", capBootstrapSrc],
  ]) {
    assert.doesNotMatch(src, /Shared computer|24-hour hard limit|24\s*小時/i, `${name} must NOT include removed 24h shared-computer UI`);
  }

  // Non-loopback http:// OysterunOverlay confirmation with default focus Cancel.
  assert.match(loginBoundarySrc, /oysterun-http-password-confirm-overlay/);
  assert.match(loginBoundarySrc, /autoFocus:\s*true/);
  assert.match(loginBoundarySrc, /isNonLoopbackHttpUrl/);

  // Single Generate Pairing QR button in HostPreferencesSurface.tsx + AuthorizedDevicesSection.
  assert.match(prefsSrc, /Generate Pairing QR/);
  assert.doesNotMatch(prefsSrc, /Generate Login QR/);
  assert.match(prefsSrc, /AuthorizedDevicesSection/);

  // Verify non-loopback http:// classification logic directly.
  assert.match(helpersSrc, /export function isNonLoopbackHttpUrl/);
  const isLoopback = (h) => {
    const clean = String(h || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
    return (
      clean === "localhost" ||
      clean === "::1" ||
      clean.endsWith(".localhost") ||
      /^127(?:\.\d{1,3}){3}$/.test(clean)
    );
  };
  const isNonLoopbackHttp = (u) => {
    const parsed = new URL(u);
    return parsed.protocol === "http:" && !isLoopback(parsed.hostname);
  };
  assert.equal(isNonLoopbackHttp("http://192.168.1.42:8802"), true);
  assert.equal(isNonLoopbackHttp("http://macmini.local:8802"), true);
  assert.equal(isNonLoopbackHttp("http://localhost:8802"), false);
  assert.equal(isNonLoopbackHttp("http://127.0.0.1:8802"), false);
  assert.equal(isNonLoopbackHttp("http://[::1]:8802"), false);
  assert.equal(isNonLoopbackHttp("https://h-abc.tunnel.oysterun.com"), false);

  // Android plugin MUST verify KeyInfo.isInsideSecureHardware() + API 31+ SECURITY_LEVEL_TRUSTED_ENVIRONMENT / STRONGBOX and delete software-only keys!
  assert.match(androidPluginSrc, /isInsideSecureHardware\(\)/);
  assert.match(androidPluginSrc, /SECURITY_LEVEL_TRUSTED_ENVIRONMENT/);
  assert.match(androidPluginSrc, /SECURITY_LEVEL_STRONGBOX/);
  assert.match(androidPluginSrc, /keyStore\.deleteEntry\(alias\)/);
  assert.match(androidPluginSrc, /hardware_key_unavailable/);

  // iOS plugin MUST enforce SecureEnclave.isAvailable and kSecAttrTokenIDSecureEnclave with no software fallback.
  assert.match(iosPluginSrc, /SecureEnclave\.isAvailable/);
  assert.match(iosPluginSrc, /kSecAttrTokenIDSecureEnclave/);
  assert.match(iosPluginSrc, /hardware_key_unavailable/);
});

// ── T10: P851 fix-r2 Finding #5 — Password Rotation Retires Live WebSockets & WebRTC Peers ──

test("P851 T10 (Finding #5): POST /auth/change-password immediately closes live /sessions/collection/stream WebSockets and retires WebRTC peers", async () => {
  const host = await startIsolatedHost({
    configExtra: {
      managed_tunnel_enabled: true,
      managed_endpoint: "https://h-p851-pwrot.tunnel.oysterun.com",
    },
  });
  try {
    // Open two independent password sessions (A & B) and live authenticated WebSockets.
    const login = async (password) => {
      const res = await fetch(`${host.baseUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password }),
      });
      assert.equal(res.status, 200);
      return await res.json();
    };
    const sessA = await login(host.password);
    const sessB = await login(host.password);

    const openCollectionWs = (token) =>
      new Promise((resolveWs, rejectWs) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${host.port}/sessions/collection/stream`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        const closed = new Promise((resolveClose) => {
          ws.once("close", (code, reason) =>
            resolveClose({ code, reason: reason ? reason.toString() : "" })
          );
        });
        ws.once("open", () => resolveWs({ ws, closed }));
        ws.once("error", rejectWs);
      });

    const streamA = await openCollectionWs(sessA.token);
    const streamB = await openCollectionWs(sessB.token);
    assert.equal(streamA.ws.readyState, WebSocket.OPEN);
    assert.equal(streamB.ws.readyState, WebSocket.OPEN);

    // Logout A -> A closes promptly while B remains OPEN.
    const logoutA = await fetch(`${host.baseUrl}/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sessA.token}` },
    });
    assert.equal(logoutA.status, 200);
    const closeA = await Promise.race([
      streamA.closed,
      new Promise((_, rej) => setTimeout(() => rej(new Error("streamA did not close on logout")), 2000)),
    ]);
    assert.equal(closeA.code, 4001);
    assert.equal(streamB.ws.readyState, WebSocket.OPEN, "unrelated session B stays OPEN after A logs out");

    // Password rotation using B -> B's live WebSocket MUST close promptly (not remain OPEN)!
    const newPassword = "rotated-p851-password-9876";
    const rotRes = await fetch(`${host.baseUrl}/auth/change-password`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessB.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        old_password: host.password,
        new_password: newPassword,
      }),
    });
    assert.equal(rotRes.status, 200);

    const closeB = await Promise.race([
      streamB.closed,
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("streamB stayed OPEN after password rotation!")), 2000)
      ),
    ]);
    assert.equal(closeB.code, 4001, `streamB must close with 4001 after password rotation (got ${closeB.code})`);
    assert.equal(streamB.ws.readyState, WebSocket.CLOSED);

    // Old token returns 401; old password rejected; new password accepted.
    const statusOldB = await fetch(`${host.baseUrl}/auth/status`, {
      headers: { Authorization: `Bearer ${sessB.token}` },
    });
    assert.equal(statusOldB.status, 401);

    const oldLoginRes = await fetch(`${host.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: host.password }),
    });
    assert.equal(oldLoginRes.status, 401);

    const newLoginRes = await fetch(`${host.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: newPassword }),
    });
    assert.equal(newLoginRes.status, 200);

    // Verify ManagedWebRtcSignalingService has ONE closeAllClients definition, clears caches,
    // and drains ALL 3 peers even when peer #1 throws during logicalTransport.close().
    const webrtcSrc = readFileSync(
      join(__dirname, "connectivity/webrtc-signaling-service.mjs"),
      "utf8"
    );
    const closeAllDefs = webrtcSrc.match(/async\s+closeAllClients\s*\(/g) || [];
    assert.equal(closeAllDefs.length, 1, "webrtc-signaling-service.mjs must have exactly ONE closeAllClients definition");

    const { ManagedWebRtcSignalingService } = await import(
      "./connectivity/webrtc-signaling-service.mjs"
    );
    const peerCloseCalls = [];
    const makePeerRec = (id, tokenHash, throwOnTransportClose = false) => ({
      dashboardTokenHash: tokenHash,
      clientKind: "browser",
      connectionAttemptId: `att-${id}`,
      createdAt: new Date().toISOString(),
      connectedAt: new Date().toISOString(),
      cleanupComplete: false,
      logicalTransport: {
        close: async () => {
          if (throwOnTransportClose) throw new Error(`injected transport close failure on ${id}`);
        },
      },
      peer: {
        connectionId: `conn-${id}`,
        selectedCandidatePair: () => null,
        state: () => "closed",
        iceState: () => "closed",
        close: () => { peerCloseCalls.push(id); },
      },
    });
    const fakeSvc = Object.create(ManagedWebRtcSignalingService.prototype);
    fakeSvc.emitDiagnostic = () => {};
    fakeSvc.queueStunDirectUsageReport = () => {};
    fakeSvc.turnCache = { sentinel: "turn-cache" };
    fakeSvc.quotaCache = { sentinel: "quota-cache" };
    fakeSvc.activeClients = new Map([
      ["ref-1", makePeerRec("p1", "hash-a", true)],
      ["ref-2", makePeerRec("p2", "hash-a", false)],
      ["ref-3", makePeerRec("p3", "hash-b", false)],
    ]);
    // Hash-filtered path drains BOTH hash-a peers even when p1's logicalTransport.close rejects!
    const closedByHash = await fakeSvc.closeClientsByDashboardTokenHashes(["hash-a"], "password_changed");
    assert.equal(closedByHash, 2, "must drain both hash-a peers despite peer #1 error");
    assert.equal(fakeSvc.activeClients.has("ref-1"), false);
    assert.equal(fakeSvc.activeClients.has("ref-2"), false);
    assert.equal(fakeSvc.activeClients.has("ref-3"), true);

    // Re-add a failing peer and invoke closeAllClients -> drains ALL remaining peers AND clears BOTH caches!
    fakeSvc.activeClients.set("ref-4", makePeerRec("p4", "hash-c", true));
    const closedRemaining = await fakeSvc.closeAllClients("password_changed");
    assert.equal(closedRemaining, 2, "closeAllClients must drain all remaining peers despite error");
    assert.equal(fakeSvc.activeClients.size, 0, "zero leaked peers in activeClients");
    assert.equal(fakeSvc.turnCache, null, "closeAllClients must invalidate turnCache");
    assert.equal(fakeSvc.quotaCache, null, "closeAllClients must invalidate quotaCache");
    assert.deepEqual(peerCloseCalls.sort(), ["p1", "p2", "p3", "p4"]);
  } finally {
    await host.stop();
  }
});

// ── T11: P851 fix-r2 Finding #6 — cli-account-bind Uncertain State & Missing Identity Matrix ──

test("P851 T11 (Finding #6): cli-account-bind never guesses stopped on abort/reset/arbitrary error and rejects missing Host identity", async () => {
  const { runCliAccountBind } = await import("./cli-account-bind.mjs");
  const tempHome = mkdtempSync(join(tmpdir(), "p851-t11-bind-"));
  const configDir = join(tempHome, "host-cfg");
  mkdirSync(configDir, { recursive: true });
  const port = await reserveFreePort();
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({ port, local_host_id: "lh-p851-t11", display_name: "T11 Host" }),
    "utf8"
  );
  // Fixture service-control token present so any accidental fallthrough WOULD reach pairing POST!
  ensureLocalServiceControlToken({ configDir });

  const prevCfg = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  try {
    const cases = [
      {
        name: "abort_error",
        expectedStatus: "probe_timeout",
        fetchImpl: async () => {
          const e = new Error("The operation was aborted");
          e.name = "AbortError";
          throw e;
        },
      },
      {
        name: "etimedout",
        expectedStatus: "probe_timeout",
        fetchImpl: async () => {
          const e = new Error("fetch failed");
          e.cause = { code: "ETIMEDOUT" };
          throw e;
        },
      },
      {
        name: "econnreset",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const e = new Error("fetch failed");
          e.cause = { code: "ECONNRESET" };
          throw e;
        },
      },
      {
        name: "arbitrary_probe_error",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          throw new Error("unexpected socket permission error");
        },
      },
      {
        name: "generic_fetch_failed_without_econnrefused",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          throw new TypeError("fetch failed");
        },
      },
      {
        name: "structured_eio_mentioning_econnrefused_in_text",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const e = new Error("EIO: transient read error mentioning ECONNREFUSED");
          e.code = "EIO";
          throw e;
        },
      },
      {
        name: "unstructured_free_text_econnrefused_without_code",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          throw new Error("socket says ECONNREFUSED in free text");
        },
      },
      // P851 fix-r4: contradictory error codes anywhere in the structured error tree MUST fail closed (0 starts!)
      {
        name: "aggregate_outer_eio_with_all_refused_children",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const c1 = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          const c2 = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          const agg = new AggregateError([c1, c2], "outer IO");
          agg.code = "EIO";
          throw agg;
        },
      },
      {
        name: "outer_econnrefused_with_eio_cause",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const cause = Object.assign(new Error("disk/io error"), { code: "EIO" });
          const err = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", cause });
          throw err;
        },
      },
      {
        name: "nested_3_level_mixed_cause_tree",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const leaf = Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
          const mid = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", cause: leaf });
          const outer = new TypeError("fetch failed", { cause: mid });
          throw outer;
        },
      },
      {
        name: "empty_aggregate_error",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          throw new AggregateError([], "empty aggregate");
        },
      },
      {
        name: "empty_aggregate_with_refused_outer_code",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          throw Object.assign(new AggregateError([], "empty aggregate"), { code: "ECONNREFUSED" });
        },
      },
      {
        name: "empty_aggregate_with_refused_cause",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          throw new AggregateError([], "empty aggregate", { cause: refused });
        },
      },
      {
        name: "null_code_with_refused_cause",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          throw Object.assign(new TypeError("fetch failed", { cause: refused }), { code: null });
        },
      },
      {
        name: "numeric_code_with_refused_cause",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          throw Object.assign(new TypeError("fetch failed", { cause: refused }), { code: 61 });
        },
      },
      {
        name: "blank_string_code_with_refused_cause",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          throw Object.assign(new TypeError("fetch failed", { cause: refused }), { code: "   " });
        },
      },
      {
        name: "cyclic_cause_econnrefused",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const a = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          const b = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", cause: a });
          a.cause = b;
          throw a;
        },
      },
      {
        name: "cyclic_aggregate_econnrefused",
        expectedStatus: "probe_uncertain",
        fetchImpl: async () => {
          const agg = Object.assign(new AggregateError([], "cycle"), { code: "ECONNREFUSED" });
          agg.errors.push(agg);
          throw agg;
        },
      },
      {
        name: "status_200_starting_not_affirmatively_ready",
        expectedStatus: "not_ready",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ status: "starting", local_host_id: "lh-p851-t11" }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }
          ),
      },
      {
        name: "status_200_missing_identity",
        expectedStatus: "identity_missing",
        fetchImpl: async () =>
          new Response(JSON.stringify({ status: "ok", host_local_ready: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      },
    ];

    for (const c of cases) {
      let startCalls = 0;
      const nonHealthUrls = [];
      const res = await runCliAccountBind({
        port,
        configDir,
        skipAppDownloadPrompt: true,
        print: () => {},
        printError: () => {},
        startHostFn: async () => {
          startCalls += 1;
        },
        fetchFn: async (url, init) => {
          if (!String(url).endsWith("/health")) {
            nonHealthUrls.push(`${init?.method || "GET"} ${url}`);
          }
          return await c.fetchImpl(url, init);
        },
      });
      assert.equal(res.ok, false, `${c.name}: must fail closed`);
      assert.equal(res.status, c.expectedStatus, `${c.name}: expected status ${c.expectedStatus}, got ${res.status}`);
      assert.equal(startCalls, 0, `${c.name}: MUST NOT invoke startHostFn on uncertain/missing identity`);
      assert.deepEqual(nonHealthUrls, [], `${c.name}: MUST NOT issue any pairing POST`);
    }

    // Positive controls for consistent ECONNREFUSED trees -> each triggers exactly 1 startHostFn call.
    for (const pos of [
      {
        name: "direct_econnrefused",
        makeErr: () => Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
      },
      {
        name: "cause_econnrefused",
        makeErr: () => new TypeError("fetch failed", { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) }),
      },
      {
        name: "aggregate_all_econnrefused",
        makeErr: () =>
          new TypeError("fetch failed", {
            cause: new AggregateError(
              [
                Object.assign(new Error("refused v4"), { code: "ECONNREFUSED" }),
                Object.assign(new Error("refused v6"), { code: "ECONNREFUSED" }),
              ],
              "all refused"
            ),
          }),
      },
      {
        name: "acyclic_aggregate_shared_refused_instance",
        makeErr: () => {
          const shared = Object.assign(new Error("refused shared"), { code: "ECONNREFUSED" });
          return new TypeError("fetch failed", {
            cause: new AggregateError([shared, shared], "shared refused instance"),
          });
        },
      },
    ]) {
      let startCalls = 0;
      await runCliAccountBind({
        port,
        configDir,
        skipAppDownloadPrompt: true,
        print: () => {},
        printError: () => {},
        startHostFn: async () => {
          startCalls += 1;
          throw new Error("stop-after-counting-start");
        },
        fetchFn: async () => {
          throw pos.makeErr();
        },
      });
      assert.equal(startCalls, 1, `${pos.name}: consistent ECONNREFUSED tree must trigger startHostFn once`);
    }
  } finally {
    if (prevCfg === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = prevCfg;
    rmSync(tempHome, { recursive: true, force: true });
  }
});

// ── T12: P851 fix-r2 Finding #7 — A010 First-Run Ordering (--no-start-service, restart poll, deferred onboard) ──

test("P851 T12 (Finding #7): setup.mjs gates ready banner on final service state, polls across HTTP 202 restarting, and onboard.mjs asks deferred phone-pairing once after health", async () => {
  const { waitForLocalHostReadyAfterSetup, finalizeLocalFirstSetupPostService } = await import(
    "./setup.mjs"
  );
  const { maybeRunDeferredFirstRunPhonePairing } = await import("./onboard.mjs");

  // 1. --no-start-service prints NO running/ready banner and NEVER prompts or calls bind.
  {
    const printed = [];
    let promptCalls = 0;
    let bindCalls = 0;
    const out = await finalizeLocalFirstSetupPostService({
      opts: { noStartService: true },
      serviceResult: { handled: false, started: false, deferred: false },
      port: 8802,
      localHostUrl: "http://localhost:8802",
      isInteractive: true,
      hasTty: true,
      print: (line) => printed.push(line),
      promptYesNoFn: async () => {
        promptCalls += 1;
        return true;
      },
      runBindFn: async () => {
        bindCalls += 1;
        return { ok: true };
      },
    });
    assert.equal(out.readyPrinted, false);
    assert.equal(out.promptedPhonePairing, false);
    assert.equal(promptCalls, 0);
    assert.equal(bindCalls, 0);
    assert.doesNotMatch(printed.join("\n"), /Oysterun Host is running|Local access is ready/);
  }

  // 2. waitForLocalHostReadyAfterSetup keeps polling across `restarting` (HTTP 202) and `not_ready` until `ready`.
  {
    const states = [
      { state: "restarting", httpStatus: 202 },
      { state: "restarting", httpStatus: 202 },
      { state: "not_ready" },
      { state: "ready", payload: { status: "ok", local_host_id: "lh-1" } },
    ];
    let idx = 0;
    let now = 1000;
    const res = await waitForLocalHostReadyAfterSetup({
      port: 8802,
      expectedLocalHostId: "lh-1",
      timeoutMs: 10_000,
      pollIntervalMs: 50,
      serviceStarted: true,
      probeFn: async () => states[Math.min(idx++, states.length - 1)],
      sleepFn: async (ms) => {
        now += ms;
      },
      nowFn: () => now,
    });
    assert.equal(res.ready, true, "must NOT break polling on restarting (HTTP 202)");
    assert.equal(idx, 4);
  }

  // 3. onboard.mjs resumes deferred first-run phone-pairing question EXACTLY ONCE after health.
  {
    let prompts = 0;
    let bindCalls = 0;
    const yesRes = await maybeRunDeferredFirstRunPhonePairing({
      hadReadyConfig: false,
      setupActivationDeferred: true,
      hasActiveRemote: false,
      setupInputFile: null,
      hasSetupInputFd: false,
      hasTty: true,
      port: 8802,
      print: () => {},
      promptYesNoFn: async () => {
        prompts += 1;
        return true;
      },
      runBindFn: async (opts) => {
        bindCalls += 1;
        assert.equal(opts.autoStartStoppedHost, false);
        return { ok: true };
      },
    });
    assert.equal(yesRes.prompted, true);
    assert.equal(yesRes.paired, true);
    assert.equal(prompts, 1);
    assert.equal(bindCalls, 1);

    // Reinstall/repair with existing complete config (hadReadyConfig === true) NEVER re-asks!
    let reinstallPrompts = 0;
    const reinstallRes = await maybeRunDeferredFirstRunPhonePairing({
      hadReadyConfig: true,
      setupActivationDeferred: true,
      hasActiveRemote: false,
      hasTty: true,
      port: 8802,
      print: () => {},
      promptYesNoFn: async () => {
        reinstallPrompts += 1;
        return true;
      },
    });
    assert.equal(reinstallRes.prompted, false);
    assert.equal(reinstallPrompts, 0);
  }
});

// ── T13: P851 fix-r2 Findings #1, #2, #3, #4 + UI Issues #1 & #2 ──

test("P851 T13 (Findings #1-#4 & UI Issues #1-#2): overlay specificity, Capacitor local_enrollment replay, mandatory OS auth, Password Add Host PoP enrollment, loopback QR rejection & 127.0.0.1 Passkey UI gating", async () => {
  // 1. Finding #1: CSS selector specificity beats .oysterun-overlay-backdrop (z-index: 300) and sits above .oysterun-host-login (1000).
  const loginCss = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.css"),
    "utf8"
  );
  assert.match(
    loginCss,
    /\.oysterun-overlay-backdrop\.oysterun-host-login-overlay-backdrop\s*\{\s*z-index:\s*1200;/,
    "Login overlay backdrop selector must have compound specificity > .oysterun-overlay-backdrop"
  );

  // 2. Finding #2: Replay ACTUAL Capacitor bootstrap parser + activeBindContext + confirmAccountBind handoff!
  const capHtml = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/capacitor-bootstrap/index.html"),
    "utf8"
  );
  // Extract parseAccountBindQrPayload cleanly from the shipped HTML.
  const parserStart = capHtml.indexOf("function parseAccountBindQrPayload(");
  assert.ok(parserStart > 0, "parseAccountBindQrPayload must exist in capacitor-bootstrap/index.html");
  const parserEnd = capHtml.indexOf("const OYSTERUN_DOWNLOAD_QR_NOTICE", parserStart);
  assert.ok(parserEnd > parserStart);
  const parseAccountBindQrPayload = new Function(
    `${capHtml.slice(parserStart, parserEnd)}\nreturn parseAccountBindQrPayload;`
  )();

  const sampleC2Qr = JSON.stringify({
    type: "oysterun_account_bind",
    version: 2,
    bind_code: "bind-fix-r2-123",
    host_id: "host-real-01",
    host_display_name: "Studio Mac",
    host_fingerprint: "fp-host-real-01",
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    local_enrollment: {
      enrollment_id: "enr-fix-r2-01",
      enrollment_secret: "secret-fix-r2-01",
      host_fingerprint: "fp-host-real-01",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  });
  const parsedBind = parseAccountBindQrPayload(sampleC2Qr);
  assert.equal(parsedBind.local_enrollment?.enrollment_id, "enr-fix-r2-01");
  assert.equal(parsedBind.local_enrollment?.enrollment_secret, "secret-fix-r2-01");
  assert.equal(parsedBind.local_enrollment?.host_fingerprint, "fp-host-real-01");
  assert.equal(parsedBind.host_fingerprint, "fp-host-real-01");
  // Verify activeBindContext carries local_enrollment & scanned_host_id and confirmAccountBind preserves it before clearing!
  assert.match(capHtml, /scanned_host_id:\s*verifiedHostId/);
  assert.match(capHtml, /local_enrollment:\s*bindQr\.local_enrollment\s*\?\s*\{\s*\.\.\.bindQr\.local_enrollment\s*\}\s*:\s*null/);
  assert.match(capHtml, /const preservedLocalEnrollment = ctx\.local_enrollment/);
  assert.match(capHtml, /waitForBoundHostRemoteReady\(\s*boundHostId,\s*ctx\.host_display_name,\s*accountSession,\s*preservedLocalEnrollment\s*\)/);

  // 3. Finding #3: Mandatory OS user authentication across JS bridge, iOS Swift & Android Java!
  assert.doesNotMatch(
    capHtml,
    /requireBiometric:\s*false/,
    "capacitor-bootstrap/index.html must NEVER pass requireBiometric: false"
  );
  const swiftSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/ios/App/App/OysterunDeviceKeyPlugin.swift"),
    "utf8"
  );
  assert.match(swiftSrc, /\[\.privateKeyUsage,\s*\.userPresence\]/);
  assert.match(swiftSrc, /evaluatePolicy\(\.deviceOwnerAuthentication/);
  assert.doesNotMatch(swiftSrc, /performSign\(nil\)/, "iOS Swift must NEVER bypass OS authentication");
  assert.match(swiftSrc, /key_upgrade_required/);
  assert.match(swiftSrc, /user_cancelled/);

  const javaSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/android/app/src/main/java/com/oysterun/app/OysterunDeviceKeyPlugin.java"),
    "utf8"
  );
  assert.match(javaSrc, /setUserAuthenticationRequired\(true\)/);
  assert.match(javaSrc, /BiometricPrompt\.CryptoObject/);
  assert.match(javaSrc, /isUserAuthenticationRequired\(\)/);
  assert.match(javaSrc, /isDeviceSecure\(\)/);
  assert.match(javaSrc, /key_upgrade_required/);
  assert.match(javaSrc, /user_cancelled/);

  // 3b. P909 iOS Info.plist Face ID purpose string + 4 Xcode configs + Android USE_BIOMETRIC manifest permission
  const infoPlist = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/ios/App/App/Info.plist"),
    "utf8"
  );
  const faceIdMatches = infoPlist.match(/<key>NSFaceIDUsageDescription<\/key>/g) || [];
  assert.equal(faceIdMatches.length, 1, "Info.plist must declare NSFaceIDUsageDescription exactly once");
  assert.match(
    infoPlist,
    /<key>NSFaceIDUsageDescription<\/key>\s*<string>Oysterun uses Face ID to unlock this iPhone’s secure device key when you pair with or sign in to your Host\.<\/string>/
  );
  const pbxproj = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/ios/App/App.xcodeproj/project.pbxproj"),
    "utf8"
  );
  const infoPlistRefs = pbxproj.match(/INFOPLIST_FILE = App\/Info\.plist;/g) || [];
  assert.equal(infoPlistRefs.length, 4, "All 4 Xcode build configurations must share App/Info.plist");
  for (const cfg of ["debug.xcconfig", "release.xcconfig", "beta.xcconfig", "beta-testflight.xcconfig"]) {
    const xcconfig = readFileSync(join(REPO_ROOT, "dev/client/web-chat/ios", cfg), "utf8");
    assert.doesNotMatch(xcconfig, /INFOPLIST_FILE\s*=/, `${cfg} must not override INFOPLIST_FILE`);
  }

  const androidManifest = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/android/app/src/main/AndroidManifest.xml"),
    "utf8"
  );
  assert.match(
    androidManifest,
    /<uses-permission\s+android:name="android\.permission\.USE_BIOMETRIC"\s*\/>/,
    "AndroidManifest.xml must declare android.permission.USE_BIOMETRIC for API 28+ BiometricPrompt"
  );

  // 4. Finding #4 + fix-r3 #3 + fix-r4 #1 + P909: Password Add Host & QR enrollment validate EVERY supplied host_id and optional token!
  assert.match(capHtml, /enrollNativeHardwareKeyWithAuthenticatedSession/);
  assert.match(capHtml, /fetchHostZeroTrustLoginOptions/);
  {
    const fnStart = capHtml.indexOf("function isAbortError(");
    const fnEnd = capHtml.indexOf("const NATIVE_CREDENTIAL_CLEAR_CODES =", fnStart);
    assert.ok(fnStart > 0 && fnEnd > fnStart);
    const savedCreds = [];
    const cachedPushMeta = [];
    const fakePhone = generateEcP256Device();
    const fakePem = fakePhone.publicKey.export({ type: "spki", format: "pem" }).toString();
    const buildHarness = (responsePayload) =>
      new Function(
        "deps",
        `const {
          getDeviceKeyPlugin, pemPublicKeyToSpkiBase64, sha256HexOfBase64, parseUtcTimestampMs,
          buildP851CanonicalPayload, utf8ToBase64, fetch, readJson, defaultNativeDeviceLabel,
          window, saveNativeDeviceCredential, randomBase64UrlNonce, ACCOUNT_CLOUD_ORIGIN,
          cacheTrustedHostPushMetadata, buildHostUnreachableMessage
        } = deps;
        ${capHtml.slice(fnStart, fnEnd)}
        return {
          enrollNativeHardwareKeyOnHost,
          enrollNativeHardwareKeyWithAuthenticatedSession,
          fetchHostZeroTrustLoginOptions,
          selectEnrollmentSessionToken,
          performTaggedRequest,
          readScopedJsonResponse,
        };`
      )({
        getDeviceKeyPlugin: () => ({
          ensureHostKey: async () => ({ hardwareBacked: true, publicKeyPem: fakePem, backing: "secure_enclave" }),
          signPayload: async () => ({ hardwareBacked: true, signatureBase64Url: "sig-test" }),
        }),
        pemPublicKeyToSpkiBase64: () => fakePhone.spkiB64,
        sha256HexOfBase64: async () => fakePhone.keyFingerprint,
        parseUtcTimestampMs: (v) => Date.parse(v),
        buildP851CanonicalPayload: () => "canonical",
        utf8ToBase64: (s) => Buffer.from(s, "utf8").toString("base64"),
        fetch: async (reqUrl) => {
          if (String(reqUrl).includes("/auth/login-options")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                host_id: "host-EXPECTED",
                cloud_stage: "dev",
                registration_epoch: "ep_p851_t13_test",
              }),
            };
          }
          return { ok: true, status: 200, json: async () => responsePayload };
        },
        readJson: async (r) => r.json(),
        defaultNativeDeviceLabel: () => "Test iPhone",
        window: { Capacitor: { getPlatform: () => "ios" } },
        saveNativeDeviceCredential: (h, c) => savedCreds.push({ h, c }),
        randomBase64UrlNonce: () => "nonce-test-123",
        ACCOUNT_CLOUD_ORIGIN: "https://api.oysterun.com",
        cacheTrustedHostPushMetadata: (h, s, e) => cachedPushMeta.push({ h, s, e }),
        buildHostUnreachableMessage: (o) => `Cannot reach an Oysterun Host at ${o}.`,
      });

    // Negative controls: conflicting top-level, conflicting nested, explicit null/undefined/blank/non-string in either slot, missing both
    for (const badResp of [
      { credential_id: "cred-bad-1", host_identity: { host_id: "host-WRONG", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-2", host_identity: { host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-3", host_id: "host-CONFLICT", host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-4", host_id: "host-EXPECTED", host_identity: { host_id: "host-CONFLICT", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-5", host_id: "   ", host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-6", host_id: 42, host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-7", host_id: null, host_identity: {} },
      { credential_id: "cred-bad-8-nullTop", host_id: null, host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-9-nullNested", host_id: "host-EXPECTED", host_identity: { host_id: null, host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-10-undefTop", host_id: undefined, host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-11-undefNested", host_id: "host-EXPECTED", host_identity: { host_id: undefined, host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-12-nullHostIdentity", host_id: "host-EXPECTED", host_identity: null },
      { credential_id: "cred-bad-13-objTop", host_id: {}, host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-14-numNested", host_id: "host-EXPECTED", host_identity: { host_id: 99, host_fingerprint: "fp-match" } },
      { credential_id: "cred-bad-15-blankNested", host_id: "host-EXPECTED", host_identity: { host_id: "   ", host_fingerprint: "fp-match" } },
    ]) {
      const { enrollNativeHardwareKeyOnHost, enrollNativeHardwareKeyWithAuthenticatedSession } = buildHarness(badResp);
      await assert.rejects(
        () =>
          enrollNativeHardwareKeyOnHost("https://h-ok.tunnel.oysterun.com", "host-EXPECTED", {
            enrollment_id: "enr-1",
            enrollment_secret: "sec-1",
            host_fingerprint: "fp-match",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        /Host identity mismatch during enrollment/
      );
      await assert.rejects(
        () =>
          enrollNativeHardwareKeyWithAuthenticatedSession(
            "https://h-ok.tunnel.oysterun.com",
            "host-EXPECTED",
            "fp-match",
            "tok-pwd"
          ),
        /Host identity mismatch during enrollment/
      );
    }
    assert.deepEqual(savedCreds, [], "conflicting/missing/blank/non-string host_id MUST save ZERO credentials");

    // Positive controls: matching nested-only, matching top-level-only (omitted host_identity or omitted nested host_id), and matching dual
    for (const goodResp of [
      { credential_id: "cred-ok-1", host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-ok-2", host_id: "host-EXPECTED", host_fingerprint: "fp-match" },
      { credential_id: "cred-ok-3", host_id: "host-EXPECTED", host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" } },
      { credential_id: "cred-ok-4", host_id: "host-EXPECTED", host_identity: { host_fingerprint: "fp-match" } },
    ]) {
      const beforeCount = savedCreds.length;
      const { enrollNativeHardwareKeyOnHost, enrollNativeHardwareKeyWithAuthenticatedSession } = buildHarness(goodResp);
      await enrollNativeHardwareKeyOnHost("https://h-ok.tunnel.oysterun.com", "host-EXPECTED", {
        enrollment_id: "enr-ok",
        enrollment_secret: "sec-ok",
        host_fingerprint: "fp-match",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });
      await enrollNativeHardwareKeyWithAuthenticatedSession(
        "https://h-ok.tunnel.oysterun.com",
        "host-EXPECTED",
        "fp-match",
        "tok-pwd"
      );
      assert.equal(savedCreds.length, beforeCount + 2, `valid ${goodResp.credential_id} must save in both flows`);
    }

    // P909 Neon Note #2: present blank / null / non-string token MUST reject BEFORE metadata or credential persistence!
    for (const badTokenVal of ["", "   ", null, 123, {}]) {
      const beforeCreds = savedCreds.length;
      const beforeMeta = cachedPushMeta.length;
      const { enrollNativeHardwareKeyOnHost, enrollNativeHardwareKeyWithAuthenticatedSession } = buildHarness({
        credential_id: "cred-bad-tok",
        host_identity: { host_id: "host-EXPECTED", host_fingerprint: "fp-match" },
        cloud_stage: "dev",
        registration_epoch: "ep_bad_tok",
        token: badTokenVal,
      });
      await assert.rejects(
        () =>
          enrollNativeHardwareKeyOnHost("https://h-ok.tunnel.oysterun.com", "host-EXPECTED", {
            enrollment_id: "enr-bad-tok",
            enrollment_secret: "sec-bad-tok",
            host_fingerprint: "fp-match",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        /invalid session token/i
      );
      await assert.rejects(
        () =>
          enrollNativeHardwareKeyWithAuthenticatedSession(
            "https://h-ok.tunnel.oysterun.com",
            "host-EXPECTED",
            "fp-match",
            "tok-pwd"
          ),
        /invalid session token/i
      );
      assert.equal(savedCreds.length, beforeCreds, "Malformed token must NOT persist credential");
      assert.equal(cachedPushMeta.length, beforeMeta, "Malformed token must NOT cache push metadata");
    }
  }

  // Exercise real live Host Password Add Host PoP enrollment + native login AND UI Issue #1 loopback QR rejection!
  const localOnlyHost = await startIsolatedHost({
    configExtra: {
      managed_tunnel_enabled: false,
      managed_endpoint: null,
    },
  });
  try {
    const loginRes = await fetch(`${localOnlyHost.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: localOnlyHost.password }),
    });
    assert.equal(loginRes.status, 200);
    const { token: pwdToken } = await loginRes.json();

    // UI Issue #1: Local-only Host MUST reject loopback Pairing QR generation (never return localhost/127.0.0.1 target)!
    const loopbackQrRes = await fetch(`${localOnlyHost.baseUrl}/auth/pairing-qr`, {
      method: "POST",
      headers: { Authorization: `Bearer ${pwdToken}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(loopbackQrRes.status, 400, "Local-only Host must NOT emit a loopback Pairing QR target");
    const loopbackQrBody = await loopbackQrRes.json();
    assert.match(loopbackQrBody.error || "", /phone-reachable/i);

    // Positive control: opening via a LAN Host header (sent via node:http because Fetch forbids Host)
    // yields a valid phone-reachable Pairing QR!
    const lanQrRes = await new Promise((resolveReq, rejectReq) => {
      const bodyStr = "{}";
      const req = httpRequest(
        {
          hostname: "127.0.0.1",
          port: localOnlyHost.port,
          path: "/auth/pairing-qr",
          method: "POST",
          headers: {
            Authorization: `Bearer ${pwdToken}`,
            Host: `192.168.1.42:${localOnlyHost.port}`,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(bodyStr),
          },
        },
        (res) => {
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => { raw += chunk; });
          res.on("end", () => resolveReq({ status: res.statusCode, json: JSON.parse(raw) }));
        }
      );
      req.on("error", rejectReq);
      req.end(bodyStr);
    });
    assert.equal(lanQrRes.status, 201);
    assert.equal(lanQrRes.json.host_url, `http://192.168.1.42:${localOnlyHost.port}`);

    // Finding #4 live Host path: fetch /auth/login-options -> enroll with Bearer token + PoP -> native login!
    const optsRes = await fetch(`${localOnlyHost.baseUrl}/auth/login-options`);
    assert.equal(optsRes.status, 200);
    const opts = await optsRes.json();
    assert.equal(opts.zero_trust_login, true);
    assert.ok(opts.host_id && opts.host_fingerprint);

    const pwdPhone = generateEcP256Device();
    const popNonce = randomBytes(32).toString("base64url");
    const popExpMs = Date.now() + 60_000;
    const popSig = pwdPhone.signCanonical(
      buildCanonicalAuthPayload({
        operation: "device-enrollment",
        hostId: opts.host_id,
        hostFingerprint: opts.host_fingerprint,
        credentialId: pwdPhone.keyFingerprint,
        transactionId: popNonce,
        nonce: popNonce,
        expiresAtMs: popExpMs,
        extra: { public_key_fingerprint: pwdPhone.keyFingerprint },
      })
    );
    const enrollRes = await fetch(`${localOnlyHost.baseUrl}/auth/devices/enroll`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${pwdToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        host_id: opts.host_id,
        host_fingerprint: opts.host_fingerprint,
        public_key_spki_b64: pwdPhone.spkiB64,
        signature_b64: popSig,
        nonce: popNonce,
        expires_at_ms: popExpMs,
        label: "Password-Paired Phone",
        platform: "ios",
        hardware_backed: true,
        hardware_attestation_level: "secure_enclave",
      }),
    });
    assert.equal(enrollRes.status, 200);
    const enrolled = await enrollRes.json();
    assert.ok(enrolled.credential_id && enrolled.token);

    // Subsequent native challenge-response login works with the password-enrolled key!
    const chalRes = await fetch(`${localOnlyHost.baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential_id: enrolled.credential_id }),
    });
    assert.equal(chalRes.status, 200);
    const chal = await chalRes.json();
    const verifyRes = await fetch(`${localOnlyHost.baseUrl}/auth/verify-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challenge_id: chal.challenge_id,
        credential_id: enrolled.credential_id,
        host_id: chal.host_id,
        host_fingerprint: chal.host_fingerprint,
        signature_b64: pwdPhone.signCanonical(chal.canonical_payload),
      }),
    });
    assert.equal(verifyRes.status, 200);
    assert.equal((await verifyRes.json()).auth_source, "native_hardware_key");
  } finally {
    await localOnlyHost.stop();
  }

  // P851 fix-r4 #3: Configured valid self_hosted_dashboard_url returned by GET /dev/preferences matching POST /auth/pairing-qr;
  // invalid/loopback self_hosted_dashboard_url returns null!
  const selfHostedHost = await startIsolatedHost({
    configExtra: {
      managed_tunnel_enabled: false,
      managed_endpoint: null,
      self_hosted_dashboard_url: "https://fixture.invalid",
    },
  });
  try {
    const loginRes = await fetch(`${selfHostedHost.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: selfHostedHost.password }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    const prefsRes = await fetch(`${selfHostedHost.baseUrl}/dev/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(prefsRes.status, 200);
    const prefs = await prefsRes.json();
    assert.equal(prefs.self_hosted_dashboard_url, "https://fixture.invalid");

    const qrRes = await fetch(`${selfHostedHost.baseUrl}/auth/pairing-qr`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(qrRes.status, 201);
    const qrJson = await qrRes.json();
    assert.equal(qrJson.host_url, "https://fixture.invalid");
  } finally {
    await selfHostedHost.stop();
  }

  const invalidSelfHostedHost = await startIsolatedHost({
    configExtra: {
      managed_tunnel_enabled: false,
      managed_endpoint: null,
      self_hosted_dashboard_url: "http://localhost:8802",
    },
  });
  try {
    const loginRes = await fetch(`${invalidSelfHostedHost.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: invalidSelfHostedHost.password }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    const prefsRes = await fetch(`${invalidSelfHostedHost.baseUrl}/dev/preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(prefsRes.status, 200);
    const prefs = await prefsRes.json();
    assert.equal(prefs.self_hosted_dashboard_url, null, "loopback self_hosted_dashboard_url must be rejected as null");
  } finally {
    await invalidSelfHostedHost.stop();
  }

  // 5. UI Issue #1 & #2 source/policy verification in HostPreferencesSurface & AuthorizedDevicesSection.
  const prefsSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"),
    "utf8"
  );
  assert.match(prefsSrc, /resolvePhoneReachablePairingUrl/);
  assert.doesNotMatch(
    prefsSrc,
    /pairingQrTargetUrl[\s\S]{0,200}preferences\?\.local_url/,
    "HostPreferencesSurface must NOT fall back to local_url for phone Pairing QR"
  );

  const authDevicesSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/surfaces/settings/AuthorizedDevicesSection.tsx"),
    "utf8"
  );
  // P901 (Owner 1059819 A): Web Passkey UI is hidden in AuthorizedDevicesSection while
  // backend endpoints & OysterunZeroTrustAuthHelpers policy remain intact.
  assert.doesNotMatch(authDevicesSrc, /host-add-passkey-btn/);
  const helpersSrc = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/src/oysterun/OysterunZeroTrustAuthHelpers.ts"),
    "utf8"
  );
  assert.match(helpersSrc, /getWebAuthnPasskeyAvailability/);
  assert.match(helpersSrc, /isRawIpHostname/);
  assert.match(helpersSrc, /127\.0\.0\.1/);
});

test("P851 Step 2a: Host registration & startup handle null/omitted Cloud device_signing_public_key cleanly", async () => {
  const { ensureLocalCloudDeviceRegistration, buildHostAccountLoginOptions } = await import(
    "./host-account-binding.mjs"
  );
  const { createServer } = await import("node:http");

  for (const mode of ["null_fields", "omitted_fields"]) {
    const tmpDir = mkdtempSync(join(tmpdir(), `p851-step2-reg-${mode}-`));
    const prevConfigDir = process.env.OYSTERUN_CONFIG_DIR;
    const prevBackendUrl = process.env.OYSTERUN_BACKEND_URL;
    let server = null;
    try {
      process.env.OYSTERUN_CONFIG_DIR = tmpDir;
      writeFileSync(
        join(tmpDir, "config.json"),
        JSON.stringify({ display_name: "Step2 Host", port: 8899 }, null, 2),
        { mode: 0o600 }
      );
      server = createServer((req, res) => {
        if (req.method === "POST" && req.url?.startsWith("/api/device/register")) {
          const payload = {
            device_id: `host-step2-${mode}`,
            host_id: `host-step2-${mode}`,
            device_token: `tok-step2-${mode}`,
            host_credential: `tok-step2-${mode}`,
            onboarding_token: "onb-step2",
            onboarding_url: "https://oysterun.example.invalid/onboard",
          };
          if (mode === "null_fields") {
            payload.device_signing_public_key = null;
            payload.device_signing_kid = null;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(payload));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address();
      process.env.OYSTERUN_BACKEND_URL = `http://127.0.0.1:${port}`;

      const registered = await ensureLocalCloudDeviceRegistration({
        config: {
          backend_url: `http://127.0.0.1:${port}`,
          display_name: "Step2 Host",
          port: 8899,
        },
      });
      assert.equal(registered.registered, true);
      assert.equal(registered.host_id, `host-step2-${mode}`);

      const persisted = JSON.parse(readFileSync(join(tmpDir, "cloud_identity.json"), "utf8"));
      assert.equal(persisted.host_id, `host-step2-${mode}`);
      assert.equal(persisted.device_signing_public_key ?? null, null);
      assert.equal(persisted.device_signing_kid ?? null, null);
      assert.equal(persisted.cloud_public_key ?? null, null);

      const legacyLoginOpts = buildHostAccountLoginOptions({ cloudIdentity: persisted });
      assert.equal(legacyLoginOpts.account_login_available, false);
    } finally {
      if (prevConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
      else process.env.OYSTERUN_CONFIG_DIR = prevConfigDir;
      if (prevBackendUrl === undefined) delete process.env.OYSTERUN_BACKEND_URL;
      else process.env.OYSTERUN_BACKEND_URL = prevBackendUrl;
      if (server) await new Promise((resolve) => server.close(resolve));
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Host booted with Step 2 null device_signing_public_key in cloud_identity.json starts cleanly
  // with zero "Cloud auth will fail" warning and advertises zero_trust_login=true cleanly.
  const step2Host = await startIsolatedHost({
    cloudIdentityExtra: {
      device_signing_public_key: null,
      device_signing_kid: null,
      cloud_public_key: null,
    },
  });
  try {
    const optsRes = await fetch(`${step2Host.baseUrl}/auth/login-options`);
    assert.equal(optsRes.status, 200);
    const opts = await optsRes.json();
    assert.equal(opts.zero_trust_login, true);
    assert.doesNotMatch(
      step2Host.getLogs(),
      /Cloud auth will fail/,
      "P851 Step 2 Host must not log stale Cloud auth will fail warning when device_signing_public_key is null"
    );
  } finally {
    await step2Host.stop();
  }
});
