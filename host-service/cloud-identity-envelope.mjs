export const PRODUCT_CLOUD_BACKEND_URL = "https://api.oysterun.com";
// Canonical Cloud envelope normalization; independent of filesystem layout.
const normalizeString = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
export function normalizeCloudBackendUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function normalizeCloudIdentity(source = {}) {
  const identity = isPlainObject(source) ? source : {};
  const explicitDeviceId = normalizeString(identity.device_id);
  const explicitHostId = normalizeString(identity.host_id);
  if (
    explicitDeviceId &&
    explicitHostId &&
    explicitDeviceId !== explicitHostId
  ) {
    throw new Error("device_id/host_id aliases conflict");
  }
  const explicitDeviceToken = normalizeString(identity.device_token);
  const explicitHostCredential = normalizeString(identity.host_credential);
  if (
    explicitDeviceToken &&
    explicitHostCredential &&
    explicitDeviceToken !== explicitHostCredential
  ) {
    throw new Error("device_token/host_credential aliases conflict");
  }
  const deviceId = explicitDeviceId || explicitHostId;
  const deviceToken = explicitDeviceToken || explicitHostCredential;
  const backendUrl = normalizeCloudBackendUrl(identity.backend_url);
  const normalized = {
    version: 1,
  };
  if (backendUrl && backendUrl !== PRODUCT_CLOUD_BACKEND_URL) {
    normalized.backend_url = backendUrl;
  }
  if (deviceId) {
    normalized.device_id = deviceId;
    normalized.host_id = deviceId;
  }
  if (deviceToken) {
    normalized.device_token = deviceToken;
    normalized.host_credential = deviceToken;
  }
  for (const key of [
    "registered_at",
    "cloud_registration_state",
    "onboarding_token",
    "onboarding_url",
    "device_signing_public_key",
    "device_signing_kid",
    "cloud_public_key",
    "registration_request_id",
    "registration_request_credential",
    "bound_email_display",
    "claimed_at",
    "bound_user_id",
  ]) {
    const value = normalizeString(identity[key]);
    if (value) normalized[key] = value;
  }
  const boundProvider = normalizeString(identity.bound_provider)?.toLowerCase();
  if (boundProvider === "apple" || boundProvider === "google") {
    normalized.bound_provider = boundProvider;
  }
  if (deviceId && deviceToken && !normalized.cloud_registration_state) {
    normalized.cloud_registration_state = "registered";
  }
  return normalized;
}

export function hasCloudIdentityValue(identity = {}) {
  return [
    "backend_url",
    "device_id",
    "device_token",
    "registered_at",
    "cloud_registration_state",
    "onboarding_token",
    "onboarding_url",
    "device_signing_public_key",
    "device_signing_kid",
    "cloud_public_key",
    "registration_request_id",
    "registration_request_credential",
    "bound_provider",
    "bound_email_display",
    "claimed_at",
    "bound_user_id",
  ].some((key) => normalizeString(identity[key]));
}
