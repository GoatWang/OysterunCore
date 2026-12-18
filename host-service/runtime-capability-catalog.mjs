export const HOST_PRODUCT_CAPABILITY_BACKED_API = Object.freeze({
  "mail:create": true,
  "mail:read": true,
  "mail:update": true,
  "mail:delete": true,
  "notifications:read": true,
  "notifications:send": true,
  "session:list": true,
  "session:read_status": true,
  "session:send": true,
  "session:create": true,
  "session:update": true,
  "session:control": true,
  "session:read_transcript": true,
  "scheduler:read": true,
  "scheduler:run": true,
  "scheduler:update": true,
  "website:read": true,
  "website:update": true,
  "telegram:read": true,
  "telegram:update": true,
  // P611: read-only token, plan-limit and tunnel-traffic usage for agents.
  "usage:read": true,
  // P610: read-only status of the Oysterun skill sets in project folders.
  "skills:read": true,
  // P835: Agent bug-report single-draft read/upload/draft/clear (never submit).
  "bug_report:read": true,
  "bug_report:draft": true,
});

export const PROHIBITED_RUNTIME_CAPABILITY_NAMES = Object.freeze([
  "host:restart",
  "host:update",
  "host:admin_config",
  "host:runtime_config",
  "credentials:read",
  "credentials:write",
  "provider:auth",
  "provider_skill:install",
  "provider_skill:update",
  "provider_skill:remove",
  "filesystem:unrestricted",
]);

export function listHostBackedProductCapabilityScopes(
  backedApi = HOST_PRODUCT_CAPABILITY_BACKED_API
) {
  const prohibited = new Set(PROHIBITED_RUNTIME_CAPABILITY_NAMES);
  return Object.entries(backedApi)
    .filter(([, backed]) => backed === true)
    .map(([scope]) => scope)
    .filter((scope) => {
      if (prohibited.has(scope)) {
        throw new Error(`Prohibited runtime capability: ${scope}`);
      }
      return true;
    });
}

export const HOST_PRODUCT_CAPABILITY_SCOPES = Object.freeze(
  listHostBackedProductCapabilityScopes()
);

export const DEFAULT_HOST_PRODUCT_CAPABILITIES = Object.freeze(
  Object.fromEntries(HOST_PRODUCT_CAPABILITY_SCOPES.map((scope) => [scope, true]))
);

export function isHostBackedProductCapability(scope) {
  return HOST_PRODUCT_CAPABILITY_BACKED_API[scope] === true;
}
