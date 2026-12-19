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

test("P847: explicit single_hop_account_login capability is advertised across Host registration and heartbeats", () => {
  assert.equal(HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN, "single_hop_account_login");
  assert.deepEqual(HOST_ADVERTISED_CAPABILITIES, { single_hop_account_login: true });
  assert.equal(Object.isFrozen(HOST_ADVERTISED_CAPABILITIES), true);

  for (const file of ["setup.mjs", "server.mjs", "frp-agent.mjs", "ngrok-agent.mjs"]) {
    const src = readFileSync(join(__dirname, file), "utf8");
    assert.match(
      src,
      /capabilities:\s*HOST_ADVERTISED_CAPABILITIES/,
      `expected ${file} to advertise capabilities: HOST_ADVERTISED_CAPABILITIES`
    );
  }

  // Backward-compatible legacy auto_account_login & host_login_code handling stays intact
  const boundarySrc = readFileSync(
    join(__dirname, "../dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx"),
    "utf8"
  );
  assert.match(boundarySrc, /auto_account_login/);
  assert.match(boundarySrc, /host_login_code/);
  assert.match(boundarySrc, /\/auth\/account-login\/complete/);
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

    // 1. Unauthenticated GET /auth/account-login/go -> 302 to Cloud with HttpOnly SameSite=Lax cookies, 0 HTML
    const goRes = await fetch(
      `${hostBaseUrl}/auth/account-login/go?next=${encodeURIComponent("/app/sessions?tab=all")}`,
      { redirect: "manual" }
    );
    assert.equal(goRes.status, 302);
    assert.equal(goRes.headers.get("cache-control"), "no-store");
    const goBody = await goRes.text();
    assert.equal(goBody, "", "GET /auth/account-login/go must never serve SPA HTML");

    const goLocation = goRes.headers.get("location");
    assert.ok(goLocation?.startsWith(`${mockCloudBaseUrl}/account/host-login?req=`), `unexpected go location: ${goLocation}`);
    assert.equal(cloudStartCalls.length, 1);

    const goCookies = parseSetCookies(goRes);
    const nonce1 = goCookies.map.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE)?.value;
    const state1 = goCookies.map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE)?.value;
    assert.ok(nonce1, "expected nonce cookie");
    assert.ok(state1, "expected state cookie");
    assert.match(goCookies.map.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE).raw, /HttpOnly/);
    assert.match(goCookies.map.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE).raw, /SameSite=Lax/);
    assert.match(goCookies.map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).raw, /HttpOnly/);
    assert.match(goCookies.map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).raw, /SameSite=Lax/);

    const registeredReturnUrl = new URL(cloudStartCalls[0].body.return_url);
    assert.equal(registeredReturnUrl.pathname, HOST_ACCOUNT_LOGIN_CALLBACK_PATH);
    assert.equal(registeredReturnUrl.searchParams.get("state"), state1);
    assert.equal(cloudStartCalls[0].body.client_nonce_hash, hashHostLoginNonce(nonce1));

    // 2. Callback with valid state + nonce + single-use host_login_code -> 302 /app/sessions?tab=all + dashboard cookie
    const code1 = `p847-secret-code-${randomUUID()}`;
    secretCodesUsed.push(code1);
    issuedCodes.set(code1, { clientNonceHash: hashHostLoginNonce(nonce1), used: false });

    const cbRes = await fetch(
      `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=${encodeURIComponent(state1)}&host_login_code=${encodeURIComponent(code1)}`,
      {
        redirect: "manual",
        headers: {
          Cookie: buildCookieHeader({
            [HOST_ACCOUNT_LOGIN_NONCE_COOKIE]: nonce1,
            [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: state1,
          }),
        },
      }
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get("location"), "/app/sessions?tab=all");
    assert.equal(cbRes.headers.get("cache-control"), "no-store");
    assert.equal(cloudExchangeCalls.length, 1);

    const cbCookies = parseSetCookies(cbRes);
    const dashCookie = cbCookies.map.get("oysterun_dashboard_token");
    assert.ok(dashCookie?.value, "expected Host dashboard session cookie");
    assert.match(dashCookie.raw, /HttpOnly/);
    assert.match(dashCookie.raw, /SameSite=Lax/);
    assert.match(cbCookies.map.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE).raw, /Max-Age=0/);
    assert.match(cbCookies.map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).raw, /Max-Age=0/);

    // Issued cookie authenticates /auth/status immediately
    const authStatusRes = await fetch(`${hostBaseUrl}/auth/status`, {
      headers: { Cookie: buildCookieHeader({ oysterun_dashboard_token: dashCookie.value }) },
    });
    assert.equal(authStatusRes.status, 200);

    // 3. Replaying same callback fails closed with login_state_mismatch and 0 extra Cloud calls
    const replayRes = await fetch(
      `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=${encodeURIComponent(state1)}&host_login_code=${encodeURIComponent(code1)}`,
      {
        redirect: "manual",
        headers: {
          Cookie: buildCookieHeader({
            [HOST_ACCOUNT_LOGIN_NONCE_COOKIE]: nonce1,
            [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: state1,
          }),
        },
      }
    );
    assert.equal(replayRes.status, 302);
    assert.equal(replayRes.headers.get("location"), "/app/sessions?account_login_error=login_state_mismatch");
    assert.equal(parseSetCookies(replayRes).map.get("oysterun_dashboard_token"), undefined);
    assert.equal(cloudExchangeCalls.length, 1);

    // 4. Already-authenticated GET /auth/account-login/go -> immediate 302 to next with 0 Cloud hops
    const startCallsBefore = cloudStartCalls.length;
    const fastRes = await fetch(
      `${hostBaseUrl}/auth/account-login/go?next=${encodeURIComponent("/app/settings")}`,
      {
        redirect: "manual",
        headers: { Cookie: buildCookieHeader({ oysterun_dashboard_token: dashCookie.value }) },
      }
    );
    assert.equal(fastRes.status, 302);
    assert.equal(fastRes.headers.get("location"), "/app/settings");
    assert.equal(cloudStartCalls.length, startCallsBefore, "already-authed /go must make 0 Cloud calls");

    // 5. Malicious open-redirect next=https://evil.example falls back strictly to /app/sessions
    const evilGo = await fetch(
      `${hostBaseUrl}/auth/account-login/go?next=${encodeURIComponent("https://evil.example/steal")}`,
      {
        redirect: "manual",
        headers: { Cookie: buildCookieHeader({ oysterun_dashboard_token: dashCookie.value }) },
      }
    );
    assert.equal(evilGo.status, 302);
    assert.equal(evilGo.headers.get("location"), "/app/sessions");

    // 6. Direct Host button POST /auth/account-login/start targets /auth/account-login/callback?state=...
    const directStart = await fetch(`${hostBaseUrl}/auth/account-login/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: hostBaseUrl },
      body: JSON.stringify({ return_origin: hostBaseUrl, return_path: "/app/sessions" }),
    });
    assert.equal(directStart.status, 200);
    const directBody = await directStart.json();
    assert.equal(directBody.provider, "apple");
    assert.ok(directBody.login_url.startsWith(`${mockCloudBaseUrl}/account/host-login?req=`));
    const directCookies = parseSetCookies(directStart);
    const directNonce = directCookies.map.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE)?.value;
    const directState = directCookies.map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE)?.value;
    assert.ok(directNonce && directState);
    const directReturnUrl = new URL(cloudStartCalls.at(-1).body.return_url);
    assert.equal(directReturnUrl.pathname, HOST_ACCOUNT_LOGIN_CALLBACK_PATH);
    assert.equal(directReturnUrl.searchParams.get("state"), directState);

    const codeDirect = `p847-direct-code-${randomUUID()}`;
    secretCodesUsed.push(codeDirect);
    issuedCodes.set(codeDirect, { clientNonceHash: hashHostLoginNonce(directNonce), used: false });
    const directCb = await fetch(
      `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=${encodeURIComponent(directState)}&host_login_code=${encodeURIComponent(codeDirect)}`,
      {
        redirect: "manual",
        headers: {
          Cookie: buildCookieHeader({
            [HOST_ACCOUNT_LOGIN_NONCE_COOKIE]: directNonce,
            [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: directState,
          }),
        },
      }
    );
    assert.equal(directCb.status, 302);
    assert.equal(directCb.headers.get("location"), "/app/sessions");
    assert.ok(parseSetCookies(directCb).map.get("oysterun_dashboard_token")?.value);

    // 7. Error paths fail closed: CSRF state mismatch, missing nonce, account_login_error, expired code, wrong user, Cloud down
    // 7a. CSRF mismatch
    const csrfStart = await fetch(`${hostBaseUrl}/auth/account-login/go`, { redirect: "manual" });
    const csrfCookies = parseSetCookies(csrfStart);
    const csrfRes = await fetch(
      `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=attacker-forged&host_login_code=fake-code`,
      {
        redirect: "manual",
        headers: {
          Cookie: buildCookieHeader({
            [HOST_ACCOUNT_LOGIN_NONCE_COOKIE]: csrfCookies.map.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE).value,
            [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: csrfCookies.map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).value,
          }),
        },
      }
    );
    assert.equal(csrfRes.status, 302);
    assert.equal(csrfRes.headers.get("location"), "/app/sessions?account_login_error=login_state_mismatch");
    assert.equal(parseSetCookies(csrfRes).map.get("oysterun_dashboard_token"), undefined);

    // 7b. Missing nonce cookie
    const missingNonceStart = await fetch(`${hostBaseUrl}/auth/account-login/go`, { redirect: "manual" });
    const missingNonceState = parseSetCookies(missingNonceStart).map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).value;
    const missingNonceRes = await fetch(
      `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=${encodeURIComponent(missingNonceState)}&host_login_code=fake-code`,
      {
        redirect: "manual",
        headers: {
          Cookie: buildCookieHeader({ [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: missingNonceState }),
        },
      }
    );
    assert.equal(missingNonceRes.status, 302);
    assert.equal(missingNonceRes.headers.get("location"), "/app/sessions?account_login_error=login_nonce_missing");
    assert.equal(parseSetCookies(missingNonceRes).map.get("oysterun_dashboard_token"), undefined);

    // 7c. Cloud returned account_login_error=not_host_owner / account_suspended
    for (const errCode of ["not_host_owner", "account_suspended"]) {
      const errStart = await fetch(`${hostBaseUrl}/auth/account-login/go`, { redirect: "manual" });
      const errCookies = parseSetCookies(errStart);
      const errState = errCookies.map.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).value;
      const errNonce = errCookies.map.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE).value;
      const errRes = await fetch(
        `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=${encodeURIComponent(errState)}&account_login_error=${errCode}`,
        {
          redirect: "manual",
          headers: {
            Cookie: buildCookieHeader({
              [HOST_ACCOUNT_LOGIN_NONCE_COOKIE]: errNonce,
              [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: errState,
            }),
          },
        }
      );
      assert.equal(errRes.status, 302);
      assert.equal(errRes.headers.get("location"), `/app/sessions?account_login_error=${errCode}`);
      assert.equal(parseSetCookies(errRes).map.get("oysterun_dashboard_token"), undefined);
    }

    // 7d. Expired / replayed code from Cloud
    for (const [mode, expectedErr] of [
      ["expired_code", "host_login_code_expired"],
      ["replayed_code", "host_login_code_already_used"],
    ]) {
      cloudMode = "ok";
      const sRes = await fetch(`${hostBaseUrl}/auth/account-login/go`, { redirect: "manual" });
      const cMap = parseSetCookies(sRes).map;
      const st = cMap.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).value;
      const nn = cMap.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE).value;
      cloudMode = mode;
      const badCode = `p847-bad-code-${randomUUID()}`;
      secretCodesUsed.push(badCode);
      const cbErr = await fetch(
        `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=${encodeURIComponent(st)}&host_login_code=${encodeURIComponent(badCode)}`,
        {
          redirect: "manual",
          headers: {
            Cookie: buildCookieHeader({
              [HOST_ACCOUNT_LOGIN_NONCE_COOKIE]: nn,
              [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: st,
            }),
          },
        }
      );
      assert.equal(cbErr.status, 302);
      assert.equal(cbErr.headers.get("location"), `/app/sessions?account_login_error=${expectedErr}`);
      assert.equal(parseSetCookies(cbErr).map.get("oysterun_dashboard_token"), undefined);
    }

    // 7e. Wrong owner user_id in signed JWT -> account_user_mismatch
    cloudMode = "ok";
    const wuStart = await fetch(`${hostBaseUrl}/auth/account-login/go`, { redirect: "manual" });
    const wuMap = parseSetCookies(wuStart).map;
    const wuState = wuMap.get(HOST_ACCOUNT_LOGIN_STATE_COOKIE).value;
    const wuNonce = wuMap.get(HOST_ACCOUNT_LOGIN_NONCE_COOKIE).value;
    const wuCode = `p847-wrong-user-code-${randomUUID()}`;
    secretCodesUsed.push(wuCode);
    issuedCodes.set(wuCode, { clientNonceHash: hashHostLoginNonce(wuNonce), used: false });
    cloudMode = "wrong_user_token";
    const wuCb = await fetch(
      `${hostBaseUrl}${HOST_ACCOUNT_LOGIN_CALLBACK_PATH}?state=${encodeURIComponent(wuState)}&host_login_code=${encodeURIComponent(wuCode)}`,
      {
        redirect: "manual",
        headers: {
          Cookie: buildCookieHeader({
            [HOST_ACCOUNT_LOGIN_NONCE_COOKIE]: wuNonce,
            [HOST_ACCOUNT_LOGIN_STATE_COOKIE]: wuState,
          }),
        },
      }
    );
    assert.equal(wuCb.status, 302);
    assert.equal(wuCb.headers.get("location"), "/app/sessions?account_login_error=account_user_mismatch");
    assert.equal(parseSetCookies(wuCb).map.get("oysterun_dashboard_token"), undefined);

    // 7f. Cloud unreachable on /go -> clean 302 with cloud_unreachable
    cloudMode = "down";
    const downRes = await fetch(`${hostBaseUrl}/auth/account-login/go`, { redirect: "manual" });
    assert.equal(downRes.status, 302);
    assert.equal(downRes.headers.get("location"), "/app/sessions?account_login_error=cloud_unreachable");

    // 8. Log redaction proof: raw host_login_code values NEVER appear in Host stdout/stderr logs
    const combinedLogs = hostLogs.join("");
    for (const secretCode of secretCodesUsed) {
      assert.equal(
        combinedLogs.includes(secretCode),
        false,
        `Host logs must NEVER contain raw host_login_code (${secretCode})`
      );
    }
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
