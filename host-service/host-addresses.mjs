// P671 / P848 / P852: one Host can be reached at several addresses (its permanent h- Managed
// address, its custom Managed name, its active self-hosted HTTPS/fixed-IP origin, and the local port).
//
// host_address is the shareable remote address a user/Agent should open now:
// - Dual-mode (Managed + Self-Hosted active): honors selfHostedAgentPreference ("self_hosted" default | "managed_tunnel").
// - Self-Hosted only: active self-hosted Dashboard URL.
// - Managed only: custom name once active, else h-.
// - Local only: null (never leaks stale unbound remote URLs or disabled self-hosted URLs).
// host_origins lists every active address of this Host, so the web treats a link to
// any of them as this Host.
export function buildHostAddresses({
  publicEndpoint,
  configManagedEndpoint,
  publicUrl,
  routeNames,
  port,
  remoteEnabled,
  selfHostedEnabled = false,
  selfHostedUrl = null,
  selfHostedAgentPreference = "self_hosted",
}) {
  const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
  const localOrigins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  const managedEnabled = remoteEnabled !== false;
  const managedAddress = managedEnabled
    ? text(publicEndpoint) || text(configManagedEndpoint)
    : null;
  const activeSelfHosted =
    selfHostedEnabled === true && text(selfHostedUrl) ? text(selfHostedUrl) : null;

  if (!managedEnabled && !activeSelfHosted) {
    return {
      host_address: null,
      host_origins: localOrigins,
    };
  }

  let hostAddress = null;
  if (activeSelfHosted && managedAddress) {
    hostAddress =
      selfHostedAgentPreference === "managed_tunnel" ? managedAddress : activeSelfHosted;
  } else {
    hostAddress = activeSelfHosted || managedAddress;
  }

  const origins = [];
  const candidates = [
    hostAddress,
    activeSelfHosted,
    ...(managedEnabled
      ? [
          managedAddress,
          configManagedEndpoint,
          publicUrl,
          routeNames?.managed_endpoint,
          routeNames?.custom_endpoint,
        ]
      : []),
    ...localOrigins,
  ];
  for (const candidate of candidates) {
    const value = text(candidate);
    if (!value) continue;
    try {
      const origin = new URL(value).origin;
      if (!origins.includes(origin)) origins.push(origin);
    } catch {
      // Ignore malformed candidate strings safely.
    }
  }
  return {
    host_address: hostAddress ? new URL(hostAddress).origin : null,
    host_origins: origins,
  };
}
