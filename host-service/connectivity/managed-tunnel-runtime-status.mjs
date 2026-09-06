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

export function deriveManagedTunnelRuntimeStatus({
  enabled,
  persistedStatus,
  persistedEndpoint,
  tunnelStatus,
} = {}) {
  if (persistedStatus === "denied") {
    return {
      status: "denied",
      reason: "cloud_registration_denied",
      detail:
        "Managed registration was denied. Direct Host access remains available.",
      endpoint: normalizedString(persistedEndpoint),
      persisted_status: "denied",
    };
  }

  if (enabled !== true) {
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

  if (!endpoint || !normalizedString(liveStatus.route_id)) {
    return {
      status: "pending",
      reason: "route_not_allocated",
      detail:
        "Managed Endpoint allocation is pending. Direct Host access remains available.",
      endpoint,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  if (credentialState === "expired" || credentialState === "missing") {
    return {
      status: "pending",
      reason: "credential_authority_failure",
      detail:
        "Managed Connector authority is unavailable. Direct Host access remains available while Oysterun retries.",
      endpoint,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  if (errorLooksLikeCloudUnavailable(lastError)) {
    return {
      status: "pending",
      reason: "cloud_unavailable",
      detail:
        "Managed Connectivity Cloud is unavailable. Direct Host access remains available while Oysterun retries.",
      endpoint,
      persisted_status: normalizedString(persistedStatus) || "disabled",
    };
  }

  return {
    status: "pending",
    reason: "connector_retrying",
    detail:
      "Managed Connector is still retrying. Direct Host access remains available.",
    endpoint,
    persisted_status: normalizedString(persistedStatus) || "disabled",
  };
}
