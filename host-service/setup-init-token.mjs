import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeAtomicJsonFile } from "./atomic-file.mjs";

export const SETUP_INIT_TOKEN_SCHEMA = "oysterun.setup_init_token.v1";
export const DEFAULT_SETUP_INIT_TOKEN_TTL_MS = 30 * 60 * 1000;

export function getSetupInitTokenPath(configDir) {
  return join(configDir, "state", "setup-init-token.json");
}

export function hashSetupInitToken(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function safeHashEqual(leftHex, rightHex) {
  if (typeof leftHex !== "string" || typeof rightHex !== "string") return false;
  if (!/^[a-f0-9]{64}$/.test(leftHex) || !/^[a-f0-9]{64}$/.test(rightHex)) return false;
  return timingSafeEqual(Buffer.from(leftHex, "hex"), Buffer.from(rightHex, "hex"));
}

function readRecord(configDir) {
  const filePath = getSetupInitTokenPath(configDir);
  if (!existsSync(filePath)) return null;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) return null;
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || parsed.schema !== SETUP_INIT_TOKEN_SCHEMA) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function issueSetupInitToken({
  configDir,
  now = Date.now(),
  ttlMs = DEFAULT_SETUP_INIT_TOKEN_TTL_MS,
} = {}) {
  if (!configDir) throw new Error("setup init token configDir is required");
  const filePath = getSetupInitTokenPath(configDir);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  const record = {
    schema: SETUP_INIT_TOKEN_SCHEMA,
    token_hash: hashSetupInitToken(token),
    created_at_ms: now,
    expires_at_ms: now + ttlMs,
    consumed_at_ms: null,
  };
  writeAtomicJsonFile(filePath, record);
  return { token, expires_at_ms: record.expires_at_ms, path: filePath };
}

export function verifySetupInitToken({ configDir, token, now = Date.now() } = {}) {
  if (!configDir || typeof token !== "string" || !token.trim()) {
    return { ok: false, reason: "missing_token" };
  }
  const record = readRecord(configDir);
  if (!record) return { ok: false, reason: "no_active_token" };
  if (record.consumed_at_ms !== null) return { ok: false, reason: "token_consumed" };
  if (!Number.isInteger(record.expires_at_ms) || now >= record.expires_at_ms) {
    return { ok: false, reason: "token_expired" };
  }
  const presentedHash = hashSetupInitToken(token.trim());
  if (!safeHashEqual(presentedHash, record.token_hash)) {
    return { ok: false, reason: "token_mismatch" };
  }
  return { ok: true, expires_at_ms: record.expires_at_ms };
}

export function consumeSetupInitToken({ configDir, token, now = Date.now() } = {}) {
  const checked = verifySetupInitToken({ configDir, token, now });
  if (!checked.ok) return checked;
  const filePath = getSetupInitTokenPath(configDir);
  const record = readRecord(configDir);
  if (record) {
    writeAtomicJsonFile(filePath, {
      ...record,
      consumed_at_ms: now,
    });
  }
  return { ok: true, consumed_at_ms: now };
}

export function clearSetupInitToken({ configDir } = {}) {
  if (!configDir) return;
  rmSync(getSetupInitTokenPath(configDir), { force: true });
}
