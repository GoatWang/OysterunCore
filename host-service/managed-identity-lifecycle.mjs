const COMPLETE_STATES = new Set(["registered", "registered_complete"]);

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function pairedValue(primary, alias, label) {
  const left = normalizeString(primary);
  const right = normalizeString(alias);
  if (left && right && left !== right) {
    throw new Error(`${label} aliases disagree`);
  }
  return left || right;
}

export function classifyManagedIdentity(config = {}) {
  let hostId;
  let hostCredential;
  try {
    hostId = pairedValue(config.host_id, config.device_id, "Host identity");
    hostCredential = pairedValue(
      config.host_credential,
      config.device_token,
      "Host credential"
    );
  } catch (error) {
    return {
      state: "invalid_partial_fail_closed",
      reason: error.message,
    };
  }

  const requestId = normalizeString(config.registration_request_id);
  const requestCredential = normalizeString(
    config.registration_request_credential
  );
  const registrationState = normalizeString(config.cloud_registration_state);
  const managedEndpoint = normalizeString(config.managed_endpoint);

  if (registrationState === "deprovisioned") {
    return {
      state: "deprovisioned_terminal",
      host_id: hostId,
      managed_endpoint: managedEndpoint,
    };
  }

  if (Boolean(hostId) !== Boolean(hostCredential)) {
    return {
      state: "invalid_partial_fail_closed",
      reason: "Host identity and credential must be present together",
    };
  }
  if (Boolean(requestId) !== Boolean(requestCredential)) {
    return {
      state: "invalid_partial_fail_closed",
      reason: "Enrollment request identity and credential must be present together",
    };
  }
  if ((hostId || hostCredential) && (requestId || requestCredential)) {
    return {
      state: "invalid_partial_fail_closed",
      reason: "Registered identity cannot retain pending enrollment material",
    };
  }
  if (hostId && hostCredential) {
    if (registrationState && !COMPLETE_STATES.has(registrationState)) {
      return {
        state: "invalid_partial_fail_closed",
        reason: `Registered identity has contradictory state ${registrationState}`,
      };
    }
    return {
      state:
        config.connection_mode === "direct"
          ? "registered_dormant_direct_runtime"
          : "registered_complete",
      host_id: hostId,
      host_credential: hostCredential,
      managed_endpoint: managedEndpoint,
    };
  }
  if (requestId && requestCredential) {
    return {
      state:
        registrationState === "retryable"
          ? "retryable_same_request"
          : "enrollment_pending_with_request_identity",
      registration_request_id: requestId,
      registration_request_credential: requestCredential,
    };
  }
  if (managedEndpoint || registrationState) {
    return {
      state: "invalid_partial_fail_closed",
      reason: "Cloud lifecycle metadata exists without identity authority",
    };
  }
  return { state: "direct_only_not_enrolled" };
}

export function requireCoherentManagedIdentity(config = {}) {
  const classified = classifyManagedIdentity(config);
  if (classified.state === "invalid_partial_fail_closed") {
    throw new Error(`Managed identity is invalid: ${classified.reason}`);
  }
  return classified;
}

export function buildDirectRuntimeTransition(config = {}) {
  const identity = requireCoherentManagedIdentity(config);
  if (identity.state === "deprovisioned_terminal") {
    return {
      connection_mode: "direct",
      managed_tunnel_enabled: false,
      managed_tunnel_status: "disabled",
      tunnel_provider: "none",
    };
  }
  return {
    connection_mode: "direct",
    managed_tunnel_enabled: false,
    managed_tunnel_status:
      normalizeString(config.managed_tunnel_status) || "disabled",
    tunnel_provider: normalizeString(config.tunnel_provider) || "none",
    managed_endpoint: normalizeString(config.managed_endpoint),
  };
}

export function reusableRegistration(config = {}) {
  const identity = requireCoherentManagedIdentity(config);
  if (identity.state === "deprovisioned_terminal") {
    throw new Error(
      "Terminal Cloud identity cannot be re-enrolled in place; use --forget-deprovisioned-identity first"
    );
  }
  if (
    identity.state !== "registered_complete" &&
    identity.state !== "registered_dormant_direct_runtime"
  ) {
    return null;
  }
  return {
    device_id: identity.host_id,
    host_id: identity.host_id,
    device_token: identity.host_credential,
    host_credential: identity.host_credential,
    onboarding_token: normalizeString(config.onboarding_token),
    onboarding_url: normalizeString(config.onboarding_url),
    device_signing_public_key: normalizeString(
      config.device_signing_public_key
    ),
    device_signing_kid: normalizeString(config.device_signing_kid),
  };
}

export function requireForgettableTerminalIdentity(config = {}) {
  const identity = requireCoherentManagedIdentity(config);
  if (identity.state !== "deprovisioned_terminal") {
    throw new Error(
      "Local Cloud identity can be forgotten only after terminal Cloud deprovision"
    );
  }
  return identity;
}
