/**
 * Tests for host-service/jwt-auth.mjs — ES256 JWT verification.
 *
 * Uses only Node.js built-in modules (crypto). No test framework needed.
 * Run: node test-jwt-auth.mjs
 */

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { createSign, createPrivateKey, createPublicKey, generateKeyPairSync } from "crypto";
import { verifyAccessToken, authenticateRequest } from "./jwt-auth.mjs";

// ── Test infrastructure ────────────────────────────────────────

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

function assertThrows(fn, expectedSubstring) {
  try {
    fn();
    throw new Error(`Expected error containing "${expectedSubstring}" but no error was thrown`);
  } catch (err) {
    if (err.message.includes("Expected error containing")) throw err;
    if (expectedSubstring && !err.message.includes(expectedSubstring)) {
      throw new Error(
        `Expected error containing "${expectedSubstring}" but got: "${err.message}"`
      );
    }
  }
}

// ── Helpers ────────────────────────────────────────────────────

function generateCloudKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  return { privatePem, publicPem };
}

function base64UrlEncode(data) {
  const buf = typeof data === "string" ? Buffer.from(data) : data;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function signJwt(payload, privatePem) {
  const header = { alg: "ES256", typ: "JWT", kid: `${deviceId}-v1` };
  const headerB64 = base64UrlEncode(JSON.stringify(header));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;

  const privateKey = createPrivateKey({ key: privatePem, format: "pem", type: "pkcs8" });
  const signer = createSign("SHA256");
  signer.update(signingInput);
  const derSig = signer.sign(privateKey);

  // Convert DER to raw R||S (64 bytes for P-256) — this is what PyJWT produces
  const rawSig = derToRaw(derSig);
  const sigB64 = base64UrlEncode(rawSig);

  return `${headerB64}.${payloadB64}.${sigB64}`;
}

function derToRaw(derSig) {
  // Parse DER: 0x30 <len> 0x02 <rLen> <r> 0x02 <sLen> <s>
  let offset = 2; // skip 0x30 + total length
  const rLen = derSig[offset + 1];
  const rStart = offset + 2;
  let r = derSig.subarray(rStart, rStart + rLen);
  offset = rStart + rLen;
  const sLen = derSig[offset + 1];
  const sStart = offset + 2;
  let s = derSig.subarray(sStart, sStart + sLen);

  // Pad/trim to 32 bytes each
  r = padOrTrim(r, 32);
  s = padOrTrim(s, 32);

  return Buffer.concat([r, s]);
}

function padOrTrim(buf, len) {
  if (buf.length === len) return buf;
  if (buf.length > len) return buf.subarray(buf.length - len); // trim leading zeros
  const padded = Buffer.alloc(len);
  buf.copy(padded, len - buf.length);
  return padded;
}

// ── Tests ──────────────────────────────────────────────────────

console.log("\n=== host-service JWT auth tests ===\n");

const { privatePem, publicPem } = generateCloudKeyPair();
const deviceId = "device-abc-123";

/** Build a valid JWT payload with all required claims. Override specific fields via opts. */
function validPayload(opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "oysterun-cloud",
    aud: deviceId,
    sub: "user-1",
    user_id: "user-1",
    client_key_id: "ck-1",
    device_id: deviceId,
    agent_ids: ["agent-a", "agent-b"],
    agent_perms: {
      "agent-a": { can_chat: true, can_start_session: false, can_manage_config: false, can_browse_files: false },
      "agent-b": { can_chat: true, can_start_session: true, can_manage_config: true, can_browse_files: true },
    },
    iat: now,
    nbf: now,
    exp: now + 3600,
    ...opts,
  };
}

// --- verifyAccessToken: valid JWT ---

test("verifyAccessToken accepts valid ES256 JWT", () => {
  const token = signJwt(validPayload(), privatePem);

  const claims = verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId);
  assert(claims.user_id === "user-1", "user_id mismatch");
  assert(claims.client_key_id === "ck-1", "client_key_id mismatch");
  assert(claims.device_id === deviceId, "device_id mismatch");
  assert(Array.isArray(claims.agent_ids), "agent_ids should be array");
  assert(claims.agent_ids.length === 2, "agent_ids length mismatch");
  assert(claims.agent_ids[0] === "agent-a", "agent_ids[0] mismatch");
  assert(claims.agent_perms["agent-b"].can_manage_config === true, "agent_perms mismatch");
});

// --- verifyAccessToken: expired JWT ---

test("verifyAccessToken rejects expired JWT", () => {
  const now = Math.floor(Date.now() / 1000);
  const token = signJwt(validPayload({ iat: now - 7200, nbf: now - 7200, exp: now - 3600 }), privatePem);
  assertThrows(() => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId), "expired");
});

// --- verifyAccessToken: wrong device_id ---

test("verifyAccessToken rejects wrong device_id", () => {
  const token = signJwt(validPayload({ device_id: "wrong-device", aud: "wrong-device" }), privatePem);
  assertThrows(
    () => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId),
    "audience mismatch"
  );
});

// --- verifyAccessToken: wrong issuer ---

test("verifyAccessToken rejects wrong issuer", () => {
  const token = signJwt(validPayload({ iss: "evil-issuer" }), privatePem);
  assertThrows(() => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId), "issuer mismatch");
});

// --- verifyAccessToken: missing issuer ---

test("verifyAccessToken rejects missing issuer", () => {
  const { iss, ...payloadWithout } = validPayload();
  const token = signJwt(payloadWithout, privatePem);
  assertThrows(() => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId), "issuer mismatch");
});

// --- verifyAccessToken: wrong audience ---

