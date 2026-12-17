// P369: a Host retires its own Cloud registration through the unified Cloud
// self-retirement plan/confirm interface (requirement 8): the Host's own
// credential authorizes it and the current route and Managed hostname bind the
// exact resource; no task, resource kind or provider identity is sent.
//
// Used by `oysterun uninstall --confirm DELETE` before the Host credential is
// deleted. A Cloud that cannot be reached, or that rejects the request, never
// blocks the uninstall: the result says the registration was not retired and
// why (requirement 4).

const CLOUD_REQUEST_TIMEOUT_MS = 10_000;

function normalized(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function hostCloudIdentity(identity) {
  const hostId = normalized(identity?.host_id) || normalized(identity?.device_id);
  const credential =
    normalized(identity?.host_credential) || normalized(identity?.device_token);
  return {
    hostId,
    credential,
    retired: normalized(identity?.cloud_registration_state) === "deprovisioned",
  };
}

// What the uninstall plan prints; reads local state only, never Cloud.
export function describeCloudRetirement({ hostConfig }) {
  const identity = hostCloudIdentity(hostConfig.readCloudIdentity());
  if (identity.retired) {
    return { status: "already_retired", host_id: identity.hostId || null };
  }
  if (!identity.hostId || !identity.credential) {
    return { status: "not_registered", host_id: identity.hostId || null };
  }
  const managedEndpoint = normalized(hostConfig.readConfig()?.managed_endpoint) || null;
  return { status: "will_retire", host_id: identity.hostId, managed_endpoint: managedEndpoint };
}

class CloudRequestError extends Error {
  constructor(message, { httpStatus = null, detail = null } = {}) {
    super(message);
    this.httpStatus = httpStatus;
    this.detail = detail;
  }
}

async function cloudJson(fetchImpl, url, { method = "POST", credential, body, allowNotFound = false }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${credential}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CloudRequestError(`Cloud could not be reached (${error?.name === "TimeoutError" ? "timed out" : error?.message || "network error"})`);
  }
  if (allowNotFound && response.status === 404) return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof payload?.detail === "string" ? payload.detail : null;
    throw new CloudRequestError(
      `Cloud rejected the request (HTTP ${response.status}${detail ? `, ${detail}` : ""})`,
      { httpStatus: response.status, detail },
    );
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new CloudRequestError("Cloud returned an invalid response");
  }
  return payload;
}

function managedHostnameOf(endpoint) {
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new CloudRequestError("Cloud returned an invalid Managed URL");
  }
  if (parsed.protocol !== "https:") throw new CloudRequestError("Cloud returned a Managed URL that is not HTTPS");
  return parsed.hostname;
}

export async function retireHostCloudRegistration({ hostConfig, fetchImpl = globalThis.fetch }) {
  const identity = hostCloudIdentity(hostConfig.readCloudIdentity());
  if (identity.retired) {
    return { status: "already_retired", host_id: identity.hostId || null };
  }
  if (!identity.hostId || !identity.credential) {
    return { status: "not_registered", host_id: identity.hostId || null };
  }
  const config = hostConfig.readConfig();
  const stage = hostConfig.resolveCloudBackendStage(config);
  const backendUrl = hostConfig.resolveCloudBackendUrl(config);
  const url = (path) => hostConfig.buildCloudApiUrl(backendUrl, path, stage);
  try {
    const route = await cloudJson(fetchImpl, url("/api/connectivity/host/route"), {
      method: "GET",
      credential: identity.credential,
      allowNotFound: true,
    });
    const expectedRouteId = route ? normalized(route.route_id) || null : null;
    const expectedHostname = route ? managedHostnameOf(route.managed_endpoint) : null;
    const plan = await cloudJson(fetchImpl, url("/api/deprovision/self/plan"), {
      credential: identity.credential,
      body: {
        expected_route_id: expectedRouteId,
        expected_managed_hostname: expectedHostname,
      },
    });
    if (
      plan.schema_version !== "oysterun.host_deprovision_plan.v2" ||
      plan.host_id !== identity.hostId ||
      (plan.route_id ?? null) !== expectedRouteId ||
      (plan.managed_hostname ?? null) !== expectedHostname
    ) {
      throw new CloudRequestError("Cloud returned a retirement plan for a different Host or route");
    }
    const result = await cloudJson(fetchImpl, url("/api/deprovision/self/confirm"), {
      credential: identity.credential,
      body: {
        plan_id: plan.plan_id,
        cloud_authority: plan.cloud_authority,
        host_id: plan.host_id,
        route_id: plan.route_id ?? null,
        managed_hostname: plan.managed_hostname ?? null,
        task_ref: plan.task_ref ?? null,
        resource_kind: plan.resource_kind ?? null,
        provider_vm_id: plan.provider_vm_id ?? null,
        binding_digest: plan.binding_digest,
        confirmation_token: plan.confirmation_token,
      },
    });
    if (
      result.schema_version !== "oysterun.host_deprovision_result.v2" ||
      !["deprovisioned", "already_deprovisioned"].includes(result.status) ||
      result.host_id !== identity.hostId ||
      result.binding_digest !== plan.binding_digest
    ) {
      throw new CloudRequestError("Cloud did not return a terminal retirement result for this Host");
    }
    hostConfig.markCloudIdentityDeprovisioned({ expectedHostId: identity.hostId });
    return {
      status: result.status === "deprovisioned" ? "retired" : "already_retired",
      host_id: identity.hostId,
      managed_hostname: result.managed_hostname ?? null,
    };
  } catch (error) {
    if (!(error instanceof CloudRequestError)) throw error;
    return { status: "not_retired", host_id: identity.hostId, reason: error.message };
  }
}
