/**
 * P699-B Host-side Oysterun Account binding helpers & Q10=A2 website sharing gate.
 *
 * Local cloud_identity.json stores ONLY non-secret summary fields:
 *   bound_provider, bound_email_display, claimed_at, bound_user_id
 * Never stores OAuth client secrets, access tokens, or refresh tokens.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  HOST_ADVERTISED_CAPABILITIES,
  HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN,
} from "./host-capabilities.mjs";
import {
  CLOUD_BACKEND_STAGE_QUERY_PARAM,
  PRODUCT_CLOUD_BACKEND_STAGE,
  buildCloudApiUrl,
  clearAccountBindingSummary,
  ensureCloudRegistrationRequest,
  getDefaultHostDisplayName,
  readAccountBindingSummary,
  readCloudIdentity,
  readConfig,
  readRawConfigSource,
  resolveCloudBackendStage,
  resolveCloudBackendUrl,
  writeAccountBindingSummary,
  writeConfig,
} from "./config.mjs";
import { assertCloudDestinationSafe, CloudIsolationGuardError } from "./connectivity/cloud-isolation-guard.mjs";
import { resolveTaskEnvironmentRegistrationBinding, TaskEnrollmentError } from "./task-enrollment.mjs";
import { readSelfHostedConfig } from "./self-hosted.mjs";

export const ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_CODE =
  "account_required_for_website_sharing";
export const ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_MESSAGE =
  "Account binding is required to share websites with password or public access. Bind an Apple or Google account in Host Preferences → Account first.";
export const APP_ACCOUNT_BIND_RETURN_URL = "oysterun://account-bind";

export const REMOTE_REVOCATION_ERROR_CODES = Object.freeze(
  new Set([
    "account_required_for_managed_tunnel",
    "verified_account_binding_required",
    "account_not_active",
    "account_suspended",
    "host_abuse_suspended",
    "host_deprovisioned",
    "connectivity_route_suspended",
    "connectivity_credential_revoked",
  ])
);

export function isRemoteRevocationErrorCode(code) {
  const normalized = normalizeString(code);
  return Boolean(normalized && REMOTE_REVOCATION_ERROR_CODES.has(normalized));
}

const GENERIC_HTTP_ERROR_CODE_RE = /^http_\d{3}$/i;

export function extractCloudErrorCode(response, payload = null) {
  const headerCode = normalizeString(response?.headers?.get?.("x-oysterun-error-code"));
  if (headerCode && !GENERIC_HTTP_ERROR_CODE_RE.test(headerCode)) {
    return headerCode;
  }
  const direct =
    normalizeString(payload?.error_code) ||
    normalizeString(payload?.code) ||
    normalizeString(payload?.error?.code) ||
    normalizeString(payload?.error?.error_code);
  if (direct) return direct;
  const detail = payload?.detail;
  if (detail && typeof detail === "object") {
    const nested = normalizeString(detail.error_code) || normalizeString(detail.code);
    if (nested) return nested;
  }
  if (typeof detail === "string" && /^[a-z0-9_]{1,64}$/i.test(detail.trim())) {
    return detail.trim();
  }
  return headerCode || null;
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function guardedCloudFetch(
  fetchFn,
  url,
  init,
  backendUrl = null,
  source = "host_account_binding"
) {
  await assertCloudDestinationSafe({
    url,
    effectiveBackendUrl: backendUrl,
    source,
  });
  return fetchFn(url, init);
}

function buildCloudUrl(backendUrl, path, stage) {
  const base = String(backendUrl || "").replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${base}${normalizedPath}`);
  if (stage && stage !== PRODUCT_CLOUD_BACKEND_STAGE) {
    url.searchParams.set(CLOUD_BACKEND_STAGE_QUERY_PARAM, stage);
  }
  return url.toString();
}

export function createHostAccountError(code, message, httpStatus = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.error_code = code;
  err.httpStatus = httpStatus;
  Object.assign(err, extra);
  return err;
}

export function resolveHostAccountCloudContext({ config = readConfig(), cloudIdentity = readCloudIdentity() } = {}) {
  const hostId = normalizeString(cloudIdentity?.host_id) || normalizeString(cloudIdentity?.device_id);
  const deviceToken =
    normalizeString(cloudIdentity?.host_credential) ||
    normalizeString(cloudIdentity?.device_token);
  const backendUrl = resolveCloudBackendUrl(config);
  const stage = resolveCloudBackendStage(config);
  return { hostId, deviceToken, backendUrl, stage };
}

function normalizeReturnOrigin(rawOrigin) {
  const value = normalizeString(rawOrigin);
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildHostAccountReturnUrl({
  returnOrigin = null,
  returnUrl = null,
  clientKind = null,
  omitReturnUrl = false,
  managedEndpoint = null,
  localUrl = null,
} = {}) {
  const normalizedClientKind = normalizeString(clientKind)?.toLowerCase() || null;
  if (omitReturnUrl === true || normalizedClientKind === "cli") {
    return null;
  }
  const normalizedReturnUrl = normalizeString(returnUrl);
  if (normalizedClientKind === "app" || normalizedReturnUrl === APP_ACCOUNT_BIND_RETURN_URL) {
    if (normalizedReturnUrl && normalizedReturnUrl !== APP_ACCOUNT_BIND_RETURN_URL) {
      throw createHostAccountError(
        "invalid_return_url",
        "Unsupported app return URL for Host account binding.",
        400
      );
    }
    return APP_ACCOUNT_BIND_RETURN_URL;
  }
  if (normalizedReturnUrl && /^oysterun:/i.test(normalizedReturnUrl)) {
    throw createHostAccountError(
      "invalid_return_url",
      "Unsupported app return URL for Host account binding.",
      400
    );
  }
  const origin =
    normalizeReturnOrigin(returnOrigin) ||
    normalizeReturnOrigin(managedEndpoint) ||
    normalizeReturnOrigin(localUrl);
  if (!origin) return null;
  return `${origin}/app/settings?account_bind_return=1`;
}

function parseStrictCloudJsonObject(rawText) {
  const trimmed = typeof rawText === "string" ? rawText.trim() : "";
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function parseCloudJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { detail: text };
  }
}

function extractCloudError(payload, fallbackMessage, response = null) {
  const headerCode = extractCloudErrorCode(response, payload);
  const detail = payload?.detail;
  if (detail && typeof detail === "object") {
    return {
      code: headerCode || normalizeString(detail.error_code) || "cloud_request_failed",
      message: normalizeString(detail.message) || fallbackMessage,
      extra: detail,
    };
  }
  if (typeof detail === "string" && detail.trim()) {
    return { code: headerCode || detail.trim(), message: detail.trim(), extra: {} };
  }
  return { code: headerCode || "cloud_request_failed", message: fallbackMessage, extra: {} };
}

export async function ensureLocalCloudDeviceRegistration({
  config = undefined,
  fetchFn = globalThis.fetch,
  timeoutMs = HOST_ACCOUNT_SYNC_TIMEOUT_MS,
} = {}) {
  const resolvedConfig = config ?? readConfig();
  const rawConfig = config === undefined ? readRawConfigSource() : null;
  const ctx = resolveHostAccountCloudContext({ config: resolvedConfig });
  if (ctx.hostId && ctx.deviceToken) {
    return { registered: false, reused: true, host_id: ctx.hostId };
  }
  if (!ctx.backendUrl) {
    throw createHostAccountError(
      "cloud_backend_missing",
      "Oysterun Cloud backend URL is not configured.",
      400
    );
  }
  const taskBinding = resolveTaskEnvironmentRegistrationBinding({
    config: resolvedConfig,
    rawConfig,
    env: process.env,
  });
  const registrationRequest = ensureCloudRegistrationRequest();
  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      buildCloudApiUrl(ctx.backendUrl, "/api/device/register", ctx.stage),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_type: "macmini",
          display_name: normalizeString(resolvedConfig.display_name) || getDefaultHostDisplayName(),
          app_version: "0.1.0",
          connection_mode: "local",
          local_service_port: Number(resolvedConfig.port) || 8802,
          capabilities: HOST_ADVERTISED_CAPABILITIES,
          ...taskBinding,
          ...registrationRequest,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
  } catch (err) {
    if (err instanceof CloudIsolationGuardError || err instanceof TaskEnrollmentError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to register this Host: ${err?.message || err}`,
      503
    );
  }

  const data = await parseCloudJson(response);
  if (!response.ok) {
    const parsed = extractCloudError(
      data,
      `Cloud rejected device registration (HTTP ${response.status}).`,
      response
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  const hostId = normalizeString(data.host_id) || normalizeString(data.device_id);
  const hostCredential = normalizeString(data.host_credential) || normalizeString(data.device_token);
  if (!hostId || !hostCredential) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud registration response is missing host credentials.",
      502
    );
  }

  writeConfig({
    host_id: hostId,
    host_credential: hostCredential,
    device_id: hostId,
    device_token: hostCredential,
    device_signing_public_key: data.device_signing_public_key || null,
    device_signing_kid: data.device_signing_kid || null,
    cloud_public_key: data.device_signing_public_key || null,
    cloud_registration_state: "registered",
    registration_request_id: null,
    registration_request_credential: null,
    backend_url: ctx.backendUrl,
    registered_at: new Date().toISOString(),
  });
  return { registered: true, reused: false, host_id: hostId };
}

export async function startHostAccountBinding({
  returnOrigin = null,
  returnUrl = null,
  clientKind = null,
  omitReturnUrl = false,
  managedEndpoint = null,
  localUrl = null,
  qrOnly = false,
  fetchFn = globalThis.fetch,
} = {}) {
  const config = readConfig();
  const ctx = resolveHostAccountCloudContext({ config });
  if (!ctx.hostId || !ctx.deviceToken) {
    throw createHostAccountError(
      "host_cloud_registration_required",
      "This Host is not registered with Oysterun Cloud yet. Complete Cloud registration before binding an account.",
      409
    );
  }
  const normalizedClientKind = normalizeString(clientKind)?.toLowerCase() || null;
  const isCliBind = omitReturnUrl === true || normalizedClientKind === "cli";
  const resolvedReturnUrl = buildHostAccountReturnUrl({
    returnOrigin,
    returnUrl,
    clientKind,
    omitReturnUrl,
    managedEndpoint: managedEndpoint || config.managed_endpoint,
    localUrl,
  });
  const hostUrl = isCliBind
    ? normalizeString(managedEndpoint || config.managed_endpoint)
    : normalizeString(managedEndpoint || config.managed_endpoint || localUrl);
  const hostDisplayName =
    normalizeString(config.display_name) || getDefaultHostDisplayName();

  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      buildCloudUrl(ctx.backendUrl, "/v1/account/bind-code", ctx.stage),
      {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ctx.deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        host_display_name: hostDisplayName,
        host_url: hostUrl,
        return_url: resolvedReturnUrl,
      }),
    });
  } catch (err) {
    if (err instanceof CloudIsolationGuardError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to start account binding: ${err?.message || err}`,
      503
    );
  }

  const payload = await parseCloudJson(response);
  if (!response.ok) {
    const parsed = extractCloudError(
      payload,
      `Cloud rejected bind-code request (HTTP ${response.status}).`,
      response
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  const loginUrl = normalizeString(payload.login_url);
  const bindCode = normalizeString(payload.bind_code) || normalizeString(payload?.qr_payload?.bind_code);
  const resolvedHostId = normalizeString(payload.host_id) || ctx.hostId;
  const resolvedDisplayName =
    normalizeString(payload.host_display_name) ||
    normalizeString(payload?.qr_payload?.host_display_name) ||
    hostDisplayName;
  const expiresAt = normalizeString(payload.expires_at) || normalizeString(payload?.qr_payload?.expires_at);
  const expiresInSeconds = Number(payload.expires_in_seconds) || 600;

  if (!qrOnly && !loginUrl) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud did not return a login URL for Host binding.",
      502
    );
  }
  if ((qrOnly || isCliBind) && !bindCode) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud did not return a bind code for Phone QR pairing.",
      502
    );
  }

  // P849 §2.1: Binding QR payload MUST NOT contain Tunnel URL, Host password, or long-lived secret.
  const qrPayload = bindCode
    ? {
        type: "oysterun_account_bind",
        version: 1,
        bind_code: bindCode,
        host_id: resolvedHostId,
        host_display_name: resolvedDisplayName,
        expires_at: expiresAt,
      }
    : null;

  return {
    bind_code: bindCode,
    login_url: loginUrl,
    host_id: resolvedHostId,
    host_display_name: resolvedDisplayName,
    expires_at: expiresAt,
    expires_in_seconds: expiresInSeconds,
    return_url: resolvedReturnUrl,
    qr_payload: qrPayload,
  };
}

export async function pollHostBindCodeStatus({
  bindCode,
  fetchFn = globalThis.fetch,
  timeoutMs = HOST_ACCOUNT_SYNC_TIMEOUT_MS,
  shouldAbortCommit = null,
} = {}) {
  const normalizedCode = normalizeString(bindCode);
  if (!normalizedCode) {
    throw createHostAccountError("bind_code_missing", "bind_code is required.", 400);
  }
  const ctx = resolveHostAccountCloudContext();
  if (!ctx.hostId || !ctx.deviceToken) {
    throw createHostAccountError(
      "host_cloud_registration_required",
      "This Host is not registered with Oysterun Cloud yet.",
      409
    );
  }

  const before = readAccountBindingSummary();
  const statusUrl = new URL(
    buildCloudUrl(ctx.backendUrl, "/v1/account/bind-code/status", ctx.stage)
  );
  statusUrl.searchParams.set("bind_code", normalizedCode);

  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      statusUrl.toString(),
      {
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.deviceToken}`,
        [HOST_BINDING_ELIGIBILITY_AWARE_HEADER]: "1",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof CloudIsolationGuardError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to check binding status: ${err?.message || err}`,
      503
    );
  }

  const payload = await parseCloudJson(response);
  if (!response.ok) {
    const parsed = extractCloudError(
      payload,
      `Cloud rejected bind-code status poll (HTTP ${response.status}).`,
      response
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  const status = normalizeString(payload.status) || "pending";
  let account = before;
  let ownerChangedOnRebind = payload.owner_changed_on_rebind === true;

  // P901 H05: Before persisting ANY binding summary or owner-epoch side effects,
  // re-verify that this bind_code flow has NOT been cancelled while the HTTP poll was in flight.
  if (typeof shouldAbortCommit === "function" && (await shouldAbortCommit())) {
    return {
      status: "cancelled",
      host_id: normalizeString(payload.host_id) || ctx.hostId,
      expires_at: normalizeString(payload.expires_at),
      bound: false,
      bound_provider: null,
      bound_email_display: null,
      bound_user_id: null,
      claimed_at: null,
      owner_changed_on_rebind: false,
      aborted_after_cancel: true,
      account: before,
    };
  }

  if (
    status === "bound" &&
    payload.bound === true &&
    payload.bound_user_id &&
    payload.bound_provider
  ) {
    if (before.bound_user_id && before.bound_user_id !== payload.bound_user_id) {
      ownerChangedOnRebind = true;
    }
    const epochSync = syncAccountOwnerEpochOnBind({
      boundUserId: payload.bound_user_id,
      claimedAt: payload.claimed_at || null,
      ownerChangedOnRebind,
      wasPreviouslyBound: before.bound === true,
    });
    ownerChangedOnRebind = epochSync.ownerChanged === true;
    account = writeAccountBindingSummary({
      bound_provider: payload.bound_provider,
      bound_email_display: payload.bound_email_display || null,
      claimed_at: payload.claimed_at || null,
      bound_user_id: payload.bound_user_id,
    });
  }

  return {
    status,
    host_id: normalizeString(payload.host_id) || ctx.hostId,
    expires_at: normalizeString(payload.expires_at),
    bound: payload.bound === true,
    bound_provider: normalizeString(payload.bound_provider),
    bound_email_display: normalizeString(payload.bound_email_display),
    bound_user_id: normalizeString(payload.bound_user_id),
    claimed_at: normalizeString(payload.claimed_at),
    owner_changed_on_rebind: ownerChangedOnRebind,
    account,
  };
}

export async function cancelHostAccountBind({
  bindCode,
  fetchFn = globalThis.fetch,
  timeoutMs = HOST_ACCOUNT_SYNC_TIMEOUT_MS,
} = {}) {
  const normalizedCode = normalizeString(bindCode);
  if (!normalizedCode) {
    throw createHostAccountError("bind_code_missing", "bind_code is required.", 400);
  }
  const ctx = resolveHostAccountCloudContext();
  if (!ctx.hostId || !ctx.deviceToken) {
    throw createHostAccountError(
      "host_cloud_registration_required",
      "This Host is not registered with Oysterun Cloud yet.",
      409
    );
  }

  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      buildCloudUrl(ctx.backendUrl, "/v1/account/bind/cancel", ctx.stage),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ctx.deviceToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ bind_code: normalizedCode }),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
  } catch (err) {
    if (err instanceof CloudIsolationGuardError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to cancel the binding QR code: ${err?.message || err}`,
      503
    );
  }

  const payload = await parseCloudJson(response);
  if (!response.ok) {
    const parsed = extractCloudError(
      payload,
      `Cloud rejected bind cancel request (HTTP ${response.status}).`,
      response
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  // P901 H04: Require explicit Cloud confirmation (status === "cancelled" AND matching host_id).
  // Never backfill missing required fields or treat pending / wrong-host responses as cancelled.
  const confirmedStatus =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? normalizeString(payload.status)
      : null;
  const confirmedHostId =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? normalizeString(payload.host_id)
      : null;
  if (confirmedStatus !== "cancelled") {
    throw createHostAccountError(
      "cloud_bind_cancel_unconfirmed",
      `Oysterun Cloud did not confirm cancellation for this binding QR code (status=${confirmedStatus || "missing"}).`,
      502
    );
  }
  if (!confirmedHostId || confirmedHostId !== ctx.hostId) {
    throw createHostAccountError(
      "cloud_bind_cancel_host_mismatch",
      `Oysterun Cloud cancel confirmation host_id mismatch (expected=${ctx.hostId}, received=${confirmedHostId || "missing"}).`,
      502
    );
  }

  return {
    status: "cancelled",
    host_id: confirmedHostId,
    bind_code: normalizedCode,
  };
}

export const HOST_ACCOUNT_SYNC_TIMEOUT_MS = 10_000;

export const HOST_BINDING_ELIGIBILITY_AWARE_HEADER =
  "X-Oysterun-Binding-Eligibility-Aware";

export async function syncHostAccountBindingDetailed({
  fetchFn = globalThis.fetch,
  timeoutMs = HOST_ACCOUNT_SYNC_TIMEOUT_MS,
  requireEligibility = false,
} = {}) {
  const before = readAccountBindingSummary();
  const ctx = resolveHostAccountCloudContext();
  if (!ctx.hostId || !ctx.deviceToken) {
    return {
      account: before,
      owner_changed_on_rebind: false,
      remote_eligible: false,
      remote_ineligible_reason: "host_not_registered",
      remote_revoked_at: null,
    };
  }

  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      buildCloudUrl(ctx.backendUrl, "/v1/account/host-binding", ctx.stage),
      {
      method: "GET",
      headers: {
        Authorization: `Bearer ${ctx.deviceToken}`,
        [HOST_BINDING_ELIGIBILITY_AWARE_HEADER]: "1",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof CloudIsolationGuardError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to sync account binding: ${err?.message || err}`,
      503
    );
  }

  const rawText = await response.text();
  if (!response.ok) {
    let errorPayload = {};
    if (rawText) {
      try {
        errorPayload = JSON.parse(rawText);
      } catch {
        errorPayload = { detail: rawText };
      }
    }
    const parsed = extractCloudError(
      errorPayload,
      `Cloud rejected host-binding sync (HTTP ${response.status}).`,
      response
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  // Validate authoritative HTTP 200 host-binding payload strictly BEFORE any local mutation
  // (binding summary, owner epoch, sessions, or tunnel teardown).
  const payload = parseStrictCloudJsonObject(rawText);
  if (!payload) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud returned an invalid host-binding response.",
      502
    );
  }
  if (typeof payload.bound !== "boolean") {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud host-binding response is missing a valid bound status.",
      502
    );
  }
  const boundUserId = normalizeString(payload.bound_user_id);
  const boundProvider = normalizeString(payload.bound_provider);
  if (payload.bound === true && (!boundUserId || !boundProvider)) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud host-binding response is missing bound account identity fields.",
      502
    );
  }
  if (
    payload.owner_changed_on_rebind !== undefined &&
    typeof payload.owner_changed_on_rebind !== "boolean"
  ) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud host-binding response has an invalid owner_changed_on_rebind field.",
      502
    );
  }
  if (payload.remote_eligible !== undefined && typeof payload.remote_eligible !== "boolean") {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud host-binding response has an invalid remote_eligible field.",
      502
    );
  }
  if (
    payload.remote_ineligible_reason !== undefined &&
    payload.remote_ineligible_reason !== null &&
    typeof payload.remote_ineligible_reason !== "string"
  ) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud host-binding response has an invalid remote_ineligible_reason field.",
      502
    );
  }
  if (requireEligibility && typeof payload.remote_eligible !== "boolean") {
    throw createHostAccountError(
      "host_account_eligibility_unknown",
      "Oysterun Cloud host-binding response did not include authoritative remote_eligible status.",
      502
    );
  }

  let ownerChangedOnRebind = payload.owner_changed_on_rebind === true;
  let account;
  if (payload.bound === true) {
    if (before.bound_user_id && before.bound_user_id !== boundUserId) {
      ownerChangedOnRebind = true;
    }
    const epochSync = syncAccountOwnerEpochOnBind({
      boundUserId,
      claimedAt: payload.claimed_at || null,
      ownerChangedOnRebind,
      wasPreviouslyBound: before.bound === true,
    });
    ownerChangedOnRebind = epochSync.ownerChanged === true;
    account = writeAccountBindingSummary({
      bound_provider: boundProvider,
      bound_email_display: payload.bound_email_display || null,
      claimed_at: payload.claimed_at || null,
      bound_user_id: boundUserId,
    });
  } else {
    ownerChangedOnRebind = false;
    account = clearAccountBindingSummary();
  }

  return {
    account,
    owner_changed_on_rebind: ownerChangedOnRebind,
    remote_eligible:
      typeof payload.remote_eligible === "boolean" ? payload.remote_eligible : null,
    remote_ineligible_reason: normalizeString(payload.remote_ineligible_reason),
    remote_revoked_at: normalizeString(payload.remote_revoked_at),
  };
}

export async function syncHostAccountBinding({
  fetchFn = globalThis.fetch,
  timeoutMs = HOST_ACCOUNT_SYNC_TIMEOUT_MS,
} = {}) {
  const result = await syncHostAccountBindingDetailed({ fetchFn, timeoutMs });
  return result.account;
}

export async function unbindHostAccount({
  fetchFn = globalThis.fetch,
} = {}) {
  const ctx = resolveHostAccountCloudContext();
  if (!ctx.hostId || !ctx.deviceToken) {
    const account = clearAccountBindingSummary();
    return { status: "unbound", host_id: ctx.hostId, was_bound: false, account };
  }

  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      buildCloudUrl(ctx.backendUrl, "/v1/account/unbind", ctx.stage),
      {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ctx.deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ host_id: ctx.hostId }),
    });
  } catch (err) {
    if (err instanceof CloudIsolationGuardError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to unbind this Host: ${err?.message || err}`,
      503
    );
  }

  const payload = await parseCloudJson(response);
  if (!response.ok) {
    const parsed = extractCloudError(
      payload,
      `Cloud rejected unbind request (HTTP ${response.status}).`
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  const account = clearAccountBindingSummary();
  return {
    status: "unbound",
    host_id: normalizeString(payload.host_id) || ctx.hostId,
    was_bound: payload.was_bound === true,
    account,
  };
}

export function isWebsiteSharingAccess(access) {
  return access === "password" || access === "public";
}

// S0 A2 (P849 cross-account Website safety): durable monotonic account_owner_epoch
// in Host config. Initialized to 0 on first bind and incremented (0 -> 1 -> 2 ...)
// on every cross-account owner change (owner_changed_on_rebind). Websites shared
// before an owner change carry an older/missing web.shared_owner_epoch and fail
// closed to owner_only at HTTP serve time — even if their project folder was
// offline, unindexed, or read-only when the rebind occurred. Same-owner rebind
// preserves the current epoch so existing shared websites are never falsely locked.
export function readAccountOwnerEpoch(config = readConfig()) {
  const raw = config?.account_owner_epoch;
  return Number.isInteger(raw) && raw > 0 ? raw : 0;
}

export function syncAccountOwnerEpochOnBind({
  boundUserId,
  claimedAt = null,
  ownerChangedOnRebind = false,
  wasPreviouslyBound = false,
} = {}) {
  const normalizedUserId = normalizeString(boundUserId);
  const normalizedClaimedAt = normalizeString(claimedAt);
  const config = readConfig();
  const currentEpoch = readAccountOwnerEpoch(config);
  const storedUserId = normalizeString(config?.account_owner_epoch_user_id);
  const storedClaimedAt = normalizeString(config?.account_owner_epoch_claimed_at);

  const sameProcessedBind =
    Boolean(normalizedUserId) &&
    storedUserId === normalizedUserId &&
    Boolean(normalizedClaimedAt) &&
    storedClaimedAt === normalizedClaimedAt;

  if (sameProcessedBind) {
    return { epoch: currentEpoch, ownerChanged: false };
  }

  const detectedOwnerChange =
    ownerChangedOnRebind === true ||
    (Boolean(storedUserId) && Boolean(normalizedUserId) && storedUserId !== normalizedUserId);

  if (detectedOwnerChange) {
    const nextEpoch = currentEpoch + 1;
    writeConfig({
      account_owner_epoch: nextEpoch,
      account_owner_epoch_user_id: normalizedUserId,
      account_owner_epoch_claimed_at: normalizedClaimedAt,
    });
    return { epoch: nextEpoch, ownerChanged: true };
  }

  if (
    !Object.prototype.hasOwnProperty.call(config || {}, "account_owner_epoch") ||
    (normalizedUserId && storedUserId !== normalizedUserId) ||
    (normalizedClaimedAt && storedClaimedAt !== normalizedClaimedAt)
  ) {
    writeConfig({
      account_owner_epoch: currentEpoch,
      account_owner_epoch_user_id: normalizedUserId,
      account_owner_epoch_claimed_at: normalizedClaimedAt,
    });
  }
  return { epoch: currentEpoch, ownerChanged: false };
}

export function isWebsiteSharingBlockedByOwnerEpoch(
  webConfig,
  {
    binding = readAccountBindingSummary(),
    config = readConfig(),
    includeUnbound = true,
  } = {}
) {
  if (!webConfig || !isWebsiteSharingAccess(webConfig.access)) return false;
  if (includeUnbound && !binding?.bound) return true;
  const currentOwnerEpoch = readAccountOwnerEpoch(config);
  if (currentOwnerEpoch > 0) {
    const siteEpoch =
      Number.isInteger(webConfig.shared_owner_epoch) && webConfig.shared_owner_epoch >= 0
        ? webConfig.shared_owner_epoch
        : null;
    if (siteEpoch !== currentOwnerEpoch) return true;
  }
  return false;
}

export function assertAccountBoundForWebsiteAccess(
  access,
  identity = readCloudIdentity(),
  config = null
) {
  if (!isWebsiteSharingAccess(access)) return;
  const summary = readAccountBindingSummary(identity);
  if (summary.bound) return;
  // P852: Account-free password/public Website sharing is allowed when Self-Hosted
  // access is enabled with an isolated Websites URL configured.
  const effectiveConfig = config || (() => {
    try {
      return readConfig();
    } catch {
      return {};
    }
  })();
  const selfHosted = readSelfHostedConfig(effectiveConfig);
  if (selfHosted.enabled && selfHosted.active_sites_url) return;
  throw createHostAccountError(
    ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_CODE,
    ACCOUNT_REQUIRED_FOR_WEBSITE_SHARING_MESSAGE,
    403,
    {
      account_bound: false,
      host_preferences_path: "/app/settings#host-preferences-account-section",
    }
  );
}

// P699 D1: an account deleted or unbound on the Cloud side (App, web, another
// Host) must unbind this Host too. Syncs with Cloud; when the Host was bound and
// Cloud now says unbound, the local summary is already cleared by
// syncHostAccountBinding and onUnbound revokes account-sourced dashboard
// sessions. A Cloud that cannot be reached or refuses keeps the local summary
// and reports sync_error, so an offline or LAN-only Host keeps working.
export async function refreshHostAccountBinding({
  fetchFn = globalThis.fetch,
  timeoutMs = HOST_ACCOUNT_SYNC_TIMEOUT_MS,
  requireEligibility = false,
  onUnbound = () => {},
  onOwnerChanged = () => {},
  onRemoteIneligible = () => {},
} = {}) {
  const before = readAccountBindingSummary();
  try {
    const detailed = await syncHostAccountBindingDetailed({
      fetchFn,
      timeoutMs,
      requireEligibility,
    });
    const account = detailed.account;
    const unbound = before.bound === true && account.bound !== true;
    const ownerChanged = detailed.owner_changed_on_rebind === true;
    const remoteIneligible = detailed.remote_eligible === false;
    if (unbound) onUnbound(account);
    if (ownerChanged) onOwnerChanged(account);
    if (remoteIneligible) {
      onRemoteIneligible({
        account,
        unbound,
        reason: detailed.remote_ineligible_reason,
        revoked_at: detailed.remote_revoked_at,
      });
    }
    return {
      account,
      unbound,
      owner_changed_on_rebind: ownerChanged,
      remote_eligible: detailed.remote_eligible,
      remote_ineligible_reason: detailed.remote_ineligible_reason,
      remote_revoked_at: detailed.remote_revoked_at,
      sync_error: null,
    };
  } catch (err) {
    return {
      account: before,
      unbound: false,
      owner_changed_on_rebind: false,
      remote_eligible: null,
      remote_ineligible_reason: null,
      remote_revoked_at: null,
      sync_error: {
        code: err?.code || "host_account_sync_failed",
        message: err?.message || "Could not sync account binding.",
      },
    };
  }
}

// ── P827 / P847 Web Account Login (Host-side helpers) ───────

export {
  HOST_ADVERTISED_CAPABILITIES,
  HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN,
};
export const HOST_ACCOUNT_LOGIN_NONCE_COOKIE = "oysterun_account_login_nonce";
export const HOST_ACCOUNT_LOGIN_STATE_COOKIE = "oysterun_account_login_state";
export const HOST_ACCOUNT_LOGIN_CALLBACK_PATH = "/auth/account-login/callback";
export const HOST_ACCOUNT_LOGIN_NONCE_MAX_AGE_SECONDS = 600;
const SUPPORTED_ACCOUNT_PROVIDERS = new Set(["apple", "google"]);
const SAFE_ERROR_CODE_RE = /^[a-z0-9_]{1,64}$/;

export function buildHostAccountLoginOptions({ cloudIdentity = readCloudIdentity() } = {}) {
  const binding = readAccountBindingSummary(cloudIdentity);
  const hostId = normalizeString(cloudIdentity?.host_id) || normalizeString(cloudIdentity?.device_id);
  const deviceToken =
    normalizeString(cloudIdentity?.host_credential) ||
    normalizeString(cloudIdentity?.device_token);
  const publicKey = normalizeString(cloudIdentity?.device_signing_public_key);
  const provider =
    binding.bound && SUPPORTED_ACCOUNT_PROVIDERS.has(binding.bound_provider)
      ? binding.bound_provider
      : null;
  const available = Boolean(binding.bound && provider && hostId && deviceToken && publicKey);
  // Strict zero-PII contract: NEVER return bound_email_display, bound_user_id, host_id, or credentials.
  return {
    account_login_available: available,
    provider: available ? provider : null,
  };
}

export function isLoopbackHostname(hostname) {
  const normalized = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export function isAllowedHostAccountLoginOrigin(rawOrigin) {
  const normalized = normalizeReturnOrigin(rawOrigin);
  if (!normalized) return false;
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (isLoopbackHostname(hostname)) {
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  }
  if (parsed.protocol !== "https:") return false;
  return hostname === "oysterun.com" || hostname.endsWith(".tunnel.oysterun.com");
}

function normalizeReturnPath(rawPath) {
  const candidate = normalizeString(rawPath) || "/app/sessions";
  if (!candidate.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) {
    return "/app/sessions";
  }
  try {
    const parsed = new URL(candidate, "https://oysterun.invalid");
    if (parsed.origin !== "https://oysterun.invalid") return "/app/sessions";
    parsed.searchParams.delete("auto_account_login");
    parsed.searchParams.delete("host_login_code");
    parsed.searchParams.delete("account_login_error");
    const search = parsed.searchParams.toString();
    return `${parsed.pathname}${search ? `?${search}` : ""}`;
  } catch {
    return "/app/sessions";
  }
}

export function validateHostWebLoginReturnUrl({
  returnOrigin = null,
  returnPath = "/app/sessions",
  allowedEndpoints = [],
} = {}) {
  const origin = normalizeReturnOrigin(returnOrigin);
  if (!origin || !isAllowedHostAccountLoginOrigin(origin)) {
    throw createHostAccountError(
      "invalid_return_url",
      "This page origin is not eligible for Oysterun account sign-in.",
      400
    );
  }
  const parsedOrigin = new URL(origin);
  if (!isLoopbackHostname(parsedOrigin.hostname)) {
    const knownOrigins = new Set();
    for (const entry of allowedEndpoints) {
      const normalized = normalizeReturnOrigin(entry);
      if (normalized) knownOrigins.add(normalized);
    }
    if (!knownOrigins.has(origin)) {
      throw createHostAccountError(
        "invalid_return_url",
        "Return origin does not match this Host's managed address.",
        400
      );
    }
  }
  const cleanPath = normalizeReturnPath(returnPath);
  return `${origin}${cleanPath}`;
}

export function generateHostLoginNonce() {
  const nonce = randomBytes(32).toString("base64url");
  return { nonce, nonceHash: hashHostLoginNonce(nonce) };
}

export function hashHostLoginNonce(nonce) {
  const value = normalizeString(nonce);
  if (!value) return null;
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function extractCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== "string" || !cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const value = part.slice(idx + 1).trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function buildHostLoginNonceCookie(nonce, { secure = false } = {}) {
  const parts = [
    `${HOST_ACCOUNT_LOGIN_NONCE_COOKIE}=${encodeURIComponent(nonce)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${HOST_ACCOUNT_LOGIN_NONCE_MAX_AGE_SECONDS}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearHostLoginNonceCookie({ secure = false } = {}) {
  const parts = [
    `${HOST_ACCOUNT_LOGIN_NONCE_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function generateHostLoginState() {
  return randomBytes(24).toString("base64url");
}

export function buildHostLoginStateCookie(state, { secure = false } = {}) {
  const parts = [
    `${HOST_ACCOUNT_LOGIN_STATE_COOKIE}=${encodeURIComponent(state)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${HOST_ACCOUNT_LOGIN_NONCE_MAX_AGE_SECONDS}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearHostLoginStateCookie({ secure = false } = {}) {
  const parts = [
    `${HOST_ACCOUNT_LOGIN_STATE_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function constantTimeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * P847: Strict same-origin `/app/...` relative path allowlist for post-login `next`.
 * Rejects protocol-relative `//`, backslashes, external URLs, control chars, and non-`/app` paths.
 */