test("verifyAccessToken rejects wrong audience", () => {
  const token = signJwt(validPayload({ aud: "other-device", device_id: "other-device" }), privatePem);
  assertThrows(() => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId), "audience mismatch");
});

// --- verifyAccessToken: nbf in the future ---

test("verifyAccessToken rejects nbf in the future", () => {
  const now = Math.floor(Date.now() / 1000);
  const token = signJwt(validPayload({ nbf: now + 600 }), privatePem);
  assertThrows(() => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId), "not yet valid");
});

// --- verifyAccessToken: missing exp ---

test("verifyAccessToken rejects missing exp", () => {
  const { exp, ...payloadWithout } = validPayload();
  const token = signJwt(payloadWithout, privatePem);
  assertThrows(() => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId), "missing required exp");
});

// --- verifyAccessToken: missing user_id ---

test("verifyAccessToken rejects missing user_id", () => {
  const { user_id, sub, ...payloadWithout } = validPayload();
  const token = signJwt(payloadWithout, privatePem);
  assertThrows(() => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId), "missing required user_id");
});

// --- verifyAccessToken: tampered signature ---

test("verifyAccessToken rejects tampered signature", () => {
  const token = signJwt(validPayload(), privatePem);

  // Tamper: flip a character in the signature
  const parts = token.split(".");
  const tampered = parts[2][0] === "A" ? "B" + parts[2].slice(1) : "A" + parts[2].slice(1);
  const tamperedToken = `${parts[0]}.${parts[1]}.${tampered}`;

  assertThrows(
    () => verifyAccessToken(tamperedToken, publicPem, `${deviceId}-v1`, deviceId),
    "signature"
  );
});

// --- verifyAccessToken: wrong signing key ---

test("verifyAccessToken rejects JWT signed with wrong key", () => {
  const { privatePem: otherPriv } = generateCloudKeyPair();
  const token = signJwt(validPayload(), otherPriv);

  assertThrows(
    () => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId),
    "signature"
  );
});

// --- verifyAccessToken: invalid format ---

test("verifyAccessToken rejects invalid JWT format", () => {
  assertThrows(() => verifyAccessToken("not.a.jwt.token", publicPem, `${deviceId}-v1`, deviceId));
  assertThrows(() => verifyAccessToken("just-a-string", publicPem, `${deviceId}-v1`, deviceId), "Invalid JWT format");
});

// --- verifyAccessToken: unsupported algorithm ---

test("verifyAccessToken rejects non-ES256 algorithm", () => {
  // Manually craft a JWT with alg=HS256
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify({ user_id: "hack" }));
  const fakeSig = base64UrlEncode("fakesignature");
  const fakeToken = `${header}.${payload}.${fakeSig}`;

  assertThrows(
    () => verifyAccessToken(fakeToken, publicPem, `${deviceId}-v1`, deviceId),
    "Unsupported algorithm"
  );
});

// --- verifyAccessToken: missing agent_ids rejected ---

test("verifyAccessToken rejects JWT with missing agent_ids", () => {
  const { agent_ids, ...payloadWithout } = validPayload();
  const token = signJwt(payloadWithout, privatePem);
  assertThrows(
    () => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId),
    "missing required agent_ids"
  );
});

test("verifyAccessToken rejects JWT with missing client_key_id", () => {
  const { client_key_id, ...payloadWithout } = validPayload();
  const token = signJwt(payloadWithout, privatePem);
  assertThrows(
    () => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId),
    "missing required client_key_id"
  );
});

test("verifyAccessToken rejects JWT with missing agent_perms", () => {
  const { agent_perms, ...payloadWithout } = validPayload();
  const token = signJwt(payloadWithout, privatePem);
  assertThrows(
    () => verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId),
    "missing required agent_perms"
  );
});

// --- authenticateRequest: extracts Bearer token ---

test("authenticateRequest extracts Bearer token and verifies", () => {
  const token = signJwt(validPayload(), privatePem);
  const mockReq = { headers: { authorization: `Bearer ${token}` } };
  const claims = authenticateRequest(mockReq, publicPem, `${deviceId}-v1`, deviceId);
  assert(claims.user_id === "user-1", "user_id mismatch");
});

// --- authenticateRequest: missing Authorization header ---

test("authenticateRequest rejects missing Authorization header", () => {
  const mockReq = { headers: {} };
  assertThrows(
    () => authenticateRequest(mockReq, publicPem, `${deviceId}-v1`, deviceId),
    "Missing or invalid Authorization"
  );
});

// --- authenticateRequest: wrong auth scheme ---

test("authenticateRequest rejects non-Bearer scheme", () => {
  const mockReq = { headers: { authorization: "Basic dXNlcjpwYXNz" } };
  assertThrows(
    () => authenticateRequest(mockReq, publicPem, `${deviceId}-v1`, deviceId),
    "Missing or invalid Authorization"
  );
});

// --- rawToDer roundtrip ---

test("rawToDer converts 64-byte R||S correctly (verifiable JWT roundtrip)", () => {
  const token = signJwt(validPayload({ user_id: "roundtrip", sub: "roundtrip" }), privatePem);

  // Verify the signature part is base64url of 64 bytes (raw R||S)
  const sigB64 = token.split(".")[2];
  const sigBuf = Buffer.from(
    sigB64.replace(/-/g, "+").replace(/_/g, "/"),
    "base64"
  );
  assert(sigBuf.length === 64, `Expected 64-byte raw sig, got ${sigBuf.length}`);

  // And the full verification still works
  const claims = verifyAccessToken(token, publicPem, `${deviceId}-v1`, deviceId);
  assert(claims.user_id === "roundtrip", "roundtrip user_id mismatch");
});

// ── Summary ────────────────────────────────────────────────────

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
