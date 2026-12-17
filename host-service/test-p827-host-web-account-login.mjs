// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  HOST_ACCOUNT_LOGIN_NONCE_COOKIE,
  buildClearHostLoginNonceCookie,
  buildHostAccountLoginOptions,
  buildHostLoginNonceCookie,
  exchangeHostAccountWebLoginCode,
  extractCookieValue,
  generateHostLoginNonce,
  hashHostLoginNonce,
  isAllowedHostAccountLoginOrigin,
  startHostAccountWebLogin,
  validateHostWebLoginReturnUrl,
} from "./host-account-binding.mjs";

const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const TEST_PUBLIC_KEY_PEM = publicKey.export({ type: "spki", format: "pem" }).toString();

test("P827: GET /auth/login-options helper returns minimal zero-PII shape", () => {
  const unbound = buildHostAccountLoginOptions({
    cloudIdentity: {
      host_id: "host-1",
      host_credential: "secret-device-token",
      device_signing_public_key: TEST_PUBLIC_KEY_PEM,
    },
  });
  assert.deepEqual(unbound, { account_login_available: false, provider: null });

  const missingKey = buildHostAccountLoginOptions({
    cloudIdentity: {
      host_id: "host-1",
      host_credential: "secret-device-token",
      bound_provider: "apple",
      bound_user_id: "user-secret-1",
      bound_email_display: "private@icloud.com",
    },
  });
  assert.deepEqual(missingKey, { account_login_available: false, provider: null });

  const appleBound = buildHostAccountLoginOptions({
    cloudIdentity: {
      host_id: "host-1",
      host_credential: "secret-device-token",
      device_signing_public_key: TEST_PUBLIC_KEY_PEM,
      bound_provider: "apple",
      bound_user_id: "user-secret-1",
      bound_email_display: "private@icloud.com",
    },
  });
  assert.deepEqual(appleBound, { account_login_available: true, provider: "apple" });
  assert.deepEqual(Object.keys(appleBound).sort(), ["account_login_available", "provider"]);

  const googleBound = buildHostAccountLoginOptions({
    cloudIdentity: {
      host_id: "host-2",
      host_credential: "secret-device-token-2",
      device_signing_public_key: TEST_PUBLIC_KEY_PEM,
      bound_provider: "google",
      bound_user_id: "user-secret-2",
      bound_email_display: "owner@gmail.com",
    },
  });
  assert.deepEqual(googleBound, { account_login_available: true, provider: "google" });
});

test("P827: origin allowlist and return_url validation reject LAN IPs, external domains, and mismatched Hosts", () => {
  assert.equal(isAllowedHostAccountLoginOrigin("https://h-abc.tunnel.oysterun.com"), true);
  assert.equal(isAllowedHostAccountLoginOrigin("https://oysterun.com"), true);
  assert.equal(isAllowedHostAccountLoginOrigin("http://localhost:8802"), true);
  assert.equal(isAllowedHostAccountLoginOrigin("http://127.0.0.1:9911"), true);
  assert.equal(isAllowedHostAccountLoginOrigin("http://[::1]:9911"), true);

  assert.equal(isAllowedHostAccountLoginOrigin("http://192.168.1.50:8802"), false);
  assert.equal(isAllowedHostAccountLoginOrigin("http://10.0.0.12:8802"), false);
  assert.equal(isAllowedHostAccountLoginOrigin("https://evil.example.com"), false);
  assert.equal(isAllowedHostAccountLoginOrigin("http://h-abc.tunnel.oysterun.com"), false);
  assert.equal(isAllowedHostAccountLoginOrigin("oysterun://auth/callback"), false);

  const cleanManaged = validateHostWebLoginReturnUrl({
    returnOrigin: "https://h-abc.tunnel.oysterun.com",
    returnPath: "/app/sessions?auto_account_login=1&host_login_code=stale&tab=all",
    allowedEndpoints: ["https://h-abc.tunnel.oysterun.com"],
  });
  assert.equal(cleanManaged, "https://h-abc.tunnel.oysterun.com/app/sessions?tab=all");

  const cleanLocal = validateHostWebLoginReturnUrl({
    returnOrigin: "http://127.0.0.1:9911",
    returnPath: "/app/sessions?account_login_error=oauth_cancelled",
    allowedEndpoints: ["https://h-abc.tunnel.oysterun.com"],
  });
  assert.equal(cleanLocal, "http://127.0.0.1:9911/app/sessions");

  assert.throws(
    () =>
      validateHostWebLoginReturnUrl({
        returnOrigin: "https://h-other.tunnel.oysterun.com",
        returnPath: "/app/sessions",
        allowedEndpoints: ["https://h-abc.tunnel.oysterun.com"],
      }),
    (err) => err?.code === "invalid_return_url"
  );

  assert.throws(
    () =>
      validateHostWebLoginReturnUrl({
        returnOrigin: "http://192.168.1.50:8802",
        returnPath: "/app/sessions",
        allowedEndpoints: ["https://h-abc.tunnel.oysterun.com"],
      }),
    (err) => err?.code === "invalid_return_url"
  );
});

