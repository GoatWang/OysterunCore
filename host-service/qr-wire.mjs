/**
 * P908: Shared compact QR wire projection, lossless ASCII JSON serialization,
 * and ECC-L QR matrix / vector SVG generation.
 *
 * Shared by host-service/server.mjs, host-service/cli-account-bind.mjs,
 * host-service/cli-self-hosted.mjs, and host-service/terminal-qr.mjs so that
 * web SVG and terminal QR output always encode identical compact wire text.
 */

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const QRCode = require("qrcode-terminal/vendor/QRCode");
const QRErrorCorrectLevel = require("qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel");

export const QR_MAX_V40_L_BYTES = 2953;
export const QR_QUIET_ZONE_MODULES = 4;
export const OYSTERUN_DOWNLOAD_QR_URL = "https://oysterun.com/download";

const CLOUD_PUSH_REQUIRED_KEYS = [
  "host_id",
  "notification_registration_token",
  "purpose",
  "cloud_api_url",
  "cloud_api_stage",
  "expires_at",
];

function cleanNonEmptyString(value) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Single-pass lossless ASCII JSON serialization.
 * Escapes every code unit >= 0x7f (including CJK and UTF-16 surrogate pairs)
 * to \uXXXX so QR8bitByte never truncates non-ASCII code units.
 */
