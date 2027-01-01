/**
 * P851 Step 1: Host-Controlled Zero-Trust Host Login & Revocation Core.
 *
 * Implements:
 * - Persistent local Host ECDSA P-256 identity keypair & SHA-256 SPKI fingerprint
 * - Persistent `authorized_devices` public-key registry (native hardware keys & WebAuthn passkeys)
 * - Canonical versioned challenge domain separation (`native-login` 30s, `browser-approval` 60s,
 *   `device-enrollment` 10m) with >=256-bit in-memory nonces and atomic single-use redemption
 * - Strict server-side WebAuthn Passkey ceremony (CBOR/COSE P-256, RP ID hash, origin, UP+UV,
 *   signCount, permanent h-<id>.tunnel.oysterun.com RP ID isolation)
 * - Custom Address login-time handoff (<=30s single-use, bound to initiating browser secret cookie,
 *   Host identity, exact current Custom Address origin, and state)
 * - 60s Phone App QR browser approval (transaction-only QR + 4-digit visual comparison code;
 *   explicit tap + hardware-key signature; standard 30-day sliding session)
 * - Local password attempt throttling
 * - Credential-to-session revocation lineage invalidation (sessions, pending approvals, pending handoffs)
 */

import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomInt,
  randomUUID,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeAtomicJsonFile } from "./atomic-file.mjs";

export const P851_AUTH_CANONICAL_VERSION = "oysterun.p851.auth.v1";
export const P851_IDENTITY_FILE = "host-zero-trust-identity.json";
export const P851_AUTHORIZED_DEVICES_FILE = "authorized-devices.json";

export const P851_NATIVE_LOGIN_TTL_MS = 30 * 1000;
export const P851_BROWSER_APPROVAL_TTL_MS = 60 * 1000;
export const P851_DEVICE_ENROLLMENT_TTL_MS = 10 * 60 * 1000;
export const P851_WEBAUTHN_CEREMONY_TTL_MS = 60 * 1000;
export const P851_CUSTOM_HANDOFF_TTL_MS = 30 * 1000;
export const P851_CUSTOM_HANDOFF_COOKIE = "__Host-oysterun_passkey_handoff";
export const P851_CUSTOM_HANDOFF_COOKIE_HTTP = "oysterun_passkey_handoff";

export const P851_PASSWORD_THROTTLE_MAX_FAILURES = 5;
export const P851_PASSWORD_THROTTLE_WINDOW_MS = 5 * 60 * 1000;

export const P851_ALLOWED_OPERATIONS = new Set([
  "native-login",
  "browser-approval",
  "device-enrollment",
]);

function normalizeText(value, maxLen = 256) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sha256Buffer(input) {
  return createHash("sha256").update(input).digest();
}

export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function randomNonce256() {
  return randomBytes(32).toString("base64url");
}

export function generateFourDigitCode() {
  return String(randomInt(0, 10000)).padStart(4, "0");
}

export function formatFingerprintShort(hex) {
  if (typeof hex !== "string" || hex.length < 16) return "";
  return hex
    .slice(0, 16)
    .toUpperCase()
    .match(/.{1,4}/g)
    .join(":");
}

// ── Minimal Strict RFC 8949 CBOR Decoder (for WebAuthn attestationObject & COSE keys) ──

export function decodeCbor(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  let offset = 0;

  function readUint(additional) {
    if (additional < 24) return additional;
    if (additional === 24) {
      if (offset + 1 > buf.length) throw new Error("Truncated CBOR uint8");
      return buf[offset++];
    }
    if (additional === 25) {
      if (offset + 2 > buf.length) throw new Error("Truncated CBOR uint16");
      const v = buf.readUInt16BE(offset);
      offset += 2;
      return v;
    }
    if (additional === 26) {
      if (offset + 4 > buf.length) throw new Error("Truncated CBOR uint32");
      const v = buf.readUInt32BE(offset);
      offset += 4;
      return v;
    }
    if (additional === 27) {
      if (offset + 8 > buf.length) throw new Error("Truncated CBOR uint64");
      const v = Number(buf.readBigUInt64BE(offset));
      offset += 8;
      return v;
    }
    throw new Error(`Unsupported CBOR additional info: ${additional}`);
  }

  function decodeValue() {
    if (offset >= buf.length) throw new Error("Unexpected end of CBOR data");
    const head = buf[offset++];
    const major = head >> 5;
    const additional = head & 0x1f;

    if (major === 0) return readUint(additional);
    if (major === 1) return -1 - readUint(additional);
    if (major === 2) {
      const len = readUint(additional);
      if (offset + len > buf.length) throw new Error("Truncated CBOR byte string");
      const out = buf.subarray(offset, offset + len);
      offset += len;
      return Buffer.from(out);
    }
    if (major === 3) {
      const len = readUint(additional);
      if (offset + len > buf.length) throw new Error("Truncated CBOR text string");
      const out = buf.subarray(offset, offset + len).toString("utf8");
      offset += len;
      return out;
    }
    if (major === 4) {
      const len = readUint(additional);
      const arr = [];
      for (let i = 0; i < len; i += 1) arr.push(decodeValue());
      return arr;
    }
    if (major === 5) {
      const len = readUint(additional);
      const map = new Map();
      for (let i = 0; i < len; i += 1) {
        const k = decodeValue();
        const v = decodeValue();
        map.set(k, v);
      }
      return map;
    }
    if (major === 6) {
      readUint(additional);
      return decodeValue();
    }
    if (major === 7) {
      if (additional === 20) return false;
      if (additional === 21) return true;
      if (additional === 22) return null;
      if (additional === 23) return undefined;
      throw new Error(`Unsupported CBOR simple value: ${additional}`);
    }
    throw new Error(`Unsupported CBOR major type: ${major}`);
  }

  const value = decodeValue();
  return { value, bytesRead: offset };
}

// ── ECDSA P-256 Key & COSE Helpers ──

// Fixed ASN.1 DER SubjectPublicKeyInfo header for uncompressed EC P-256 public key (65 bytes: 0x04 || X || Y)
const P256_SPKI_PREFIX = Buffer.from(
  "3059301306072a8648ce3d020106082a8648ce3d030107034200",
  "hex"
);

export function coseP256KeyMapToSpkiDer(coseMap) {
  if (!(coseMap instanceof Map)) {
    throw new Error("COSE public key must be a CBOR map");
  }
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);
  const crv = coseMap.get(-1);
  const x = coseMap.get(-2);
  const y = coseMap.get(-3);
  if (kty !== 2) throw new Error("WebAuthn public key must be EC2 (kty=2)");
  if (alg !== -7) throw new Error("WebAuthn public key must use ES256 (alg=-7)");
  if (crv !== 1) throw new Error("WebAuthn public key must use P-256 (crv=1)");
  if (!Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) {
    throw new Error("WebAuthn P-256 coordinates x and y must each be 32 bytes");
  }
  const uncompressed = Buffer.concat([Buffer.from([0x04]), x, y]);
  return Buffer.concat([P256_SPKI_PREFIX, uncompressed]);
}

export function validateP256SpkiPublicKeyBase64(publicKeySpkiB64) {
  if (typeof publicKeySpkiB64 !== "string" || !publicKeySpkiB64.trim()) {
    throw new Error("public_key_spki_b64 is required");
  }
  let der;
  try {
    der = Buffer.from(publicKeySpkiB64.trim(), "base64");
  } catch {
    throw new Error("Invalid base64 public key");
  }
  if (der.length < 32 || der.length > 512) {
    throw new Error("Invalid SPKI public key length");
  }
  let keyObj;
  try {
    keyObj = createPublicKey({ key: der, format: "der", type: "spki" });
  } catch {
    throw new Error("Invalid SPKI public key encoding");
  }
  if (keyObj.asymmetricKeyType !== "ec") {
    throw new Error("Public key must be EC P-256");
  }
  const details = keyObj.asymmetricKeyDetails || {};
  if (details.namedCurve !== "prime256v1") {
    throw new Error("Public key curve must be P-256 (prime256v1)");
  }
  const canonicalDer = keyObj.export({ format: "der", type: "spki" });
  return {
    keyObj,
    spkiDer: canonicalDer,
    spkiBase64: canonicalDer.toString("base64"),
    keyFingerprint: sha256Hex(canonicalDer),
  };
}

