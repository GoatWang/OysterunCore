// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

import {
  HOST_ACCOUNT_LOGIN_CALLBACK_PATH,
  hashHostLoginNonce,
} from "./host-account-binding.mjs";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

function reservePort() {
  return new Promise((done, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => done(port));
    });
  });
}

async function waitFor(label, checkFn, timeoutMs = 20_000) {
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

test("P867 VC-0: real Chromium + isolated Host — stale localStorage.oysterun_token must not break P847 single-hop 302 HttpOnly Cookie login", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p867-vc0-"));
  const configDir = join(root, "host-config");
  const agentsDir = join(root, "agents");
  const logPath = join(root, "host.log");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });

  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const hostId = "host-p867-vc0-1";
  const deviceToken = "dev-tok-p867-vc0-secret";
  const boundUserId = "user-p867-owner-1";
  const signingKid = "kid-p867-vc0-1";

  const pendingReqTokens = new Map();
  const issuedCodes = new Map();

  const mockCloudPort = await reservePort();
  const mockCloudBaseUrl = `http://127.0.0.1:${mockCloudPort}`;
  const mockCloudServer = createServer(async (req, res) => {
    const reqUrl = new URL(req.url, mockCloudBaseUrl);
    if (req.method === "POST" && reqUrl.pathname === "/v1/account/host-login-start") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const reqToken = `req-${randomUUID()}`;
      pendingReqTokens.set(reqToken, {
        returnUrl: body.return_url,
        clientNonceHash: body.client_nonce_hash,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          login_url: `${mockCloudBaseUrl}/account/host-login?req=${encodeURIComponent(reqToken)}`,
          expires_in_seconds: 600,
        })
      );
      return;
    }

    // Browser hits mock Cloud /account/host-login?req=... -> 302 straight back to Host /auth/account-login/callback
    if (req.method === "GET" && reqUrl.pathname === "/account/host-login") {
      const reqToken = reqUrl.searchParams.get("req");
      const pending = pendingReqTokens.get(reqToken);
      if (!pending) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("unknown_req_token");
        return;
      }
      pendingReqTokens.delete(reqToken);
      const code = `p867-vc0-code-${randomUUID()}`;
      issuedCodes.set(code, { clientNonceHash: pending.clientNonceHash, used: false });
      const callbackUrl = new URL(pending.returnUrl);
      callbackUrl.searchParams.set("host_login_code", code);
      res.writeHead(302, {
        Location: callbackUrl.toString(),
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/v1/account/host-login-exchange") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      const record = issuedCodes.get(body.code);
      if (!record || record.used || record.clientNonceHash !== body.client_nonce_hash) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: { error_code: "host_login_code_invalid" } }));
        return;
      }
      record.used = true;
      const accessToken = signEs256OwnerToken(privateKey, {
        kid: signingKid,
        hostId,
        userId: boundUserId,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: accessToken,
          host_id: hostId,
          user_id: boundUserId,
          kid: signingKid,
          expires_in_seconds: 900,
        })
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ detail: "not_found" }));
  });

  await new Promise((done) => mockCloudServer.listen(mockCloudPort, "127.0.0.1", done));

  const hostPort = await reservePort();
  const sitePort = await reservePort();
  const hostBaseUrl = `http://localhost:${hostPort}`;

  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify({
      port: hostPort,
      site_port: sitePort,
      dashboard_user: "admin",
      dashboard_password_hash: hashDashboardPassword("p867-vc0-password"),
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
      bound_email_display: "owner@example.com",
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
    OYSTERUN_SITE_PORT: String(sitePort),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(configDir, "matrix", "homeserver.db"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(configDir, "matrix", "media"),
    OYSTERUN_BOUNDARY_TEST: "1",
    OYSTERUN_REPO_ROOT: REPO_ROOT,
    OYSTERUN_BACKEND_URL: mockCloudBaseUrl,
  });

  const logHandle = openSync(logPath, "a");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: __dirname,
    env,
    stdio: ["ignore", logHandle, logHandle],
  });
  closeSync(logHandle);

  const browser = await chromium.launch({ headless: true });

  t.after(async () => {
    await browser.close().catch(() => {});
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((done) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {}
          done();
        }, 5000);
        child.once("exit", () => {
          clearTimeout(timer);
          done();
        });
      });
    }
    await new Promise((done) => mockCloudServer.close(done));
    rmSync(root, { recursive: true, force: true });
  });

  await waitFor("P867 VC-0 Host health", async () => {
    if (child.exitCode !== null) {
      throw new Error(`Host exited early (${child.exitCode}):\n${readFileSync(logPath, "utf8")}`);
    }
    const r = await fetch(`${hostBaseUrl}/health`);
    return r.ok;
  });

  const context = await browser.newContext();
  const page = await context.newPage();

  const authStatusLog = [];
  const navigationLog = [];
  page.on("response", async (res) => {
    const u = new URL(res.url());
    if (u.pathname === "/auth/status" || u.pathname.startsWith("/auth/account-login/")) {
      const reqHeaders = await res.request().allHeaders().catch(() => ({}));
      const entry = {
        method: res.request().method(),
        path: u.pathname,
        status: res.status(),
        has_authorization_header: Boolean(reqHeaders.authorization),
        has_cookie_header: Boolean(reqHeaders.cookie && reqHeaders.cookie.includes("oysterun_dashboard_token")),
      };
      if (u.pathname === "/auth/status") {
        authStatusLog.push(entry);
      } else {
        navigationLog.push(entry);
      }
    }
  });

  // 1. Seed a stale/expired oysterun_token into localStorage on the Host origin.
  const staleToken = `stale-expired-token-${randomUUID()}`;
  await page.goto(`${hostBaseUrl}/health`, { waitUntil: "domcontentloaded" });
  await page.evaluate((tok) => {
    window.localStorage.setItem("oysterun_token", tok);
  }, staleToken);
  const storedBefore = await page.evaluate(() => window.localStorage.getItem("oysterun_token"));
  assert.equal(storedBefore, staleToken);

  // 2. Establish a valid server-issued HttpOnly Cookie session (P851 Cookie-only login)
  // while localStorage STILL retains the stale/expired oysterun_token, then open /app/sessions.
  const loginRes = await fetch(`${hostBaseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "p867-vc0-password" }),
  });
  assert.equal(loginRes.status, 200, "Host /auth/login must issue HttpOnly dashboard cookie");
  const rawSetCookie =
    typeof loginRes.headers.getSetCookie === "function"
      ? loginRes.headers.getSetCookie()
      : [loginRes.headers.get("set-cookie")].filter(Boolean);
  const cookiePair = rawSetCookie
    .map((line) => String(line).split(";")[0])
    .find((pair) => pair.startsWith("oysterun_dashboard_token="));
  assert.ok(cookiePair, "Expected Set-Cookie oysterun_dashboard_token from /auth/login");
  const cookieVal = cookiePair.slice("oysterun_dashboard_token=".length);
  await context.addCookies([
    {
      name: "oysterun_dashboard_token",
      value: cookieVal,
      url: hostBaseUrl,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);

  await page.goto(`${hostBaseUrl}/app/sessions`, {
    waitUntil: "networkidle",
  });

  // Wait for auth boundary to settle (either login screen appears OR authenticated workspace mounts).
  await page.waitForFunction(
    () => {
      const loginVisible = Boolean(document.querySelector('[data-oysterun-react-login="true"]'));
      const loadingCard = document.querySelector(".oysterun-page-loading-card");
      return loginVisible || (!loadingCard && document.body.innerText.trim().length > 0);
    },
    null,
    { timeout: 15_000 }
  );
  // Give any trailing async auth effects a moment to finish.
  await page.waitForTimeout(500);

  const cookiesAfter = await context.cookies(hostBaseUrl);
  const dashboardCookie = cookiesAfter.find((c) => c.name === "oysterun_dashboard_token");
  const observation = await page.evaluate(() => ({
    url: window.location.href,
    pathname: window.location.pathname,
    login_screen_visible: Boolean(document.querySelector('[data-oysterun-react-login="true"]')),
    loading_card_visible: Boolean(document.querySelector(".oysterun-page-loading-card")),
    local_storage_token_present: window.localStorage.getItem("oysterun_token") !== null,
    local_storage_token_length: (window.localStorage.getItem("oysterun_token") || "").length,
    body_text_excerpt: document.body.innerText.slice(0, 240),
  }));

  const fullReceipt = {
    step: "VC-0",
    dashboard_cookie_set: Boolean(dashboardCookie && dashboardCookie.value),
    dashboard_cookie_http_only: dashboardCookie?.httpOnly === true,
    navigation_log: navigationLog,
    auth_status_log: authStatusLog,
    ...observation,
  };
  console.log(`VC0_OBSERVATION=${JSON.stringify(fullReceipt)}`);

  // Negative check: strictly invalid Cookie + invalid Bearer MUST return 401
  const bothInvalidRes = await fetch(`${hostBaseUrl}/auth/status`, {
    method: "GET",
    headers: {
      Authorization: "Bearer totally-invalid-bearer",
      Cookie: "oysterun_dashboard_token=totally-invalid-cookie",
    },
  });
  assert.equal(bothInvalidRes.status, 401, "invalid Cookie + invalid Bearer must strictly return 401");

  // CSRF check: cross-origin POST with valid Cookie + stale/invalid Bearer MUST NOT bypass site-origin protection
  assert.ok(dashboardCookie?.value, "P847 single-hop login must have set HttpOnly dashboard cookie");
  const crossOriginPostWithStaleBearer = await fetch(`${hostBaseUrl}/auth/logout`, {
    method: "POST",
    headers: {
      Origin: `http://localhost:${sitePort}`,
      Authorization: `Bearer ${staleToken}`,
      Cookie: `oysterun_dashboard_token=${encodeURIComponent(dashboardCookie.value)}`,
    },
  });
  // Verify the valid dashboard cookie is STILL valid after the cross-origin attack attempt!
  const cookieStillValidAfterCsrf = await fetch(`${hostBaseUrl}/auth/status`, {
    method: "GET",
    headers: {
      Cookie: `oysterun_dashboard_token=${encodeURIComponent(dashboardCookie.value)}`,
    },
  });
  console.log(
    `VC0_CSRF_CHECK=${JSON.stringify({
      cross_origin_post_status: crossOriginPostWithStaleBearer.status,
      cookie_still_valid_status: cookieStillValidAfterCsrf.status,
    })}`
  );

  // Expected post-fix VC-0 assertions:
  assert.equal(
    observation.login_screen_visible,
    false,
    `VC-0 FAILED (reproduced stale token overriding valid Cookie): login screen visible on /app/sessions. authStatusLog=${JSON.stringify(authStatusLog)}`
  );
  assert.equal(
    observation.local_storage_token_present,
    false,
    "VC-0: proven-expired stale localStorage.oysterun_token must be cleared once Cookie-only auth succeeds"
  );
  assert.equal(
    observation.pathname,
    "/app/sessions",
    "VC-0: browser must land and remain on /app/sessions"
  );
  assert.equal(
    cookieStillValidAfterCsrf.status,
    200,
    "VC-0 CSRF: cross-origin POST with valid Cookie + stale Bearer must never invalidate or act on the Cookie session"
  );
});
