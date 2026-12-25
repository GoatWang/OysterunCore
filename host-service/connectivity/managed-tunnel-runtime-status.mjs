const HEALTHY_ROUTE_STATES = new Set(["active", "healthy", "ready"]);

function normalizedString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function errorLooksLikeCloudUnavailable(value) {
  const error = normalizedString(value)?.toLowerCase() || "";
  return (
    error.includes("not found") ||
    error.includes("404") ||
    error.includes("fetch failed") ||
    error.includes("network") ||
    error.includes("timed out") ||
    /\b5\d\d\b/.test(error)
  );
}

const SUSPENDED_REMOTE_REASONS = new Set([
  "account_suspended",
  "host_abuse_suspended",
  "connectivity_route_suspended",
]);

function describeSuspendedRemoteDetail(reasonCode) {
  if (reasonCode === "account_suspended") {
    return "This Oysterun account is suspended. Remote access is unavailable while local access remains available.";
  }
  return "Remote access is currently suspended for this Host. Local access remains available.";
}

export function deriveManagedTunnelRuntimeStatus({
  enabled,
  persistedStatus,
  persistedEndpoint,
  tunnelStatus,
  lastRevocationReason,
} = {}) {
  if (persistedStatus === "denied") {
    return {
      status: "denied",
      reason: "cloud_registration_denied",
      detail:
        "Managed registration was denied. This Host's Tunnel URL is not reachable until registration succeeds.",
      endpoint: normalizedString(persistedEndpoint),
      persisted_status: "denied",
    };
  }

  if (enabled !== true) {
    const suspensionCode = normalizedString(lastRevocationReason);
    if (suspensionCode && SUSPENDED_REMOTE_REASONS.has(suspensionCode)) {
      return {
        status: "disabled",
        reason: suspensionCode,
        detail: describeSuspendedRemoteDetail(suspensionCode),
        endpoint: null,
        persisted_status: normalizedString(persistedStatus) || "disabled",
      };
    }
    return {
      status: "disabled",
      reason: "managed_tunnel_disabled",
      detail: "",
      endpoint: normalizedString(persistedEndpoint),
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  const liveStatus =
    tunnelStatus && typeof tunnelStatus === "object" ? tunnelStatus : {};
  const revokedCode = normalizedString(liveStatus.revoked_code);
  if (revokedCode) {
    return {
      status: "disabled",
      reason: revokedCode,
      detail: SUSPENDED_REMOTE_REASONS.has(revokedCode)
        ? describeSuspendedRemoteDetail(revokedCode)
        : "Remote access requires an active verified Apple or Google account binding. Host is running in Local only mode.",
      endpoint: null,
      persisted_status: "disabled",
    };
  }
  const endpoint =
    normalizedString(liveStatus.public_url) ||
    normalizedString(persistedEndpoint);
  const routeStatus = normalizedString(liveStatus.route_status);
  const credentialState = normalizedString(liveStatus.credential_state);
  const lastError = normalizedString(liveStatus.last_error);
  const routeHealthy = HEALTHY_ROUTE_STATES.has(routeStatus);

  if (
    liveStatus.alive === true &&
    endpoint &&
    routeHealthy &&
    credentialState === "valid"
  ) {
    return {
      status: "ready",
      reason: "connector_route_healthy",
      detail: "",
      endpoint,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  if (routeStatus === "ingress_unavailable") {
    return {
      status: "pending",
      reason: "ingress_unavailable",
      detail: lastError,
      endpoint: null,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  if (!endpoint || !normalizedString(liveStatus.route_id)) {
    return {
      status: "pending",
      reason: "route_not_allocated",
      detail:
        "Managed Endpoint allocation is pending. The Host service runs locally, but its Tunnel URL is not reachable yet.",
      endpoint,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  if (credentialState === "expired" || credentialState === "missing") {
    return {
      status: "pending",
      reason: "credential_authority_failure",
      detail:
        "Managed Connector authority is unavailable. The Tunnel URL is not reachable while Oysterun retries.",
      endpoint,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  if (errorLooksLikeCloudUnavailable(lastError)) {
    return {
      status: "pending",
      reason: "cloud_unavailable",
      detail:
        "Managed Connectivity Cloud is unavailable. The Tunnel URL is not reachable while Oysterun retries.",
      endpoint,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  return {
    status: "pending",
    reason: "connector_retrying",
    detail:
      "Managed Connector is still retrying. The Host service runs locally, but its Tunnel URL is not reachable yet.",
    endpoint,
    persisted_status: normalizedString(persistedStatus) || "disabled",
  };
}
