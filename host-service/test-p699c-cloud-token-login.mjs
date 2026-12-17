import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DashboardSessionStore } from "./dashboard-session-store.mjs";
import { verifyAccessToken } from "./jwt-auth.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function base64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function signEs256Jwt({ privateKey, kid, payload }) {
  const headerB64 = base64Url(JSON.stringify({ alg: "ES256", typ: "JWT", kid }));
  const payloadB64 = base64Url(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signer = createSign("SHA256");
  signer.update(signingInput);
  const sig = signer.sign({ key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${signingInput}.${base64Url(sig)}`;
}

test("verifyAccessToken validates P699-C 15-minute ES256 owner JWT completely offline", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString("utf-8");
  const now = Math.floor(Date.now() / 1000);
  const hostId = "host-p699c-offline-1";
  const kid = "device-kid-1";

  const validJwt = signEs256Jwt({
    privateKey,
    kid,
    payload: {
      iss: "oysterun-cloud",
      aud: hostId,
      sub: "user-owner-1",
      device_id: hostId,
      user_id: "user-owner-1",
      role: "owner",
      iat: now,
      nbf: now,
      exp: now + 900,
      jti: "jti-001",
    },
  });

  const claims = verifyAccessToken(validJwt, pubPem, kid, hostId);
  assert.equal(claims.user_id, "user-owner-1");
  assert.equal(claims.device_id, hostId);
  assert.equal(claims.role, "owner");
  assert.equal(claims.jti, "jti-001");

  // Expired token rejected
  const expiredJwt = signEs256Jwt({
    privateKey,
    kid,
    payload: {
      iss: "oysterun-cloud",
      aud: hostId,
      device_id: hostId,
      user_id: "user-owner-1",
      role: "owner",
      iat: now - 1000,
      nbf: now - 1000,
      exp: now - 10,
      jti: "jti-expired",
    },
  });
  assert.throws(() => verifyAccessToken(expiredJwt, pubPem, kid, hostId), /JWT expired/);

  // Wrong device_id / audience rejected (P707 pin / cross-host replay protection)
  assert.throws(
    () => verifyAccessToken(validJwt, pubPem, kid, "different-host-id"),
    /audience mismatch/
  );

  // Wrong kid rejected
  assert.throws(
    () => verifyAccessToken(validJwt, pubPem, "other-kid", hostId),
    /kid mismatch/
  );

  // Signature from different keypair rejected
  const otherPair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const forgedJwt = signEs256Jwt({
    privateKey: otherPair.privateKey,
    kid,
    payload: {
      iss: "oysterun-cloud",
      aud: hostId,
      device_id: hostId,
      user_id: "user-owner-1",
      role: "owner",
      iat: now,
      nbf: now,
      exp: now + 900,
      jti: "jti-forged",
    },
  });
  assert.throws(() => verifyAccessToken(forgedJwt, pubPem, kid, hostId), /Invalid JWT signature/);
});

test("DashboardSessionStore.revokeBySource('account') revokes account sessions immediately and preserves password sessions", () => {
  const dir = mkdtempSync(join(tmpdir(), "p699c-dash-store-"));
  try {
    const store = new DashboardSessionStore({ configDir: dir });
    store.set("tok-password-1", { issuedAtMs: Date.now() });
    store.set("tok-account-1", { issuedAtMs: Date.now(), source: "account", userId: "u-1" });
    store.set("tok-account-2", { issuedAtMs: Date.now(), source: "account", userId: "u-1" });

    assert.ok(store.get("tok-password-1"));
    assert.ok(store.get("tok-account-1"));
    assert.ok(store.get("tok-account-2"));

    const revoked = store.revokeBySource("account");
    assert.equal(revoked, 2);
    assert.ok(store.get("tok-password-1"), "password session must stay valid");
    assert.equal(store.get("tok-account-1"), undefined, "account session 1 must be revoked");
    assert.equal(store.get("tok-account-2"), undefined, "account session 2 must be revoked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Host server.mjs and Capacitor bootstrap implement P699-C passwordless login, P707 pin, offline fallback, and in-App delete", () => {
  const serverSrc = readFileSync(join(REPO_ROOT, "host-service/server.mjs"), "utf-8");
  assert.match(serverSrc, /path === "\/auth\/cloud-token-login"/);
  assert.match(serverSrc, /paired_host_mismatch/);
  assert.match(serverSrc, /host_not_bound/);
  assert.match(serverSrc, /account_user_mismatch/);
  assert.match(serverSrc, /dashboardSessions\.revokeBySource\("account"\)/);

  const bootstrapHtml = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/capacitor-bootstrap/index.html"),
    "utf-8"
  );
  // P805 replaced single continue-with-account-btn with equal-weight Apple + Google sign-in buttons
  assert.match(bootstrapHtml, /id="signin-apple-btn"/);
  assert.match(bootstrapHtml, /id="signin-google-btn"/);
  assert.match(bootstrapHtml, /id="my-hosts-section"/);
  assert.match(bootstrapHtml, /\/v1\/account\/hosts/);
  assert.match(bootstrapHtml, /\/access-token/);
  assert.match(bootstrapHtml, /\/auth\/cloud-token-login/);
  assert.match(bootstrapHtml, /bindCredentialPin\(savedOrigin, pin, true\)/);
  assert.match(bootstrapHtml, /id="account-delete-overlay"/);
  assert.match(bootstrapHtml, /id="account-delete-confirm-btn"/);
  assert.match(bootstrapHtml, /appUrlOpen/);
  assert.match(bootstrapHtml, /Oysterun Cloud cannot be reached right now/);

  // P699 URL scheme registration on iOS & Android + Browser.close() across deleted/cancelled/error/code callbacks
  const infoPlist = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/ios/App/App/Info.plist"),
    "utf-8"
  );
  assert.match(infoPlist, /<key>CFBundleURLSchemes<\/key>/);
  assert.match(infoPlist, /<string>oysterun<\/string>/);

  const androidManifest = readFileSync(
    join(REPO_ROOT, "dev/client/web-chat/android/app/src/main/AndroidManifest.xml"),
    "utf-8"
  );
  assert.match(androidManifest, /android:scheme="oysterun"/);

  const cbStart = bootstrapHtml.indexOf("async function handleAccountCallbackUrl(rawUrl)");
  const cbEnd = bootstrapHtml.indexOf("async function openHostFromMyHosts(", cbStart);
  assert.ok(cbStart > 0 && cbEnd > cbStart, "handleAccountCallbackUrl function present");
  const cbBody = bootstrapHtml.slice(cbStart, cbEnd);
  assert.match(cbBody, /window\.Capacitor\?\.Plugins\?\.Browser\?\.close\?\.\(\)\.catch\(\(\) => undefined\)/);
  assert.match(cbBody, /statusParam === 'deleted'[\s\S]*?closeNativeBrowser\(\)/);
  assert.match(cbBody, /statusParam === 'cancelled'[\s\S]*?closeNativeBrowser\(\)/);
  assert.match(cbBody, /statusParam === 'error'[\s\S]*?closeNativeBrowser\(\)/);
});