export function serializeQrJsonAscii(record) {
  if (record === undefined) {
    throw new Error("QR payload record is required.");
  }
  const json = JSON.stringify(record);
  if (typeof json !== "string") {
    throw new Error("QR payload could not be serialized to JSON.");
  }
  return json.replace(
    /[\u007f-\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

/**
 * Build an ECC-L QR matrix and fail closed without leaking payload/secrets
 * if the text exceeds QR Version 40-L capacity.
 */
export function createQrMatrix(text) {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error("QR payload text must be a non-empty string.");
  }
  const byteLength = Buffer.byteLength(text, "utf8");
  if (byteLength > QR_MAX_V40_L_BYTES) {
    const err = new Error(
      `QR payload exceeds maximum QR Version 40-L capacity (${byteLength} > ${QR_MAX_V40_L_BYTES} bytes).`
    );
    err.code = "QR_PAYLOAD_OVERFLOW";
    throw err;
  }
  try {
    const qr = new QRCode(-1, QRErrorCorrectLevel.L);
    qr.addData(text);
    qr.make();
    const moduleCount = qr.getModuleCount();
    const qrVersion = Math.round((moduleCount - 17) / 4);
    return {
      qr,
      moduleCount,
      qrVersion,
      byteLength,
      isDark: (row, col) => qr.isDark(row, col),
    };
  } catch {
    // Never include raw QR text or secrets in thrown error diagnostics.
    const err = new Error(
      `QR payload could not be encoded within QR Version 40-L capacity (${byteLength} bytes).`
    );
    err.code = "QR_PAYLOAD_OVERFLOW";
    throw err;
  }
}

/**
 * Render a pure vector white-background crispEdges SVG data URI with a
 * 4-module white quiet zone on all 4 sides.
 */
export function buildQrSvgDataUriFromText(text) {
  const { moduleCount, isDark } = createQrMatrix(text);
  const quietZone = QR_QUIET_ZONE_MODULES;
  const size = moduleCount + quietZone * 2;
  const cells = [];
  for (let row = 0; row < moduleCount; row += 1) {
    for (let col = 0; col < moduleCount; col += 1) {
      if (!isDark(row, col)) continue;
      cells.push(
        `<rect x="${col + quietZone}" y="${row + quietZone}" width="1" height="1"/>`
      );
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><g fill="#000">${cells.join("")}</g></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

function projectCloudPush(rawCloudPush) {
  if (rawCloudPush === undefined || rawCloudPush === null) return null;
  if (!isPlainObject(rawCloudPush)) {
    throw new Error("Invalid cloud_push field in pairing QR payload.");
  }
  const out = {};
  for (const key of CLOUD_PUSH_REQUIRED_KEYS) {
    const val = cleanNonEmptyString(rawCloudPush[key]);
    if (!val) {
      throw new Error(`Incomplete cloud_push field (${key}) in pairing QR payload.`);
    }
    out[key] = val;
  }
  return out;
}

/**
 * P908 §3.2: Compact allowlist projection for oysterun_device_pair v2.
 * Strips local_host_id, device_id, host_display_name, custom_host_url while
 * preserving full host URL scheme/port, target_kind, allow_device_key,
 * optional valid 6-field cloud_push, and enrollment credentials.
 */
export function projectDevicePairV2Qr(payload) {
  if (!isPlainObject(payload)) {
    throw new Error("Device pair QR payload must be an object.");
  }
  if (payload.type !== "oysterun_device_pair" || payload.version !== 2) {
    throw new Error("Expected oysterun_device_pair v2 payload.");
  }
  const h = cleanNonEmptyString(payload.host_id ?? payload.h);
  const hostFingerprint = cleanNonEmptyString(payload.host_fingerprint);
  const u = cleanNonEmptyString(payload.host_url ?? payload.u);
  const targetKind = cleanNonEmptyString(payload.target_kind);
  const enrollmentId = cleanNonEmptyString(payload.enrollment_id);
  const enrollmentSecret = cleanNonEmptyString(payload.enrollment_secret);
  const expiresAt = cleanNonEmptyString(payload.expires_at);
  if (!h || !hostFingerprint || !u || !targetKind || !enrollmentId || !enrollmentSecret || !expiresAt) {
    throw new Error("Missing required field in oysterun_device_pair v2 payload.");
  }
  if (typeof payload.allow_device_key !== "boolean") {
    throw new Error("allow_device_key must be a boolean in oysterun_device_pair v2 payload.");
  }
  const cloudPush = projectCloudPush(payload.cloud_push);
  const projected = {
    version: 2,
    type: "oysterun_device_pair",
    h,
    host_fingerprint: hostFingerprint,
    u,
    target_kind: targetKind,
    allow_device_key: payload.allow_device_key,
    ...(cloudPush ? { cloud_push: cloudPush } : {}),
    enrollment_id: enrollmentId,
    enrollment_secret: enrollmentSecret,
    expires_at: expiresAt,
  };
  return projected;
}

/**
 * P908 §3.2 & §5.2 Note #4: Compact allowlist projection for oysterun_account_bind v2.
 * Removes duplicate inner local_enrollment.host_fingerprint & allow_device_key,
 * strictly validates consistency whenever both outer & inner are present, never
 * folds conflicts or non-booleans to true, and never silently upgrades v1 to v2.
 */
export function projectAccountBindV2Qr(payload, { allowMinimalCliFixture = false } = {}) {
  if (!isPlainObject(payload)) {
    throw new Error("Account bind QR payload must be an object.");
  }
  if (payload.type !== "oysterun_account_bind") {
    throw new Error("Expected oysterun_account_bind payload.");
  }
  if (payload.version !== 2) {
    throw new Error("Refusing to project non-v2 account bind payload as v2.");
  }
  const bindCode = cleanNonEmptyString(payload.bind_code);
  const hostId = cleanNonEmptyString(payload.host_id);
  const hostDisplayName = cleanNonEmptyString(payload.host_display_name);
  const expiresAt = cleanNonEmptyString(payload.expires_at);
  if (!bindCode || !hostId) {
    throw new Error("Missing bind_code or host_id in oysterun_account_bind v2 payload.");
  }
  if (!allowMinimalCliFixture && (!hostDisplayName || !expiresAt)) {
    throw new Error("Missing host_display_name or expires_at in oysterun_account_bind v2 payload.");
  }
  const inner = payload.local_enrollment;
  if (!isPlainObject(inner)) {
    throw new Error("Missing local_enrollment in oysterun_account_bind v2 payload.");
  }
  const enrollmentId = cleanNonEmptyString(inner.enrollment_id);
  const enrollmentSecret = cleanNonEmptyString(inner.enrollment_secret);
  const innerExpiresAt = cleanNonEmptyString(inner.expires_at);
  if (!enrollmentId || !enrollmentSecret) {
    throw new Error("Missing enrollment_id or enrollment_secret in local_enrollment.");
  }
  if (!allowMinimalCliFixture && !innerExpiresAt) {
    throw new Error("Missing expires_at in local_enrollment.");
  }

  // Validate outer vs inner host_fingerprint consistency.
  const hasOuterFp = payload.host_fingerprint !== undefined && payload.host_fingerprint !== null;
  const hasInnerFp = inner.host_fingerprint !== undefined && inner.host_fingerprint !== null;
  const outerFp = cleanNonEmptyString(payload.host_fingerprint);
  const innerFp = cleanNonEmptyString(inner.host_fingerprint);
  if (hasOuterFp && !outerFp) {
    throw new Error("Invalid outer host_fingerprint in oysterun_account_bind v2 payload.");
  }
  if (hasInnerFp && !innerFp) {
    throw new Error("Invalid inner host_fingerprint in oysterun_account_bind v2 payload.");
  }
  if (outerFp && innerFp && outerFp !== innerFp) {
    throw new Error("Conflicting outer and inner host_fingerprint in oysterun_account_bind v2 payload.");
  }
  const resolvedFp = outerFp || (allowMinimalCliFixture ? innerFp : "");
  if (!resolvedFp) {
    throw new Error("Missing host_fingerprint in oysterun_account_bind v2 payload.");
  }

  // Validate outer vs inner allow_device_key consistency (never fold conflicts or non-booleans to true).
  const hasOuterAllow = payload.allow_device_key !== undefined;
  const hasInnerAllow = inner.allow_device_key !== undefined;
  if (hasOuterAllow && typeof payload.allow_device_key !== "boolean") {
    throw new Error("Outer allow_device_key must be a boolean.");
  }
  if (hasInnerAllow && typeof inner.allow_device_key !== "boolean") {
    throw new Error("Inner allow_device_key must be a boolean.");
  }
  if (hasOuterAllow && hasInnerAllow && payload.allow_device_key !== inner.allow_device_key) {
    throw new Error("Conflicting outer and inner allow_device_key in oysterun_account_bind v2 payload.");
  }
  const resolvedAllow = hasOuterAllow
    ? payload.allow_device_key
    : hasInnerAllow
      ? inner.allow_device_key
      : undefined;
  if (!allowMinimalCliFixture && typeof resolvedAllow !== "boolean") {
    throw new Error("Missing boolean allow_device_key in oysterun_account_bind v2 payload.");
  }

  const projected = {
    type: "oysterun_account_bind",
    version: 2,
    bind_code: bindCode,
    host_id: hostId,
    ...(hostDisplayName ? { host_display_name: hostDisplayName } : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    host_fingerprint: resolvedFp,
    ...(typeof resolvedAllow === "boolean" ? { allow_device_key: resolvedAllow } : {}),
    local_enrollment: {
      enrollment_id: enrollmentId,
      enrollment_secret: enrollmentSecret,
      ...(innerExpiresAt ? { expires_at: innerExpiresAt } : {}),
    },
  };
  return projected;
}

/**
 * P908 §3.2: Compact allowlist projection for oysterun_browser_approval v2 SVG.
 * Never includes browser_poll_secret.
 */
export function projectBrowserApprovalV2Qr(payload) {
  if (!isPlainObject(payload)) {
    throw new Error("Browser approval QR payload must be an object.");
  }
  if (payload.type !== "oysterun_browser_approval" || payload.version !== 2) {
    throw new Error("Expected oysterun_browser_approval v2 payload.");
  }
  const h = cleanNonEmptyString(payload.host_id ?? payload.h);
  const u = cleanNonEmptyString(payload.host_url ?? payload.u);
  const approvalId = cleanNonEmptyString(payload.transaction_id ?? payload.approval_id);
  if (!h || !u || !approvalId) {
    throw new Error("Missing required field in oysterun_browser_approval v2 payload.");
  }
  return {
    version: 2,
    type: "oysterun_browser_approval",
    h,
    u,
    approval_id: approvalId,
  };
}

/**
 * Project (when applicable), serialize to lossless ASCII JSON, and verify V40-L capacity.
 */
export function encodeQrWirePayload(input, { allowMinimalCliFixture = false } = {}) {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) {
      throw new Error("QR string payload must be non-empty.");
    }
    createQrMatrix(trimmed);
    return trimmed;
  }
  if (!isPlainObject(input)) {
    throw new Error("QR payload must be a string or object.");
  }

  let wireObject;
  if (input.type === "oysterun_device_pair") {
    wireObject = projectDevicePairV2Qr(input);
  } else if (input.type === "oysterun_account_bind") {
    if (input.version === 2) {
      wireObject = projectAccountBindV2Qr(input, { allowMinimalCliFixture });
    } else {
      // Never silently upgrade v1 account bind payloads to v2.
      const bindCode = cleanNonEmptyString(input.bind_code);
      const hostId = cleanNonEmptyString(input.host_id);
      if (!bindCode || !hostId) {
        throw new Error("Missing bind_code or host_id in oysterun_account_bind v1 payload.");
      }
      const hostDisplayName = cleanNonEmptyString(input.host_display_name);
      const expiresAt = cleanNonEmptyString(input.expires_at);
      wireObject = {
        type: "oysterun_account_bind",
        ...(input.version !== undefined ? { version: input.version } : {}),
        bind_code: bindCode,
        host_id: hostId,
        ...(hostDisplayName ? { host_display_name: hostDisplayName } : {}),
        ...(expiresAt ? { expires_at: expiresAt } : {}),
      };
    }
  } else if (input.type === "oysterun_browser_approval") {
    wireObject = projectBrowserApprovalV2Qr(input);
  } else {
    // Legacy odh1 / compact direct-login payloads keep their exact keys with lossless ASCII escaping.
    wireObject = input;
  }

  const text = serializeQrJsonAscii(wireObject);
  createQrMatrix(text);
  return text;
}
