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

  return Object.freeze({ matrix, activePath, promotion });
}

export function internalConnectivityStatusText(status) {
  return `Debug Network Connection Status · Matrix: ${status.matrix} · Active path: ${status.activePath} · WebRTC promotion: ${status.promotion}`;
}