export function normalizeHostAccountLoginNextPath(
  rawPath,
  { defaultPath = "/app/sessions" } = {}
) {
  const candidate = normalizeString(rawPath);
  if (!candidate) return defaultPath;
  if (
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(candidate)
  ) {
    return defaultPath;
  }
  try {
    const parsed = new URL(candidate, "https://oysterun.invalid");
    if (parsed.origin !== "https://oysterun.invalid") return defaultPath;
    if (parsed.pathname !== "/app" && !parsed.pathname.startsWith("/app/")) {
      return defaultPath;
    }
    parsed.searchParams.delete("auto_account_login");
    parsed.searchParams.delete("host_login_code");
    parsed.searchParams.delete("account_login_error");
    parsed.searchParams.delete("state");
    const search = parsed.searchParams.toString();
    return `${parsed.pathname}${search ? `?${search}` : ""}`;
  } catch {
    return defaultPath;
  }
}

export function sanitizeHostAccountLoginErrorCode(
  rawCode,
  fallback = "account_login_failed"
) {
  const cleaned = normalizeString(rawCode)?.toLowerCase();
  if (cleaned && SAFE_ERROR_CODE_RE.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

export function buildHostAccountLoginErrorRedirectPath(nextPath, errorCode) {
  const safePath = normalizeHostAccountLoginNextPath(nextPath);
  const safeCode = sanitizeHostAccountLoginErrorCode(errorCode);
  const parsed = new URL(safePath, "https://oysterun.invalid");
  parsed.searchParams.set("account_login_error", safeCode);
  return `${parsed.pathname}?${parsed.searchParams.toString()}`;
}

export function createPendingAccountLoginStateStore({
  maxEntries = 256,
  ttlMs = HOST_ACCOUNT_LOGIN_NONCE_MAX_AGE_SECONDS * 1000,
  nowFn = Date.now,
} = {}) {
  const entries = new Map();

  function prune(now) {
    for (const [key, entry] of entries.entries()) {
      if (entry.expiresAtMs <= now) {
        entries.delete(key);
      }
    }
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  return {
    record(state, { nonce, nextPath = "/app/sessions" }) {
      const safeState = normalizeString(state);
      const safeNonce = normalizeString(nonce);
      if (!safeState || !safeNonce) {
        throw createHostAccountError(
          "login_state_invalid",
          "Cannot record account login state without state and nonce.",
          500
        );
      }
      const now = nowFn();
      prune(now);
      entries.set(safeState, {
        nonce: safeNonce,
        nextPath: normalizeHostAccountLoginNextPath(nextPath),
        createdAtMs: now,
        expiresAtMs: now + ttlMs,
      });
      prune(now);
      return safeState;
    },

    consume({ queryState, cookieState, cookieNonce }) {
      const now = nowFn();
      prune(now);
      const qState = normalizeString(queryState);
      const cState = normalizeString(cookieState);
      if (!qState || !cState || !constantTimeEqualStrings(qState, cState)) {
        return { ok: false, code: "login_state_mismatch" };
      }
      const pending = entries.get(qState);
      entries.delete(qState);
      if (!pending || pending.expiresAtMs <= now) {
        return { ok: false, code: "login_state_mismatch" };
      }
      const cNonce = normalizeString(cookieNonce);
      if (!cNonce || !constantTimeEqualStrings(cNonce, pending.nonce)) {
        return { ok: false, code: "login_nonce_missing" };
      }
      return {
        ok: true,
        nonce: pending.nonce,
        nextPath: pending.nextPath,
      };
    },

    size() {
      prune(nowFn());
      return entries.size;
    },
  };
}

export async function startHostAccountWebLogin({
  returnOrigin = null,
  returnPath = "/app/sessions",
  allowedEndpoints = [],
  config = readConfig(),
  cloudIdentity = readCloudIdentity(),
  fetchFn = globalThis.fetch,
} = {}) {
  const options = buildHostAccountLoginOptions({ cloudIdentity });
  if (!options.account_login_available || !options.provider) {
    throw createHostAccountError(
      "account_login_unavailable",
      "Account sign-in is not available on this Host.",
      409
    );
  }
  const ctx = resolveHostAccountCloudContext({ config, cloudIdentity });
  if (!ctx.hostId || !ctx.deviceToken) {
    throw createHostAccountError(
      "host_cloud_registration_required",
      "This Host is not registered with Oysterun Cloud.",
      409
    );
  }
  const returnUrl = validateHostWebLoginReturnUrl({
    returnOrigin,
    returnPath,
    allowedEndpoints: [config.managed_endpoint, ...allowedEndpoints],
  });
  const { nonce, nonceHash } = generateHostLoginNonce();

  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      buildCloudUrl(ctx.backendUrl, "/v1/account/host-login-start", ctx.stage),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ctx.deviceToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          return_url: returnUrl,
          provider: options.provider,
          client_nonce_hash: nonceHash,
        }),
      }
    );
  } catch (err) {
    if (err instanceof CloudIsolationGuardError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to start account sign-in: ${err?.message || err}`,
      503
    );
  }

  const payload = await parseCloudJson(response);
  if (!response.ok) {
    const parsed = extractCloudError(
      payload,
      `Cloud rejected account sign-in start (HTTP ${response.status}).`
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  const loginUrl = normalizeString(payload.login_url);
  if (!loginUrl) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud did not return a login URL.",
      502
    );
  }
  return {
    login_url: loginUrl,
    provider: options.provider,
    expires_in_seconds: Number(payload.expires_in_seconds) || HOST_ACCOUNT_LOGIN_NONCE_MAX_AGE_SECONDS,
    nonce,
    secureCookie: returnUrl.startsWith("https://"),
  };
}

export async function exchangeHostAccountWebLoginCode({
  code,
  loginNonce,
  config = readConfig(),
  cloudIdentity = readCloudIdentity(),
  fetchFn = globalThis.fetch,
} = {}) {
  const rawCode = normalizeString(code);
  if (!rawCode) {
    throw createHostAccountError(
      "host_login_code_missing",
      "Missing Host sign-in code.",
      400
    );
  }
  const nonceHash = hashHostLoginNonce(loginNonce);
  if (!nonceHash) {
    throw createHostAccountError(
      "login_nonce_missing",
      "Sign-in verification cookie is missing or expired. Please sign in again.",
      403
    );
  }
  const ctx = resolveHostAccountCloudContext({ config, cloudIdentity });
  if (!ctx.hostId || !ctx.deviceToken) {
    throw createHostAccountError(
      "host_cloud_registration_required",
      "This Host is not registered with Oysterun Cloud.",
      409
    );
  }

  let response;
  try {
    response = await guardedCloudFetch(
      fetchFn,
      buildCloudUrl(ctx.backendUrl, "/v1/account/host-login-exchange", ctx.stage),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ctx.deviceToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          code: rawCode,
          client_nonce_hash: nonceHash,
        }),
      }
    );
  } catch (err) {
    if (err instanceof CloudIsolationGuardError) throw err;
    throw createHostAccountError(
      "cloud_unreachable",
      `Could not reach Oysterun Cloud to complete account sign-in: ${err?.message || err}`,
      503
    );
  }

  const payload = await parseCloudJson(response);
  if (!response.ok) {
    const parsed = extractCloudError(
      payload,
      `Cloud rejected account sign-in exchange (HTTP ${response.status}).`
    );
    throw createHostAccountError(
      parsed.code,
      parsed.message,
      response.status >= 400 && response.status < 600 ? response.status : 502,
      parsed.extra
    );
  }

  const accessToken = normalizeString(payload.access_token);
  if (!accessToken) {
    throw createHostAccountError(
      "cloud_invalid_response",
      "Oysterun Cloud did not return a Host access token.",
      502
    );
  }
  return {
    access_token: accessToken,
    host_id: normalizeString(payload.host_id) || ctx.hostId,
    user_id: normalizeString(payload.user_id),
    kid: normalizeString(payload.kid),
    expires_in_seconds: Number(payload.expires_in_seconds) || 900,
  };
}
