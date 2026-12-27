/**
 * P809 (Owner Q3 = Option A): Centralized user-facing error translation table.
 *
 * Maps raw technical errors, snake_case codes, Matrix/Route C/SQLite/schema
 * strings from host-service into plain, calm English for OysterunNotice.
 * Unknown internal/technical errors fall back to "Something went wrong. Try again."
 * while preserving raw diagnostics for console/log callers.
 */

export const GENERIC_USER_ERROR_MESSAGE = "Something went wrong. Try again.";

// P781: Monthly Relay traffic limit message must always pass through verbatim without prefix or alteration.
export const OYSTERUN_TRAFFIC_LIMIT_CODE = "oysterun_traffic_limit_reached";
export const OYSTERUN_TRAFFIC_LIMIT_MESSAGE =
  "Oysterun traffic limit reached. " +
  "This Host has used its monthly Oysterun traffic allowance through the Relay. Relay access resumes at the start of the next UTC month. " +
  "On the same local network as the Host, you can use its Direct URL. Sites on this Host have their own allowance and still open.";

/** Exact error code -> plain English message. */
export const ERROR_CODE_MESSAGES = Object.freeze({
  // Cloud & Connectivity
  cloud_unreachable: "Can't reach Oysterun Cloud right now. Try again in a moment.",
  managed_endpoint_unavailable: "The remote Host address isn't available right now. Try again in a moment.",
  host_direct_url_retired: "This direct Host address is no longer active. Use your current Oysterun link.",
  managed_webrtc_not_enabled: "Direct connection isn't enabled on this Host.",
  managed_webrtc_owner_auth_required: "Sign in to continue.",
  managed_webrtc_endpoint_not_found: "Direct connection isn't available right now.",
  managed_webrtc_origin_rejected: "This request isn't allowed from the current page.",
  managed_webrtc_method_not_allowed: GENERIC_USER_ERROR_MESSAGE,
  managed_webrtc_invalid_request: GENERIC_USER_ERROR_MESSAGE,
  managed_webrtc_invalid_diagnostic: GENERIC_USER_ERROR_MESSAGE,
  host_non_json_response: "The Host returned an unexpected response. Try again.",
  [OYSTERUN_TRAFFIC_LIMIT_CODE]: OYSTERUN_TRAFFIC_LIMIT_MESSAGE,

  // Auth & Permissions
  M_UNKNOWN_TOKEN: "Your sign-in session expired. Sign in again.",
  M_FORBIDDEN: "You don't have permission to do that.",
  M_TOO_LARGE: "This file is too large to send.",
  M_LIMIT_EXCEEDED: "Too many requests right now. Wait a moment and try again.",
  M_NOT_FOUND: "That item could not be found.",
  dashboard_session_inactivity_expired: "You were signed out after 30 days of inactivity. Sign in again.",
  dashboard_restart_recovery_expired: "Your sign-in session expired after the Host restarted. Sign in again.",
  cross_origin_request_refused: "This action must be performed from the Oysterun app.",
  oysterun_skills_update_owner_only: "Only the Host owner can update Oysterun skills.",
  oysterun_skills_update_running: "An Oysterun skills update is already running.",

  // Folders & Projects
  agent_folder_missing: "That folder doesn't exist on this Host. Choose an existing folder.",
  agent_folder_not_directory: "That path is not a folder. Choose an existing folder.",
  agent_folder_unreadable: "Oysterun doesn't have permission to open that folder. Check folder permissions and try again.",
  agent_config_unreadable: "Couldn't read this folder's configuration file. Check permissions and try again.",
  agent_config_invalid: "This folder's .oysterun/config.json file isn't valid JSON. Fix or remove .oysterun/config.json and try again.",
  agent_local_config_invalid: "This folder's .oysterun/local.json file isn't valid JSON. Fix or remove .oysterun/local.json and try again.",
  host_storage_path_rejected: "Host storage folder isn't accessible. Check ~/.oysterun permissions on this machine.",
  project_id_collision: "Another project already uses that name. Choose a different name.",
  browser_root_project_id_collision: "Two or more folders share the same project name. Rename one folder and try again.",
  browser_root_project_invalid: "This project isn't available. Check the project folder and try again.",
  browser_root_project_not_found: "This project could not be found. Check the folder or choose another project.",
  file_download_size_limit: "This file exceeds the 50 MiB download limit. Choose a smaller file.",
  website_canonical_url_unavailable: "This website link isn't available yet.",
  websites_address_unavailable: "Websites aren't available on this Host right now.",

  // Telegram & Voice upstream classification (P821 H37)
  telegram_bot_token_invalid: "Telegram rejected the Bot Token. Check your Bot Token and try again.",
  telegram_chat_delivery_failed: "Telegram couldn't deliver to that User/Chat ID. Start a chat with your bot and check the ID.",
  telegram_rate_limited: "Telegram rate-limited this bot. Wait a moment and try again.",
  telegram_unreachable: "Couldn't reach Telegram right now. Try again.",
  voice_input_rate_limited: "Too many requests right now. Wait a moment and try again.",

  // Sessions & Resume
  provider_unavailable: "That AI provider isn't available right now.",
  resume_runtime_missing: "This Session can't be resumed because its AI provider isn't available.",
  fixture_resume_model_missing: "This Session can't be resumed because its model isn't available.",
  same_session_resume_live_session_conflict: "This Session is already running.",
  same_session_resume_source_history_missing: "This Session's history could not be found.",
  same_session_resume_provider_unavailable: "This Session can't be resumed because its AI provider isn't available.",
  same_session_resume_runtime_mismatch: "This Session can't be resumed with the selected settings.",
  same_session_resume_id_mismatch: GENERIC_USER_ERROR_MESSAGE,
  same_session_resume_id_not_preserved: GENERIC_USER_ERROR_MESSAGE,
  same_session_resume_matrix_timeline_missing: "This Session's chat history isn't available to resume.",
  provider_auth_message_commit_required: "Couldn't start provider sign-in. Try again.",
  session_loop_lifecycle_reconcile_failed: "Couldn't update the loop state. Try again.",
  session_loop_lifecycle_reset_failed: "Couldn't reset the loop state. Try again.",
  session_uploads_deprecated: "Couldn't upload the attachment. Refresh the page and try again.",

  // Host Restart & Updates
  host_restart_state_unavailable: "Oysterun is checking Host readiness. Try again in a moment.",
  update_check_failed: "Couldn't check for updates right now. Try again.",
  preparation_receipt_missing: "Couldn't prepare the update. Try again.",
  product_skill_requirement_failed: "Couldn't update Oysterun skills. Try again.",

  // Voice Input
  voice_input_unavailable: "Voice input isn't enabled on this Host.",
  voice_input_sha_mismatch: "The recording upload was interrupted. Try recording again.",
  voice_input_mime_mismatch: "This audio format isn't supported. Try recording again.",
  voice_input_sample_unavailable: "Voice sample isn't available right now.",
  voice_input_usage_unavailable: "Couldn't load Voice Input usage right now.",

  // Usage, Machine, Notifications, Quota
  machine_stats_unavailable: "Machine stats aren't available right now.",
  plan_limits_unavailable: "Couldn't check your plan limits right now. Try again.",
  unknown_usage_provider: "That provider isn't supported for usage stats.",
  recent_session_tags_unavailable: "Couldn't load recent tags right now.",
  cloud_app_push_registration_required: "Open Oysterun on your iPhone first to enable push notifications.",
  notification_delivery_target_unavailable: "No notification target is available right now.",
  relay_quota_notice_unavailable: "Traffic status isn't available right now.",

  // Stale / Binding / Unread
  invalid_session_collection_revision: "The Session list is out of date. Refresh and try again.",
  invalid_session_unread_scope: GENERIC_USER_ERROR_MESSAGE,
  completed_session_mark_unread_generation_mismatch: "The Session list updated. Try again.",
  completed_session_mark_unread_identity_required: GENERIC_USER_ERROR_MESSAGE,
  completed_session_unread_ack_identity_required: GENERIC_USER_ERROR_MESSAGE,
  completed_session_unread_binding_mismatch: GENERIC_USER_ERROR_MESSAGE,
  completed_session_unread_readiness_proof_required: GENERIC_USER_ERROR_MESSAGE,
  completed_session_unread_visit_generation_mismatch: GENERIC_USER_ERROR_MESSAGE,
  completed_session_unread_visit_identity_required: GENERIC_USER_ERROR_MESSAGE,
});

