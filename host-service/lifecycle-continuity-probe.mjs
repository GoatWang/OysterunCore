import { hostStoragePath } from "./storage-layout.mjs";
import { request } from "node:http";
import { LIFECYCLE_OPERATION_TIME_LIMIT_MS } from "./lifecycle-operation-limit.mjs";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { continuityFailure, continuityReceiptPath, readContinuity, writeContinuityAtomic } from "./lifecycle-continuity.mjs";

// This grant authenticates one read-only operation observation. It cannot
// authenticate dashboard mutations, Matrix reads, Session control or login.
export const CONTINUITY_PROBE_ENDPOINT = "/admin/lifecycle-qualification";
export function continuityProbeGrantPath(configDir, operationId) {
  return hostStoragePath(configDir, "operation_logs", `continuity-${operationId}.json.probe`);
}

export function createContinuityProbeGrant(configDir, operationId) {
  const path = continuityProbeGrantPath(configDir, operationId);
  if (existsSync(path)) throw continuityFailure("preparation", "probe_exists", "Lifecycle route grant already exists.");
  writeContinuityAtomic(path, {
    operation_id: operationId, token: randomBytes(32).toString("base64url"),
    expires_at: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
  });
}

function parseGrant(bytes) {
  try { return JSON.parse(bytes); }
  catch { throw continuityFailure("route_probe", "invalid_grant", "Lifecycle route grant JSON is invalid."); }
}

function readGrant(configDir, operationId) {
  const path = continuityProbeGrantPath(configDir, operationId);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    throw continuityFailure("route_probe", "private_grant", "Lifecycle route grant must be a private regular file.");
  }
  const grant = parseGrant(readFileSync(path, "utf8"));
  if (grant.operation_id !== operationId || typeof grant.token !== "string" || !Number.isFinite(Date.parse(grant.expires_at)) || Date.parse(grant.expires_at) <= Date.now()) {
    throw continuityFailure("route_probe", "expired_grant", "Lifecycle route grant is missing, expired or mismatched.");
  }
  return grant;
}

// Only an already bound local controller may renew this read-only grant. The
// HTTP verifier never renews it; offline recovery does not need a live Host.
export function ensureContinuityProbeGrant(configDir, operationId) {
  const receipt = readContinuity(continuityReceiptPath(configDir, operationId), operationId);
  if (["CLEANED", "ROLLED_BACK_HEALTHY"].includes(receipt.state)) return;
  const path = continuityProbeGrantPath(configDir, operationId);
  if (existsSync(path)) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw continuityFailure("route_probe", "private_grant", "Lifecycle grant is not a private regular file.");
    const grant = parseGrant(readFileSync(path, "utf8"));
    if (grant.operation_id !== operationId) throw continuityFailure("route_probe", "grant_binding", "Lifecycle grant belongs to a different operation.");
    if (Date.parse(grant.expires_at) > Date.now() + 15 * 60 * 1000) return;
  }
  writeContinuityAtomic(path, { operation_id: operationId, token: randomBytes(32).toString("base64url"),
    expires_at: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() });
}

export function removeContinuityProbeGrant(configDir, operationId) {
  rmSync(continuityProbeGrantPath(configDir, operationId), { force: true });
}

export function verifyContinuityProbeGrant(configDir, operationId, token) {
  try {
    const receipt = readContinuity(continuityReceiptPath(configDir, operationId), operationId);
    if (["CLEANED", "ROLLED_BACK_HEALTHY"].includes(receipt.state)) return false;
    const expected = Buffer.from(readGrant(configDir, operationId).token);
    const actual = Buffer.from(typeof token === "string" ? token : "");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}

// P450: ask the exact new Host to re-attach, once, the original snapshot's
// Sessions that did not come back. Loopback only; the same operation grant.
export const CONTINUITY_REATTACH_ENDPOINT = "/admin/lifecycle-reattach";
export async function requestContinuityReattach({ configDir, operationId, origin, timeoutMs = LIFECYCLE_OPERATION_TIME_LIMIT_MS }) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw continuityFailure("reattach", "bounded_origin", "Session re-attach requires the retained loopback Host.");
  }
  url.pathname = CONTINUITY_REATTACH_ENDPOINT;
  url.searchParams.set("operation_id", operationId);
  const token = readGrant(configDir, operationId).token;
  // The Host sends the receipt only when final. Node fetch's own headers
  // timeout can fire earlier than the operation deadline on a long restore.
  const response = await new Promise((resolve, reject) => {
    const req = request(url, { method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }, resolve);
    req.on("error", reject);
    req.end();
  });
  response.setEncoding("utf8");
  let data = "";
  for await (const chunk of response) data += chunk;
  let body;
  try { body = JSON.parse(data); } catch { /* report the HTTP status below */ }
  if (response.statusCode !== 200 || body?.operation_id !== operationId || !body.reattach) {
    throw continuityFailure("reattach", "reattach_request", String(body?.error || `Session re-attach returned HTTP ${response.statusCode}.`));
  }
  return body.reattach;
}

export async function fetchContinuityObservation({ configDir, operationId, origin, timeoutMs = 10_000 }) {
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw continuityFailure("route_probe", "bounded_origin", "Lifecycle observation requires the retained HTTPS or loopback origin.");
  }
  const nonce = randomUUID();
  url.pathname = CONTINUITY_PROBE_ENDPOINT;
  url.searchParams.set("operation_id", operationId);
  url.searchParams.set("nonce", nonce);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${readGrant(configDir, operationId).token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs), redirect: "error", cache: "no-store",
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    if (failure?.operation_id === operationId && failure.request_nonce === nonce &&
        typeof failure.lifecycle_diagnostic?.stage === "string" && typeof failure.lifecycle_diagnostic?.check === "string") {
      throw continuityFailure(failure.lifecycle_diagnostic.stage, failure.lifecycle_diagnostic.check,
        String(failure.error || "Bound lifecycle observation failed."));
    }
    throw continuityFailure("route_probe", "http_status", `Lifecycle observation returned HTTP ${response.status}.`);
  }
  const observed = await response.json();
  if (observed.operation_id !== operationId || observed.request_nonce !== nonce) {
    throw continuityFailure("route_probe", "response_binding", "Lifecycle observation is stale or belongs to a different operation.");
  }
  return {
    ...observed,
    route: { origin, device_id: observed.host.device_id, operation_id: operationId,
      authenticated: true, authentication: "operation_read_only_grant", http_status: response.status },
  };
}
