const MATRIX_STATUS = Object.freeze({
  ERROR: "Error",
  CATCHUP: "Reconnecting",
  RECONNECTING: "Reconnecting",
  PREPARED: "Connected",
  SYNCING: "Connected",
  STOPPED: "Offline",
});

const ACTIVE_PATH_STATUS = Object.freeze({
  webrtc: "WebRTC",
  bootstrap: "Bootstrap",
  direct_host: "Direct",
});

const WEBRTC_SELECTED_PATH_STATUS = Object.freeze({
  lan: "WebRTC (LAN)",
  stun_direct: "WebRTC (STUN Direct)",
  turn_udp: "WebRTC (TURN)",
  turn_tcp_tls: "WebRTC (TURN)",
  ipv6: "WebRTC (IPv6 Direct)",
});

const MANAGED_WEBRTC_STAGE_STATUS = Object.freeze({
  configuration_fetch: "Configuration",
  browser_offer: "Browser offer",
  browser_ice_gathering: "ICE gathering",
  browser_ticket: "Browser ticket",
  signaling_exchange: "Signaling",
  answer_application: "Answer application",
  datachannel_open: "Data channel",
});

const MANAGED_WEBRTC_STAGE_TIMEOUT_CODE = Object.freeze({
  configuration_fetch: "managed_webrtc_configuration_fetch_timeout",
  browser_offer: "managed_webrtc_browser_offer_timeout",
  browser_ice_gathering: "managed_webrtc_browser_ice_gather_timeout",
  browser_ticket: "managed_webrtc_browser_ticket_timeout",
  signaling_exchange: "managed_webrtc_signaling_exchange_timeout",
  answer_application: "managed_webrtc_answer_application_timeout",
  datachannel_open: "managed_webrtc_datachannel_open_timeout",
});

export const INTERNAL_CONNECTIVITY_PROMOTION_ATTEMPT_LIMIT = 4;

function finiteNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function deriveInternalConnectivityStatus({
  syncState = null,
  transportStatus = {},
} = {}) {
  const browserOffline = transportStatus.browser_online === false;
  const transportConnectionState = transportStatus.connection_state;
  const matrix = browserOffline
    ? "Offline"
    : MATRIX_STATUS[syncState] ||
      (transportConnectionState === "recovering" ||
      transportConnectionState === "disconnected"
        ? "Reconnecting"
        : transportConnectionState === "connected"
        ? "Connected"
        : "Offline");
  const activePath =
    transportStatus.active_path_kind === "webrtc"
      ? WEBRTC_SELECTED_PATH_STATUS[transportStatus.webrtc_selected_path] ||
        ACTIVE_PATH_STATUS.webrtc
      : ACTIVE_PATH_STATUS[transportStatus.active_path_kind] || "None";

  let promotion = "Not applicable";
  if (transportStatus.managed_transport_enabled === true) {
    const attempt = Math.min(
      finiteNonNegativeInteger(transportStatus.promotion_attempt_count),
      INTERNAL_CONNECTIVITY_PROMOTION_ATTEMPT_LIMIT
    );
    promotion =
      transportStatus.retry_quiesced === true
        ? "Quiesced"
        : attempt > 0
        ? `Attempt ${attempt}/${INTERNAL_CONNECTIVITY_PROMOTION_ATTEMPT_LIMIT}`
        : "Idle";
  }

  const activeStageKey = transportStatus.managed_webrtc_active_stage;
  const activeStage = MANAGED_WEBRTC_STAGE_STATUS[activeStageKey];
  const lastIssueStageKey = transportStatus.managed_webrtc_last_issue_stage;
  const lastIssueStage = MANAGED_WEBRTC_STAGE_STATUS[lastIssueStageKey];
  const lastIssue =
    !activeStage &&
    lastIssueStage &&
    transportStatus.managed_webrtc_last_issue_code ===
      MANAGED_WEBRTC_STAGE_TIMEOUT_CODE[lastIssueStageKey]
      ? `${lastIssueStage} timeout`
      : null;

  return Object.freeze({
    matrix,
    activePath,
    promotion,
    ...(activeStage ? { stage: activeStage } : {}),
    ...(lastIssue ? { lastIssue } : {}),
  });
}

export function internalConnectivityStatusText(status) {
  const detail = status.stage
    ? ` · Stage: ${status.stage}`
    : status.lastIssue
    ? ` · Last issue: ${status.lastIssue}`
    : "";
  return `Debug Network Connection Status · Matrix: ${status.matrix} · Active path: ${status.activePath} · WebRTC promotion: ${status.promotion}${detail}`;
}