/** Exact raw error strings from host-service/server.mjs and client internals -> plain English. */
export const EXACT_ERROR_MESSAGES = Object.freeze({
  // Cloud / network / auth
  cloud_unreachable: ERROR_CODE_MESSAGES.cloud_unreachable,
  managed_endpoint_unavailable: ERROR_CODE_MESSAGES.managed_endpoint_unavailable,
  cloud_app_push_registration_required: ERROR_CODE_MESSAGES.cloud_app_push_registration_required,
  notification_delivery_target_unavailable: ERROR_CODE_MESSAGES.notification_delivery_target_unavailable,
  relay_quota_notice_unavailable: ERROR_CODE_MESSAGES.relay_quota_notice_unavailable,
  "Authentication required": "Sign in to continue.",
  "Dashboard authentication required": "Sign in to continue.",
  "Dashboard auth required for Telegram config refresh": "Sign in to refresh Telegram settings.",
  "Dashboard login ended": "You have been signed out. Sign in again.",
  "Dashboard sign-in recovery expired after Host restart":
    "Your sign-in session expired after the Host restarted. Sign in again.",
  "Dashboard-only endpoint": "This action is only available from the Oysterun app.",
  "Access denied: missing can_chat": "You don't have permission to send messages in this Session.",
  "Access denied: missing can_start_session": "You don't have permission to do that.",
  "Access denied: missing can_manage_config": "You don't have permission to do that.",
  "Access denied: not a member of this agent": "You don't have access to this Session.",
  "Invalid credentials": "Incorrect password. Try again.",
  "Incorrect password": "Incorrect password. Try again.",
  "Current password is incorrect": "Your current password is incorrect.",
  "Current password required": "Enter your current password.",
  "New password required": "Enter a new password.",
  "password required": "Enter your password.",
  "Invalid or expired login QR": "This login QR code has expired. Generate a new one.",
  "App login handoff is invalid or expired": "This sign-in link has expired. Try signing in again.",
  "Invalid App handoff target": "Couldn't open that page in the Oysterun app.",
  "Missing Cloud access token": "Sign in to your Oysterun account and try again.",
  "Cloud access token does not belong to the bound owner account.":
    "That account doesn't match the one connected to this Host.",
  "This Host is not bound to an Oysterun account.": "Connect an Oysterun account first.",
  "This request must come from the Oysterun page itself.":
    "This action must be performed from the Oysterun app.",
  "Paired Host pin does not match this Host.": "This link doesn't match your paired Host.",
  "Host device signing public key is unavailable.":
    "Couldn't verify this Host right now. Try again in a moment.",

  // Validation & Folders
  "Invalid JSON body": GENERIC_USER_ERROR_MESSAGE,
  "Method not allowed": GENERIC_USER_ERROR_MESSAGE,
  "Unsupported method": GENERIC_USER_ERROR_MESSAGE,
  "Not found": "That item could not be found.",
  "Default Browse Root is required": "Enter a default folder path before saving.",
  "Default Browse Root is required.": "Enter a default folder path before saving.",
  "default_browse_path must be a non-empty string": "Enter a default folder path before saving.",
  "Agent folder does not exist.": "That folder doesn't exist on this Host. Choose an existing folder.",
  "Session working directory is unavailable": "This Session's folder isn't available right now.",
  "No live session cwd available": "This Session's folder isn't available right now.",
  "Telegram config refresh requires a session folder": "This Session needs a folder before refreshing Telegram settings.",
  "invalid project id": "That project name isn't valid.",

  // Sessions / Terminal / Mail / Search / Tool details
  "Session not found": "This Session could not be found.",
  "Session not found or not readable": "This Session could not be found.",
  "Desired-open Session not found": "This Session could not be found.",
  "Session reference not found": "That Session could not be found.",
  "Session reference is ambiguous": "More than one Session matches that name.",
  "Session reference resolved to a non-running session": "That Session isn't running right now.",
  "Session binding not found": "This Session isn't ready yet. Try again in a moment.",
  "Terminal session not found": "This terminal session has already closed.",
  "Mail item not found": "That mail item could not be found.",
  "Mail create capability disabled": "Mail isn't enabled for this Session.",
  "Mail create capability required": "This Session doesn't have permission to send mail.",
  "Search job not found": "That search has expired. Try searching again.",
  "Matrix search storage read failed": "Couldn't search messages right now. Try again.",
  "Matrix transcript storage read failed": "Couldn't load chat history right now. Try again.",
  "Matrix conversation storage is unavailable.": "Chat history isn't available right now. Try again.",
  "Route C Host2 intake proof not found for Matrix event.":
    "Couldn't cancel that message. It may have already finished.",
  "Route C Host2 intake record not found for Matrix event.":
    "Couldn't cancel that message. It may have already finished.",
  "Pending control request not found": "That request has already finished.",
  "SQLite tool event detail run not found": "Couldn't load tool details. Try again.",
  "tool event detail Matrix anchor not found": "Couldn't load tool details. Try again.",
  "tool event detail room binding not found": "Couldn't load tool details. Try again.",
  "tool event detail room binding does not match session": "Couldn't load tool details. Try again.",
  "Matrix tool event is legacy and has no SQLite continuation contract": "Tool details aren't available for this older message.",
  "Failed to stream file download": "Couldn't download this file. Try again.",
  "Machine status is unavailable": "Machine stats aren't available right now.",
  "Usage limits are unavailable": "Couldn't check your plan limits right now. Try again.",
  "Unknown usage provider": "That provider isn't supported for usage stats.",
  "An Oysterun Skills update is already running": "An Oysterun skills update is already running.",
  "Could not check for updates.": "Couldn't check for updates right now. Try again.",
  "The registry did not provide an exact Oysterun version.":
    "Couldn't check the latest Oysterun version. Try again later.",
  "The completed update receipt is incomplete or contradictory.":
    "Couldn't confirm the update completed. Check Host status.",
  "Observed package version does not match requested update target.":
    "The update finished with an unexpected version. Check Host status.",
  "Verified package activation succeeded but the restart runner could not start.":
    "The update was installed, but the Host couldn't restart automatically.",
  "macOS Full Disk Access settings are unavailable on this platform":
    "Full Disk Access settings are only available on macOS.",

  // Voice draft store internal assertions (P809 #10)
  "Saved recording metadata is invalid.": "We couldn't read this saved recording. Please record again.",
  "Released recording metadata must not retain audio.":
    "We couldn't read this saved recording. Please record again.",
  "Recording bytes do not match their metadata.":
    "We couldn't read this saved recording. Please record again.",
  "Saved recording identity or lifecycle conflicts with this update.":
    "We couldn't read this saved recording. Please record again.",
  "Saved recording bytes failed verification.":
    "We couldn't read this saved recording. Please record again.",
  "Recording storage transaction aborted.":
    "We couldn't read this saved recording. Please record again.",
  "Voice Input audio SHA-256 does not match":
    "The recording upload was interrupted. Try recording again.",
  "Voice Input recorded MIME does not match uploaded file":
    "This audio format isn't supported. Try recording again.",
  "Voice Input is not enabled and configured": "Voice input isn't enabled on this Host.",
  "Voice Input requires an OpenAI API token before it can be enabled":
    "Add an OpenAI API key before turning on Voice Input.",
  "Voice Input requires a successfully tested OpenAI API token before it can be enabled":
    "Test your OpenAI API key before turning on Voice Input.",

  // Internal Route C / Matrix / P250 / schema errors
  "Oysterun Host request failed.": GENERIC_USER_ERROR_MESSAGE,
  "Route C Matrix binding failed before the session start response.":
    "Couldn't start the Session. Try again.",
  "Room binding mismatch": GENERIC_USER_ERROR_MESSAGE,
  "Provider login message was not committed to Chat.": "Couldn't start provider sign-in. Try again.",
  "Source session is already live; same-session Resume requires a stopped session":
    "This Session is already running.",
  "Source session history record not found": "This Session's history could not be found.",
  "Source session history record has no agent folder":
    "This Session can't be resumed because its folder wasn't recorded.",
  "Source session Resume runtime is missing":
    "This Session can't be resumed because its AI provider isn't available.",
  "Source fixture session model is missing":
    "This Session can't be resumed because its model isn't available.",
  "Resume source agent does not match requested agent": GENERIC_USER_ERROR_MESSAGE,
  "Resume source folder does not match requested folder": GENERIC_USER_ERROR_MESSAGE,
  "Same-session Resume did not preserve source session id": GENERIC_USER_ERROR_MESSAGE,
  "Same-session Resume requires session_id to equal source_session_id": GENERIC_USER_ERROR_MESSAGE,
  "Scheduler Agent display name is unavailable": "Couldn't load the schedule's Session name.",
  "Scheduler runs do not support Session callbacks": "Scheduled runs don't support callbacks.",
  "Runtime Session messages cannot invoke Host-local commands":
    "Host-local commands aren't available from this Session.",
  "Runtime capability required": "This Session doesn't have permission for that action.",
  "Operation observation grant required": "You don't have permission to view this operation.",
  "Telegram Mock runtime debug gate is disabled": GENERIC_USER_ERROR_MESSAGE,
  "Telegram Mock runtime is not bound for this session": GENERIC_USER_ERROR_MESSAGE,
  "Telegram Test Send failed.": "Couldn't send the Telegram test message. Check your Bot Token and chat ID.",
  "Searching all Sessions requires a verified live Session actor":
    "Couldn't search all Sessions right now. Try again.",
  "Bundled private tmux is unavailable.":
    "Terminal couldn't start because Oysterun's built-in terminal runtime is missing. Reinstall or repair Oysterun and try again.",
});