test("P827: startHostAccountWebLogin and exchangeHostAccountWebLoginCode bind Login-CSRF nonce", async () => {
  const identity = {
    host_id: "host-p827-1",
    host_credential: "device-bearer-secret",
    device_signing_public_key: TEST_PUBLIC_KEY_PEM,
    device_signing_kid: "kid-1",
    bound_provider: "apple",
    bound_user_id: "user-1",
    bound_email_display: "owner@icloud.com",
  };
  const cfg = {
    backend_url: "https://api.oysterun.com",
    backend_stage: "prod",
    managed_endpoint: "https://h-p827.tunnel.oysterun.com",
  };

  let startCall = null;
  const started = await startHostAccountWebLogin({
    returnOrigin: "https://h-p827.tunnel.oysterun.com",
    returnPath: "/app/sessions?auto_account_login=1",
    config: cfg,
    cloudIdentity: identity,
    fetchFn: async (url, init) => {
      startCall = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
      return new Response(
        JSON.stringify({
          login_url: "https://api.oysterun.com/account/host-login?req=req-tok-123",
          expires_in_seconds: 600,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    },
  });

  assert.equal(startCall.url, "https://api.oysterun.com/v1/account/host-login-start");
  assert.equal(startCall.headers.Authorization, "Bearer device-bearer-secret");
  assert.equal(startCall.body.provider, "apple");
  assert.equal(startCall.body.return_url, "https://h-p827.tunnel.oysterun.com/app/sessions");
  assert.equal(startCall.body.client_nonce_hash, hashHostLoginNonce(started.nonce));
  assert.equal(started.secureCookie, true);

  const cookieHeader = buildHostLoginNonceCookie(started.nonce, { secure: true });
  assert.match(cookieHeader, /HttpOnly/);
  assert.match(cookieHeader, /SameSite=Lax/);
  assert.match(cookieHeader, /Secure/);
  assert.equal(extractCookieValue(cookieHeader, HOST_ACCOUNT_LOGIN_NONCE_COOKIE), started.nonce);
  assert.match(buildClearHostLoginNonceCookie({ secure: true }), /Max-Age=0/);

  // Missing login_nonce cookie fails closed (Login CSRF protection).
  await assert.rejects(
    exchangeHostAccountWebLoginCode({
      code: "host-code-12345678",
      loginNonce: "",
      config: cfg,
      cloudIdentity: identity,
    }),
    (err) => err?.code === "login_nonce_missing" && err?.httpStatus === 403
  );

  // Valid exchange sends sha256(nonce) to /v1/account/host-login-exchange.
  let exchangeCall = null;
  const exchanged = await exchangeHostAccountWebLoginCode({
    code: "host-code-12345678",
    loginNonce: started.nonce,
    config: cfg,
    cloudIdentity: identity,
    fetchFn: async (url, init) => {
      exchangeCall = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
      return new Response(
        JSON.stringify({
          access_token: "es256.jwt.payload",
          host_id: "host-p827-1",
          user_id: "user-1",
          kid: "kid-1",
          expires_in_seconds: 900,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    },
  });
  assert.equal(exchangeCall.url, "https://api.oysterun.com/v1/account/host-login-exchange");
  assert.equal(exchangeCall.headers.Authorization, "Bearer device-bearer-secret");
  assert.equal(exchangeCall.body.code, "host-code-12345678");
  assert.equal(exchangeCall.body.client_nonce_hash, hashHostLoginNonce(started.nonce));
  assert.equal(exchanged.access_token, "es256.jwt.payload");

  const { nonce, nonceHash } = generateHostLoginNonce();
  assert.match(nonceHash, /^[0-9a-f]{64}$/);
  assert.equal(hashHostLoginNonce(nonce), nonceHash);
});

test("P827: server.mjs wires login-options, account-login/start, account-login/complete with source=account", () => {
  const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(serverSource, /path === "\/auth\/login-options"/);
  assert.match(serverSource, /path === "\/auth\/account-login\/start"/);
  assert.match(serverSource, /path === "\/auth\/account-login\/complete"/);
  assert.match(serverSource, /buildHostAccountLoginOptions\(\)/);
  assert.match(serverSource, /buildHostLoginNonceCookie\(/);
  assert.match(serverSource, /buildClearHostLoginNonceCookie\(/);
  assert.match(serverSource, /exchangeHostAccountWebLoginCode\(/);
  assert.match(serverSource, /source:\s*"account"/);
});