export function verifyP256Signature(publicKeySpkiB64, payloadBuffer, signatureInput) {
  const { keyObj } = validateP256SpkiPublicKeyBase64(publicKeySpkiB64);
  const sigBuf = Buffer.isBuffer(signatureInput)
    ? signatureInput
    : typeof signatureInput === "string"
      ? Buffer.from(signatureInput.trim(), "base64")
      : null;
  if (!sigBuf || sigBuf.length === 0 || sigBuf.length > 256) return false;
  const data = Buffer.isBuffer(payloadBuffer)
    ? payloadBuffer
    : Buffer.from(String(payloadBuffer), "utf8");

  // Support standard ASN.1 DER signatures (iOS Secure Enclave, Android Keystore, WebAuthn)
  try {
    if (cryptoVerify("sha256", data, { key: keyObj, dsaEncoding: "der" }, sigBuf)) {
      return true;
    }
  } catch {
    // Fall through to IEEE P1363 raw (r||s) check for 64-byte WebCrypto / raw signatures
  }
  if (sigBuf.length === 64) {
    try {
      if (cryptoVerify("sha256", data, { key: keyObj, dsaEncoding: "ieee-p1363" }, sigBuf)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

// ── Canonical Challenge Payload Builder (Domain-Separated) ──

function canonicalizeExtra(extra) {
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return "{}";
  const sortedKeys = Object.keys(extra).sort();
  const obj = {};
  for (const key of sortedKeys) {
    const val = extra[key];
    if (val !== undefined) obj[key] = val;
  }
  return JSON.stringify(obj);
}

export function buildCanonicalAuthPayload({
  version = P851_AUTH_CANONICAL_VERSION,
  operation,
  hostId,
  hostFingerprint,
  credentialId = "",
  transactionId,
  nonce,
  expiresAtMs,
  extra = {},
}) {
  if (!P851_ALLOWED_OPERATIONS.has(operation)) {
    throw new Error(`Unsupported P851 operation: ${operation}`);
  }
  if (!hostId || !hostFingerprint || !transactionId || !nonce || !Number.isInteger(expiresAtMs)) {
    throw new Error("Incomplete canonical P851 challenge parameters");
  }
  return [
    version,
    `operation=${operation}`,
    `host_id=${hostId}`,
    `host_fingerprint=${hostFingerprint}`,
    `credential_id=${credentialId || ""}`,
    `transaction_id=${transactionId}`,
    `nonce=${nonce}`,
    `expires_at_ms=${expiresAtMs}`,
    `extra=${canonicalizeExtra(extra)}`,
  ].join("\n");
}

// ── WebAuthn AuthenticatorData Parser ──

export function parseWebAuthnAuthData(authDataBuf, { expectAttestedCredentialData = false } = {}) {
  const buf = Buffer.isBuffer(authDataBuf) ? authDataBuf : Buffer.from(authDataBuf);
  if (buf.length < 37) {
    throw new Error("WebAuthn authenticatorData too short");
  }
  const rpIdHash = Buffer.from(buf.subarray(0, 32));
  const flags = buf[32];
  const signCount = buf.readUInt32BE(33);
  const up = Boolean(flags & 0x01);
  const uv = Boolean(flags & 0x04);
  const be = Boolean(flags & 0x08);
  const bs = Boolean(flags & 0x10);
  const at = Boolean(flags & 0x40);

  const result = {
    rpIdHash,
    flags,
    up,
    uv,
    backupEligible: be,
    backupState: bs,
    attestedCredentialDataIncluded: at,
    signCount,
    credentialId: null,
    publicKeySpkiDer: null,
    publicKeySpkiBase64: null,
  };

  if (expectAttestedCredentialData) {
    if (!at) {
      throw new Error("WebAuthn attestation missing attested credential data flag (AT)");
    }
    if (buf.length < 55) {
      throw new Error("WebAuthn attested credential data truncated");
    }
    // bytes 37..53: aaguid (16 bytes)
    const credIdLen = buf.readUInt16BE(53);
    const credIdEnd = 55 + credIdLen;
    if (credIdLen === 0 || credIdEnd > buf.length) {
      throw new Error("WebAuthn credentialId length invalid");
    }
    const credentialId = Buffer.from(buf.subarray(55, credIdEnd));
    const coseSlice = buf.subarray(credIdEnd);
    const decoded = decodeCbor(coseSlice);
    const spkiDer = coseP256KeyMapToSpkiDer(decoded.value);
    result.credentialId = credentialId;
    result.publicKeySpkiDer = spkiDer;
    result.publicKeySpkiBase64 = spkiDer.toString("base64");
  }
  return result;
}

// ── Strict Origin & Permanent Hostname RP ID Resolution (§2.2 Q2=A) ──

const MANAGED_TUNNEL_SUFFIX = ".tunnel.oysterun.com";

export function isLoopbackHostname(hostname) {
  const h = String(hostname || "").trim().toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

export function isManagedPermanentHostname(hostname) {
  const h = String(hostname || "").trim().toLowerCase();
  return h.startsWith("h-") && h.endsWith(MANAGED_TUNNEL_SUFFIX) && h.length > MANAGED_TUNNEL_SUFFIX.length + 2;
}

export function resolveWebAuthnPolicyForOrigin({
  requestOrigin,
  permanentOrigin = null,
  customOrigin = null,
  selfHostedOrigin = null,
  port = null,
}) {
  let parsed;
  try {
    parsed = new URL(requestOrigin);
  } catch {
    return { allowed: false, reason: "invalid_origin" };
  }
  const normalizedOrigin = parsed.origin;
  const hostname = parsed.hostname.toLowerCase();

  // Never allow shared parent tunnel.oysterun.com as RP ID!
  if (hostname === "tunnel.oysterun.com") {
    return { allowed: false, reason: "shared_parent_rp_id_forbidden" };
  }

  // 1. Localhost independent registration (no managed-origin redirect)
  if (hostname === "localhost" && parsed.protocol === "http:") {
    if (port && parsed.port && Number(parsed.port) !== Number(port)) {
      return { allowed: false, reason: "unexpected_localhost_port" };
    }
    return {
      allowed: true,
      mode: "direct",
      rpId: "localhost",
      expectedOrigin: normalizedOrigin,
      requiresCustomHandoff: false,
    };
  }

  const normalizedPermanent = permanentOrigin ? new URL(permanentOrigin).origin : null;
  const permanentHostname = normalizedPermanent ? new URL(normalizedPermanent).hostname.toLowerCase() : null;
  const normalizedCustom = customOrigin ? new URL(customOrigin).origin : null;
  const normalizedSelfHosted = selfHostedOrigin ? new URL(selfHostedOrigin).origin : null;

  // 2. Permanent Managed Tunnel hostname h-<id>.tunnel.oysterun.com
  if (normalizedPermanent && normalizedOrigin === normalizedPermanent) {
    if (!isManagedPermanentHostname(permanentHostname)) {
      return { allowed: false, reason: "invalid_permanent_hostname" };
    }
    return {
      allowed: true,
      mode: "managed_permanent",
      rpId: permanentHostname,
      expectedOrigin: normalizedPermanent,
      requiresCustomHandoff: false,
    };
  }

  // 3. Custom Managed Tunnel address -> must perform login-time handoff to permanent h-<id> origin!
  if (normalizedCustom && normalizedOrigin === normalizedCustom) {
    if (!normalizedPermanent || !isManagedPermanentHostname(permanentHostname)) {
      return { allowed: false, reason: "permanent_origin_required_for_custom_handoff" };
    }
    return {
      allowed: true,
      mode: "managed_custom_handoff",
      rpId: permanentHostname,
      expectedOrigin: normalizedPermanent,
      customOrigin: normalizedCustom,
      requiresCustomHandoff: true,
    };
  }

  // 4. Standalone self-hosted HTTPS domain (P852) -> independent registration, zero managed redirect
  if (
    normalizedSelfHosted &&
    normalizedOrigin === normalizedSelfHosted &&
    parsed.protocol === "https:" &&
    !hostname.endsWith(MANAGED_TUNNEL_SUFFIX)
  ) {
    return {
      allowed: true,
      mode: "self_hosted_https",
      rpId: hostname,
      expectedOrigin: normalizedSelfHosted,
      requiresCustomHandoff: false,
    };
  }

  return { allowed: false, reason: "origin_not_authorized_for_passkey" };
}

// ── Local Host Zero-Trust Auth Service ──

export class P851ZeroTrustAuthService {
  constructor({
    configDir,
    getHostId,
    getHostDisplayName = () => "Oysterun Host",
    now = () => Date.now(),
    log = console,
  }) {
    if (!configDir) throw new Error("P851ZeroTrustAuthService requires configDir");
    this.configDir = configDir;
    this.identityPath = join(configDir, P851_IDENTITY_FILE);
    this.devicesPath = join(configDir, P851_AUTHORIZED_DEVICES_FILE);
    this.getHostId = getHostId;
    this.getHostDisplayName = getHostDisplayName;
    this.now = now;
    this.log = log;

    // Strictly in-memory stores (invalidated automatically on Host restart!)
    this.challenges = new Map(); // challengeId -> { ... }
    this.enrollments = new Map(); // enrollmentId -> { ... }
    this.webauthnCeremonies = new Map(); // ceremonyId -> { ... }
    this.browserApprovals = new Map(); // transactionId -> { ... }
    this.customHandoffStates = new Map(); // state -> { ... }
    this.customHandoffCodes = new Map(); // code -> { ... }
    this.passwordFailuresByKey = new Map(); // ipKey -> [timestampMs, ...]

    this.identity = this.#loadOrCreateHostIdentity();
    this.devices = this.#loadAuthorizedDevices();
  }

  #assertPrivateRegularFile(filePath) {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
      throw new Error(`Security store must be a private regular file: ${filePath}`);
    }
  }

  #loadOrCreateHostIdentity() {
    if (existsSync(this.identityPath)) {
      this.#assertPrivateRegularFile(this.identityPath);
      const parsed = JSON.parse(readFileSync(this.identityPath, "utf8"));
      if (
        typeof parsed?.public_key_spki_b64 === "string" &&
        typeof parsed?.private_key_pem === "string" &&
        typeof parsed?.fingerprint === "string" &&
        /^[a-f0-9]{64}$/.test(parsed.fingerprint)
      ) {
        return parsed;
      }
    }
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spkiDer = publicKey.export({ format: "der", type: "spki" });
    const privatePem = privateKey.export({ format: "pem", type: "pkcs8" });
    const fingerprint = sha256Hex(spkiDer);
    const created = {
      schema: "oysterun.p851.host_identity.v1",
      algorithm: "ES256",
      public_key_spki_b64: spkiDer.toString("base64"),
      private_key_pem: privatePem,
      fingerprint,
      created_at: new Date(this.now()).toISOString(),
    };
    writeAtomicJsonFile(this.identityPath, created, 0o600);
    return created;
  }

  #loadAuthorizedDevices() {
    const map = new Map();
    if (!existsSync(this.devicesPath)) return map;
    this.#assertPrivateRegularFile(this.devicesPath);
    const parsed = JSON.parse(readFileSync(this.devicesPath, "utf8"));
    const list = Array.isArray(parsed?.devices) ? parsed.devices : [];
    for (const row of list) {
      if (typeof row?.credential_id === "string" && row.credential_id) {
        map.set(row.credential_id, { ...row });
      }
    }
    return map;
  }

  #persistAuthorizedDevices() {
    writeAtomicJsonFile(
      this.devicesPath,
      {
        schema: "oysterun.p851.authorized_devices.v1",
        updated_at: new Date(this.now()).toISOString(),
        devices: [...this.devices.values()],
      },
      0o600
    );
  }

  getHostIdentitySummary() {
    return {
      host_id: this.getHostId(),
      host_display_name: this.getHostDisplayName(),
      host_fingerprint: this.identity.fingerprint,
      host_fingerprint_short: formatFingerprintShort(this.identity.fingerprint),
      host_public_key_spki_b64: this.identity.public_key_spki_b64,
    };
  }

  signHostProof(payload) {
    return cryptoSign(
      "sha256",
      Buffer.from(String(payload), "utf8"),
      { key: this.identity.private_key_pem, dsaEncoding: "der" }
    ).toString("base64");
  }

  // ── Password Throttling (UAT-07) ──

  checkPasswordThrottle(clientKey) {
    const key = String(clientKey || "local");
    const now = this.now();
    const cutoff = now - P851_PASSWORD_THROTTLE_WINDOW_MS;
    const recent = (this.passwordFailuresByKey.get(key) || []).filter((t) => t > cutoff);
    if (recent.length > 0) this.passwordFailuresByKey.set(key, recent);
    else this.passwordFailuresByKey.delete(key);
    if (recent.length >= P851_PASSWORD_THROTTLE_MAX_FAILURES) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + P851_PASSWORD_THROTTLE_WINDOW_MS - now) / 1000)
      );
      return { throttled: true, retry_after_seconds: retryAfterSeconds, failures: recent.length };
    }
    return { throttled: false, retry_after_seconds: 0, failures: recent.length };
  }

  recordPasswordFailure(clientKey) {
    const key = String(clientKey || "local");
    const now = this.now();
    const cutoff = now - P851_PASSWORD_THROTTLE_WINDOW_MS;
    const recent = (this.passwordFailuresByKey.get(key) || []).filter((t) => t > cutoff);
    recent.push(now);
    this.passwordFailuresByKey.set(key, recent);
    return this.checkPasswordThrottle(key);
  }

  resetPasswordThrottle(clientKey) {
    this.passwordFailuresByKey.delete(String(clientKey || "local"));
  }

  // ── Device Enrollment Proofs (10m single-use, used by Pairing QR & C2 Dual-Purpose Binding QR) ──

  createDeviceEnrollmentProof({
    source = "pairing_qr",
    ttlMs = P851_DEVICE_ENROLLMENT_TTL_MS,
    allowDeviceKey = true,
  } = {}) {
    const now = this.now();
    const hostId = this.getHostId();
    if (!hostId) throw new Error("host_id is required to create a device enrollment proof");
    // P908 (A+): 128-bit CSPRNG base64url (22 unpadded chars, saves 18 bytes vs enr_<uuid>).
    // Legacy enr_<uuid> IDs remain valid opaque keys in memory.
    const enrollmentId = randomBytes(16).toString("base64url");
    const enrollmentSecret = randomNonce256();
    const expiresAtMs = now + ttlMs;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const allowKey = allowDeviceKey !== false;
    const entry = {
      enrollment_id: enrollmentId,
      secret_hash: sha256Hex(enrollmentSecret),
      host_id: hostId,
      host_fingerprint: this.identity.fingerprint,
      source,
      allow_device_key: allowKey,
      created_at_ms: now,
      expires_at_ms: expiresAtMs,
      consumed: false,
      cancelled: false,
    };
    this.enrollments.set(enrollmentId, entry);
    this.#pruneExpiredMemory();
    return {
      enrollment_id: enrollmentId,
      enrollment_secret: enrollmentSecret,
      host_id: hostId,
      host_fingerprint: this.identity.fingerprint,
      host_fingerprint_short: formatFingerprintShort(this.identity.fingerprint),
      allow_device_key: allowKey,
      expires_at: expiresAt,
      expires_at_ms: expiresAtMs,
      ttl_seconds: Math.round(ttlMs / 1000),
    };
  }

  cancelDeviceEnrollmentProof(enrollmentId) {
    const entry = this.enrollments.get(enrollmentId);
    if (!entry) return false;
    entry.cancelled = true;
    this.enrollments.delete(enrollmentId);
    return true;
  }

  redeemOneTimeQrLogin({
    enrollmentId = null,
    enrollmentSecret = null,
    hostId,
    hostFingerprint,
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    if (!localHostId) {
      return {
        ok: false,
        status: 503,
        code: "host_identity_unavailable",
        error: "Host identity unavailable.",
      };
    }
    if (!timingSafeStringEqual(hostFingerprint, this.identity.fingerprint)) {
      return {
        ok: false,
        status: 403,
        code: "host_identity_mismatch",
        error: "Host identity or fingerprint does not match this Host.",
      };
    }
    const entry = this.enrollments.get(String(enrollmentId || ""));
    if (!entry || entry.consumed || entry.cancelled) {
      if (hostId !== localHostId) {
        return {
          ok: false,
          status: 403,
          code: "host_identity_mismatch",
          error: "Host identity or fingerprint does not match this Host.",
        };
      }
      return {
        ok: false,
        status: 401,
        code: "enrollment_proof_invalid",
        error: "Pairing proof is invalid or already used.",
      };
    }
    if (hostId !== localHostId && hostId !== entry.host_id) {
      return {
        ok: false,
        status: 403,
        code: "host_identity_mismatch",
        error: "Host identity or fingerprint does not match this Host.",
      };
    }
    if (now >= entry.expires_at_ms) {
      this.enrollments.delete(entry.enrollment_id);
      return {
        ok: false,
        status: 401,
        code: "enrollment_proof_expired",
        error: "Pairing proof has expired. Generate a new Pairing QR.",
      };
    }
    if (!timingSafeStringEqual(sha256Hex(String(enrollmentSecret || "")), entry.secret_hash)) {
      return {
        ok: false,
        status: 401,
        code: "enrollment_proof_invalid",
        error: "Pairing proof secret mismatch.",
      };
    }
    // Atomic single-use redemption: no device key created, no push eligibility granted.
    entry.consumed = true;
    this.enrollments.delete(entry.enrollment_id);
    return {
      ok: true,
      enrollment_id: entry.enrollment_id,
      source: "one_time_qr",
      allow_device_key: entry.allow_device_key,
    };
  }

  enrollNativeHardwareDevice({
    enrollmentId = null,
    enrollmentSecret = null,
    authenticatedByHost = false,
    hostId,
    hostFingerprint,
    publicKeySpkiB64,
    proofOfPossessionSignatureB64,
    nonce = null,
    expiresAtMs = null,
    label = null,
    platform = null,
    hardwareBacked = false,
    hardwareAttestationLevel = null,
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    if (!localHostId) {
      return { ok: false, status: 503, code: "host_identity_unavailable", error: "Host identity unavailable." };
    }
    if (!timingSafeStringEqual(hostFingerprint, this.identity.fingerprint)) {
      return {
        ok: false,
        status: 403,
        code: "host_identity_mismatch",
        error: "Host identity or fingerprint does not match this Host.",
      };
    }
    const matchingEnrollmentForHostId =
      enrollmentId ? this.enrollments.get(String(enrollmentId)) : null;
    if (
      hostId !== localHostId &&
      !(matchingEnrollmentForHostId && hostId === matchingEnrollmentForHostId.host_id)
    ) {
      return {
        ok: false,
        status: 403,
        code: "host_identity_mismatch",
        error: "Host identity or fingerprint does not match this Host.",
      };
    }

    // Astra S0: hardware backing is mandatory for native_hardware_key enrollment!
    if (hardwareBacked !== true) {
      return {
        ok: false,
        status: 403,
        code: "hardware_backing_required",
        error: "Hardware-backed device key is required; use Host password login instead.",
      };
    }

    let keyInfo;
    try {
      keyInfo = validateP256SpkiPublicKeyBase64(publicKeySpkiB64);
    } catch (err) {
      return { ok: false, status: 400, code: "invalid_public_key", error: err.message };
    }

    let transactionId;
    let expectedNonce;
    let expectedExpiresAtMs;

    if (enrollmentId || enrollmentSecret) {
      const entry = this.enrollments.get(String(enrollmentId || ""));
      if (!entry || entry.consumed || entry.cancelled) {
        return {
          ok: false,
          status: 401,
          code: "enrollment_proof_invalid",
          error: "Pairing proof is invalid or already used.",
        };
      }
      if (now >= entry.expires_at_ms) {
        this.enrollments.delete(entry.enrollment_id);
        return {
          ok: false,
          status: 401,
          code: "enrollment_proof_expired",
          error: "Pairing proof has expired. Generate a new Pairing QR.",
        };
      }
      if (!timingSafeStringEqual(sha256Hex(String(enrollmentSecret || "")), entry.secret_hash)) {
        return {
          ok: false,
          status: 401,
          code: "enrollment_proof_invalid",
          error: "Pairing proof secret mismatch.",
        };
      }
      if (entry.allow_device_key === false) {
        return {
          ok: false,
          status: 403,
          code: "one_time_qr_enrollment_not_allowed",
          error:
            "This QR code is for one-time sign-in only and cannot register a device key. Update the app to add this phone. Or sign in with your Host password instead.",
        };
      }
      transactionId = entry.enrollment_id;
      expectedNonce = String(enrollmentSecret);
      expectedExpiresAtMs = entry.expires_at_ms;

      // Verify proof-of-possession BEFORE consuming? No — verify signature synchronously, then consume atomically!
      const canonical = buildCanonicalAuthPayload({
        operation: "device-enrollment",
        hostId: hostId === entry.host_id ? entry.host_id : localHostId,
        hostFingerprint: this.identity.fingerprint,
        credentialId: keyInfo.keyFingerprint,
        transactionId,
        nonce: expectedNonce,
        expiresAtMs: expectedExpiresAtMs,
        extra: { public_key_fingerprint: keyInfo.keyFingerprint },
      });
      if (!verifyP256Signature(keyInfo.spkiBase64, canonical, proofOfPossessionSignatureB64)) {
        return {
          ok: false,
          status: 401,
          code: "invalid_proof_of_possession",
          error: "Device public key proof-of-possession signature failed.",
        };
      }
      // Atomic single-use consumption (synchronous, no await before this point!)
      entry.consumed = true;
      this.enrollments.delete(entry.enrollment_id);
    } else if (authenticatedByHost === true) {
      // Authenticated password/session pairing: requires fresh challenge/nonce + PoP of exact new key
      const txId = normalizeText(nonce, 128);
      if (!txId || !Number.isInteger(expiresAtMs) || now >= expiresAtMs) {
        return {
          ok: false,
          status: 400,
          code: "invalid_enrollment_challenge",
          error: "Valid unexpired proof-of-possession challenge is required.",
        };
      }
      const canonical = buildCanonicalAuthPayload({
        operation: "device-enrollment",
        hostId: localHostId,
        hostFingerprint: this.identity.fingerprint,
        credentialId: keyInfo.keyFingerprint,
        transactionId: txId,
        nonce: txId,
        expiresAtMs,
        extra: { public_key_fingerprint: keyInfo.keyFingerprint },
      });
      if (!verifyP256Signature(keyInfo.spkiBase64, canonical, proofOfPossessionSignatureB64)) {
        return {
          ok: false,
          status: 401,
          code: "invalid_proof_of_possession",
          error: "Device public key proof-of-possession signature failed.",
        };
      }
    } else {
      return {
        ok: false,
        status: 401,
        code: "host_authorization_required",
        error: "Host-local pairing proof or Host password authentication is required.",
      };
    }

    const credentialId = `dev_${randomUUID()}`;
    const normalizedPlatform =
      platform === "ios" || platform === "android" ? platform : "native";
    const defaultLabel =
      normalizedPlatform === "ios"
        ? "iPhone App"
        : normalizedPlatform === "android"
          ? "Android App"
          : "Mobile App";
    const nowIso = new Date(now).toISOString();
    const record = {
      credential_id: credentialId,
      type: "native_hardware_key",
      platform: normalizedPlatform,
      hardware_backed: true,
      hardware_attestation_level: normalizeText(hardwareAttestationLevel, 64) ||
        (normalizedPlatform === "ios" ? "secure_enclave" : "hardware_keystore"),
      public_key_spki_b64: keyInfo.spkiBase64,
      public_key_fingerprint: keyInfo.keyFingerprint,
      webauthn_credential_id_b64url: null,
      webauthn_rp_id: null,
      webauthn_origin: null,
      webauthn_sign_count: 0,
      webauthn_backup_eligible: false,
      webauthn_backup_state: false,
      label: normalizeText(label, 80) || defaultLabel,
      created_at: nowIso,
      last_used_at: nowIso,
      status: "active",
      revoked_at: null,
    };
    this.devices.set(credentialId, record);
    this.#persistAuthorizedDevices();
    return {
      ok: true,
      device: this.#sanitizeDevice(record),
      credential_id: credentialId,
    };
  }

  // ── Native Hardware-Key Challenge-Response Login (30s single-use, zero redirects) ──

  issueNativeLoginChallenge({ credentialId }) {
    const now = this.now();
    const localHostId = this.getHostId();
    const device = this.devices.get(String(credentialId || ""));
    if (!device || device.status !== "active" || device.type !== "native_hardware_key") {
      return {
        ok: false,
        status: 401,
        code: "device_not_authorized",
        error: "Device credential is not authorized or has been revoked.",
      };
    }
    const challengeId = `chl_${randomUUID()}`;
    const nonce = randomNonce256();
    const expiresAtMs = now + P851_NATIVE_LOGIN_TTL_MS;
    const canonicalPayload = buildCanonicalAuthPayload({
      operation: "native-login",
      hostId: localHostId,
      hostFingerprint: this.identity.fingerprint,
      credentialId: device.credential_id,
      transactionId: challengeId,
      nonce,
      expiresAtMs,
    });
    this.challenges.set(challengeId, {
      challenge_id: challengeId,
      operation: "native-login",
      host_id: localHostId,
      host_fingerprint: this.identity.fingerprint,
      credential_id: device.credential_id,
      nonce,
      expires_at_ms: expiresAtMs,
      canonical_payload: canonicalPayload,
      consumed: false,
    });
    this.#pruneExpiredMemory();
    return {
      ok: true,
      challenge_id: challengeId,
      transaction_id: challengeId,
      operation: "native-login",
      host_id: localHostId,
      host_fingerprint: this.identity.fingerprint,
      credential_id: device.credential_id,
      nonce,
      expires_at_ms: expiresAtMs,
      expires_in_seconds: Math.round(P851_NATIVE_LOGIN_TTL_MS / 1000),
      canonical_payload: canonicalPayload,
    };
  }

  verifyNativeLoginChallenge({
    challengeId,
    credentialId,
    hostId,
    hostFingerprint,
    signatureB64,
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    const entry = this.challenges.get(String(challengeId || ""));
    if (!entry || entry.consumed) {
      return {
        ok: false,
        status: 401,
        code: "challenge_invalid_or_used",
        error: "Challenge is invalid or already redeemed.",
      };
    }
    if (now >= entry.expires_at_ms) {
      this.challenges.delete(entry.challenge_id);
      return {
        ok: false,
        status: 401,
        code: "challenge_expired",
        error: "Challenge expired.",
      };
    }
    // Atomic single-use claim BEFORE signature verification (prevents concurrent redemption races!)
    entry.consumed = true;
    this.challenges.delete(entry.challenge_id);

    if (entry.operation !== "native-login") {
      return { ok: false, status: 401, code: "operation_mismatch", error: "Challenge operation mismatch." };
    }
    if (
      hostId !== localHostId ||
      entry.host_id !== localHostId ||
      !timingSafeStringEqual(hostFingerprint, this.identity.fingerprint) ||
      !timingSafeStringEqual(entry.host_fingerprint, this.identity.fingerprint)
    ) {
      return { ok: false, status: 403, code: "host_identity_mismatch", error: "Host identity mismatch." };
    }
    if (!credentialId || credentialId !== entry.credential_id) {
      return { ok: false, status: 401, code: "credential_mismatch", error: "Credential mismatch." };
    }
    const device = this.devices.get(credentialId);
    if (!device || device.status !== "active" || device.type !== "native_hardware_key") {
      return { ok: false, status: 401, code: "device_revoked", error: "Device credential is revoked." };
    }
    if (!verifyP256Signature(device.public_key_spki_b64, entry.canonical_payload, signatureB64)) {
      return { ok: false, status: 401, code: "invalid_signature", error: "Invalid device signature." };
    }
    device.last_used_at = new Date(now).toISOString();
    this.#persistAuthorizedDevices();
    return {
      ok: true,
      credential_id: device.credential_id,
      device: this.#sanitizeDevice(device),
    };
  }

  // ── WebAuthn Passkey Registration & Assertion (Strict Server-Side Verification) ──

  createPasskeyRegistrationOptions({
    requestOrigin,
    permanentOrigin = null,
    customOrigin = null,
    selfHostedOrigin = null,
    port = null,
    label = null,
  }) {
    const policy = resolveWebAuthnPolicyForOrigin({
      requestOrigin,
      permanentOrigin,
      customOrigin,
      selfHostedOrigin,
      port,
    });
    if (!policy.allowed || policy.requiresCustomHandoff) {
      return {
        ok: false,
        status: 403,
        code: policy.reason || "passkey_origin_not_allowed",
        error: "Passkey registration must run directly on the Host's authoritative origin.",
      };
    }
    const now = this.now();
    const challenge = randomNonce256();
    const ceremonyId = `wa_reg_${randomUUID()}`;
    const expiresAtMs = now + P851_WEBAUTHN_CEREMONY_TTL_MS;
    const localHostId = this.getHostId() || "oysterun-host";
    this.webauthnCeremonies.set(ceremonyId, {
      ceremony_id: ceremonyId,
      kind: "register",
      challenge,
      rp_id: policy.rpId,
      expected_origin: policy.expectedOrigin,
      label: normalizeText(label, 80),
      expires_at_ms: expiresAtMs,
      consumed: false,
    });
    this.#pruneExpiredMemory();

    const excludeCredentials = [...this.devices.values()]
      .filter(
        (d) =>
          d.status === "active" &&
          d.type === "webauthn_passkey" &&
          d.webauthn_rp_id === policy.rpId &&
          d.webauthn_credential_id_b64url
      )
      .map((d) => ({
        type: "public-key",
        id: d.webauthn_credential_id_b64url,
      }));

    return {
      ok: true,
      ceremony_id: ceremonyId,
      expires_at_ms: expiresAtMs,
      publicKey: {
        challenge,
        rp: {
          id: policy.rpId,
          name: this.getHostDisplayName(),
        },
        user: {
          id: Buffer.from(`owner:${localHostId}`, "utf8").toString("base64url"),
          name: `owner@${policy.rpId}`,
          displayName: `${this.getHostDisplayName()} Owner`,
        },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        timeout: P851_WEBAUTHN_CEREMONY_TTL_MS,
        attestation: "none",
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "required",
        },
        excludeCredentials,
      },
    };
  }

  verifyPasskeyRegistration({
    ceremonyId,
    clientDataJSONB64Url,
    attestationObjectB64Url,
    credentialIdB64Url = null,
    label = null,
  }) {
    const now = this.now();
    const ceremony = this.webauthnCeremonies.get(String(ceremonyId || ""));
    if (!ceremony || ceremony.consumed || ceremony.kind !== "register") {
      return { ok: false, status: 401, code: "webauthn_ceremony_invalid", error: "Registration ceremony invalid or already used." };
    }
    if (now >= ceremony.expires_at_ms) {
      this.webauthnCeremonies.delete(ceremony.ceremony_id);
      return { ok: false, status: 401, code: "webauthn_ceremony_expired", error: "Registration ceremony expired." };
    }
    ceremony.consumed = true;
    this.webauthnCeremonies.delete(ceremony.ceremony_id);

    let clientData;
    try {
      const rawClientData = Buffer.from(String(clientDataJSONB64Url || ""), "base64url");
      clientData = JSON.parse(rawClientData.toString("utf8"));
    } catch {
      return { ok: false, status: 400, code: "invalid_client_data", error: "Invalid WebAuthn clientDataJSON." };
    }
    if (clientData?.type !== "webauthn.create") {
      return { ok: false, status: 401, code: "webauthn_type_mismatch", error: "Unexpected WebAuthn ceremony type." };
    }
    if (!timingSafeStringEqual(String(clientData?.challenge || ""), ceremony.challenge)) {
      return { ok: false, status: 401, code: "webauthn_challenge_mismatch", error: "WebAuthn challenge mismatch." };
    }
    if (clientData?.origin !== ceremony.expected_origin) {
      return { ok: false, status: 403, code: "webauthn_origin_mismatch", error: "WebAuthn origin mismatch." };
    }
    if (clientData?.crossOrigin === true) {
      return { ok: false, status: 403, code: "webauthn_cross_origin_forbidden", error: "Cross-origin WebAuthn is forbidden." };
    }

    let parsedAuthData;
    try {
      const attBuf = Buffer.from(String(attestationObjectB64Url || ""), "base64url");
      const { value: attObj } = decodeCbor(attBuf);
      if (!(attObj instanceof Map)) throw new Error("Attestation object must be a CBOR map");
      const authDataBuf = attObj.get("authData");
      if (!Buffer.isBuffer(authDataBuf)) throw new Error("Missing authData in attestationObject");
      parsedAuthData = parseWebAuthnAuthData(authDataBuf, { expectAttestedCredentialData: true });
    } catch (err) {
      return { ok: false, status: 400, code: "invalid_attestation_object", error: err.message };
    }

    const expectedRpIdHash = sha256Buffer(Buffer.from(ceremony.rp_id, "utf8"));
    if (!timingSafeEqual(parsedAuthData.rpIdHash, expectedRpIdHash)) {
      return { ok: false, status: 403, code: "webauthn_rp_id_hash_mismatch", error: "WebAuthn RP ID hash mismatch." };
    }
    if (!parsedAuthData.up || !parsedAuthData.uv) {
      return {
        ok: false,
        status: 403,
        code: "webauthn_user_verification_required",
        error: "WebAuthn User Presence and User Verification (UV) are required.",
      };
    }

    const actualCredIdB64Url = parsedAuthData.credentialId.toString("base64url");
    if (credentialIdB64Url && credentialIdB64Url !== actualCredIdB64Url) {
      return { ok: false, status: 400, code: "webauthn_credential_id_mismatch", error: "Credential ID mismatch." };
    }

    // Prevent duplicate active registration of same WebAuthn credential on same RP ID
    for (const existing of this.devices.values()) {
      if (
        existing.status === "active" &&
        existing.type === "webauthn_passkey" &&
        existing.webauthn_rp_id === ceremony.rp_id &&
        existing.webauthn_credential_id_b64url === actualCredIdB64Url
      ) {
        return {
          ok: false,
          status: 409,
          code: "passkey_already_registered",
          error: "This Passkey is already registered on this Host.",
        };
      }
    }

    const credentialId = `pk_${randomUUID()}`;
    const nowIso = new Date(now).toISOString();
    const record = {
      credential_id: credentialId,
      type: "webauthn_passkey",
      platform: "web",
      hardware_backed: true,
      hardware_attestation_level: parsedAuthData.backupState ? "synced_passkey_uv" : "device_passkey_uv",
      public_key_spki_b64: parsedAuthData.publicKeySpkiBase64,
      public_key_fingerprint: sha256Hex(parsedAuthData.publicKeySpkiDer),
      webauthn_credential_id_b64url: actualCredIdB64Url,
      webauthn_rp_id: ceremony.rp_id,
      webauthn_origin: ceremony.expected_origin,
      webauthn_sign_count: parsedAuthData.signCount,
      webauthn_backup_eligible: parsedAuthData.backupEligible,
      webauthn_backup_state: parsedAuthData.backupState,
      label: normalizeText(label || ceremony.label, 80) || "Browser Passkey",
      created_at: nowIso,
      last_used_at: nowIso,
      status: "active",
      revoked_at: null,
    };
    this.devices.set(credentialId, record);
    this.#persistAuthorizedDevices();
    return {
      ok: true,
      credential_id: credentialId,
      device: this.#sanitizeDevice(record),
    };
  }

  createPasskeyLoginOptions({
    requestOrigin,
    permanentOrigin = null,
    customOrigin = null,
    selfHostedOrigin = null,
    port = null,
  }) {
    const policy = resolveWebAuthnPolicyForOrigin({
      requestOrigin,
      permanentOrigin,
      customOrigin,
      selfHostedOrigin,
      port,
    });
    if (!policy.allowed) {
      return {
        ok: false,
        status: 403,
        code: policy.reason || "passkey_origin_not_allowed",
        error: "Passkey login is not allowed on this origin.",
      };
    }
    if (policy.requiresCustomHandoff) {
      return {
        ok: true,
        requires_custom_handoff: true,
        permanent_origin: policy.expectedOrigin,
        custom_origin: policy.customOrigin,
        rp_id: policy.rpId,
      };
    }

    const now = this.now();
    const challenge = randomNonce256();
    const ceremonyId = `wa_auth_${randomUUID()}`;
    const expiresAtMs = now + P851_WEBAUTHN_CEREMONY_TTL_MS;
    this.webauthnCeremonies.set(ceremonyId, {
      ceremony_id: ceremonyId,
      kind: "login",
      challenge,
      rp_id: policy.rpId,
      expected_origin: policy.expectedOrigin,
      expires_at_ms: expiresAtMs,
      consumed: false,
    });
    this.#pruneExpiredMemory();

    const allowCredentials = [...this.devices.values()]
      .filter(
        (d) =>
          d.status === "active" &&
          d.type === "webauthn_passkey" &&
          d.webauthn_rp_id === policy.rpId &&
          d.webauthn_credential_id_b64url
      )
      .map((d) => ({
        type: "public-key",
        id: d.webauthn_credential_id_b64url,
      }));

    return {
      ok: true,
      requires_custom_handoff: false,
      ceremony_id: ceremonyId,
      expires_at_ms: expiresAtMs,
      publicKey: {
        challenge,
        rpId: policy.rpId,
        timeout: P851_WEBAUTHN_CEREMONY_TTL_MS,
        userVerification: "required",
        allowCredentials,
      },
    };
  }

  verifyPasskeyLogin({
    ceremonyId,
    credentialIdB64Url,
    clientDataJSONB64Url,
    authenticatorDataB64Url,
    signatureB64Url,
  }) {
    const now = this.now();
    const ceremony = this.webauthnCeremonies.get(String(ceremonyId || ""));
    if (!ceremony || ceremony.consumed || ceremony.kind !== "login") {
      return { ok: false, status: 401, code: "webauthn_ceremony_invalid", error: "Passkey login ceremony invalid or already used." };
    }
    if (now >= ceremony.expires_at_ms) {
      this.webauthnCeremonies.delete(ceremony.ceremony_id);
      return { ok: false, status: 401, code: "webauthn_ceremony_expired", error: "Passkey login ceremony expired." };
    }
    ceremony.consumed = true;
    this.webauthnCeremonies.delete(ceremony.ceremony_id);

    let rawClientData;
    let clientData;
    try {
      rawClientData = Buffer.from(String(clientDataJSONB64Url || ""), "base64url");
      clientData = JSON.parse(rawClientData.toString("utf8"));
    } catch {
      return { ok: false, status: 400, code: "invalid_client_data", error: "Invalid WebAuthn clientDataJSON." };
    }
    if (clientData?.type !== "webauthn.get") {
      return { ok: false, status: 401, code: "webauthn_type_mismatch", error: "Unexpected WebAuthn assertion type." };
    }
    if (!timingSafeStringEqual(String(clientData?.challenge || ""), ceremony.challenge)) {
      return { ok: false, status: 401, code: "webauthn_challenge_mismatch", error: "WebAuthn challenge mismatch." };
    }
    if (clientData?.origin !== ceremony.expected_origin) {
      return { ok: false, status: 403, code: "webauthn_origin_mismatch", error: "WebAuthn origin mismatch." };
    }
    if (clientData?.crossOrigin === true) {
      return { ok: false, status: 403, code: "webauthn_cross_origin_forbidden", error: "Cross-origin WebAuthn is forbidden." };
    }

    let authDataBuf;
    let parsedAuthData;
    try {
      authDataBuf = Buffer.from(String(authenticatorDataB64Url || ""), "base64url");
      parsedAuthData = parseWebAuthnAuthData(authDataBuf, { expectAttestedCredentialData: false });
    } catch (err) {
      return { ok: false, status: 400, code: "invalid_authenticator_data", error: err.message };
    }

    const expectedRpIdHash = sha256Buffer(Buffer.from(ceremony.rp_id, "utf8"));
    if (!timingSafeEqual(parsedAuthData.rpIdHash, expectedRpIdHash)) {
      return { ok: false, status: 403, code: "webauthn_rp_id_hash_mismatch", error: "WebAuthn RP ID hash mismatch." };
    }
    if (!parsedAuthData.up || !parsedAuthData.uv) {
      return {
        ok: false,
        status: 403,
        code: "webauthn_user_verification_required",
        error: "WebAuthn User Presence and User Verification (UV) are required.",
      };
    }

    // Match active passkey strictly by credentialId AND RP ID (prevents sibling-Host credential reuse!)
    const matched = [...this.devices.values()].find(
      (d) =>
        d.status === "active" &&
        d.type === "webauthn_passkey" &&
        d.webauthn_rp_id === ceremony.rp_id &&
        d.webauthn_credential_id_b64url === String(credentialIdB64Url || "")
    );
    if (!matched) {
      return { ok: false, status: 401, code: "passkey_not_authorized", error: "Passkey is not registered or has been revoked." };
    }

    const clientDataHash = sha256Buffer(rawClientData);
    const signedBytes = Buffer.concat([authDataBuf, clientDataHash]);
    const sigBuf = Buffer.from(String(signatureB64Url || ""), "base64url");
    if (!verifyP256Signature(matched.public_key_spki_b64, signedBytes, sigBuf)) {
      return { ok: false, status: 401, code: "webauthn_signature_invalid", error: "Invalid Passkey signature." };
    }

    // Strict signCount rollback check when authenticator supports counters (> 0)
    if (
      matched.webauthn_sign_count > 0 &&
      parsedAuthData.signCount > 0 &&
      parsedAuthData.signCount <= matched.webauthn_sign_count
    ) {
      return {
        ok: false,
        status: 401,
        code: "webauthn_sign_count_rollback",
        error: "Passkey signature counter rollback detected.",
      };
    }
    if (parsedAuthData.signCount > matched.webauthn_sign_count) {
      matched.webauthn_sign_count = parsedAuthData.signCount;
    }
    matched.last_used_at = new Date(now).toISOString();
    this.#persistAuthorizedDevices();
    return {
      ok: true,
      credential_id: matched.credential_id,
      device: this.#sanitizeDevice(matched),
    };
  }

  // ── Custom Address Passkey Handoff (<=30s, single-use, browser-secret bound, §2.2 Q2=A) ──

  startCustomAddressHandoff({
    customOrigin,
    permanentOrigin,
    nextPath = "/app/sessions",
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    if (!localHostId || !customOrigin || !permanentOrigin) {
      return { ok: false, status: 400, code: "custom_handoff_unavailable", error: "Custom Address handoff is unavailable." };
    }
    let parsedCustom;
    let parsedPermanent;
    try {
      parsedCustom = new URL(customOrigin);
      parsedPermanent = new URL(permanentOrigin);
    } catch {
      return { ok: false, status: 400, code: "invalid_handoff_origin", error: "Invalid handoff origin." };
    }
    if (!isManagedPermanentHostname(parsedPermanent.hostname)) {
      return { ok: false, status: 403, code: "invalid_permanent_origin", error: "Permanent origin must be h-<id>.tunnel.oysterun.com." };
    }

    const safeNextPath =
      typeof nextPath === "string" && nextPath.startsWith("/") && !nextPath.startsWith("//")
        ? nextPath
        : "/app/sessions";
    const state = randomNonce256();
    const browserSecret = randomNonce256();
    const expiresAtMs = now + P851_CUSTOM_HANDOFF_TTL_MS;
    this.customHandoffStates.set(state, {
      state,
      browser_secret_hash: sha256Hex(browserSecret),
      host_id: localHostId,
      custom_origin: parsedCustom.origin,
      permanent_origin: parsedPermanent.origin,
      next_path: safeNextPath,
      expires_at_ms: expiresAtMs,
      consumed: false,
    });
    this.#pruneExpiredMemory();
    return {
      ok: true,
      state,
      browser_secret: browserSecret,
      expires_at_ms: expiresAtMs,
      redirect_url: `${parsedPermanent.origin}/app/sessions?passkey_handoff_state=${encodeURIComponent(state)}`,
    };
  }

  mintCustomAddressHandoffCode({
    state,
    credentialId,
    currentCustomOrigin,
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    const pending = this.customHandoffStates.get(String(state || ""));
    if (!pending || pending.consumed) {
      return { ok: false, status: 401, code: "handoff_state_invalid", error: "Handoff state is invalid or already used." };
    }
    if (now >= pending.expires_at_ms) {
      this.customHandoffStates.delete(pending.state);
      return { ok: false, status: 401, code: "handoff_state_expired", error: "Handoff state expired." };
    }
    if (pending.host_id !== localHostId) {
      return { ok: false, status: 403, code: "handoff_host_mismatch", error: "Host identity mismatch." };
    }
    const normalizedCurrent = currentCustomOrigin ? new URL(currentCustomOrigin).origin : null;
    if (!normalizedCurrent || normalizedCurrent !== pending.custom_origin) {
      return { ok: false, status: 403, code: "handoff_destination_mismatch", error: "Custom Address destination changed or is no longer assigned to this Host." };
    }
    const device = this.devices.get(String(credentialId || ""));
    if (!device || device.status !== "active") {
      return { ok: false, status: 401, code: "credential_revoked", error: "Passkey credential is not active." };
    }
    pending.consumed = true;
    this.customHandoffStates.delete(pending.state);

    const code = randomNonce256();
    const expiresAtMs = now + P851_CUSTOM_HANDOFF_TTL_MS;
    this.customHandoffCodes.set(code, {
      code,
      state: pending.state,
      browser_secret_hash: pending.browser_secret_hash,
      host_id: localHostId,
      custom_origin: pending.custom_origin,
      next_path: pending.next_path,
      credential_id: device.credential_id,
      expires_at_ms: expiresAtMs,
      consumed: false,
    });
    return {
      ok: true,
      code,
      state: pending.state,
      expires_at_ms: expiresAtMs,
      callback_url: `${pending.custom_origin}/auth/passkey/custom-handoff/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(pending.state)}`,
    };
  }

  redeemCustomAddressHandoffCode({
    code,
    state,
    browserSecret,
    requestOrigin,
    currentCustomOrigin,
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    const entry = this.customHandoffCodes.get(String(code || ""));
    if (!entry || entry.consumed) {
      return { ok: false, status: 401, code: "handoff_code_invalid", error: "Handoff code invalid or already redeemed." };
    }
    if (now >= entry.expires_at_ms) {
      this.customHandoffCodes.delete(entry.code);
      return { ok: false, status: 401, code: "handoff_code_expired", error: "Handoff code expired." };
    }
    // Atomic single-use redemption!
    entry.consumed = true;
    this.customHandoffCodes.delete(entry.code);

    if (!timingSafeStringEqual(String(state || ""), entry.state)) {
      return { ok: false, status: 403, code: "handoff_state_mismatch", error: "Handoff state mismatch." };
    }
    if (!browserSecret || !timingSafeStringEqual(sha256Hex(String(browserSecret)), entry.browser_secret_hash)) {
      return { ok: false, status: 403, code: "handoff_browser_mismatch", error: "Handoff belongs to a different browser." };
    }
    if (entry.host_id !== localHostId) {
      return { ok: false, status: 403, code: "handoff_host_mismatch", error: "Host identity mismatch." };
    }
    const normalizedReq = requestOrigin ? new URL(requestOrigin).origin : null;
    const normalizedCurrent = currentCustomOrigin ? new URL(currentCustomOrigin).origin : null;
    if (!normalizedReq || !normalizedCurrent || normalizedReq !== entry.custom_origin || normalizedCurrent !== entry.custom_origin) {
      return { ok: false, status: 403, code: "handoff_destination_mismatch", error: "Custom Address is no longer active on this Host." };
    }
    const device = this.devices.get(entry.credential_id);
    if (!device || device.status !== "active") {
      return { ok: false, status: 401, code: "credential_revoked", error: "Passkey was revoked before handoff completed." };
    }
    return {
      ok: true,
      credential_id: device.credential_id,
      next_path: entry.next_path,
      device: this.#sanitizeDevice(device),
    };
  }

  // ── 60s Phone App QR Browser Approval (§2.4 Q3=A, standard 30-day sliding session) ──

  startBrowserApproval({
    hostUrl,
    origin = null,
    browserLabel = "Web Browser",
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    if (!localHostId) {
      return { ok: false, status: 503, code: "host_identity_unavailable", error: "Host identity unavailable." };
    }
    const transactionId = `apr_${randomUUID()}`;
    const browserPollSecret = randomNonce256();
    const nonce = randomNonce256();
    const verificationCode = generateFourDigitCode();
    const expiresAtMs = now + P851_BROWSER_APPROVAL_TTL_MS;
    const expiresAt = new Date(expiresAtMs).toISOString();
    const normalizedBrowser = normalizeText(browserLabel, 120) || "Web Browser";

    const entry = {
      transaction_id: transactionId,
      browser_poll_secret_hash: sha256Hex(browserPollSecret),
      nonce,
      verification_code: verificationCode,
      host_id: localHostId,
      host_fingerprint: this.identity.fingerprint,
      host_url: normalizeText(hostUrl, 512),
      origin: normalizeText(origin, 256),
      browser_label: normalizedBrowser,
      created_at_ms: now,
      expires_at_ms: expiresAtMs,
      status: "pending", // pending | approved | declined | consumed
      decided_by_credential_id: null,
      decided_at_ms: null,
      consumed: false,
    };
    this.browserApprovals.set(transactionId, entry);
    this.#pruneExpiredMemory();

    const qrPayload = {
      version: 2,
      type: "oysterun_browser_approval",
      host_id: localHostId,
      host_fingerprint: this.identity.fingerprint,
      host_url: entry.host_url,
      transaction_id: transactionId,
      expires_at: expiresAt,
    };

    return {
      ok: true,
      transaction_id: transactionId,
      browser_poll_secret: browserPollSecret,
      verification_code: verificationCode,
      expires_at: expiresAt,
      expires_at_ms: expiresAtMs,
      ttl_seconds: Math.round(P851_BROWSER_APPROVAL_TTL_MS / 1000),
      qr_payload: qrPayload,
    };
  }

  getBrowserApprovalSummary(transactionId) {
    const now = this.now();
    const entry = this.browserApprovals.get(String(transactionId || ""));
    if (!entry) {
      return { ok: false, status: 404, code: "approval_not_found", error: "Browser approval request not found." };
    }
    if (now >= entry.expires_at_ms && entry.status === "pending") {
      return { ok: false, status: 410, code: "approval_expired", error: "Browser approval request expired." };
    }
    return {
      ok: true,
      transaction_id: entry.transaction_id,
      status: entry.status,
      operation: "browser-approval",
      host_id: entry.host_id,
      host_display_name: this.getHostDisplayName(),
      host_fingerprint: entry.host_fingerprint,
      host_fingerprint_short: formatFingerprintShort(entry.host_fingerprint),
      verification_code: entry.verification_code,
      browser_label: entry.browser_label,
      origin: entry.origin,
      nonce: entry.nonce,
      expires_at_ms: entry.expires_at_ms,
      canonical_approve_payload_template: {
        version: P851_AUTH_CANONICAL_VERSION,
        operation: "browser-approval",
        host_id: entry.host_id,
        host_fingerprint: entry.host_fingerprint,
        transaction_id: entry.transaction_id,
        nonce: entry.nonce,
        expires_at_ms: entry.expires_at_ms,
        extra: {
          decision: "approve",
          verification_code: entry.verification_code,
        },
      },
    };
  }

  decideBrowserApproval({
    transactionId,
    decision,
    credentialId,
    hostId,
    hostFingerprint,
    verificationCode,
    signatureB64,
  }) {
    const now = this.now();
    const localHostId = this.getHostId();
    if (decision !== "approve" && decision !== "decline") {
      return { ok: false, status: 400, code: "invalid_decision", error: "Decision must be approve or decline." };
    }
    const entry = this.browserApprovals.get(String(transactionId || ""));
    if (!entry) {
      return { ok: false, status: 404, code: "approval_not_found", error: "Browser approval request not found." };
    }
    if (now >= entry.expires_at_ms) {
      this.browserApprovals.delete(entry.transaction_id);
      return { ok: false, status: 410, code: "approval_expired", error: "Browser approval request expired." };
    }
    if (entry.status !== "pending") {
      return { ok: false, status: 409, code: "approval_already_decided", error: "Browser approval already decided." };
    }
    if (
      hostId !== localHostId ||
      entry.host_id !== localHostId ||
      !timingSafeStringEqual(hostFingerprint, this.identity.fingerprint)
    ) {
      return { ok: false, status: 403, code: "host_identity_mismatch", error: "Host identity mismatch." };
    }
    if (!timingSafeStringEqual(String(verificationCode || ""), entry.verification_code)) {
      return { ok: false, status: 403, code: "verification_code_mismatch", error: "Verification code mismatch." };
    }

    const device = this.devices.get(String(credentialId || ""));
    if (!device || device.status !== "active" || device.type !== "native_hardware_key") {
      return { ok: false, status: 401, code: "device_not_authorized", error: "Approving device is not authorized or revoked." };
    }

    const canonicalPayload = buildCanonicalAuthPayload({
      operation: "browser-approval",
      hostId: localHostId,
      hostFingerprint: this.identity.fingerprint,
      credentialId: device.credential_id,
      transactionId: entry.transaction_id,
      nonce: entry.nonce,
      expiresAtMs: entry.expires_at_ms,
      extra: {
        decision,
        verification_code: entry.verification_code,
      },
    });
    if (!verifyP256Signature(device.public_key_spki_b64, canonicalPayload, signatureB64)) {
      return { ok: false, status: 401, code: "invalid_signature", error: "Invalid phone approval signature." };
    }

    entry.status = decision === "approve" ? "approved" : "declined";
    entry.decided_by_credential_id = device.credential_id;
    entry.decided_at_ms = now;
    device.last_used_at = new Date(now).toISOString();
    this.#persistAuthorizedDevices();
    return {
      ok: true,
      transaction_id: entry.transaction_id,
      status: entry.status,
      approved_by_credential_id: device.credential_id,
    };
  }

  redeemBrowserApproval({ transactionId, browserPollSecret }) {
    const now = this.now();
    const entry = this.browserApprovals.get(String(transactionId || ""));
    if (!entry) {
      return { ok: false, status: 404, code: "approval_not_found", error: "Browser approval request not found." };
    }
    if (!timingSafeStringEqual(sha256Hex(String(browserPollSecret || "")), entry.browser_poll_secret_hash)) {
      return { ok: false, status: 403, code: "browser_secret_mismatch", error: "Approval belongs to a different browser." };
    }
    if (now >= entry.expires_at_ms) {
      this.browserApprovals.delete(entry.transaction_id);
      return { ok: true, state: "expired" };
    }
    if (entry.status === "pending") {
      return { ok: true, state: "pending", expires_at_ms: entry.expires_at_ms };
    }
    if (entry.status === "declined") {
      this.browserApprovals.delete(entry.transaction_id);
      return { ok: true, state: "declined" };
    }
    if (entry.consumed || entry.status !== "approved") {
      return { ok: false, status: 409, code: "approval_already_redeemed", error: "Browser approval already redeemed." };
    }

    // Atomic single-use redemption!
    entry.consumed = true;
    entry.status = "consumed";
    this.browserApprovals.delete(entry.transaction_id);

    const approver = this.devices.get(String(entry.decided_by_credential_id || ""));
    if (!approver || approver.status !== "active") {
      return { ok: false, status: 401, code: "approver_revoked", error: "Approving device was revoked." };
    }
    return {
      ok: true,
      state: "approved",
      credential_id: approver.credential_id,
      approved_by_credential_id: approver.credential_id,
      browser_label: entry.browser_label,
      device: this.#sanitizeDevice(approver),
    };
  }

  // ── Device Inventory & Immediate Revocation Lineage (§2.5, UAT-08) ──

  #sanitizeDevice(record) {
    return {
      credential_id: record.credential_id,
      type: record.type,
      platform: record.platform,
      hardware_backed: record.hardware_backed === true,
      hardware_attestation_level: record.hardware_attestation_level || null,
      public_key_fingerprint: record.public_key_fingerprint || null,
      webauthn_rp_id: record.webauthn_rp_id || null,
      webauthn_backup_eligible: record.webauthn_backup_eligible === true,
      webauthn_backup_state: record.webauthn_backup_state === true,
      label: record.label,
      created_at: record.created_at,
      last_used_at: record.last_used_at,
      status: record.status,
      revoked_at: record.revoked_at || null,
    };
  }

  listAuthorizedDevices({ includeRevoked = false, sessionSummaryByCredential = null } = {}) {
    const out = [];
    for (const record of this.devices.values()) {
      if (!includeRevoked && record.status !== "active") continue;
      const summary = sessionSummaryByCredential?.get(record.credential_id) || {
        active_sessions: 0,
        derived_browser_sessions: [],
      };
      out.push({
        ...this.#sanitizeDevice(record),
        active_session_count: summary.active_sessions,
        approved_browser_session_count: summary.derived_browser_sessions.length,
        derived_browser_sessions: summary.derived_browser_sessions,
      });
    }
    return out;
  }

  getActiveDevice(credentialId) {
    const record = this.devices.get(String(credentialId || ""));
    if (!record || record.status !== "active") return null;
    return this.#sanitizeDevice(record);
  }

  revokeDevice(credentialId) {
    const now = this.now();
    const record = this.devices.get(String(credentialId || ""));
    if (!record) {
      return { ok: false, status: 404, code: "device_not_found", error: "Authorized device not found." };
    }
    const alreadyRevoked = record.status === "revoked";
    if (!alreadyRevoked) {
      record.status = "revoked";
      record.revoked_at = new Date(now).toISOString();
      this.#persistAuthorizedDevices();
    }

    // Purge ALL pending challenges, browser approvals, and Custom Address handoffs linked to this credential!
    let cancelledChallenges = 0;
    for (const [id, ch] of [...this.challenges.entries()]) {
      if (ch.credential_id === record.credential_id) {
        this.challenges.delete(id);
        cancelledChallenges += 1;
      }
    }
    let cancelledApprovals = 0;
    for (const [id, apr] of [...this.browserApprovals.entries()]) {
      if (apr.decided_by_credential_id === record.credential_id) {
        this.browserApprovals.delete(id);
        cancelledApprovals += 1;
      }
    }
    let cancelledHandoffs = 0;
    for (const [code, h] of [...this.customHandoffCodes.entries()]) {
      if (h.credential_id === record.credential_id) {
        this.customHandoffCodes.delete(code);
        cancelledHandoffs += 1;
      }
    }

    return {
      ok: true,
      already_revoked: alreadyRevoked,
      credential_id: record.credential_id,
      device: this.#sanitizeDevice(record),
      cancelled_challenges: cancelledChallenges,
      cancelled_approvals: cancelledApprovals,
      cancelled_handoffs: cancelledHandoffs,
    };
  }

  hasActivePasskeyForOrigin(policyArgs) {
    const policy = resolveWebAuthnPolicyForOrigin(policyArgs);
    if (!policy.allowed) return false;
    return [...this.devices.values()].some(
      (d) =>
        d.status === "active" &&
        d.type === "webauthn_passkey" &&
        d.webauthn_rp_id === policy.rpId
    );
  }

  hasActiveNativeDevice() {
    return [...this.devices.values()].some(
      (d) => d.status === "active" && d.type === "native_hardware_key"
    );
  }

  #pruneExpiredMemory() {
    const now = this.now();
    for (const [k, v] of this.challenges) {
      if (now >= v.expires_at_ms) this.challenges.delete(k);
    }
    for (const [k, v] of this.enrollments) {
      if (now >= v.expires_at_ms) this.enrollments.delete(k);
    }
    for (const [k, v] of this.webauthnCeremonies) {
      if (now >= v.expires_at_ms) this.webauthnCeremonies.delete(k);
    }
    for (const [k, v] of this.browserApprovals) {
      if (now >= v.expires_at_ms) this.browserApprovals.delete(k);
    }
    for (const [k, v] of this.customHandoffStates) {
      if (now >= v.expires_at_ms) this.customHandoffStates.delete(k);
    }
    for (const [k, v] of this.customHandoffCodes) {
      if (now >= v.expires_at_ms) this.customHandoffCodes.delete(k);
    }
  }
}