/** Patterns identifying raw technical/internal errors that should never leak to users. */
const TECHNICAL_PATTERNS = [
  /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i, // snake_case error code (e.g. routec_session_send_matrix_binding_required)
  /^M_[A-Z0-9_]+$/, // Matrix errcode (e.g. M_UNKNOWN)
  /^HTTP\s+\d{3}\b/i, // Raw HTTP status line
  /^Route C\b/i, // Internal Route C phrasing
  /\b(?:Matrix|SQLite|P250|Host2|intake proof|binding mismatch|room binding|search client id|storage generation|query param|must be a (?:string|boolean|non-empty|positive|non-negative|object|integer)|required for dashboard|cannot be combined with caller-authored|runtime_only loop)\b/i,
  /\b(?:p203_|routec_)/i, // Prefix codes (word boundary before prefix, not after underscore)
  /^[a-z0-9_.]+\s+(?:is\s+)?required\b/i, // e.g. session_id required, path is required
  /^[a-z0-9_.,/\s]+\s+and\s+[a-z0-9_.,/\s]+\s+(?:are\s+)?required\b/i,
  /(?:TypeError|SyntaxError|ReferenceError):/i, // JS error prefixes (no broken \b after colon)
  /\b(?:Unexpected token|Unexpected end of JSON|JSON\.parse|is not valid JSON)\b/i, // Unprefixed SyntaxError messages
  /^\/[a-z0-9._-]+(?:\/[a-z0-9._~:%+-]*)*(?:\?[^\s]*)?$/i, // Bare API path (with query/dots)
  /(?:^|[\s:(])\/(?:api|auth|admin|dev|session|sessions|telegram|mail|sites|website|websites|machine|usage|search|skills|notifications|scheduler|browser|host|runtime)\/[a-z0-9._~:%/?&=+-]*/i, // Inline API path leak
  /<!doctype\b|<html\b|<head\b|<body\b|<title\b|<\/(?:html|body|div|p|h1)\s*>/i, // HTML response fragments
  /\b(?:EACCES|ENOENT|EPERM|EISDIR|ENOTDIR|EEXIST|EMFILE|ENOSPC|EROFS|EBUSY|EINVAL|EBADF|EPIPE)\b/, // Raw POSIX error codes
  /(?:^|[\s('":])(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|\/private\/|\/etc\/|\/opt\/|[A-Z]:\\)/, // Raw absolute filesystem paths
  /\bSQLITE_[A-Z0-9_]+\b/, // Raw SQLite error codes
  /\b(?:Native\s+)?APNs\b/i, // Native APNs / APNs internal error strings
  /\bAbortError\b/, // Raw AbortError string
  /\b(?:app-server|JSON-RPC|ACP|launch_url|Browser handoff)\b/i, // Protocol / browser handoff internals
  /^Access denied:\s*missing\s+[a-z0-9_]+$/i, // Internal capability-check denial
  /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ERR_NETWORK)\b/,
];

const WHITELISTED_NETWORK_CODE_RE = /\b(ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ECONNRESET|ERR_NETWORK)\b/;

const UPLOAD_PATH_RE = /(?:\/upload|\/media|\/voice-input\/transcribe|\/attachments?\b)/i;
const NON_UPLOAD_GET_PATH_RE =
  /^\/(?:sessions\/(?:previews|collection|decoration|search)|search\b|usage\b|machine\/|admin\/update-status|host\/|mail\b|skills\/status|dev\/folder-config|dev\/fs\b|notifications\b)/i;

function isValidHttpStatus(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599;
}

function trimmedNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function isKnownErrorCode(candidate) {
  return Boolean(
    candidate &&
      (candidate === OYSTERUN_TRAFFIC_LIMIT_CODE ||
        Object.prototype.hasOwnProperty.call(ERROR_CODE_MESSAGES, candidate))
  );
}

function extractRawErrorInfo(reason) {
  let code = "";
  let rawMessage = "";
  let status = null;
  let providerStatus = null;
  let telegramStatus = null;
  let nonJsonResponse = false;
  let isSyntaxError = false;
  let isAbortError = false;
  let path = "";
  let method = "";
  const codeCandidates = [];

  if (typeof reason === "string") {
    rawMessage = reason.trim();
  } else if (reason && typeof reason === "object") {
    if (isValidHttpStatus(reason.status)) status = reason.status;
    else if (isValidHttpStatus(reason.httpStatus)) status = reason.httpStatus;

    nonJsonResponse = Boolean(reason.nonJsonResponse);
    isSyntaxError = reason instanceof SyntaxError || reason.name === "SyntaxError";
    isAbortError = reason.name === "AbortError";
    path = trimmedNonEmptyString(reason.path);
    method = trimmedNonEmptyString(reason.method).toUpperCase();

    const data = reason.data && typeof reason.data === "object" ? reason.data : null;

    for (const candidate of [
      reason.code,
      reason.errcode,
      data?.code,
      data?.error_code,
      data?.errcode,
      data?.reason,
    ]) {
      const normalized = trimmedNonEmptyString(candidate);
      if (normalized) codeCandidates.push(normalized);
    }

    // Prefer the first candidate that maps to a known error code so an unknown
    // higher-priority field never masks a known structured error code.
    code = codeCandidates.find(isKnownErrorCode) || codeCandidates[0] || "";

    if (data) {
      if (isValidHttpStatus(data.provider_status)) providerStatus = data.provider_status;
      else if (data.result && typeof data.result === "object" && isValidHttpStatus(data.result.provider_status)) {
        providerStatus = data.result.provider_status;
      }
      if (isValidHttpStatus(data.telegram_status)) telegramStatus = data.telegram_status;

      rawMessage = trimmedNonEmptyString(data.error) || trimmedNonEmptyString(data.message);
    }
    if (!rawMessage) {
      rawMessage = trimmedNonEmptyString(reason.message);
    }
    if ((!rawMessage || /^fetch failed$/i.test(rawMessage)) && reason.cause && typeof reason.cause === "object") {
      const causeMsg = trimmedNonEmptyString(reason.cause.message);
      if (causeMsg) rawMessage = causeMsg;
      const causeCode = trimmedNonEmptyString(reason.cause.code);
      if (causeCode && !code) code = causeCode;
    }
  }

  // Strip "Route C Host request failed <status>: <detail>" wrapper if present.
  const routeCWrapper = rawMessage.match(/^Route C Host request failed \d+:\s*(.+)$/);
  if (routeCWrapper) {
    rawMessage = routeCWrapper[1].trim();
  }
  // Strip matrix-js-sdk wrappers ("MatrixError: ...", "fetch failed: Failed to fetch").
  const matrixWrapper = rawMessage.match(/^MatrixError:\s*(.+)$/);
  if (matrixWrapper) {
    rawMessage = matrixWrapper[1].trim();
  }
  const fetchWrapper = rawMessage.match(/^fetch failed:\s*(.+)$/i);
  if (fetchWrapper) {
    rawMessage = fetchWrapper[1].trim();
  }

  return {
    code,
    codeCandidates,
    rawMessage,
    status,
    providerStatus,
    telegramStatus,
    nonJsonResponse,
    isSyntaxError,
    isAbortError,
    path,
    method,
  };
}

function detectNetworkTag(info) {
  const { code, codeCandidates, rawMessage, isAbortError } = info;
  if (
    rawMessage === "Failed to fetch" ||
    /^Failed to fetch\b/i.test(rawMessage)
  ) {
    return "Failed to fetch";
  }
  if (rawMessage === "Load failed" || /^Load failed\b/i.test(rawMessage)) {
    return "Load failed";
  }
  if (
    rawMessage === "NetworkError when attempting to fetch resource." ||
    rawMessage === "NetworkError when attempting to fetch resource" ||
    /^NetworkError when attempting to fetch resource\b/i.test(rawMessage)
  ) {
    return "NetworkError";
  }
  for (const candidate of codeCandidates) {
    const codeMatch = candidate.match(WHITELISTED_NETWORK_CODE_RE);
    if (codeMatch) return codeMatch[1];
  }
  if (rawMessage) {
    const msgMatch = rawMessage.match(WHITELISTED_NETWORK_CODE_RE);
    if (msgMatch) return msgMatch[1];
  }
  if (
    code === "session_data_refresh_timeout" ||
    (isAbortError && /timed out|timeout/i.test(rawMessage))
  ) {
    return "request timed out";
  }
  return "";
}

function isUpload413Context(info, explicitIsUpload) {
  if (typeof explicitIsUpload === "boolean") return explicitIsUpload;
  if (info.code === "M_TOO_LARGE") return true;
  if (info.method === "GET" || info.method === "HEAD") return false;
  if (info.path && UPLOAD_PATH_RE.test(info.path)) return true;
  if (info.path && NON_UPLOAD_GET_PATH_RE.test(info.path)) return false;
  return true;
}

function stripTrailingTryAgain(text) {
  return text
    .replace(
      /(?:^|(?<=[.!?])\s+)(?:Check your connection and try again|Wait a moment and try again|Try again in a moment|Try again)\.$/i,
      ""
    )
    .trim();
}

/**
 * Internal single-pass classifier returning:
 * - standalone: full plain-English sentence(s) for standalone display
 * - shortTag: safe short diagnostic tag for action-prefixed parentheticals (only for network/timeout/generic-5xx)
 * - category: "traffic_limit" | "network" | "http_5xx" | "specific" | "generic"
 */
export function classifyHostErrorForUser(
  reason,
  { fallback = GENERIC_USER_ERROR_MESSAGE, logDiagnostic, isUpload } = {}
) {
  const info = extractRawErrorInfo(reason);
  const {
    code,
    rawMessage,
    status,
    providerStatus,
    telegramStatus,
    nonJsonResponse,
    isSyntaxError,
  } = info;

  // 0. P781 Relay monthly traffic limit 429: ALWAYS verbatim, never prefixed or altered.
  if (code === OYSTERUN_TRAFFIC_LIMIT_CODE || rawMessage === OYSTERUN_TRAFFIC_LIMIT_MESSAGE) {
    return {
      standalone: OYSTERUN_TRAFFIC_LIMIT_MESSAGE,
      shortTag: "",
      category: "traffic_limit",
    };
  }

  // 1. Structured upstream 5xx codes (H37 Telegram & Voice transcription).
  if (
    (code === "telegram_upstream_error" || (code.startsWith("telegram_") && telegramStatus !== null)) &&
    telegramStatus !== null &&
    telegramStatus >= 500
  ) {
    return {
      standalone: `Telegram returned a server error (HTTP ${telegramStatus}). Try again.`,
      shortTag: "",
      category: "specific",
    };
  }
  if (
    (code === "voice_input_upstream_error" || providerStatus !== null) &&
    providerStatus !== null &&
    providerStatus >= 500
  ) {
    return {
      standalone: `Voice transcription service returned a server error (HTTP ${providerStatus}). Try again.`,
      shortTag: "",
      category: "specific",
    };
  }

  // 2. Mapped known error codes & exact messages (generic mapping yields to structured 5xx).
  let mapped = "";
  if (code && Object.prototype.hasOwnProperty.call(ERROR_CODE_MESSAGES, code)) {
    mapped = ERROR_CODE_MESSAGES[code];
  } else if (rawMessage && Object.prototype.hasOwnProperty.call(EXACT_ERROR_MESSAGES, rawMessage)) {
    mapped = EXACT_ERROR_MESSAGES[rawMessage];
  } else if (rawMessage && Object.prototype.hasOwnProperty.call(ERROR_CODE_MESSAGES, rawMessage)) {
    mapped = ERROR_CODE_MESSAGES[rawMessage];
  }

  if (mapped) {
    if (mapped === GENERIC_USER_ERROR_MESSAGE && status !== null && status >= 500 && status <= 599) {
      return {
        standalone: `Host returned an error (HTTP ${status}). Try again.`,
        shortTag: `HTTP ${status}`,
        category: "http_5xx",
      };
    }
    return {
      standalone: mapped,
      shortTag: "",
      category: mapped === GENERIC_USER_ERROR_MESSAGE ? "generic" : "specific",
    };
  }

  // 2b. P881: Structured private tmux runtime errors (no raw paths or POSIX codes).
  if (
    /^TMUX_PRIVATE_(?:MANIFEST_MISSING|BINARY_MISSING|BINARY_NOT_EXECUTABLE|INTEGRITY_FAILED|MANIFEST_INVALID|UNSUPPORTED_PLATFORM|PATH_ESCAPE)$/.test(
      code
    ) ||
    /^Bundled private tmux\b/i.test(rawMessage) ||
    /^Retained private tmux\b/i.test(rawMessage)
  ) {
    return {
      standalone:
        "Terminal couldn't start because Oysterun's built-in terminal runtime is unavailable or damaged. Reinstall or repair Oysterun and try again.",
      shortTag: "",
      category: "specific",
    };
  }
  if (/protocol version mismatch/i.test(rawMessage) || code === "TMUX_PROTOCOL_MISMATCH") {
    return {
      standalone:
        "This Terminal tab was started by a different terminal version and couldn't be controlled right now. Its running process was kept intact.",
      shortTag: "",
      category: "specific",
    };
  }
  if (/Bad CPU type in executable|Exec format error/i.test(rawMessage) || code === "TMUX_WRONG_ARCHITECTURE") {
    return {
      standalone:
        "Terminal couldn't start because Oysterun's built-in terminal runtime doesn't match this machine's architecture. Reinstall Oysterun for this platform.",
      shortTag: "",
      category: "specific",
    };
  }
  if (
    /Library not loaded|cannot open shared object file|error while loading shared libraries/i.test(rawMessage) ||
    code === "TMUX_MISSING_LIBRARY"
  ) {
    return {
      standalone:
        "Terminal couldn't start because a required terminal runtime library is missing. Reinstall or repair Oysterun and try again.",
      shortTag: "",
      category: "specific",
    };
  }

  // 3. Network / fetch / timeout failures (matched BEFORE TECHNICAL_PATTERNS, Tweak 1 = A).
  const networkTag = detectNetworkTag(info);
  if (networkTag) {
    return {
      standalone: `Couldn't reach the Host (${networkTag}). Check your connection and try again.`,
      shortTag: networkTag,
      category: "network",
    };
  }

  // 4. P809 Q3=A + H36: Provider model/list & catalog parse failures (preserves "Claude JSON-RPC catalog parse failed").
  if (
    rawMessage &&
    /\b(?:model\/list|models array|invalid model entry|catalog parse)\b/i.test(rawMessage)
  ) {
    if (typeof logDiagnostic === "function") {
      logDiagnostic({ code, rawMessage, status });
    }
    const providerMatch = rawMessage.match(/\b(Claude|Codex|Grok|Antigravity|OpenCode)\b/i);
    if (providerMatch) {
      const normalized = providerMatch[1].toLowerCase();
      const label =
        normalized === "claude"
          ? "Claude"
          : normalized === "codex"
          ? "Codex"
          : normalized === "grok"
          ? "Grok"
          : normalized === "antigravity"
          ? "Antigravity"
          : "OpenCode";
      return {
        standalone: `Couldn't load the ${label} model list. Try again.`,
        shortTag: "",
        category: "specific",
      };
    }
    return {
      standalone: "Couldn't load the model list. Try again.",
      shortTag: "",
      category: "specific",
    };
  }

  // 5. H36: Narrowed Codex app-server startup / unexpected stop rule (retains "app-server" per Owner).
  if (
    code === "codex_app_server_stopped" ||
    code === "codex_app_server_crashed" ||
    (rawMessage &&
      /\bcodex\b/i.test(rawMessage) &&
      /\bapp-server\b/i.test(rawMessage) &&
      /\b(?:exited|stopped|crashed|closed|terminated|failed to start|spawn|eof|died|unexpected(?:ly)?)\b/i.test(
        rawMessage
      ))
  ) {
    if (typeof logDiagnostic === "function") {
      logDiagnostic({ code, rawMessage, status });
    }
    return {
      standalone: "Codex app-server stopped unexpectedly. Try again.",
      shortTag: "",
      category: "specific",
    };
  }

  // 6. Non-JSON 200 unexpected response from hostJson / hostMultipart.
  if (nonJsonResponse && status !== null && status >= 200 && status < 300) {
    if (typeof logDiagnostic === "function") {
      logDiagnostic({ code, rawMessage, status, nonJsonResponse: true });
    }
    return {
      standalone: ERROR_CODE_MESSAGES.host_non_json_response,
      shortTag: "",
      category: "specific",
    };
  }

  // 7. Detect any remaining raw technical/internal message, SyntaxError, AbortError, or empty body and shield it.
  const isTechnical =
    !rawMessage ||
    isSyntaxError ||
    info.isAbortError ||
    nonJsonResponse ||
    TECHNICAL_PATTERNS.some((pattern) => pattern.test(rawMessage));

  if (isTechnical) {
    if (typeof logDiagnostic === "function" && (code || rawMessage || status !== null || isSyntaxError)) {
      logDiagnostic({ code, rawMessage, status });
    }
    if (status === 401) {
      return { standalone: "Sign in to continue.", shortTag: "", category: "specific" };
    }
    if (status === 403) {
      return { standalone: "You don't have permission to do that.", shortTag: "", category: "specific" };
    }
    if (status === 404) {
      return { standalone: "That item could not be found.", shortTag: "", category: "specific" };
    }
    if (status === 413) {
      if (isUpload413Context(info, isUpload)) {
        return { standalone: "This file is too large to send.", shortTag: "", category: "specific" };
      }
      return { standalone: fallback, shortTag: "", category: "generic" };
    }
    if (status === 429) {
      return {
        standalone: "Too many requests right now. Wait a moment and try again.",
        shortTag: "",
        category: "specific",
      };
    }
    if (status !== null && status >= 500 && status <= 599) {
      return {
        standalone: `Host returned an error (HTTP ${status}). Try again.`,
        shortTag: `HTTP ${status}`,
        category: "http_5xx",
      };
    }
    return { standalone: fallback, shortTag: "", category: "generic" };
  }

  return { standalone: rawMessage, shortTag: "", category: "specific" };
}

/**
 * Translate a Host API error, error code, or exception into plain user-facing English
 * for standalone notices / page cards (no outer action prefix).
 */
export function translateHostErrorToUserMessage(
  reason,
  { fallback = GENERIC_USER_ERROR_MESSAGE, logDiagnostic, isUpload } = {}
) {
  return classifyHostErrorForUser(reason, { fallback, logDiagnostic, isUpload }).standalone;
}

/**
 * Dual-output action-prefixed formatter (P821 H1):
 * Combines an outer action clause (e.g. "Couldn't send the attachment") with a classified
 * error cleanly — zero ((...)), .., .)., (), duplicate "Try again.", or tautologies.
 */
export function formatHostActionError(
  actionPrefix,
  reason,
  { isUpload, retryable = true, logDiagnostic } = {}
) {
  const prefix = trimmedNonEmptyString(actionPrefix).replace(/\.+$/, "");
  const classified = classifyHostErrorForUser(reason, { logDiagnostic, isUpload });

  // P781 Relay traffic limit 429 always passes through verbatim with no outer prefix.
  if (classified.category === "traffic_limit") {
    return classified.standalone;
  }

  if (!prefix) {
    return retryable ? classified.standalone : stripTrailingTryAgain(classified.standalone);
  }

  if (classified.category === "network" && classified.shortTag) {
    return retryable
      ? `${prefix} (${classified.shortTag}). Check your connection and try again.`
      : `${prefix} (${classified.shortTag}).`;
  }

  if (classified.category === "http_5xx" && classified.shortTag) {
    return retryable
      ? `${prefix} (${classified.shortTag}). Try again.`
      : `${prefix} (${classified.shortTag}).`;
  }

  if (classified.category === "generic") {
    return retryable ? `${prefix}. Try again.` : `${prefix}.`;
  }

  // Specific actionable/business sentence: check for tautology with prefix first.
  const standalone = retryable ? classified.standalone : stripTrailingTryAgain(classified.standalone);
  const lowerPrefix = prefix.toLowerCase();
  const lowerStandalone = standalone.toLowerCase();
  if (lowerStandalone.startsWith(lowerPrefix)) {
    return standalone;
  }

  // Natural two-sentence pairing (never stuff full action sentences into parentheses).
  const cleanStandalone = /[.!?]$/.test(standalone) ? standalone : `${standalone}.`;
  return `${prefix}. ${cleanStandalone}`;
}
