// P671 / P848: one Host can be reached at several addresses (its permanent h- Managed
// address, its custom Managed name, the local port).
//
// host_address is the shareable remote address a user should open now: the custom
// name once its proxy is active, else h- (FrpAgent.publicEndpoint, P484); before
// the Managed connector starts when remote is enabled, the configured h- address;
// a Local only / route-less Host has host_address = null and never leaks stale
// unbound remote URLs into host_address or host_origins.
// host_origins lists every active address of this Host, so the web treats a link to
// any of them as this Host.
export function buildHostAddresses({
  publicEndpoint,
  configManagedEndpoint,
  publicUrl,
  routeNames,
  port,
  remoteEnabled,
}) {
  const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
  const localOrigins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  if (remoteEnabled === false) {
    return {
      host_address: null,
      host_origins: localOrigins,
    };
  }
  const hostAddress = text(publicEndpoint) || text(configManagedEndpoint);
  const origins = [];
  for (const candidate of [
    hostAddress,
    configManagedEndpoint,
    publicUrl,
    routeNames?.managed_endpoint,
    routeNames?.custom_endpoint,
    ...localOrigins,
  ]) {
    const value = text(candidate);
    if (!value) continue;
    const origin = new URL(value).origin;
    if (!origins.includes(origin)) origins.push(origin);
  }
  return {
    host_address: hostAddress ? new URL(hostAddress).origin : null,
    host_origins: origins,
  };
}
