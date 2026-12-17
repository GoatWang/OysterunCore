import { DEBUG_OPTIONS_REGISTRY } from "./debug-options-registry.mjs";
// Canonical field ownership shared by config IO and storage migration.
export const CLOUD_IDENTITY_KEYS = Object.freeze([
  "backend_url",
  "host_id",
  "host_credential",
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
]);

export const DEBUG_CONFIG_KEYS = Object.freeze(DEBUG_OPTIONS_REGISTRY.map(entry => entry.key));
