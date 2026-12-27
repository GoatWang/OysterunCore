// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  HOST_ADVERTISED_CAPABILITIES,
  HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN,
  HOST_ACCOUNT_LOGIN_CALLBACK_PATH,
  HOST_ACCOUNT_LOGIN_NONCE_COOKIE,
  HOST_ACCOUNT_LOGIN_STATE_COOKIE,
  buildClearHostLoginStateCookie,
  buildHostAccountLoginErrorRedirectPath,
  buildHostLoginStateCookie,
  createPendingAccountLoginStateStore,
  extractCookieValue,
  generateHostLoginState,
  hashHostLoginNonce,
  normalizeHostAccountLoginNextPath,
  sanitizeHostAccountLoginErrorCode,
} from "./host-account-binding.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

function reservePort() {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(label, checkFn, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const ok = await checkFn();
      if (ok) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

function base64UrlEncode(bufOrString) {
  return Buffer.from(bufOrString)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function signEs256OwnerToken(privateKey, { kid, hostId, userId, role = "owner", expiresInSeconds = 900 }) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "ES256", typ: "JWT", kid }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: "oysterun-cloud",
      aud: hostId,
      device_id: hostId,
      user_id: userId,
      role,
      jti: `jti-${randomUUID()}`,
      iat: now,
      nbf: now - 5,
      exp: now + expiresInSeconds,
    })
  );
  const signingInput = `${header}.${payload}`;
  const rawSig = sign("SHA256", Buffer.from(signingInput, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64UrlEncode(rawSig)}`;
}

function parseSetCookies(res) {
  const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const map = new Map();
  for (const header of raw) {
    const first = header.split(";")[0];
    const idx = first.indexOf("=");
    if (idx <= 0) continue;
    const name = first.slice(0, idx).trim();
    const value = first.slice(idx + 1).trim();
    map.set(name, { value: value ? decodeURIComponent(value) : "", raw: header });
  }
  return { raw, map };
}

function buildCookieHeader(entries) {
  return Object.entries(entries)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("; ");
}

test("P847: normalizeHostAccountLoginNextPath enforces strict same-origin /app/... allowlist", () => {
  assert.equal(normalizeHostAccountLoginNextPath("/app/sessions"), "/app/sessions");
  assert.equal(normalizeHostAccountLoginNextPath("/app"), "/app");
  assert.equal(
    normalizeHostAccountLoginNextPath("/app/sessions?tab=all&auto_account_login=1&host_login_code=leak&account_login_error=x&state=y"),
    "/app/sessions?tab=all"
  );
  assert.equal(normalizeHostAccountLoginNextPath("/app/settings"), "/app/settings");

  // Reject open redirects, protocol-relative URLs, backslashes, non-/app paths, control chars
  const rejected = [
    null,
    "",
    "   ",
    "https://evil.example/app/sessions",
    "http://evil.example/app/sessions",
    "//evil.example/app/sessions",
    "/\\evil.example/app/sessions",
    "/app\\..\\evil",
    "/app-evil",
    "/admin",
    "/api/sessions",
    "/auth/account-login/go",
    "javascript:alert(1)",
    "/app/sessions\r\nSet-Cookie: evil=1",
  ];
  for (const input of rejected) {
    assert.equal(
      normalizeHostAccountLoginNextPath(input),
      "/app/sessions",
      `expected ${JSON.stringify(input)} to fall back to /app/sessions`
    );
  }

  assert.equal(sanitizeHostAccountLoginErrorCode("Not_Host_Owner"), "not_host_owner");
  assert.equal(sanitizeHostAccountLoginErrorCode("evil\nheader"), "account_login_failed");
  assert.equal(
    buildHostAccountLoginErrorRedirectPath("https://evil.example", "account_suspended"),
    "/app/sessions?account_login_error=account_suspended"
  );
});

test("P847: createPendingAccountLoginStateStore enforces CSRF state+nonce binding, single-use, TTL, and cap", () => {
  let nowMs = 1_000_000;
  const store = createPendingAccountLoginStateStore({
    maxEntries: 2,
    ttlMs: 10_000,
    nowFn: () => nowMs,
  });

  const s1 = generateHostLoginState();
  store.record(s1, { nonce: "nonce-1", nextPath: "/app/sessions?tab=1" });
  assert.equal(store.size(), 1);

  // Wrong query state fails closed and does not consume s1
  assert.deepEqual(
    store.consume({ queryState: "wrong", cookieState: s1, cookieNonce: "nonce-1" }),
    { ok: false, code: "login_state_mismatch" }
  );
  // Missing cookie state fails closed
  assert.deepEqual(
    store.consume({ queryState: s1, cookieState: "", cookieNonce: "nonce-1" }),
    { ok: false, code: "login_state_mismatch" }
  );

  // Valid consume succeeds once and returns bound nonce + normalized nextPath
  assert.deepEqual(
    store.consume({ queryState: s1, cookieState: s1, cookieNonce: "nonce-1" }),
    { ok: true, nonce: "nonce-1", nextPath: "/app/sessions?tab=1" }
  );
  // Replay of same state fails closed
  assert.deepEqual(
    store.consume({ queryState: s1, cookieState: s1, cookieNonce: "nonce-1" }),
    { ok: false, code: "login_state_mismatch" }
  );

  // Nonce mismatch consumes state and rejects
  const s2 = generateHostLoginState();
  store.record(s2, { nonce: "nonce-2", nextPath: "/app/sessions" });
  assert.deepEqual(
    store.consume({ queryState: s2, cookieState: s2, cookieNonce: "wrong-nonce" }),
    { ok: false, code: "login_nonce_missing" }
  );
  assert.equal(store.size(), 0);

  // TTL expiry
  const s3 = generateHostLoginState();
  store.record(s3, { nonce: "nonce-3", nextPath: "/app/sessions" });
  nowMs += 10_001;
  assert.deepEqual(
    store.consume({ queryState: s3, cookieState: s3, cookieNonce: "nonce-3" }),
    { ok: false, code: "login_state_mismatch" }
  );

  // Max-entries eviction keeps bounded memory
  store.record("st-a", { nonce: "n-a", nextPath: "/app/sessions" });
  store.record("st-b", { nonce: "n-b", nextPath: "/app/sessions" });
  store.record("st-c", { nonce: "n-c", nextPath: "/app/sessions" });
  assert.equal(store.size(), 2);
  assert.deepEqual(
    store.consume({ queryState: "st-a", cookieState: "st-a", cookieNonce: "n-a" }),
    { ok: false, code: "login_state_mismatch" }
  );

  const stateCookie = buildHostLoginStateCookie("abc-state", { secure: true });
  assert.match(stateCookie, /HttpOnly/);
  assert.match(stateCookie, /SameSite=Lax/);
  assert.match(stateCookie, /Secure/);
  assert.equal(extractCookieValue(stateCookie, HOST_ACCOUNT_LOGIN_STATE_COOKIE), "abc-state");
  assert.match(buildClearHostLoginStateCookie({ secure: true }), /Max-Age=0/);
});

test("P847 -> P851 Step 1: Host stops advertising single_hop_account_login and advertises zero_trust_host_login across registration and heartbeats", () => {
  assert.equal(HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN, "single_hop_account_login");
  assert.equal(HOST_ADVERTISED_CAPABILITIES.zero_trust_host_login, true);
  assert.equal(HOST_ADVERTISED_CAPABILITIES.single_hop_account_login, undefined);
  assert.equal(Object.isFrozen(HOST_ADVERTISED_CAPABILITIES), true);

  for (const file of ["setup.mjs", "server.mjs", "frp-agent.mjs", "ngrok-agent.mjs"]) {
    const src = readFileSync(join(__dirname, file), "utf8");
    assert.match(
      src,
      /capabilities:\s*HOST_ADVERTISED_CAPABILITIES/,
      `expected ${file} to advertise capabilities: HOST_ADVERTISED_CAPABILITIES`
    );
  }
});

test("P847 HTTP E2E: single-hop /go + /callback, 0-Cloud-hop already-authed, direct start, CSRF/error/open-redirect fail-closed, and log redaction", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p847-e2e-"));
  const configDir = join(root, "host-config");
  const agentsDir = join(root, "agents");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });

  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const hostId = "host-p847-e2e-1";
  const deviceToken = "dev-tok-p847-secret";
  const boundUserId = "user-p847-owner-1";
  const signingKid = "kid-p847-1";

  // Mock Cloud API server recording all requests and enforcing single-use 60s code + nonce hash
  let cloudStartCalls = [];
  let cloudExchangeCalls = [];
  let cloudMode = "ok"; // "ok" | "expired_code" | "replayed_code" | "wrong_user_token" | "down"
  const issuedCodes = new Map();

  const mockCloudPort = await reservePort();
  const mockCloudBaseUrl = `http://127.0.0.1:${mockCloudPort}`;
  const mockCloudServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const body = bodyText ? JSON.parse(bodyText) : {};

    if (cloudMode === "down") {
      req.socket.destroy();
      return;
    }

    if (req.method === "POST" && req.url === "/v1/account/host-login-start") {
      assert.equal(req.headers.authorization, `Bearer ${deviceToken}`);
      const reqToken = `req-${randomUUID()}`;
      cloudStartCalls.push({ body, reqToken });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          login_url: `${mockCloudBaseUrl}/account/host-login?req=${encodeURIComponent(reqToken)}`,
          expires_in_seconds: 600,
        })
      );
      return;
    }

    if (req.method === "POST" && req.url === "/v1/account/host-login-exchange") {
      assert.equal(req.headers.authorization, `Bearer ${deviceToken}`);
      cloudExchangeCalls.push({ body });

      if (cloudMode === "expired_code") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: { error_code: "host_login_code_expired", message: "Expired." } }));
        return;
      }
      if (cloudMode === "replayed_code") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: { error_code: "host_login_code_already_used", message: "Used." } }));
        return;
      }

      const record = issuedCodes.get(body.code);
      if (!record) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: { error_code: "host_login_code_invalid", message: "Invalid." } }));
        return;
      }
      if (record.used) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: { error_code: "host_login_code_already_used", message: "Used." } }));
        return;
      }
      if (record.clientNonceHash !== body.client_nonce_hash) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: { error_code: "host_login_code_nonce_mismatch", message: "Nonce mismatch." } }));
        return;
      }
      record.used = true;

      const tokenUserId = cloudMode === "wrong_user_token" ? "user-other-stranger" : boundUserId;
      const accessToken = signEs256OwnerToken(privateKey, {
        kid: signingKid,
        hostId,
        userId: tokenUserId,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: accessToken,
          host_id: hostId,
          user_id: tokenUserId,
          kid: signingKid,
          expires_in_seconds: 900,
        })
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "not_found" }));
  });

  await new Promise((resolve) => mockCloudServer.listen(mockCloudPort, "127.0.0.1", resolve));

  const hostPort = await reservePort();
  const hostBaseUrl = `http://127.0.0.1:${hostPort}`;

  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      port: hostPort,
      dashboard_user: "admin",
      dashboard_password_hash: hashDashboardPassword("p847-test-password"),
      default_browse_path: agentsDir,
      debug_fixture_provider_enabled: true,
      backend_url: mockCloudBaseUrl,
      backend_stage: "prod",
    })
  );
  writeFileSync(
    join(configDir, "cloud_identity.json"),
    JSON.stringify({
      backend_url: mockCloudBaseUrl,
      cloud_registration_state: "registered",
      device_id: hostId,
      device_token: deviceToken,
      host_id: hostId,
      host_credential: deviceToken,
      device_signing_public_key: publicKeyPem,
      device_signing_kid: signingKid,
      bound_provider: "apple",
      bound_user_id: boundUserId,
      bound_email_display: "owner@icloud.com",
      claimed_at: new Date().toISOString(),
    })
  );

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))
  );
  Object.assign(env, {
    HOME: root,
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(hostPort),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.json"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: join(__dirname, ".."),
  });

  const hostLogs = [];
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => hostLogs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => hostLogs.push(chunk.toString()));

  const secretCodesUsed = [];

  try {
    await waitFor("P847 test Host health", async () => (await fetch(`${hostBaseUrl}/health`)).ok);

    // 1. P851 Step 1 (C1/UAT-09): Unauthenticated GET /auth/account-login/go MUST NOT redirect to Cloud;
    // it strips to local Host login with 0 Cloud calls.
    const goRes = await fetch(
      `${hostBaseUrl}/auth/account-login/go?next=${encodeURIComponent("/app/sessions?tab=all")}`,
      { redirect: "manual" }
    );
    assert.equal(goRes.status, 302);
    assert.equal(goRes.headers.get("cache-control"), "no-store");
    assert.equal(goRes.headers.get("location"), "/app/sessions?tab=all");
    assert.equal(cloudStartCalls.length, 0, "P851 Step 1 must make 0 Cloud hops on unauthenticated /go");

    // 2. Legacy Cloud-signed login routes return HTTP 410 by default with 0 Cloud calls.
    const directStart = await fetch(`${hostBaseUrl}/auth/account-login/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: hostBaseUrl },
      body: JSON.stringify({ return_origin: hostBaseUrl, return_path: "/app/sessions" }),
    });
    assert.equal(directStart.status, 410);
    const cbRes = await fetch(
      `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=s1&host_login_code=code1`,
      { redirect: "manual" }
    );
    assert.equal(cbRes.status, 410);
    const completeRes = await fetch(`${hostBaseUrl}/auth/account-login/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "code1" }),
    });
    assert.equal(completeRes.status, 410);
    assert.equal(cloudExchangeCalls.length, 0);

    // 3. Already-authenticated GET /auth/account-login/go -> immediate 302 to safe `next` with 0 Cloud hops,
    // and rejects malicious open-redirect `next` strictly back to /app/sessions.
    const pwdLogin = await fetch(`${hostBaseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "p847-test-password" }),
    });
    assert.equal(pwdLogin.status, 200);
    const dashCookie = parseSetCookies(pwdLogin).map.get("oysterun_dashboard_token");
    assert.ok(dashCookie?.value, "expected Host dashboard session cookie");

    const fastRes = await fetch(
      `${hostBaseUrl}/auth/account-login/go?next=${encodeURIComponent("/app/settings")}`,
      {
        redirect: "manual",
        headers: { Cookie: buildCookieHeader({ oysterun_dashboard_token: dashCookie.value }) },
      }
    );
    assert.equal(fastRes.status, 302);
    assert.equal(fastRes.headers.get("location"), "/app/settings");
    assert.equal(cloudStartCalls.length, 0, "already-authed /go must make 0 Cloud calls");

    const evilGo = await fetch(
      `${hostBaseUrl}/auth/account-login/go?next=${encodeURIComponent("https://evil.example/steal")}`,
      {
        redirect: "manual",
        headers: { Cookie: buildCookieHeader({ oysterun_dashboard_token: dashCookie.value }) },
      }
    );
    assert.equal(evilGo.status, 302);
    assert.equal(evilGo.headers.get("location"), "/app/sessions");

    // 4. Log redaction proof: bound owner email PII never leaks into Host logs.
    const combinedLogs = hostLogs.join("");
    assert.equal(
      combinedLogs.includes("owner@icloud.com"),
      false,
      "Host logs must NEVER leak bound owner email PII"
    );
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    await new Promise((resolve) => mockCloudServer.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});
