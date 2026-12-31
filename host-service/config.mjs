import { CLOUD_IDENTITY_KEYS, DEBUG_CONFIG_KEYS } from "./config-storage-shape.mjs";
import { PRODUCT_CLOUD_BACKEND_URL, normalizeCloudBackendUrl, normalizeCloudIdentity, hasCloudIdentityValue } from "./cloud-identity-envelope.mjs";
import { readSelfHostedConfig } from "./self-hosted.mjs";
import {
  CloudIsolationGuardError,
  assertExpectedCloudOrigin,
  normalizeOriginUrl,
  readExpectedCloudOrigin,
} from "./connectivity/cloud-isolation-guard.mjs";
import {
  TaskEnrollmentError,
  normalizeTaskEnrollmentRecord,
  taskEnrollmentBindingsEqual,
} from "./task-enrollment.mjs";
import { initializeHostStorage, storageMigrationFiles } from "./storage-migration.mjs";
import { withStorageLock, hostStorageLockPath } from "./storage-lock.mjs";
import { hostStoragePath, resolveHostStorage } from "./storage-layout.mjs";
import { execFileSync } from "child_process";
import { DEFAULT_USER_HOST_PORT, parseHostPort, readUserHostPort, assertUserHostProcess } from "./host-port-resolution.mjs";
import { fileURLToPath } from "node:url";
import { getHostRuntimeMetadataPath } from "./host-runtime-diagnostics.mjs";
import { userHostDatabasePaths } from "./installer-reinstall-bindings.mjs";
import {
  readFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  realpathSync,
} from "fs";
import {
  mkdir as mkdirAsync,
  realpath as realpathAsync,
  stat as statAsync,
} from "fs/promises";
import { dirname, join, resolve } from "path";
import { homedir, hostname as osHostname } from "os";
import { randomBytes, randomUUID } from "crypto";
import {
  hashDashboardPassword,
  normalizeDashboardPasswordHash,
} from "./dashboard-password.mjs";
import { writeAtomicTextFile } from "./atomic-file.mjs";
import { normalizeVoiceInputPreference } from "./voice-input-service.mjs";
import {
  preserveLegacyCapabilitySettingFields,
} from "./runtime-capability-retirement.mjs";

/**
 * Persistent local config for the Oysterun host service.
 * Product config is stored at ~/.oysterun/config.json.
 * Moved debug-only controls are stored at ~/.oysterun/config.debug.json.
 */

export function getConfigDir() {
  return process.env.OYSTERUN_CONFIG_DIR || join(homedir(), ".oysterun");
}

export function getHostDbPath(configDir = getConfigDir()) {
  return hostStoragePath(configDir, "oysterun.sqlite");
}

export function getConfigSource() {
  return process.env.OYSTERUN_CONFIG_DIR
    ? "OYSTERUN_CONFIG_DIR"
    : "HOME_DEFAULT";
}

function getResolvedConfigPath() {
  return hostStoragePath(getConfigDir(), "config.json");
}

function getResolvedCloudIdentityPath() {
  return hostStoragePath(getConfigDir(), "cloud_identity.json");
}

function getResolvedDebugConfigPath() {
  return hostStoragePath(getConfigDir(), "config.debug.json");
}

const DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_ENV_KEY =
  "OYSTERUN_DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER";
let syncedDebugLargeToolSpilloverProviderPreviousEnvValue;
let syncedDebugLargeToolSpilloverProviderFromConfig = false;

function getResolvedLegacyDefaultAgentConfigPath() {
  return hostStoragePath(getConfigDir(), "default-agent-config.json");
}

function normalizeHostNameSegment(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\s+/g, "-");
}

function resolveSystemLocalHostName() {
  try {
    const localHostName = execFileSync("scutil", ["--get", "LocalHostName"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const normalized = normalizeHostNameSegment(localHostName);
    if (normalized) return normalized;
  } catch {
    // macOS Host installs should have scutil; fall back for non-mac or reduced test environments.
  }
  return normalizeHostNameSegment(osHostname()) || "localhost";
}

export function deriveProductDefaultBrowsePath(homeDir = homedir()) {
  return resolve(join(homeDir, "OysterunAgents"));
}

export function ensureProductDefaultBrowsePath() {
  const defaultRoot = deriveProductDefaultBrowsePath();
  mkdirSync(defaultRoot, { recursive: true });
  return realpathSync(defaultRoot);
}

// P337: resolved on first use, not at import, so loading this module (for
// example for `oysterun <module> --help`) starts no process.
let defaultHostDisplayName = null;
function resolveDefaultHostDisplayName() {
  defaultHostDisplayName ??= `oysterun-${resolveSystemLocalHostName()}`;
  return defaultHostDisplayName;
}

export const PRODUCTION_HOST_PORT = DEFAULT_USER_HOST_PORT;
export const LEGACY_FALLBACK_HOST_PORT = 3456;
export { PRODUCT_CLOUD_BACKEND_URL } from "./cloud-identity-envelope.mjs";
export const PRODUCT_CLOUD_BACKEND_STAGE = "prod";
export const CLOUD_BACKEND_STAGE_QUERY_PARAM = "oysterun_stage";
export const CLOUD_BACKEND_STAGE_OPTIONS = Object.freeze(["prod", "beta", "dev"]);
const DEFAULT_SHARED_ALLOWED_PATHS = Object.freeze(["/"]);
export const CLAUDE_MAIN_MODEL_OPTIONS = Object.freeze([
  "opus",
  "sonnet",
  "haiku",
]);
const CLAUDE_STABLE_MODEL_ENTRIES = Object.freeze([
  Object.freeze({
    id: "claude-opus-4-20250514",
    label: "Claude Opus 4",
    alias: "opus",
  }),
  Object.freeze({
    id: "claude-sonnet-4-20250514",
    label: "Claude Sonnet 4",
    alias: "sonnet",
  }),
  Object.freeze({
    id: "claude-haiku-4-5-20251001",
    label: "Claude Haiku 4.5",
    alias: "haiku",
  }),
]);
const CLAUDE_STABLE_MODEL_IDS = Object.freeze(
  CLAUDE_STABLE_MODEL_ENTRIES.map((entry) => entry.id)
);
const CLAUDE_MODEL_ALIASES = Object.freeze(
  CLAUDE_STABLE_MODEL_ENTRIES.reduce(
    (aliases, entry) => ({
      ...aliases,
      [entry.alias]: entry.alias,
      [entry.id]: entry.id,
    }),
    { default: CLAUDE_MAIN_MODEL_OPTIONS[0] }
  )
);
const CLAUDE_REASONING_EFFORT_OPTIONS = Object.freeze([
  "auto",
  "low",
  "medium",
  "high",
  "max",
]);
const CODEX_SAFE_REASONING_EFFORT_OPTIONS = Object.freeze([
  "low",
  "medium",
  "high",
]);
const CODEX_MAX_REASONING_EFFORT_OPTIONS = Object.freeze([
  ...CODEX_SAFE_REASONING_EFFORT_OPTIONS,
  "max",
]);
const CLAUDE_PERMISSION_MODE_OPTIONS = Object.freeze([
  "default",
  "plan",
  "acceptEdits",
  "bypassPermissions",
]);
const CLAUDE_PERMISSION_MODE_OPTION_SET = new Set(CLAUDE_PERMISSION_MODE_OPTIONS);
const CODEX_APPROVAL_POLICY_OPTIONS = Object.freeze([
  "on-request",
  "never",
]);
const XAI_APPROVAL_POLICY_OPTIONS = Object.freeze([
  "always-approve",
  "default",
]);
const XAI_APPROVAL_POLICY_OPTION_SET = new Set(XAI_APPROVAL_POLICY_OPTIONS);
// P423: agy ACP thinking levels; xhigh and max are rejected by agy.
const AGY_REASONING_EFFORT_OPTION_SET = new Set(["low", "medium", "high"]);
const CODEX_APPROVAL_POLICY_OPTION_SET = new Set(CODEX_APPROVAL_POLICY_OPTIONS);
const CLAUDE_PERMISSION_MODE_ALIASES = Object.freeze({
  autoeditapprove: "acceptEdits",
  acceptedits: "acceptEdits",
  bypasspermissions: "bypassPermissions",
  default: "default",
  plan: "plan",
});
const SHARED_REASONING_EFFORT_ALIASES = Object.freeze({
  low: "low",
  medium: "medium",
  high: "high",
  max: "max",
  xhigh: "max",
});
const CLAUDE_REASONING_EFFORT_ALIASES = Object.freeze({
  auto: "auto",
  ...SHARED_REASONING_EFFORT_ALIASES,
});
const CODEX_REASONING_EFFORT_ALIASES = Object.freeze({
  ...SHARED_REASONING_EFFORT_ALIASES,
});

function freezeModelCatalog(entries) {
  return Object.freeze(
    entries.map((entry) =>
      Object.freeze({
        ...entry,
        label: entry.label || entry.id,
        reasoningEffortOptions: Object.freeze([
          ...(entry.reasoningEffortOptions || []),
        ]),
        defaultReasoningEffort: entry.defaultReasoningEffort || null,
        hidden: entry.hidden === true,
        isDefault: entry.isDefault === true,
      })
    )
  );
}

const DEBUG_FIXTURE_MODEL_CATALOG = freezeModelCatalog([
  {
    id: "fast-text",
    label: "Fast Text (P236)",
    reasoningEffortOptions: [],
    defaultReasoningEffort: null,
  },
  {
    id: "0.5s",
    label: "0.5s",
    reasoningEffortOptions: [],
    defaultReasoningEffort: null,
  },
  {
    id: "1s",
    label: "1s",
    reasoningEffortOptions: [],
    defaultReasoningEffort: null,
    isDefault: true,
  },
  {
    id: "5s",
    label: "5s",
    reasoningEffortOptions: [],
    defaultReasoningEffort: null,
  },
  {
    id: "10s",
    label: "10s",
    reasoningEffortOptions: [],
    defaultReasoningEffort: null,
  },
]);

const DEBUG_P135_CODEX_REPLAY_MODEL_CATALOG = freezeModelCatalog([
  {
    id: "p135-codex-replay-default",
    label: "P135 Codex Replay",
    reasoningEffortOptions: [],
    defaultReasoningEffort: null,
    isDefault: true,
  },
]);

const DEBUG_ROUTEC_STRUCTURAL_REPLAY_MODEL_CATALOG = freezeModelCatalog([
  {
    id: "routec-structural-replay",
    label: "Route C Structural Replay",
    reasoningEffortOptions: [],
    defaultReasoningEffort: null,
    isDefault: true,
  },
]);

const PROVIDER_MODEL_CATALOG = Object.freeze({
  claude: freezeModelCatalog([]),
  codex: freezeModelCatalog([]),
  // xAI availability is owned by structured Grok ACP metadata. An empty seed
  // is intentionally not advertised as live availability.
  xai: freezeModelCatalog([]),
  // P423: agy availability is owned by the `agy acp` session/new model option.
  agy: freezeModelCatalog([]),
  // P486: OpenCode availability is owned by the `opencode acp` model option of
  // the providers signed in to OpenCode.
  opencode: freezeModelCatalog([]),
  "debug-fixture": DEBUG_FIXTURE_MODEL_CATALOG,
  "debug-large-tool-spillover": Object.freeze([
    {
      id: "spillover-fake",
      label: "Spillover Fake",
      reasoningEffortOptions: [],
      defaultReasoningEffort: null,
      isDefault: true,
    },
  ]),
  "debug-p135-codex-replay": DEBUG_P135_CODEX_REPLAY_MODEL_CATALOG,
  "debug-routec-structural-replay":
    DEBUG_ROUTEC_STRUCTURAL_REPLAY_MODEL_CATALOG,
});

const DEFAULT_SESSION_DEFAULTS = Object.freeze({
  default_provider: "claude",
  interface_type: "coding",
  web: Object.freeze({
    enabled: false,
    access: "owner_only",
  }),
  notifications: Object.freeze({
    enabled: true,
  }),
  runtime_capabilities: Object.freeze({}),
  claude: Object.freeze({
    model: null,
    reasoning_effort: null,
    permission_mode: "bypassPermissions",
    allow_dangerously_skip_permissions: false,
    dangerous_mode: false,
    image_input_enabled: true,
  }),
  codex: Object.freeze({
    model: null,
    reasoning_effort: null,
    approval_policy: "never",
    sandbox_mode: "danger-full-access",
    dangerous_mode: false,
    search_enabled: false,
    image_input_enabled: false,
    provider_profile: null,
    provider_args: [],
    provider_commands: [],
    provider_config_overrides: {},
  }),
  xai: Object.freeze({
    model: null,
    reasoning_effort: null,
    approval_policy: "always-approve",
    dangerous_mode: false,
    image_input_enabled: false,
  }),
  // P423: agy always runs with full permission (--dangerously-skip-permissions);
  // it has no permission setting.
  agy: Object.freeze({
    model: null,
    reasoning_effort: null,
    dangerous_mode: false,
    image_input_enabled: false,
  }),
  // P486: OpenCode always runs with full permission (Owner Q2-A).
  opencode: Object.freeze({
    model: null,
    reasoning_effort: null,
    dangerous_mode: false,
    image_input_enabled: false,
  }),
});

// These exact full-shape defaults should be rewritten through the config loader:
// legacy dangerous bootstrap variants plus older Codex defaults that predate
// Oysterun-owned permission control.
const STALE_PROVIDER_DEFAULTS = Object.freeze({
  claude: Object.freeze([
    Object.freeze({
      model: "opus",
      reasoning_effort: "high",
      permission_mode: "bypassPermissions",
      allow_dangerously_skip_permissions: true,
      dangerous_mode: true,
      image_input_enabled: true,
    }),
  ]),
  codex: Object.freeze([
    Object.freeze({
      model: "gpt-5-codex",
      reasoning_effort: "high",
      approval_policy: "never",
      sandbox_mode: "danger-full-access",
      dangerous_mode: false,
      search_enabled: false,
      image_input_enabled: false,
      provider_profile: null,
      provider_args: [],
      provider_commands: [],
      provider_config_overrides: {},
    }),
    Object.freeze({
      model: "gpt-5-codex",
      reasoning_effort: "high",
      approval_policy: "never",
      sandbox_mode: "workspace-write",
      dangerous_mode: false,
      search_enabled: false,
      image_input_enabled: false,
      provider_profile: null,
      provider_args: [],
      provider_commands: [],
      provider_config_overrides: {},
    }),
    Object.freeze({
      model: "gpt-5-codex",
      reasoning_effort: "high",
      approval_policy: "never",
      sandbox_mode: "danger-full-access",
      dangerous_mode: true,
      search_enabled: false,
      image_input_enabled: false,
      provider_profile: null,
      provider_args: [],
      provider_commands: [],
      provider_config_overrides: {},
    }),
    Object.freeze({
      model: "gpt-5-codex",
      reasoning_effort: "high",
      approval_policy: "never",
      sandbox_mode: "workspace-write",
      dangerous_mode: true,
      search_enabled: false,
      image_input_enabled: false,
      provider_profile: null,
      provider_args: [],
      provider_commands: [],
      provider_config_overrides: {},
    }),
    Object.freeze({
      model: "gpt-5-codex",
      reasoning_effort: "high",
      approval_policy: "on-request",
      sandbox_mode: "workspace-write",
      dangerous_mode: false,
      search_enabled: false,
      image_input_enabled: false,
      provider_profile: null,
      provider_args: [],
      provider_commands: [],
      provider_config_overrides: {},
    }),
    Object.freeze({
      model: "gpt-5.4",
      reasoning_effort: "max",
      approval_policy: "never",
      sandbox_mode: "danger-full-access",
      dangerous_mode: false,
      search_enabled: false,
      image_input_enabled: false,
      provider_profile: null,
      provider_args: [],
      provider_commands: [],
      provider_config_overrides: {},
    }),
  ]),
});

// Allowed Path restriction is product policy (always disabled), not a config
// value; only its Debug UI visibility remains in config.debug.json.
const DEFAULT_ALLOWED_PATH_DEBUG_CONFIG = Object.freeze({
  debug_ui_enabled: false,
});
const DEFAULT_PROVIDER_PERMISSION_DEBUG_CONFIG = Object.freeze({
  debug_mode_dropdown_enable: false,
});
const DEFAULT_PROVIDER_COMMAND_INTENT = Object.freeze({
  claude: "auto",
  codex: "auto",
  xai: "auto",
  agy: "auto",
  opencode: "auto",
});
const LEGACY_TELEGRAM_PRODUCT_FLAG_KEY = ["telegram", "feature", "enabled"].join(
  "_"
);
const RETIRED_MANAGED_TUNNEL_DIAGNOSTICS_UI_FLAG_KEY = [
  "debug",
  "managed",
  "tunnel",
  "diagnostics",
  "ui",
  "enabled",
].join("_");

export const RETIRED_HOST_ADDRESS_CONFIG_KEYS = Object.freeze([
  "connection_mode",
  "direct_host_url",
  "public_base_url",
]);

const DEFAULT_CONFIG = Object.freeze({
  port: PRODUCTION_HOST_PORT,
  // Product Cloud endpoint is a tracked code default, not a user preference.
  // config.json must not persist backend_url. Development against a non-default
  // backend must use OYSTERUN_BACKEND_URL or an explicit setup --backend-url
  // override; this does not define a second product Cloud.
  backend_url: PRODUCT_CLOUD_BACKEND_URL,
  local_host_id: null,
  host_id: null,
  host_credential: null,
  device_id: null,
  device_signing_public_key: null,
  device_signing_kid: null,
  cloud_public_key: null,
  device_token: null,
  tunnel_provider: "frp",
  managed_tunnel_enabled: false,
  managed_tunnel_status: "disabled",
  managed_endpoint: null,
  remote_access_setup_completed_once: false,
  ngrok_domain: null,
  dashboard_user: null,
  dashboard_password_hash: null,
  claude_command: null,
  codex_command: null,
  grok_command: null,
  agy_command: null,
  opencode_command: null,
  provider_command_intent: DEFAULT_PROVIDER_COMMAND_INTENT,
  provider_command_auto_change: {},
  default_browse_path: null,
  show_hidden_files: true,
  notification_sound_web_enabled: true,
  notification_sound_app_enabled: true,
  restore_previous_sessions_after_restart: true,
  daily_telemetry_enabled: false,
  daily_telemetry_consent_recorded_at: null,
  telemetry_id: null,
  environment_lifecycle: null,
  voice_input: Object.freeze({
    enabled: false,
  }),
  debug_preferences_panel_enabled: false,
  debug_fixture_provider_enabled: false,
  // Test transport only; the existing debug_fixture_provider_enabled gate also applies.
  debug_telegram_mock_enabled: false,
  debug_large_tool_spillover_provider_enabled: false,
  debug_p135_codex_replay_provider_enabled: false,
  debug_routec_structural_replay_provider_enabled: false,
  debug_show_capability_ui: false,
  show_interface_style_in_session_setup_profile: false,
  debug_dashboard_session_ttl_hours: -1,
  debug_routec_facade_token_ttl_ms: -1,
  debug_host_artifact_writes_enabled: false,
  debug_apns_runtime_observability_enabled: false,
  debug_routec_facade_transcript_enabled: false,
  debug_routec_auth_loss_diagnostics_enabled: false,
  debug_routec_runtime_proof_artifacts_enabled: false,
  debug_routec_chat_liveness_diagnostics_enabled: false,
  debug_routec_host2_intake_diagnostics_enabled: false,
  debug_routec_viewport_geometry_diagnostics_enabled: false,
  debug_session_setup_provider_check_diagnostics_enabled: false,
  debug_routec_internal_connectivity_status_bar_enabled: false,
  debug_routec_tool_detail_source_ui_enabled: false,
  debug_notification_diagnostics_ui_enabled: false,
  debug_managed_tunnel_relay_only_enabled: false,
  debug_routec_facade_transcript_rotation_enabled: true,
  debug_routec_facade_transcript_max_bytes: 262144,
  debug_routec_facade_transcript_max_files: 3,
  debug_host_preferences_full_disk_access_block_enabled: false,
  debug_host_preferences_beta_update_enabled: false,
  debug_cloud_backend_stage: PRODUCT_CLOUD_BACKEND_STAGE,
  allowed_path: DEFAULT_ALLOWED_PATH_DEBUG_CONFIG,
  provider_permission: DEFAULT_PROVIDER_PERMISSION_DEBUG_CONFIG,
  routec_matrix_storage_cache_enabled: true,
  routec_matrix_sync_idle_long_poll_timeout_ms: 30000,
  routec_matrix_sync_active_coalesce_ms: 1000,
  transcript_retention_days: null,
  get display_name() { return resolveDefaultHostDisplayName(); },
  onboarding_token: null,
  onboarding_url: null,
  registered_at: null,
  session_defaults: DEFAULT_SESSION_DEFAULTS,
});


const DEBUG_CONFIG_KEY_SET = new Set(DEBUG_CONFIG_KEYS);
const LEGACY_RUNTIME_DEBUG_CONFIG_KEYS = DEBUG_CONFIG_KEYS.filter(
  (key) => key !== "allowed_path" && key !== "provider_permission" &&
    key !== "debug_telegram_mock_enabled" && key !== "debug_preferences_panel_enabled"
);

function syncDebugLargeToolSpilloverProviderEnv(config = {}) {
  if (config?.debug_large_tool_spillover_provider_enabled === true) {
    if (!syncedDebugLargeToolSpilloverProviderFromConfig) {
      syncedDebugLargeToolSpilloverProviderPreviousEnvValue =
        process.env[DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_ENV_KEY];
      syncedDebugLargeToolSpilloverProviderFromConfig = true;
    }
    process.env[DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_ENV_KEY] = "true";
    return;
  }

  if (!syncedDebugLargeToolSpilloverProviderFromConfig) return;
  if (syncedDebugLargeToolSpilloverProviderPreviousEnvValue === undefined) {
    delete process.env[DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_ENV_KEY];
  } else {
    process.env[DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_ENV_KEY] =
      syncedDebugLargeToolSpilloverProviderPreviousEnvValue;
  }
  syncedDebugLargeToolSpilloverProviderPreviousEnvValue = undefined;
  syncedDebugLargeToolSpilloverProviderFromConfig = false;
}


const CLOUD_IDENTITY_KEY_SET = new Set(CLOUD_IDENTITY_KEYS);

const DIRECT_SETUP_DEFAULTS = Object.freeze({
  get display_name() { return resolveDefaultHostDisplayName(); },
});

function isPlainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function cloneValue(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function cloneModelCatalogEntry(entry) {
  if (!entry) return null;
  return {
    ...entry,
    reasoningEffortOptions: [...entry.reasoningEffortOptions],
  };
}

function getProviderCatalog(providerId) {
  return PROVIDER_MODEL_CATALOG[providerId] || [];
}

function getProviderModelCatalogEntry(providerId, value) {
  const normalizedModel = normalizeString(value)?.toLowerCase();
  if (!normalizedModel) return null;
  return (
    getProviderCatalog(providerId).find(
      (entry) => entry.id === normalizedModel
    ) || null
  );
}

function getDefaultProviderModelCatalogEntry(providerId) {
  const providerCatalog = getProviderCatalog(providerId);
  return (
    providerCatalog.find((entry) => entry.isDefault) ||
    providerCatalog[0] ||
    null
  );
}

export function normalizeClaudeModel(value) {
  const normalized = normalizeString(value);
  if (!normalized) return null;
  const lowered = normalized.toLowerCase();
  if (CLAUDE_MODEL_ALIASES[lowered]) {
    return CLAUDE_MODEL_ALIASES[lowered];
  }
  const variantMatch = /^(opus|sonnet|haiku)\[[a-z0-9][a-z0-9._-]*\]$/.exec(
    lowered
  );
  if (variantMatch) {
    return variantMatch[1];
  }
  return CLAUDE_STABLE_MODEL_IDS.includes(lowered) ? lowered : null;
}

export function normalizeProviderModel(providerId, value) {
  if (providerId === "claude") {
    return normalizeClaudeModel(value);
  }
  const normalized = normalizeString(value);
  return normalized ? normalized.toLowerCase() : null;
}

function normalizePersistedProviderModel(providerId, value) {
  // Persist the provider-returned identifier, including Claude’s live "default" alias.
  const normalized = providerId === "claude" ? null : normalizeProviderModel(providerId, value);
  if (providerId !== "claude") return normalized;
  const dynamicModel = normalizeString(value)?.toLowerCase() || null;
  if (!dynamicModel) return null;
  return /^[a-z0-9][a-z0-9._-]*(?:\[[a-z0-9][a-z0-9._-]*\])?$/.test(
    dynamicModel
  )
    ? dynamicModel
    : null;
}

export function getProviderModelCatalog(providerId) {
  return getProviderCatalog(providerId).map((entry) =>
    cloneModelCatalogEntry(entry)
  );
}

export function getProviderModelCatalogSeed(providerId) {
  return getProviderModelCatalog(providerId);
}

export function getProviderReasoningEffortOptions(providerId, modelId = null) {
  if (providerId === "claude") {
    const entry =
      getProviderModelCatalogEntry(providerId, modelId) ||
      getDefaultProviderModelCatalogEntry(providerId);
    return entry
      ? [...entry.reasoningEffortOptions]
      : [...CLAUDE_REASONING_EFFORT_OPTIONS];
  }
  if (providerId === "codex") {
    const entry =
      getProviderModelCatalogEntry(providerId, modelId) ||
      getDefaultProviderModelCatalogEntry(providerId);
    return entry
      ? [...entry.reasoningEffortOptions]
      : [...CODEX_SAFE_REASONING_EFFORT_OPTIONS];
  }
  return [];
}

export function getProviderPermissionModeOptions(providerId) {
  if (providerId === "claude") {
    return [...CLAUDE_PERMISSION_MODE_OPTIONS];
  }
  return [];
}

export function getProviderApprovalPolicyOptions(providerId) {
  if (providerId === "codex") {
    return [...CODEX_APPROVAL_POLICY_OPTIONS];
  }
  if (providerId === "xai") return [...XAI_APPROVAL_POLICY_OPTIONS];
  return [];
}

export function getDefaultProviderReasoningEffort(providerId, modelId = null) {
  const defaults = DEFAULT_SESSION_DEFAULTS[providerId];
  const entry =
    getProviderModelCatalogEntry(providerId, modelId) ||
    getDefaultProviderModelCatalogEntry(providerId);
  return (
    entry?.defaultReasoningEffort ||
    (typeof defaults?.reasoning_effort === "string"
      ? defaults.reasoning_effort
      : null)
  );
}

export function normalizeProviderReasoningEffort(
  providerId,
  value,
  modelId = null
) {
  const normalized = normalizeString(value);
  if (!normalized) return null;
  const lowered = normalized.toLowerCase();
  if (providerId === "codex") {
    const aliased = CODEX_REASONING_EFFORT_ALIASES[lowered] || null;
    if (!aliased) return null;
    return aliased;
  }
  if (providerId === "xai") {
    return /^[a-z0-9][a-z0-9._-]*$/.test(lowered) ? lowered : null;
  }
  if (providerId === "agy") {
    return AGY_REASONING_EFFORT_OPTION_SET.has(lowered) ? lowered : null;
  }
  // P486: OpenCode lists its effort values per model (none … max).
  if (providerId === "opencode") {
    return /^[a-z0-9][a-z0-9._-]*$/.test(lowered) ? lowered : null;
  }
  if (providerId !== "claude") {
    return null;
  }
  const aliased = CLAUDE_REASONING_EFFORT_ALIASES[lowered] || null;
  if (!aliased) return null;
  return aliased;
}

export function toProviderNativeReasoningEffort(
  providerId,
  value,
  modelId = null
) {
  const normalized = normalizeProviderReasoningEffort(
    providerId,
    value,
    modelId
  );
  if (!normalized) return null;
  if (providerId === "claude" && normalized === "auto") {
    return null;
  }
  if (providerId === "codex" && normalized === "max") {
    return "xhigh";
  }
  return normalized;
}

export function getProviderModelOptions(providerId) {
  return getProviderCatalog(providerId).map((entry) => entry.id);
}

export function getDefaultProviderModel(providerId) {
  return getDefaultProviderModelCatalogEntry(providerId)?.id || null;
}

function buildInitialInterfaceConfig(providerId, sessionDefaults) {
  // P812 (Owner Option A): brand-new folders leave model and reasoning_effort unset so
  // each provider's official default applies unless the folder or user explicitly chooses one.
  const interfaceConfig = {
    provider: providerId,
    type: sessionDefaults.interface_type,
    model: null,
    reasoning_effort: null,
  };

  if (providerId === "claude") {
    interfaceConfig.permission_mode = sessionDefaults.claude.permission_mode;
    interfaceConfig.allow_dangerously_skip_permissions =
      sessionDefaults.claude.allow_dangerously_skip_permissions === true;
    interfaceConfig.dangerous_mode =
      sessionDefaults.claude.dangerous_mode === true;
    interfaceConfig.image_input_enabled =
      sessionDefaults.claude.image_input_enabled === true;
    return interfaceConfig;
  }

  if (providerId === "xai") {
    interfaceConfig.approval_policy = sessionDefaults.xai.approval_policy;
    interfaceConfig.dangerous_mode = false;
    interfaceConfig.image_input_enabled = false;
    return interfaceConfig;
  }

  if (providerId === "agy" || providerId === "opencode") {
    interfaceConfig.dangerous_mode = false;
    interfaceConfig.image_input_enabled = false;
    return interfaceConfig;
  }

  if (providerId !== "codex") return interfaceConfig;
  interfaceConfig.approval_policy = sessionDefaults.codex.approval_policy;
  interfaceConfig.dangerous_mode =
    sessionDefaults.codex.dangerous_mode === true;
  interfaceConfig.search_enabled =
    sessionDefaults.codex.search_enabled === true;
  interfaceConfig.image_input_enabled =
    sessionDefaults.codex.image_input_enabled === true;
  return interfaceConfig;
}

export function buildInitialSharedAgentConfig(
  sessionDefaults = getDefaultSessionDefaults(),
  requestedProvider = null
) {
  const normalizedSessionDefaults = normalizeSessionDefaults(sessionDefaults);
  const providerId = requestedProvider || normalizedSessionDefaults.default_provider;
  return {
    interface: buildInitialInterfaceConfig(
      providerId,
      normalizedSessionDefaults
    ),
    workspace_policy: {
      root: ".",
    },
    permissions: {
      allowed_paths: getDefaultSharedAllowedPaths(),
    },
    ui: {
      default_surface: normalizedSessionDefaults.interface_type,
    },
  };
}

function normalizeProviderCommand(value, providerId) {
  const normalized = normalizeString(value);
  if (!normalized) return null;
  return normalized;
}

// P759: the last automatic command change per provider, shown under the Host
// Preferences command field as previous -> current.
function normalizeProviderCommandAutoChange(value) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    throw new Error("provider_command_auto_change must be an object");
  }
  const normalized = {};
  for (const [providerId, change] of Object.entries(value)) {
    if (!["claude", "codex", "xai", "agy", "opencode"].includes(providerId)) {
      throw new Error(`provider_command_auto_change.${providerId} is not a provider`);
    }
    if (
      !isPlainObject(change) ||
      !normalizeString(change.previous) ||
      !normalizeString(change.current) ||
      !normalizeString(change.changed_at)
    ) {
      throw new Error(
        `provider_command_auto_change.${providerId} requires previous, current and changed_at`
      );
    }
    const source = change.source === undefined || change.source === null ? null : normalizeString(change.source);
    if (source !== null && source !== "user_path" && source !== "fallback_location") {
      throw new Error(`provider_command_auto_change.${providerId}.source must be user_path or fallback_location`);
    }
    normalized[providerId] = {
      previous: normalizeString(change.previous),
      current: normalizeString(change.current),
      changed_at: normalizeString(change.changed_at),
      ...(source ? { source } : {}),
    };
  }
  return normalized;
}

function normalizeProviderCommandIntent(value, commands = {}) {
  if (value !== undefined && value !== null && !isPlainObject(value)) {
    throw new Error("provider_command_intent must be an object");
  }
  const source = isPlainObject(value) ? value : {};
  const normalized = {};
  for (const providerId of ["claude", "codex", "xai", "agy", "opencode"]) {
    const stored = source[providerId];
    if (
      stored !== undefined &&
      stored !== "auto" &&
      stored !== "manual" &&
      stored !== "disabled"
    ) {
      throw new Error(
        `provider_command_intent.${providerId} must be auto, manual, or disabled`
      );
    }
    normalized[providerId] = stored ||
      (commands[providerId] && commands[providerId] !== providerId
        ? "manual"
        : "auto");
  }
  return normalized;
}

function normalizeBooleanWithDefault(value, fallback = false) {
  if (value === undefined || value === null) {
    return fallback === true;
  }
  return normalizeBoolean(value);
}

function normalizeManagedTunnelEnabled(value, managedEndpoint = null) {
  if (value === undefined || value === null) {
    // Pre-P848 registered Hosts with managed_endpoint already stored keep
    // Managed Tunnel enabled; fresh Local-first Hosts default to false.
    return managedEndpoint ? true : DEFAULT_CONFIG.managed_tunnel_enabled;
  }
  if (typeof value !== "boolean") {
    throw new Error("managed_tunnel_enabled must be boolean");
  }
  return value;
}

function normalizeManagedTunnelStatus(
  value,
  { enabled = false, endpoint = null } = {}
) {
  if (
    value === "disabled" ||
    value === "denied" ||
    value === "pending" ||
    value === "ready" ||
    value === "deprovisioned"
  ) {
    return value;
  }
  if (value !== undefined && value !== null) {
    throw new Error(
      "managed_tunnel_status must be disabled, denied, pending, ready, or deprovisioned"
    );
  }
  return enabled === true && normalizeStoredPublicBaseUrl(endpoint)
    ? "ready"
    : DEFAULT_CONFIG.managed_tunnel_status;
}

function normalizePositiveIntegerWithDefault(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const parsed =
    typeof value === "number" && Number.isFinite(value)
      ? Math.floor(value)
      : Number.parseInt(value, 10);
  return parsed > 0 ? parsed : fallback;
}

function normalizeStoredPublicBaseUrl(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeDisplayName(value) {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : resolveDefaultHostDisplayName();
}

const SUPPORTED_HOST_DEFAULT_INTERFACE_TYPES = Object.freeze(["coding"]);

export function normalizeHostDefaultInterfaceType(value) {
  return SUPPORTED_HOST_DEFAULT_INTERFACE_TYPES.includes(value)
    ? value
    : DEFAULT_SESSION_DEFAULTS.interface_type;
}

function normalizeInterfaceType(value) {
  return normalizeHostDefaultInterfaceType(value);
}

function normalizeBoolean(value) {
  return value === true;
}

function normalizeTranscriptRetentionDays(_value) {
  return null;
}

function normalizeSessionDefaultWebAccess(value) {
  const normalized = normalizeString(value) || DEFAULT_SESSION_DEFAULTS.web.access;
  if (["owner_only", "password", "public"].includes(normalized)) {
    return normalized;
  }
  return DEFAULT_SESSION_DEFAULTS.web.access;
}

function normalizeSessionDefaultWebConfig(value) {
  const source = isPlainObject(value) ? value : {};

  return {
    enabled: source.enabled === true,
    access: normalizeSessionDefaultWebAccess(source.access),
  };
}

function normalizeSessionDefaultNotificationsConfig(value) {
  const source = isPlainObject(value) ? value : {};
  return {
    enabled: normalizeBooleanWithDefault(
      source.enabled,
      DEFAULT_SESSION_DEFAULTS.notifications.enabled
    ),
  };
}

function normalizeSessionDefaultRuntimeCapabilities(value) {
  if (!isPlainObject(value)) return {};
  const normalized = {};
  for (const [key, enabled] of Object.entries(value)) {
    if (typeof key !== "string" || !key.trim()) continue;
    normalized[key.trim()] = enabled === true;
  }
  return normalized;
}

function normalizeDebugDashboardSessionTtlHours(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const numeric = Number(value);
  if (!Number.isInteger(numeric)) {
    throw new Error("debug_dashboard_session_ttl_hours must be an integer");
  }
  if (numeric === -1) {
    return -1;
  }
  if (numeric < 1) {
    throw new Error(
      "debug_dashboard_session_ttl_hours must be -1 or a positive integer"
    );
  }
  return numeric;
}

function normalizeDebugRouteCFacadeTokenTtlMs(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const numeric = Number(value);
  if (!Number.isInteger(numeric)) {
    throw new Error("debug_routec_facade_token_ttl_ms must be an integer");
  }
  if (numeric === -1) {
    return -1;
  }
  if (numeric < 1) {
    throw new Error(
      "debug_routec_facade_token_ttl_ms must be -1 or a positive integer"
    );
  }
  return numeric;
}

function normalizeSandboxMode(value) {
  if (typeof value === "string" && value.trim()) {
    const normalized = value.trim().toLowerCase();
    if (normalized === "workspacewrite" || normalized === "workspace-write")
      return "workspace-write";
    if (normalized === "readonly" || normalized === "read-only")
      return "read-only";
    if (
      normalized === "dangerfullaccess" ||
      normalized === "danger-full-access"
    ) {
      return "danger-full-access";
    }
    return normalized;
  }
  return DEFAULT_SESSION_DEFAULTS.codex.sandbox_mode;
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter(Boolean);
}

function normalizeObject(value) {
  return isPlainObject(value) ? value : {};
}

export function normalizeClaudePermissionMode(value) {
  const normalized = normalizeString(value);
  if (!normalized) return null;
  return CLAUDE_PERMISSION_MODE_ALIASES[normalized.toLowerCase()] || normalized;
}

export function normalizeCodexApprovalPolicy(value) {
  const normalized = normalizeString(value)?.toLowerCase();
  if (!normalized) return null;
  return CODEX_APPROVAL_POLICY_OPTION_SET.has(normalized) ? normalized : null;
}

export function normalizeXaiApprovalPolicy(value) {
  const normalized = normalizeString(value)?.toLowerCase();
  return normalized && XAI_APPROVAL_POLICY_OPTION_SET.has(normalized)
    ? normalized
    : null;
}

export function normalizeConfiguredCodexApprovalPolicy(
  value,
  label = "approval_policy"
) {
  if (value === undefined || value === null) return null;
  const normalized = normalizeString(value)?.toLowerCase();
  if (!normalized) {
    throw new Error(`${label} must be a valid Codex approval policy`);
  }
  if (!CODEX_APPROVAL_POLICY_OPTION_SET.has(normalized)) {
    throw new Error(
      `${label} must be one of: ${CODEX_APPROVAL_POLICY_OPTIONS.join(", ")}`
    );
  }
  return normalized;
}

export function getDefaultProviderPermissionPolicy(providerId) {
  if (providerId === "claude") {
    return DEFAULT_SESSION_DEFAULTS.claude.permission_mode;
  }
  if (providerId === "codex") {
    return DEFAULT_SESSION_DEFAULTS.codex.approval_policy;
  }
  if (providerId === "xai") return DEFAULT_SESSION_DEFAULTS.xai.approval_policy;
  return null;
}

export function normalizeProviderPermissionPolicy(providerId, value) {
  if (providerId === "claude") {
    const normalized = normalizeClaudePermissionMode(value);
    return CLAUDE_PERMISSION_MODE_OPTION_SET.has(normalized) ? normalized : null;
  }
  if (providerId === "codex") return normalizeCodexApprovalPolicy(value);
  if (providerId === "xai") return normalizeXaiApprovalPolicy(value);
  return null;
}

export function isDefaultProviderPermissionPolicy(providerId, value) {
  const normalized = normalizeProviderPermissionPolicy(providerId, value);
  const defaultValue = getDefaultProviderPermissionPolicy(providerId);
  return Boolean(normalized && defaultValue && normalized === defaultValue);
}

export function isProviderPermissionDebugModeEnabled(config = {}) {
  return config?.provider_permission?.debug_mode_dropdown_enable === true;
}

function readOptionalObjectFile(configPath, label) {
  if (!existsSync(configPath)) return {};

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf-8"));
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} ${configPath}`);
  }

  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid ${label} root object in ${configPath}`);
  }

  return parsed;
}

function parseRequiredConfigJson(raw, configPath, label) {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} ${configPath}`);
  }
}

function normalizeProviderSessionDefaults(providerId, value) {
  const defaults = DEFAULT_SESSION_DEFAULTS[providerId];
  const source = isPlainObject(value) ? value : {};
  const model =
    normalizePersistedProviderModel(providerId, source.model) || defaults.model;
  const defaultReasoningEffort =
    getDefaultProviderReasoningEffort(providerId, model) ||
    defaults.reasoning_effort;

  if (providerId === "claude") {
    return {
      model,
      model_selection_source: source.model_selection_source === "provider_default" ? "provider_default" : "user",
      reasoning_effort:
        normalizeProviderReasoningEffort(
          providerId,
          source.reasoning_effort,
          model
        ) || defaultReasoningEffort,
      permission_mode:
        normalizeClaudePermissionMode(source.permission_mode) ||
        defaults.permission_mode,
      allow_dangerously_skip_permissions: normalizeBoolean(
        source.allow_dangerously_skip_permissions
      ),
      dangerous_mode: normalizeBoolean(source.dangerous_mode),
      // Claude Host defaults previously persisted false here with no user-facing control.
      // Coerce legacy saved values and missing keys to the current canonical default.
      image_input_enabled: normalizeBooleanWithDefault(
        source.image_input_enabled === false
          ? undefined
          : source.image_input_enabled,
        defaults.image_input_enabled
      ),
    };
  }

  if (providerId === "xai") {
    return {
      model,
      model_selection_source: source.model_selection_source === "provider_default" ? "provider_default" : "user",
      reasoning_effort:
        normalizeProviderReasoningEffort(
          providerId,
          source.reasoning_effort,
          model
        ) || defaultReasoningEffort,
      approval_policy:
        normalizeXaiApprovalPolicy(source.approval_policy) ||
        defaults.approval_policy,
      dangerous_mode: false,
      image_input_enabled: false,
    };
  }

  if (providerId === "agy") {
    return {
      model,
      model_selection_source: source.model_selection_source === "provider_default" ? "provider_default" : "user",
      reasoning_effort:
        normalizeProviderReasoningEffort(
          providerId,
          source.reasoning_effort,
          model
        ) || defaultReasoningEffort,
      dangerous_mode: false,
      image_input_enabled: false,
    };
  }

  if (providerId === "opencode") {
    return {
      model,
      model_selection_source: source.model_selection_source === "provider_default" ? "provider_default" : "user",
      reasoning_effort:
        normalizeProviderReasoningEffort(
          providerId,
          source.reasoning_effort,
          model
        ) || defaultReasoningEffort,
      dangerous_mode: false,
      image_input_enabled: false,
      // P645: the retired Background subagents value is obsolete read-only
      // data: kept as saved, never used, never added.
      ...(typeof source.background_subagents === "boolean"
        ? { background_subagents: source.background_subagents }
        : {}),
    };
  }

  const providerConfigOverrides = normalizeObject(
    source.provider_config_overrides
  );
  delete providerConfigOverrides.model_reasoning_effort;

  return {
    model,
    model_selection_source: source.model_selection_source === "provider_default" ? "provider_default" : "user",
    reasoning_effort:
      normalizeProviderReasoningEffort(
        providerId,
        source.reasoning_effort,
        model
      ) ||
      normalizeProviderReasoningEffort(
        providerId,
        source.provider_config_overrides?.model_reasoning_effort,
        model
      ) ||
      defaultReasoningEffort,
    approval_policy:
      normalizeConfiguredCodexApprovalPolicy(
        source.approval_policy,
        `session_defaults.${providerId}.approval_policy`
      ) || defaults.approval_policy,
    sandbox_mode: normalizeSandboxMode(source.sandbox_mode),
    dangerous_mode: normalizeBoolean(source.dangerous_mode),
    search_enabled: normalizeBoolean(source.search_enabled),
    image_input_enabled: normalizeBooleanWithDefault(
      source.image_input_enabled,
      defaults.image_input_enabled
    ),
    provider_profile: normalizeString(source.provider_profile),
    provider_args: normalizeStringArray(source.provider_args),
    provider_commands: normalizeStringArray(source.provider_commands),
    provider_config_overrides: providerConfigOverrides,
  };
}

function dataShapeEquals(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

// P565: the stale shapes were recorded before P370, whose normalizer adds
// model_selection_source and no longer fills a missing reasoning_effort with the
// old default. Compare the remaining fields exactly, so these saved defaults are
// still rewritten; a provider-default selection is never stale.
function matchesStaleProviderDefaults(current, entry) {
  if (!isPlainObject(current) || current.model_selection_source === "provider_default") {
    return false;
  }
  const {
    model_selection_source: _selectionSource,
    reasoning_effort: currentEffort,
    ...currentRest
  } = current;
  const { reasoning_effort: staleEffort, ...staleRest } = entry;
  return (
    dataShapeEquals(currentRest, staleRest) &&
    (currentEffort === null || currentEffort === staleEffort)
  );
}

function migrateStaleSessionDefaults(sessionDefaults) {
  const next = cloneValue(sessionDefaults);
  const staleClaudeDefaults = STALE_PROVIDER_DEFAULTS.claude;
  const staleCodexDefaults = STALE_PROVIDER_DEFAULTS.codex;
  if (
    staleClaudeDefaults.some((entry) =>
      matchesStaleProviderDefaults(next.claude, entry)
    )
  ) {
    next.claude = cloneValue(DEFAULT_SESSION_DEFAULTS.claude);
  }
  // A rewrite never widens Codex permissions: a stale shape whose approval or
  // sandbox is narrower than the current default is kept as saved.
  const currentCodexDefaults = DEFAULT_SESSION_DEFAULTS.codex;
  if (
    staleCodexDefaults.some(
      (entry) =>
        entry.approval_policy === currentCodexDefaults.approval_policy &&
        entry.sandbox_mode === currentCodexDefaults.sandbox_mode &&
        matchesStaleProviderDefaults(next.codex, entry)
    )
  ) {
    next.codex = cloneValue(DEFAULT_SESSION_DEFAULTS.codex);
  }
  return next;
}

function normalizeDefaultBrowsePathConfigValue(value) {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  // Resolve an explicit setup root before materializing the ordinary default.
  const explicitRoot = process.env.OYSTERUN_DEFAULT_BROWSE_PATH;
  if (explicitRoot !== undefined) {
    return resolveDirectoryPath(explicitRoot, "Default Browse Root");
  }
  return ensureProductDefaultBrowsePath();
}

export function normalizeSessionDefaults(value) {
  const source = isPlainObject(value) ? value : {};
  const defaultProvider = normalizeString(source.default_provider);
  return {
    default_provider: ["claude", "codex", "xai", "agy", "opencode"].includes(defaultProvider)
      ? defaultProvider
      : "claude",
    interface_type: normalizeInterfaceType(source.interface_type),
    web: normalizeSessionDefaultWebConfig(source.web),
    notifications: normalizeSessionDefaultNotificationsConfig(source.notifications),
    runtime_capabilities: normalizeSessionDefaultRuntimeCapabilities(
      source.runtime_capabilities ?? source.runtimeCapabilities
    ),
    claude: normalizeProviderSessionDefaults("claude", source.claude),
    codex: normalizeProviderSessionDefaults("codex", source.codex),
    xai: normalizeProviderSessionDefaults("xai", source.xai),
    agy: normalizeProviderSessionDefaults("agy", source.agy),
    opencode: normalizeProviderSessionDefaults("opencode", source.opencode),
  };
}

function mapLegacyHostDefaultsToSessionDefaults(legacyDefaults = {}) {
  const interfaceConfig = isPlainObject(legacyDefaults.interface)
    ? legacyDefaults.interface
    : {};
  return normalizeSessionDefaults({
    default_provider:
      normalizeString(interfaceConfig.provider) ||
      normalizeString(legacyDefaults.provider),
    interface_type:
      normalizeString(interfaceConfig.type) ||
      normalizeString(legacyDefaults.interface_type),
    web: legacyDefaults.web,
    notifications: legacyDefaults.notifications,
    runtime_capabilities:
      legacyDefaults.runtime_capabilities ?? legacyDefaults.runtimeCapabilities,
    claude: legacyDefaults.claude,
    codex: legacyDefaults.codex,
    xai: legacyDefaults.xai,
    agy: legacyDefaults.agy,
    opencode: legacyDefaults.opencode,
  });
}

function serializeConfig(config) {
  return JSON.stringify(config, null, 2) + "\n";
}

export function normalizeCloudBackendStage(value) {
  const normalized = normalizeString(value)?.toLowerCase();
  return CLOUD_BACKEND_STAGE_OPTIONS.includes(normalized)
    ? normalized
    : PRODUCT_CLOUD_BACKEND_STAGE;
}


export function getCloudIdentityPath() {
  return getResolvedCloudIdentityPath();
}

export function readCloudIdentity() {
  const configPath = getResolvedCloudIdentityPath();
  if (!existsSync(configPath)) return {};
  const parsed = readOptionalObjectFile(configPath, "Host Cloud identity");
  return normalizeCloudIdentity(parsed);
}

export function writeCloudIdentity(updates = {}) {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => writeCloudIdentityUnlocked(updates));
}

function writeCloudIdentityUnlocked(updates = {}) {
  if (!isPlainObject(updates)) {
    throw new Error("cloud identity updates must be an object");
  }
  const current = readCloudIdentity();
  const merged = normalizeCloudIdentity({
    ...current,
    ...updates,
  });
  if (!hasCloudIdentityValue(merged)) {
    rmSync(getResolvedCloudIdentityPath(), { force: true });
    return {};
  }
  mkdirSync(getConfigDir(), { recursive: true });
  writeAtomicTextFile(getResolvedCloudIdentityPath(), serializeConfig(merged));
  return merged;
}

export function markCloudIdentityDeprovisioned({ expectedHostId } = {}) {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => markCloudIdentityDeprovisionedUnlocked({ expectedHostId }));
}

function markCloudIdentityDeprovisionedUnlocked({ expectedHostId } = {}) {
  const current = readCloudIdentity();
  const currentHostId =
    normalizeString(current.host_id) || normalizeString(current.device_id);
  const expected = normalizeString(expectedHostId);
  if (!expected || !currentHostId || expected !== currentHostId) {
    throw new Error(
      "terminal Cloud identity update requires the exact current Host identity"
    );
  }
  const currentCredential =
    normalizeString(current.host_credential) ||
    normalizeString(current.device_token);
  if (!currentCredential) {
    throw new Error(
      "terminal Cloud identity update requires a complete current Host identity"
    );
  }
  const terminal = normalizeCloudIdentity({
    backend_url: current.backend_url,
    device_id: currentHostId,
    host_id: currentHostId,
    registered_at: current.registered_at,
    cloud_registration_state: "deprovisioned",
  });
  mkdirSync(getConfigDir(), { recursive: true });
  writeAtomicTextFile(getResolvedCloudIdentityPath(), serializeConfig(terminal));
  return terminal;
}

export function ensureCloudRegistrationRequest() {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => ensureCloudRegistrationRequestUnlocked());
}

function ensureCloudRegistrationRequestUnlocked() {
  const current = readCloudIdentity();
  const activeHostId =
    normalizeString(current.host_id) || normalizeString(current.device_id);
  const activeHostCredential =
    normalizeString(current.host_credential) ||
    normalizeString(current.device_token);
  if (activeHostId && activeHostCredential) {
    return {
      registration_request_id: activeHostId,
      registration_request_credential: activeHostCredential,
    };
  }
  const existingId = normalizeString(current.registration_request_id);
  const existingCredential = normalizeString(
    current.registration_request_credential
  );
  if (existingId && existingCredential) {
    return {
      registration_request_id: existingId,
      registration_request_credential: existingCredential,
    };
  }
  const generated = {
    registration_request_id: randomUUID(),
    registration_request_credential: randomBytes(32).toString("base64url"),
    cloud_registration_state: "pending",
  };
  writeCloudIdentity(generated);
  return {
    registration_request_id: generated.registration_request_id,
    registration_request_credential: generated.registration_request_credential,
  };
}

export function clearCloudIdentity() {
  rmSync(getResolvedCloudIdentityPath(), { force: true });
  return {};
}

export function readAccountBindingSummary(identity = readCloudIdentity()) {
  const source = isPlainObject(identity) ? identity : {};
  const boundUserId = normalizeString(source.bound_user_id);
  const rawProvider = normalizeString(source.bound_provider)?.toLowerCase() || null;
  const boundProvider =
    rawProvider === "apple" || rawProvider === "google" ? rawProvider : null;
  const boundEmailDisplay = normalizeString(source.bound_email_display);
  const claimedAt = normalizeString(source.claimed_at);
  const hostId = normalizeString(source.host_id) || normalizeString(source.device_id);
  const hostCredential =
    normalizeString(source.host_credential) || normalizeString(source.device_token);
  const bound = Boolean(boundUserId && boundProvider);
  return {
    bound,
    bound_provider: bound ? boundProvider : null,
    bound_email_display: bound ? boundEmailDisplay : null,
    claimed_at: bound ? claimedAt : null,
    bound_user_id: bound ? boundUserId : null,
    cloud_registered: Boolean(hostId && hostCredential),
  };
}

export function writeAccountBindingSummary({
  bound_provider = null,
  bound_email_display = null,
  claimed_at = null,
  bound_user_id = null,
} = {}) {
  const provider = normalizeString(bound_provider)?.toLowerCase() || null;
  const userId = normalizeString(bound_user_id);
  if (!userId || (provider !== "apple" && provider !== "google")) {
    return clearAccountBindingSummary();
  }
  const updated = writeCloudIdentity({
    bound_provider: provider,
    bound_email_display: normalizeString(bound_email_display),
    claimed_at: normalizeString(claimed_at) || new Date().toISOString(),
    bound_user_id: userId,
  });
  return readAccountBindingSummary(updated);
}

export function clearAccountBindingSummary() {
  const updated = writeCloudIdentity({
    bound_provider: null,
    bound_email_display: null,
    claimed_at: null,
    bound_user_id: null,
  });
  return readAccountBindingSummary(updated);
}

function extractCloudIdentityUpdates(updates = {}) {
  const cloudIdentityUpdates = {};
  const runtimeUpdates = {};
  for (const [key, value] of Object.entries(updates || {})) {
    if (CLOUD_IDENTITY_KEY_SET.has(key)) {
      cloudIdentityUpdates[key] = value;
    } else {
      runtimeUpdates[key] = value;
    }
  }
  return {
    cloudIdentityUpdates,
    runtimeUpdates,
    hasCloudIdentityUpdates: Object.keys(cloudIdentityUpdates).length > 0,
    hasRuntimeUpdates: Object.keys(runtimeUpdates).length > 0,
  };
}

function migrateLegacyCloudIdentityFromConfig(config = {}) {
  if (!isPlainObject(config)) return;
  const hasLegacyToken =
    normalizeString(config.device_token) ||
    normalizeString(config.host_credential);
  const hasLegacyHost =
    normalizeString(config.device_id) || normalizeString(config.host_id);
  const hasCloudMaterial =
    hasLegacyToken ||
    hasLegacyHost ||
    normalizeString(config.onboarding_url) ||
    normalizeString(config.device_signing_public_key) ||
    normalizeString(config.registered_at);
  if (!hasCloudMaterial) return;

  const existingIdentity = readCloudIdentity();
  if (hasCloudIdentityValue(existingIdentity)) return;
  writeCloudIdentity({
    backend_url: hasLegacyToken ? config.backend_url : null,
    host_id: config.host_id,
    host_credential: config.host_credential,
    device_id: config.device_id,
    device_token: config.device_token,
    registered_at: config.registered_at,
    cloud_registration_state: hasLegacyToken ? "registered" : "unregistered",
    onboarding_token: config.onboarding_token,
    onboarding_url: config.onboarding_url,
    device_signing_public_key: config.device_signing_public_key,
    device_signing_kid: config.device_signing_kid,
    cloud_public_key: config.cloud_public_key,
  });
}

const TELEMETRY_UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_ENVIRONMENT_LIFECYCLES = new Set(["disposable_task", "standard"]);
const VALID_TELEMETRY_CLOUD_STAGES = new Set(["prod", "beta", "dev"]);

export function normalizeTelemetryId(value) {
  const text = normalizeString(value);
  if (!text || !TELEMETRY_UUID_V4_PATTERN.test(text)) return null;
  return text.toLowerCase();
}

export function normalizeEnvironmentLifecycle(value) {
  const text = normalizeString(value);
  if (!text) return null;
  const lowered = text.toLowerCase();
  return VALID_ENVIRONMENT_LIFECYCLES.has(lowered) ? lowered : null;
}

export function resolveTelemetryCloudBackendStage(config = null) {
  const rawEnv = process.env.OYSTERUN_CLOUD_BACKEND_STAGE;
  if (rawEnv !== undefined && String(rawEnv).trim() !== "") {
    const candidate = String(rawEnv).trim().toLowerCase();
    if (!VALID_TELEMETRY_CLOUD_STAGES.has(candidate)) {
      return { ok: false, error: "invalid_oysterun_stage", raw: String(rawEnv).trim() };
    }
    return { ok: true, stage: candidate };
  }
  const rawDebug = readDebugConfig().debug_cloud_backend_stage;
  if (rawDebug !== undefined && rawDebug !== null && String(rawDebug).trim() !== "") {
    const candidate = String(rawDebug).trim().toLowerCase();
    if (!VALID_TELEMETRY_CLOUD_STAGES.has(candidate)) {
      return { ok: false, error: "invalid_oysterun_stage", raw: String(rawDebug).trim() };
    }
    return { ok: true, stage: candidate };
  }
  if (
    config &&
    isPlainObject(config) &&
    config.debug_cloud_backend_stage !== undefined &&
    config.debug_cloud_backend_stage !== null &&
    String(config.debug_cloud_backend_stage).trim() !== ""
  ) {
    const candidate = String(config.debug_cloud_backend_stage).trim().toLowerCase();
    if (!VALID_TELEMETRY_CLOUD_STAGES.has(candidate)) {
      return {
        ok: false,
        error: "invalid_oysterun_stage",
        raw: String(config.debug_cloud_backend_stage).trim(),
      };
    }
    return { ok: true, stage: candidate };
  }
  return { ok: true, stage: PRODUCT_CLOUD_BACKEND_STAGE };
}

export function normalizeLocalHostId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) return null;
  return trimmed;
}

export function ensureLocalHostId() {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => {
    const current = readConfig();
    const existing = normalizeLocalHostId(current.local_host_id);
    if (existing) return existing;
    const identity = readCloudIdentity();
    const seeded =
      normalizeLocalHostId(identity?.host_id) ||
      normalizeLocalHostId(identity?.device_id) ||
      normalizeLocalHostId(current.host_id) ||
      normalizeLocalHostId(current.device_id) ||
      `local-${randomUUID().toLowerCase()}`;
    writeConfigUnlocked({ local_host_id: seeded });
    const verified = normalizeLocalHostId(readConfig().local_host_id);
    if (verified !== seeded) {
      throw new Error("local_host_id_persist_failed");
    }
    return seeded;
  });
}

export function resolveLocalHostIdentity(config = null) {
  const fromArg = normalizeLocalHostId(config?.local_host_id);
  if (fromArg) return fromArg;
  const current = config && isPlainObject(config) ? config : readConfig();
  const fromConfig = normalizeLocalHostId(current.local_host_id);
  if (fromConfig) return fromConfig;
  const identity = readCloudIdentity();
  return (
    normalizeLocalHostId(identity?.host_id) ||
    normalizeLocalHostId(identity?.device_id) ||
    normalizeLocalHostId(current.host_id) ||
    normalizeLocalHostId(current.device_id) ||
    null
  );
}

export function ensureHostTelemetryId() {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => {
    const current = readConfig();
    const existing = normalizeTelemetryId(current.telemetry_id);
    if (existing) return existing;
    const generated = randomUUID().toLowerCase();
    writeConfigUnlocked({ telemetry_id: generated });
    const verified = normalizeTelemetryId(readConfig().telemetry_id);
    if (verified !== generated) {
      throw new Error("telemetry_id_persist_failed");
    }
    return generated;
  });
}

function collectPersistedCloudUrlEntries(rawObj, fields) {
  if (!isPlainObject(rawObj)) return [];
  const entries = [];
  for (const key of fields) {
    if (!Object.hasOwn(rawObj, key)) continue;
    const raw = rawObj[key];
    if (raw === null || raw === undefined) continue;
    if (typeof raw === "string" && !raw.trim()) continue;
    entries.push({ field: key, raw });
  }
  if (isPlainObject(rawObj.cloud)) {
    for (const key of ["backend_url", "cloud_url", "url"]) {
      if (!Object.hasOwn(rawObj.cloud, key)) continue;
      const raw = rawObj.cloud[key];
      if (raw === null || raw === undefined) continue;
      if (typeof raw === "string" && !raw.trim()) continue;
      entries.push({ field: `cloud.${key}`, raw });
    }
  }
  return entries;
}

function describeConfigSourceLabel(configDir, filePath) {
  const resolvedRoot = resolve(configDir);
  const resolvedFile = resolve(filePath);
  if (resolvedFile === join(resolvedRoot, "credentials", "cloud_identity.json")) return "credentials/cloud_identity.json";
  if (resolvedFile === join(resolvedRoot, "cloud_identity.json")) return "cloud_identity.json";
  if (resolvedFile === join(resolvedRoot, "config", "host.json")) return "config/host.json";
  if (resolvedFile === join(resolvedRoot, "config.json")) return "config.json";
  if (resolvedFile === join(resolvedRoot, "host.json")) return "host.json";
  return "persisted_config";
}

function assertPersistedCloudTargetsMatchExpected(expectedOrigin) {
  if (!expectedOrigin) return;
  const configDir = getConfigDir();
  const identityCandidates = [...new Set([
    getResolvedCloudIdentityPath(),
    join(configDir, "credentials", "cloud_identity.json"),
    join(configDir, "cloud_identity.json"),
  ])];
  for (const identityPath of identityCandidates) {
    if (!existsSync(identityPath)) continue;
    const sourceLabel = describeConfigSourceLabel(configDir, identityPath);
    const parsed = readOptionalObjectFile(identityPath, "Host Cloud identity");
    const entries = collectPersistedCloudUrlEntries(parsed, ["backend_url", "cloud_url", "cloud_backend_url"]);
    for (const { field, raw } of entries) {
      const cleanOrigin = typeof raw === "string" ? normalizeOriginUrl(raw) : null;
      if (!cleanOrigin) {
        throw new CloudIsolationGuardError(
          "cloud_origin_invalid",
          `Blocked resolveCloudBackendUrl: persisted ${sourceLabel} field ${field} is malformed or contains disallowed URL components while OYSTERUN_EXPECTED_CLOUD_URL is active.`,
          { source: sourceLabel, field }
        );
      }
      if (cleanOrigin !== expectedOrigin) {
        throw new CloudIsolationGuardError(
          "cloud_origin_mismatch",
          `Blocked resolveCloudBackendUrl: persisted ${sourceLabel} field ${field} does not match OYSTERUN_EXPECTED_CLOUD_URL.`,
          { source: sourceLabel, field }
        );
      }
    }
  }
  const configCandidates = [...new Set([
    getResolvedConfigPath(),
    join(configDir, "config", "host.json"),
    join(configDir, "config.json"),
    join(configDir, "host.json"),
  ])];
  for (const cfgPath of configCandidates) {
    if (!existsSync(cfgPath)) continue;
    const sourceLabel = describeConfigSourceLabel(configDir, cfgPath);
    const parsed = readOptionalObjectFile(cfgPath, "host config");
    const entries = collectPersistedCloudUrlEntries(parsed, ["backend_url", "cloud_url", "cloud_backend_url"]);
    for (const { field, raw } of entries) {
      const cleanOrigin = typeof raw === "string" ? normalizeOriginUrl(raw) : null;
      if (!cleanOrigin) {
        throw new CloudIsolationGuardError(
          "cloud_origin_invalid",
          `Blocked resolveCloudBackendUrl: persisted ${sourceLabel} field ${field} is malformed or contains disallowed URL components while OYSTERUN_EXPECTED_CLOUD_URL is active.`,
          { source: sourceLabel, field }
        );
      }
      if (cleanOrigin !== expectedOrigin) {
        throw new CloudIsolationGuardError(
          "cloud_origin_mismatch",
          `Blocked resolveCloudBackendUrl: persisted ${sourceLabel} field ${field} does not match OYSTERUN_EXPECTED_CLOUD_URL.`,
          { source: sourceLabel, field }
        );
      }
    }
  }
}

export function resolveCloudBackendUrl(config = null, { explicitBackendUrl = null } = {}) {
  const expectedOrigin = readExpectedCloudOrigin();
  assertPersistedCloudTargetsMatchExpected(expectedOrigin);
  if (expectedOrigin) {
    if (explicitBackendUrl !== null && explicitBackendUrl !== undefined && String(explicitBackendUrl).trim() !== "") {
      if (typeof explicitBackendUrl !== "string" || !normalizeOriginUrl(explicitBackendUrl)) {
        throw new CloudIsolationGuardError(
          "cloud_origin_invalid",
          "Blocked resolveCloudBackendUrl: explicit backend_url override is malformed or contains disallowed URL components while OYSTERUN_EXPECTED_CLOUD_URL is active.",
          { source: "resolveCloudBackendUrl", field: "backend_url" }
        );
      }
    } else if (process.env.OYSTERUN_BACKEND_URL !== undefined && String(process.env.OYSTERUN_BACKEND_URL).trim() !== "") {
      if (!normalizeOriginUrl(process.env.OYSTERUN_BACKEND_URL)) {
        throw new CloudIsolationGuardError(
          "cloud_origin_invalid",
          "Blocked resolveCloudBackendUrl: OYSTERUN_BACKEND_URL is malformed or contains disallowed URL components while OYSTERUN_EXPECTED_CLOUD_URL is active.",
          { source: "resolveCloudBackendUrl", field: "OYSTERUN_BACKEND_URL" }
        );
      }
    }
  }
  let resolved = PRODUCT_CLOUD_BACKEND_URL;
  const overrideUrl = normalizeCloudBackendUrl(explicitBackendUrl);
  const envBackendUrl = normalizeCloudBackendUrl(process.env.OYSTERUN_BACKEND_URL);
  if (overrideUrl) {
    resolved = overrideUrl;
  } else if (envBackendUrl) {
    resolved = envBackendUrl;
  } else {
    const identityBackendUrl = normalizeCloudBackendUrl(
      readCloudIdentity().backend_url
    );
    if (identityBackendUrl) {
      resolved = identityBackendUrl;
    } else if (config && isPlainObject(config)) {
      const configBackendUrl = normalizeCloudBackendUrl(config.backend_url);
      if (configBackendUrl && configBackendUrl !== PRODUCT_CLOUD_BACKEND_URL) {
        resolved = configBackendUrl;
      }
    }
  }
  assertExpectedCloudOrigin({
    effectiveBackendUrl: resolved,
    expectedCloudOrigin: expectedOrigin,
    source: "resolveCloudBackendUrl",
  });
  return resolved;
}

export function resolveCloudBackendStage(config = null) {
  const envStage = normalizeString(process.env.OYSTERUN_CLOUD_BACKEND_STAGE);
  if (envStage) return normalizeCloudBackendStage(envStage);
  const debugStage = normalizeString(readDebugConfig().debug_cloud_backend_stage);
  if (debugStage) return normalizeCloudBackendStage(debugStage);
  if (config && isPlainObject(config)) {
    return normalizeCloudBackendStage(config.debug_cloud_backend_stage);
  }
  return PRODUCT_CLOUD_BACKEND_STAGE;
}

export function buildCloudApiUrl(backendUrl, apiPath, stage = resolveCloudBackendStage()) {
  const normalizedBackendUrl = normalizeCloudBackendUrl(backendUrl);
  if (!normalizedBackendUrl) {
    throw new Error("Cloud backend URL is required");
  }
  const normalizedPath =
    typeof apiPath === "string" && apiPath.startsWith("/")
      ? apiPath
      : `/${String(apiPath || "").replace(/^\/+/, "")}`;
  const url = new URL(normalizedPath, `${normalizedBackendUrl}/`);
  const normalizedStage = normalizeCloudBackendStage(stage);
  if (normalizedStage !== PRODUCT_CLOUD_BACKEND_STAGE) {
    url.searchParams.set(CLOUD_BACKEND_STAGE_QUERY_PARAM, normalizedStage);
  }
  return url.toString();
}

export function resolveCloudDeliveryConfig(config = readConfig()) {
  const identity = readCloudIdentity();
  const backendUrl = resolveCloudBackendUrl(config);
  const deviceId =
    normalizeString(process.env.OYSTERUN_DEVICE_ID) ||
    normalizeString(config?.host_id) ||
    normalizeString(config?.device_id) ||
    normalizeString(identity.host_id) ||
    normalizeString(identity.device_id);
  const deviceToken =
    normalizeString(process.env.OYSTERUN_DEVICE_TOKEN) ||
    normalizeString(config?.host_credential) ||
    normalizeString(config?.device_token) ||
    normalizeString(identity.host_credential) ||
    normalizeString(identity.device_token);
  if (!backendUrl || !deviceId || !deviceToken) return null;
  return {
    backendUrl,
    backendStage: resolveCloudBackendStage(config),
    deviceId,
    deviceToken,
  };
}

function getDebugConfigDefaults() {
  const defaults = {};
  for (const key of DEBUG_CONFIG_KEYS) {
    defaults[key] = cloneValue(DEFAULT_CONFIG[key]);
  }
  return defaults;
}

function normalizeDebugBooleanField(value, fieldPath, fallback) {
  if (value === undefined || value === null) return fallback === true;
  if (typeof value !== "boolean") {
    throw new Error(`${fieldPath} must be boolean in config.debug.json`);
  }
  return value === true;
}

function normalizeAllowedPathDebugConfig(
  value,
  fallback = DEFAULT_ALLOWED_PATH_DEBUG_CONFIG
) {
  const base = isPlainObject(fallback)
    ? fallback
    : DEFAULT_ALLOWED_PATH_DEBUG_CONFIG;
  if (value === undefined || value === null) {
    return {
      debug_ui_enabled: base.debug_ui_enabled === true,
    };
  }
  if (!isPlainObject(value)) {
    throw new Error("allowed_path must be an object in config.debug.json");
  }
  // A legacy allowed_path.disabled value is ignored on read and not written.
  const allowedKeys = new Set(["disabled", "debug_ui_enabled"]);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unsupported config.debug.json key: allowed_path.${key}`);
    }
  }
  return {
    debug_ui_enabled: normalizeDebugBooleanField(
      value.debug_ui_enabled,
      "allowed_path.debug_ui_enabled",
      base.debug_ui_enabled
    ),
  };
}

function normalizeProviderPermissionDebugConfig(
  value,
  fallback = DEFAULT_PROVIDER_PERMISSION_DEBUG_CONFIG
) {
  const base = isPlainObject(fallback)
    ? fallback
    : DEFAULT_PROVIDER_PERMISSION_DEBUG_CONFIG;
  if (value === undefined || value === null) {
    return {
      debug_mode_dropdown_enable:
        base.debug_mode_dropdown_enable === true,
    };
  }
  if (!isPlainObject(value)) {
    throw new Error("provider_permission must be an object in config.debug.json");
  }
  const allowedKeys = new Set(["debug_mode_dropdown_enable"]);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new Error(
        `Unsupported config.debug.json key: provider_permission.${key}`
      );
    }
  }
  return {
    debug_mode_dropdown_enable: normalizeDebugBooleanField(
      value.debug_mode_dropdown_enable,
      "provider_permission.debug_mode_dropdown_enable",
      base.debug_mode_dropdown_enable
    ),
  };
}

function normalizeDebugConfigValue(key, value, fallback = DEFAULT_CONFIG[key]) {
  if (key === "allowed_path") {
    return normalizeAllowedPathDebugConfig(value, fallback);
  }
  if (key === "provider_permission") {
    return normalizeProviderPermissionDebugConfig(value, fallback);
  }
  if (key === "debug_cloud_backend_stage") {
    return normalizeCloudBackendStage(value ?? fallback);
  }
  if (key === "debug_dashboard_session_ttl_hours") {
    return normalizeDebugDashboardSessionTtlHours(value, fallback);
  }
  if (key === "debug_routec_facade_token_ttl_ms") {
    return normalizeDebugRouteCFacadeTokenTtlMs(value, fallback);
  }
  if (
    key === "debug_routec_facade_transcript_max_bytes" ||
    key === "debug_routec_facade_transcript_max_files"
  ) {
    return normalizePositiveIntegerWithDefault(value, fallback);
  }
  if (key === "debug_routec_host2_intake_diagnostics_enabled") {
    return normalizeDebugBooleanField(value, key, fallback);
  }
  return normalizeBooleanWithDefault(value, fallback);
}

export function normalizeDebugConfig(config, options = {}) {
  if (!isPlainObject(config)) {
    throw new Error(
      `Invalid debug host config root object in ${getResolvedDebugConfigPath()}`
    );
  }

  const includeDefaults = options.includeDefaults !== false;
  const normalized = includeDefaults ? getDebugConfigDefaults() : {};
  for (const key of Object.keys(config)) {
    if (
      key === LEGACY_TELEGRAM_PRODUCT_FLAG_KEY ||
      key === RETIRED_MANAGED_TUNNEL_DIAGNOSTICS_UI_FLAG_KEY
    ) {
      continue;
    }
    if (!DEBUG_CONFIG_KEY_SET.has(key)) {
      throw new Error(`Unsupported config.debug.json key: ${key}`);
    }
    normalized[key] = normalizeDebugConfigValue(
      key,
      config[key],
      DEFAULT_CONFIG[key]
    );
  }
  return normalized;
}

function readDebugConfigOverrides() {
  const debugConfigPath = getResolvedDebugConfigPath();
  if (!existsSync(debugConfigPath)) return {};
  return normalizeDebugConfig(
    readOptionalObjectFile(debugConfigPath, "debug host config"),
    { includeDefaults: false }
  );
}

export function readDebugConfig() {
  // Preserve effective legacy runtime flags when a first debug-family write
  // materializes defaults. Explicit debug-family values always win.
  const legacy = {};
  const runtime = readRawConfigSource();
  for (const key of [...LEGACY_RUNTIME_DEBUG_CONFIG_KEYS, "debug_telegram_mock_enabled"]) {
    if (Object.hasOwn(runtime, key)) legacy[key] = runtime[key];
  }
  return normalizeDebugConfig({ ...legacy, ...readDebugConfigOverrides() });
}

export function writeDebugConfig(updates) {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => writeDebugConfigUnlocked(updates));
}

function writeDebugConfigUnlocked(updates) {
  if (!isPlainObject(updates)) {
    throw new Error("config.debug.json updates must be an object");
  }
  const merged = normalizeDebugConfig({
    ...readDebugConfig(),
    ...updates,
  });
  mkdirSync(getConfigDir(), { recursive: true });
  writeAtomicTextFile(getResolvedDebugConfigPath(), serializeConfig(merged));
  syncDebugLargeToolSpilloverProviderEnv(merged);
  return merged;
}

function splitDebugConfigUpdates(updates = {}) {
  const debugUpdates = {};
  const runtimeUpdates = {};
  for (const [key, value] of Object.entries(updates || {})) {
    if (key === RETIRED_MANAGED_TUNNEL_DIAGNOSTICS_UI_FLAG_KEY) continue;
    if (DEBUG_CONFIG_KEY_SET.has(key)) {
      debugUpdates[key] = value;
    } else {
      runtimeUpdates[key] = value;
    }
  }
  return {
    debugUpdates,
    runtimeUpdates,
    hasDebugUpdates: Object.keys(debugUpdates).length > 0,
    hasRuntimeUpdates: Object.keys(runtimeUpdates).length > 0,
  };
}

export function mergeRuntimeConfigWithDebugOverrides(
  runtimeConfig,
  debugOverrides = readDebugConfigOverrides()
) {
  if (!isPlainObject(runtimeConfig)) {
    throw new Error("runtime config must be an object");
  }
  const normalizedDebugOverrides = normalizeDebugConfig(debugOverrides, {
    includeDefaults: false,
  });
  const merged = {
    ...runtimeConfig,
    ...normalizedDebugOverrides,
  };
  // Old custom permission values stored in session defaults are ignored on
  // read in ordinary mode; every consumer sees the fixed product policy.
  if (
    !isProviderPermissionDebugModeEnabled(merged) &&
    isPlainObject(merged.session_defaults)
  ) {
    const sessionDefaults = { ...merged.session_defaults };
    for (const [providerId, fields] of Object.entries(
      STORED_SESSION_DEFAULT_PERMISSION_FIELDS
    )) {
      if (!isPlainObject(sessionDefaults[providerId])) continue;
      sessionDefaults[providerId] = { ...sessionDefaults[providerId] };
      for (const field of fields) {
        sessionDefaults[providerId][field] =
          DEFAULT_SESSION_DEFAULTS[providerId][field];
      }
    }
    merged.session_defaults = sessionDefaults;
  }
  syncDebugLargeToolSpilloverProviderEnv(merged);
  return merged;
}

const STORED_SESSION_DEFAULT_PERMISSION_FIELDS = Object.freeze({
  claude: Object.freeze(["permission_mode"]),
  codex: Object.freeze(["approval_policy", "sandbox_mode"]),
  xai: Object.freeze(["approval_policy"]),
});

// Ordinary mode uses the fixed provider permission policy, so Host session
// defaults no longer store it (reading still yields the fixed value). Only the
// dedicated provider_permission Debug switch keeps these values adjustable.
function omitStoredSessionDefaultPermissionPolicy(sessionDefaults) {
  if (!isPlainObject(sessionDefaults)) return sessionDefaults;
  const next = { ...sessionDefaults };
  for (const [providerId, fields] of Object.entries(
    STORED_SESSION_DEFAULT_PERMISSION_FIELDS
  )) {
    if (!isPlainObject(next[providerId])) continue;
    next[providerId] = { ...next[providerId] };
    for (const field of fields) delete next[providerId][field];
  }
  return next;
}

function normalizeConfigForStorage(config, existingRawConfig = {}) {
  const providerPermissionDebugModeEnabled =
    isProviderPermissionDebugModeEnabled(config) ||
    isProviderPermissionDebugModeEnabled(readDebugConfigOverrides());
  const storedConfig = { ...config };
  for (const key of DEBUG_CONFIG_KEYS) {
    delete storedConfig[key];
  }
  for (const key of CLOUD_IDENTITY_KEYS) {
    delete storedConfig[key];
  }
  const existingLifecycle = isPlainObject(existingRawConfig)
    ? normalizeEnvironmentLifecycle(existingRawConfig.environment_lifecycle)
    : null;
  const requestedLifecycle = normalizeEnvironmentLifecycle(storedConfig.environment_lifecycle);
  const existingTaskEnrollment =
    isPlainObject(existingRawConfig) &&
    Object.prototype.hasOwnProperty.call(existingRawConfig, "task_enrollment") &&
    existingRawConfig.task_enrollment !== null &&
    existingRawConfig.task_enrollment !== undefined
      ? existingRawConfig.task_enrollment
      : null;
  const hasNewTaskEnrollment =
    storedConfig.task_enrollment !== undefined && storedConfig.task_enrollment !== null;

  // B2: Never silently convert an explicitly "standard" Host config to "disposable_task".
  if (
    existingLifecycle === "standard" &&
    (requestedLifecycle === "disposable_task" || hasNewTaskEnrollment)
  ) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_conflict",
      'Cannot reclassify existing "standard" Host config to "disposable_task".'
    );
  }
  if (requestedLifecycle === "standard" && hasNewTaskEnrollment) {
    throw new TaskEnrollmentError(
      "disposable_task_registration_binding_conflict",
      'Cannot persist disposable_task task_enrollment on a "standard" Host config.'
    );
  }

  if (isPlainObject(existingRawConfig)) {
    if (isPlainObject(existingRawConfig.session_defaults)) {
      storedConfig.session_defaults = preserveLegacyCapabilitySettingFields(
        existingRawConfig.session_defaults,
        storedConfig.session_defaults
      );
    }
    for (const key of LEGACY_RUNTIME_DEBUG_CONFIG_KEYS) {
      if (Object.prototype.hasOwnProperty.call(existingRawConfig, key)) {
        storedConfig[key] = config[key];
      }
    }
    // P296: retired connection mode / Direct URL values are ignored, but an
    // existing stored value is kept unchanged so a rolled-back older package
    // still reads its own setting.
    if (existingLifecycle === "disposable_task") {
      storedConfig.environment_lifecycle = "disposable_task";
    }
    if (
      existingTaskEnrollment !== null &&
      (storedConfig.task_enrollment === undefined || storedConfig.task_enrollment === null)
    ) {
      storedConfig.task_enrollment = cloneValue(existingTaskEnrollment);
    }
    for (const key of RETIRED_HOST_ADDRESS_CONFIG_KEYS) {
      if (Object.prototype.hasOwnProperty.call(existingRawConfig, key)) {
        storedConfig[key] = existingRawConfig[key];
      }
    }
  }
  if (storedConfig.task_enrollment === undefined || storedConfig.task_enrollment === null) {
    delete storedConfig.task_enrollment;
  } else {
    const normalizedTaskEnrollment = normalizeTaskEnrollmentRecord(storedConfig.task_enrollment);
    const existingNormalizedEnrollment = normalizeTaskEnrollmentRecord(existingTaskEnrollment);
    if (
      existingNormalizedEnrollment &&
      normalizedTaskEnrollment &&
      !taskEnrollmentBindingsEqual(existingNormalizedEnrollment, normalizedTaskEnrollment)
    ) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_conflict",
        "Cannot overwrite persisted task_enrollment with a conflicting binding."
      );
    }
    if (!normalizedTaskEnrollment && (existingTaskEnrollment === null || existingNormalizedEnrollment !== null)) {
      throw new TaskEnrollmentError(
        "disposable_task_registration_binding_invalid",
        "Persisted task_enrollment must be a valid disposable_task binding."
      );
    }
    if (normalizedTaskEnrollment) {
      storedConfig.task_enrollment = normalizedTaskEnrollment;
      storedConfig.environment_lifecycle = "disposable_task";
    }
  }
  if (!providerPermissionDebugModeEnabled) {
    storedConfig.session_defaults = omitStoredSessionDefaultPermissionPolicy(
      storedConfig.session_defaults
    );
  }
  return storedConfig;
}

function writeConfigFile(config, existingRawConfig = {}) {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => writeConfigFileUnlocked(config, existingRawConfig));
}

function writeConfigFileUnlocked(config, existingRawConfig = {}) {
  const layout = resolveHostStorage(getConfigDir());
  const stored = normalizeConfigForStorage(config, existingRawConfig);
  if (layout.version === 2) {
    const credentials = {};
    for (const key of ["dashboard_user", "dashboard_password_hash"]) {
      if (Object.hasOwn(stored, key)) credentials[key] = stored[key];
      delete stored[key];
    }
    writeAtomicTextFile(getDashboardCredentialPath(), serializeConfig(credentials));
  }
  writeAtomicTextFile(getResolvedConfigPath(), serializeConfig(stored));
}

function normalizeConfig(config) {
  if (!isPlainObject(config)) {
    throw new Error(`Invalid config format: ${getResolvedConfigPath()}`);
  }
  const migrated = !isPlainObject(config.session_defaults)
    ? (() => {
        const legacyDefaults = readOptionalObjectFile(
          getResolvedLegacyDefaultAgentConfigPath(),
          "legacy host default agent config"
        );
        if (!Object.keys(legacyDefaults).length) {
          return config;
        }
        return {
          ...config,
          session_defaults:
            mapLegacyHostDefaultsToSessionDefaults(legacyDefaults),
        };
      })()
    : config;

  const migratedCredentialConfig = { ...migrated };
  delete migratedCredentialConfig.routec_facade_transcript_bounded_logging_enabled;
  delete migratedCredentialConfig.apns_key_path;
  delete migratedCredentialConfig.apns_key_id;
  delete migratedCredentialConfig.apns_team_id;
  delete migratedCredentialConfig.apns_default_topic;
  delete migratedCredentialConfig.apns_default_environment;
  delete migratedCredentialConfig.dashboard_session_ttl_hours;
  delete migratedCredentialConfig.capacitor_app_id;
  delete migratedCredentialConfig.capacitor_app_name;
  delete migratedCredentialConfig.allowed_path;
  delete migratedCredentialConfig.provider_permission;
  delete migratedCredentialConfig[LEGACY_TELEGRAM_PRODUCT_FLAG_KEY];
  delete migratedCredentialConfig[
    RETIRED_MANAGED_TUNNEL_DIAGNOSTICS_UI_FLAG_KEY
  ];
  const cloudIdentity = readCloudIdentity();
  for (const key of CLOUD_IDENTITY_KEYS) {
    delete migratedCredentialConfig[key];
  }
  const legacyDashboardPassword =
    typeof migratedCredentialConfig.dashboard_password === "string" &&
    migratedCredentialConfig.dashboard_password.trim()
      ? migratedCredentialConfig.dashboard_password
      : null;
  const dashboardPasswordHash =
    normalizeDashboardPasswordHash(
      migratedCredentialConfig.dashboard_password_hash
    ) ||
    (legacyDashboardPassword
      ? hashDashboardPassword(legacyDashboardPassword)
      : null);
  delete migratedCredentialConfig.dashboard_password;
  const normalizedHostId =
    normalizeString(cloudIdentity.host_id) ||
    normalizeString(cloudIdentity.device_id);
  const normalizedHostCredential =
    normalizeString(cloudIdentity.host_credential) ||
    normalizeString(cloudIdentity.device_token);
  // P296: the Host's only formal address is its registered Tunnel URL. The
  // retired connection mode and Direct URL settings are ignored on read;
  // normalizeConfigForStorage keeps any existing stored value unchanged.
  for (const retiredKey of RETIRED_HOST_ADDRESS_CONFIG_KEYS) {
    delete migratedCredentialConfig[retiredKey];
  }
  const managedEndpoint = normalizeStoredPublicBaseUrl(
    migratedCredentialConfig.managed_endpoint
  );
  const managedTunnelEnabled = normalizeManagedTunnelEnabled(
    migratedCredentialConfig.managed_tunnel_enabled,
    managedEndpoint
  );
  // P901 (Owner 1059666 A / R5 / H06): monotonic flag tracking whether Remote Access has
  // ever been set up on this Host. Automatically backfills true on upgrade if
  // managed tunnel, managed endpoint, valid active Self-Hosted remote URL, or account
  // binding history already exists, and never resets to false on disable, clear, or unbind.
  // Blank legacy configs, disabled drafts, and loopback/invalid URLs do NOT trigger backfill.
  const activeSelfHosted = readSelfHostedConfig(migratedCredentialConfig);
  const hasValidActiveSelfHosted = Boolean(
    activeSelfHosted.enabled === true && activeSelfHosted.active_dashboard_url
  );
  const remoteAccessSetupCompletedOnce = Boolean(
    migratedCredentialConfig.remote_access_setup_completed_once === true ||
      managedTunnelEnabled === true ||
      Boolean(managedEndpoint) ||
      hasValidActiveSelfHosted ||
      Boolean(normalizeString(cloudIdentity.bound_user_id)) ||
      Boolean(normalizeString(cloudIdentity.claimed_at))
  );
  const normalizedProviderCommands = {
    claude: normalizeProviderCommand(
      migratedCredentialConfig.claude_command,
      "claude"
    ),
    codex: normalizeProviderCommand(
      migratedCredentialConfig.codex_command,
      "codex"
    ),
    xai: normalizeProviderCommand(
      migratedCredentialConfig.grok_command,
      "xai"
    ),
    agy: normalizeProviderCommand(
      migratedCredentialConfig.agy_command,
      "agy"
    ),
    opencode: normalizeProviderCommand(
      migratedCredentialConfig.opencode_command,
      "opencode"
    ),
  };
  const providerCommandIntent = normalizeProviderCommandIntent(
    migratedCredentialConfig.provider_command_intent,
    normalizedProviderCommands
  );

  return {
    ...DEFAULT_CONFIG,
    ...migratedCredentialConfig,
    backend_url: resolveCloudBackendUrl(),
    host_id: normalizedHostId,
    host_credential: normalizedHostCredential,
    device_id: normalizedHostId,
    device_token: normalizedHostCredential,
    dashboard_user: normalizeString(migratedCredentialConfig.dashboard_user),
    dashboard_password_hash: dashboardPasswordHash,
    claude_command:
      providerCommandIntent.claude === "disabled"
        ? null
        : normalizedProviderCommands.claude,
    codex_command:
      providerCommandIntent.codex === "disabled"
        ? null
        : normalizedProviderCommands.codex,
    grok_command:
      providerCommandIntent.xai === "disabled"
        ? null
        : normalizedProviderCommands.xai,
    agy_command:
      providerCommandIntent.agy === "disabled"
        ? null
        : normalizedProviderCommands.agy,
    opencode_command:
      providerCommandIntent.opencode === "disabled"
        ? null
        : normalizedProviderCommands.opencode,
    provider_command_intent: providerCommandIntent,
    provider_command_auto_change: normalizeProviderCommandAutoChange(
      migratedCredentialConfig.provider_command_auto_change
    ),
    default_browse_path: normalizeDefaultBrowsePathConfigValue(
      migratedCredentialConfig.default_browse_path
    ),
    show_hidden_files: normalizeBooleanWithDefault(
      migratedCredentialConfig.show_hidden_files,
      DEFAULT_CONFIG.show_hidden_files
    ),
    notification_sound_web_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.notification_sound_web_enabled,
      DEFAULT_CONFIG.notification_sound_web_enabled
    ),
    notification_sound_app_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.notification_sound_app_enabled,
      DEFAULT_CONFIG.notification_sound_app_enabled
    ),
    restore_previous_sessions_after_restart: normalizeBooleanWithDefault(
      migratedCredentialConfig.restore_previous_sessions_after_restart,
      DEFAULT_CONFIG.restore_previous_sessions_after_restart
    ),
    managed_tunnel_enabled: managedTunnelEnabled,
    managed_tunnel_status: normalizeManagedTunnelStatus(
      migratedCredentialConfig.managed_tunnel_status,
      {
        enabled: managedTunnelEnabled,
        endpoint: managedEndpoint,
      }
    ),
    managed_endpoint: managedEndpoint,
    remote_access_setup_completed_once: remoteAccessSetupCompletedOnce,
    daily_telemetry_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.daily_telemetry_enabled,
      DEFAULT_CONFIG.daily_telemetry_enabled
    ),
    daily_telemetry_consent_recorded_at: normalizeString(
      migratedCredentialConfig.daily_telemetry_consent_recorded_at
    ),
    local_host_id: normalizeLocalHostId(migratedCredentialConfig.local_host_id),
    telemetry_id: normalizeTelemetryId(migratedCredentialConfig.telemetry_id),
    environment_lifecycle: normalizeEnvironmentLifecycle(
      migratedCredentialConfig.environment_lifecycle
    ),
    ...(Object.prototype.hasOwnProperty.call(migratedCredentialConfig, "task_enrollment") &&
    migratedCredentialConfig.task_enrollment !== undefined &&
    migratedCredentialConfig.task_enrollment !== null
      ? { task_enrollment: cloneValue(migratedCredentialConfig.task_enrollment) }
      : {}),
    voice_input: normalizeVoiceInputPreference(
      migratedCredentialConfig.voice_input
    ),
    debug_preferences_panel_enabled: false, // only the debug-family override enables the panel
    debug_telegram_mock_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_telegram_mock_enabled, false
    ),
    debug_fixture_provider_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_fixture_provider_enabled,
      DEFAULT_CONFIG.debug_fixture_provider_enabled
    ),
    debug_routec_structural_replay_provider_enabled:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.debug_routec_structural_replay_provider_enabled,
        DEFAULT_CONFIG.debug_routec_structural_replay_provider_enabled
      ),
    debug_show_capability_ui: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_show_capability_ui,
      DEFAULT_CONFIG.debug_show_capability_ui
    ),
    show_interface_style_in_session_setup_profile:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.show_interface_style_in_session_setup_profile,
        DEFAULT_CONFIG.show_interface_style_in_session_setup_profile
      ),
    debug_host_artifact_writes_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_host_artifact_writes_enabled,
      DEFAULT_CONFIG.debug_host_artifact_writes_enabled
    ),
    debug_apns_runtime_observability_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_apns_runtime_observability_enabled,
      DEFAULT_CONFIG.debug_apns_runtime_observability_enabled
    ),
    debug_routec_facade_transcript_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_routec_facade_transcript_enabled,
      DEFAULT_CONFIG.debug_routec_facade_transcript_enabled
    ),
    debug_routec_auth_loss_diagnostics_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_routec_auth_loss_diagnostics_enabled,
      DEFAULT_CONFIG.debug_routec_auth_loss_diagnostics_enabled
    ),
    debug_routec_runtime_proof_artifacts_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_routec_runtime_proof_artifacts_enabled,
      DEFAULT_CONFIG.debug_routec_runtime_proof_artifacts_enabled
    ),
    debug_routec_chat_liveness_diagnostics_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_routec_chat_liveness_diagnostics_enabled,
      DEFAULT_CONFIG.debug_routec_chat_liveness_diagnostics_enabled
    ),
    debug_routec_host2_intake_diagnostics_enabled:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.debug_routec_host2_intake_diagnostics_enabled,
        DEFAULT_CONFIG.debug_routec_host2_intake_diagnostics_enabled
      ),
    debug_routec_viewport_geometry_diagnostics_enabled:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.debug_routec_viewport_geometry_diagnostics_enabled,
        DEFAULT_CONFIG.debug_routec_viewport_geometry_diagnostics_enabled
      ),
    debug_session_setup_provider_check_diagnostics_enabled:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.debug_session_setup_provider_check_diagnostics_enabled,
        DEFAULT_CONFIG.debug_session_setup_provider_check_diagnostics_enabled
      ),
    debug_routec_internal_connectivity_status_bar_enabled:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.debug_routec_internal_connectivity_status_bar_enabled,
        DEFAULT_CONFIG.debug_routec_internal_connectivity_status_bar_enabled
      ),
    debug_routec_tool_detail_source_ui_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_routec_tool_detail_source_ui_enabled,
      DEFAULT_CONFIG.debug_routec_tool_detail_source_ui_enabled
    ),
    debug_notification_diagnostics_ui_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_notification_diagnostics_ui_enabled,
      DEFAULT_CONFIG.debug_notification_diagnostics_ui_enabled
    ),
    debug_managed_tunnel_relay_only_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_managed_tunnel_relay_only_enabled,
      DEFAULT_CONFIG.debug_managed_tunnel_relay_only_enabled
    ),
    debug_routec_facade_transcript_rotation_enabled:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.debug_routec_facade_transcript_rotation_enabled,
        DEFAULT_CONFIG.debug_routec_facade_transcript_rotation_enabled
      ),
    debug_routec_facade_transcript_max_bytes: normalizePositiveIntegerWithDefault(
      migratedCredentialConfig.debug_routec_facade_transcript_max_bytes,
      DEFAULT_CONFIG.debug_routec_facade_transcript_max_bytes
    ),
    debug_routec_facade_transcript_max_files: normalizePositiveIntegerWithDefault(
      migratedCredentialConfig.debug_routec_facade_transcript_max_files,
      DEFAULT_CONFIG.debug_routec_facade_transcript_max_files
    ),
    debug_host_preferences_full_disk_access_block_enabled:
      normalizeBooleanWithDefault(
        migratedCredentialConfig.debug_host_preferences_full_disk_access_block_enabled,
        DEFAULT_CONFIG.debug_host_preferences_full_disk_access_block_enabled
      ),
    debug_host_preferences_beta_update_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.debug_host_preferences_beta_update_enabled,
      DEFAULT_CONFIG.debug_host_preferences_beta_update_enabled
    ),
    debug_cloud_backend_stage: normalizeCloudBackendStage(
      migratedCredentialConfig.debug_cloud_backend_stage
    ),
    allowed_path: normalizeAllowedPathDebugConfig(
      migratedCredentialConfig.allowed_path,
      DEFAULT_CONFIG.allowed_path
    ),
    provider_permission: normalizeProviderPermissionDebugConfig(
      migratedCredentialConfig.provider_permission,
      DEFAULT_CONFIG.provider_permission
    ),
    routec_matrix_storage_cache_enabled: normalizeBooleanWithDefault(
      migratedCredentialConfig.routec_matrix_storage_cache_enabled,
      DEFAULT_CONFIG.routec_matrix_storage_cache_enabled
    ),
    routec_matrix_sync_idle_long_poll_timeout_ms:
      normalizePositiveIntegerWithDefault(
        migratedCredentialConfig.routec_matrix_sync_idle_long_poll_timeout_ms,
        DEFAULT_CONFIG.routec_matrix_sync_idle_long_poll_timeout_ms
      ),
    routec_matrix_sync_active_coalesce_ms: normalizePositiveIntegerWithDefault(
      migratedCredentialConfig.routec_matrix_sync_active_coalesce_ms,
      DEFAULT_CONFIG.routec_matrix_sync_active_coalesce_ms
    ),
    transcript_retention_days: normalizeTranscriptRetentionDays(
      migratedCredentialConfig.transcript_retention_days
    ),
    display_name: normalizeDisplayName(migratedCredentialConfig.display_name),
    onboarding_token: normalizeString(cloudIdentity.onboarding_token),
    onboarding_url: normalizeString(cloudIdentity.onboarding_url),
    registered_at: normalizeString(cloudIdentity.registered_at),
    device_signing_public_key: normalizeString(
      cloudIdentity.device_signing_public_key
    ),
    device_signing_kid: normalizeString(cloudIdentity.device_signing_kid),
    cloud_public_key: normalizeString(cloudIdentity.cloud_public_key),
    cloud_registration_state: normalizeString(
      cloudIdentity.cloud_registration_state
    ),
    // P565: normalized again, so rewritten defaults read exactly like a fresh Host's.
    session_defaults: normalizeSessionDefaults(
      migrateStaleSessionDefaults(
        normalizeSessionDefaults(migratedCredentialConfig.session_defaults)
      )
    ),
  };
}

export function normalizePublicBaseUrlInput(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error("Public Host URL must be a string or null");
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new Error(
      `Public Host URL must be a valid http or https URL: ${trimmed}`
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Public Host URL must use http or https");
  }

  if (parsed.pathname === "/" && !parsed.search && !parsed.hash) {
    return parsed.origin;
  }

  return parsed.toString();
}

export function getDefaultConfig() {
  const defaults = cloneValue(DEFAULT_CONFIG);
  // A restarted custom Host may not inherit the setup process environment.
  // Its persisted root belongs to its selected config directory.
  if (
    process.env.OYSTERUN_DEFAULT_BROWSE_PATH === undefined &&
    process.env.OYSTERUN_CONFIG_DIR
  ) {
    const persistedRoot = readRawConfigSource().default_browse_path;
    if (typeof persistedRoot === "string" && persistedRoot.trim()) {
      defaults.default_browse_path = resolveDirectoryPath(
        persistedRoot,
        "Configured default browse path"
      );
    }
  }
  return normalizeConfig(defaults);
}

export function getDefaultSessionDefaults() {
  return cloneValue(DEFAULT_SESSION_DEFAULTS);
}

export function getDefaultSharedAllowedPaths() {
  return cloneValue(DEFAULT_SHARED_ALLOWED_PATHS);
}

export function getDefaultHostDisplayName() {
  return resolveDefaultHostDisplayName();
}

export function getDirectSetupDefaults() {
  return {
    ...getDefaultConfig(),
    ...cloneValue(DIRECT_SETUP_DEFAULTS),
  };
}

export function getConfigPath() {
  return getResolvedConfigPath();
}

export function getDebugConfigPath() {
  return getResolvedDebugConfigPath();
}

export function getLegacyDefaultAgentConfigPath() {
  return getResolvedLegacyDefaultAgentConfigPath();
}

export function getDashboardCredentialPath(configDir = getConfigDir()) {
  const layout = resolveHostStorage(configDir);
  return layout.path(layout.version === 2 ? "credentials/dashboard.json" : "config.json");
}

// Restricted authentication consumers use this helper; ordinary raw config
// readers receive only the public Host settings in the active generation.
export function readDashboardCredentials(configDir = getConfigDir()) {
  const raw = readOptionalObjectFile(getDashboardCredentialPath(configDir), "Host dashboard credential");
  return Object.fromEntries(["dashboard_user", "dashboard_password_hash"].filter(key => Object.hasOwn(raw, key)).map(key => [key, raw[key]]));
}

export function readRawConfigSource() {
  const configPath = getResolvedConfigPath();
  return readOptionalObjectFile(configPath, "host config");
}

// Normalization must not turn an unknown existing Host port into the fresh
// default. Resolve it before migrations or writes can change retained state.
function readRetainedConfigPort() {
  const configDir = getConfigDir();
  return readUserHostPort({
    configPath: getResolvedConfigPath(),
    runtimePath: getHostRuntimeMetadataPath(configDir),
    configDir,
    existingServicePaths: [
      ...(resolveHostStorage(configDir).manifest?.host_binding ? [join(configDir, "state/storage-layout.json")] : []),
      hostStoragePath(configDir, "run/oysterun-host.pid"),
      join(dirname(getHostRuntimeMetadataPath(configDir)), "oysterun-host.pid"),
      getResolvedCloudIdentityPath(),
      ...new Set([
        ...userHostDatabasePaths(configDir),
        ...userHostDatabasePaths(configDir, process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH),
      ]),
    ],
  });
}

function resolveExistingConfigPort(source) {
  if (Object.hasOwn(source, "port")) {
    if (parseHostPort(source.port) === null) {
      throw new Error("Invalid Host config port; select an integer from 1 to 65535 in config.json.");
    }
    return source;
  }
  return { ...source, port: readRetainedConfigPort() };
}

/**
 * Read the local config. Auto-creates ~/.oysterun/config.json when missing
 * and backfills newly introduced keys into older config files.
 */
export function readConfig() { return readConfigForGeneration(false); }

// P356: move the P373 flag out of ordinary config, preserving an explicit debug override.
function migrateLegacyTelegramDebugConfig(source) {
  if (!Object.hasOwn(source, "debug_telegram_mock_enabled")) return;
  if (!Object.hasOwn(readDebugConfigOverrides(), "debug_telegram_mock_enabled")) {
    writeDebugConfigUnlocked({ debug_telegram_mock_enabled: source.debug_telegram_mock_enabled });
  }
}

function readConfigForGeneration(locked) {
  const configPath = getResolvedConfigPath();
  if (!existsSync(configPath)) {
    if (!locked) return withStorageLock(hostStorageLockPath(getConfigDir()), () => readConfigForGeneration(true));
    readRetainedConfigPort();
    if (storageMigrationFiles(getConfigDir()).length === 0) initializeHostStorage(getConfigDir());
    const defaults = { ...getDefaultConfig(), ...readDashboardCredentials() };
    writeConfigFile(defaults, {});
    return mergeRuntimeConfigWithDebugOverrides(defaults);
  }
  const raw = readFileSync(configPath, "utf-8");
  const ordinarySource = parseRequiredConfigJson(raw, configPath, "host config");
  const dashboardSource = readDashboardCredentials();
  const parsed = { ...ordinarySource, ...dashboardSource };
  // A malformed desired port must block installation and lifecycle commands,
  // but a running Host must not exit merely because a background read observes
  // it. Only this exact, already-bound Host may retain its live port in memory;
  // leave the invalid file and all migration/backfill state untouched.
  if (Object.hasOwn(parsed, "port") && parseHostPort(parsed.port) === null) {
    let retainedPort = null;
    try {
      const runtimePath = getHostRuntimeMetadataPath(getConfigDir());
      if (existsSync(runtimePath)) {
        const runtime = JSON.parse(readFileSync(runtimePath, "utf8"));
        const packageRoot = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));
        if (runtime?.pid === process.pid && parseHostPort(runtime.port) !== null &&
            runtime.repo_root && realpathSync(runtime.repo_root) === packageRoot &&
            runtime.host_dir && realpathSync(runtime.host_dir) === join(packageRoot, "host-service")) {
          assertUserHostProcess(runtime, getConfigDir());
          retainedPort = runtime.port;
        }
      }
    } catch {
      // Unproved optional runtime metadata cannot authorize a fallback. Report
      // the desired-port error below without exposing metadata parse details.
    }
    if (retainedPort !== null) {
      return mergeRuntimeConfigWithDebugOverrides(normalizeConfig({ ...parsed, port: retainedPort }));
    }
  }
  if (Object.hasOwn(parsed, "debug_telegram_mock_enabled")) {
    if (!locked) return withStorageLock(hostStorageLockPath(getConfigDir()), () => readConfigForGeneration(true));
    migrateLegacyTelegramDebugConfig(parsed);
  }
  const resolvedSource = resolveExistingConfigPort(parsed);
  migrateLegacyCloudIdentityFromConfig(parsed);
  let normalized;
  try {
    normalized = normalizeConfig(resolvedSource);
  } catch (err) {
    throw new Error(`Invalid host config ${configPath}: ${err.message}`);
  }
  const normalizedForStorage = normalizeConfigForStorage(normalized, parsed);
  const separateCredentials = resolveHostStorage(getConfigDir()).version === 2;
  let credentialsChanged = false;
  if (separateCredentials) {
    for (const key of ["dashboard_user", "dashboard_password_hash"]) {
      if (dashboardSource[key] !== normalizedForStorage[key]) credentialsChanged = true;
      delete normalizedForStorage[key];
    }
  }
  // Compare each persisted envelope with its own shape. Merging credentials
  // into ordinary JSON changes property order and must not turn every read
  // into a write. A concurrent writer may defer optional default backfill.
  if (credentialsChanged || serializeConfig(separateCredentials ? ordinarySource : parsed) !== serializeConfig(normalizedForStorage)) {
    if (!locked) {
      try { return withStorageLock(hostStorageLockPath(getConfigDir()), () => readConfigForGeneration(true)); }
      catch (error) { if (error.code !== "EBUSY") throw error; }
    } else writeConfigFile(normalized, parsed);
  }
  return mergeRuntimeConfigWithDebugOverrides(normalized);
}

/**
 * Write (merge) values into the local config.
 */
export function writeConfig(updates) {
  return withStorageLock(hostStorageLockPath(getConfigDir()), () => writeConfigUnlocked(updates));
}

function writeConfigUnlocked(updates) {
  if (!isPlainObject(updates)) {
    throw new Error("config updates must be an object");
  }
  const rawRuntimeConfig = { ...readRawConfigSource(), ...readDashboardCredentials() };
  migrateLegacyTelegramDebugConfig(rawRuntimeConfig);
  const configExists = existsSync(getResolvedConfigPath());
  if (!configExists) {
    readRetainedConfigPort();
    if (storageMigrationFiles(getConfigDir()).length === 0) initializeHostStorage(getConfigDir());
  }
  let currentRuntimeSource = configExists ? rawRuntimeConfig : { ...cloneValue(DEFAULT_CONFIG), ...rawRuntimeConfig };
  if (Object.hasOwn(updates, "port")) {
    if (parseHostPort(updates.port) === null) {
      throw new Error("Invalid Host config port; select an integer from 1 to 65535 in config.json.");
    }
    currentRuntimeSource = { ...currentRuntimeSource, port: updates.port };
  } else if (configExists) {
    currentRuntimeSource = resolveExistingConfigPort(currentRuntimeSource);
  }
  const {
    debugUpdates,
    runtimeUpdates: runtimeUpdatesWithCloudIdentity,
    hasDebugUpdates,
  } = splitDebugConfigUpdates(updates);
  if (hasDebugUpdates) {
    writeDebugConfig(debugUpdates);
  }
  const {
    cloudIdentityUpdates,
    runtimeUpdates,
    hasCloudIdentityUpdates,
    hasRuntimeUpdates,
  } = extractCloudIdentityUpdates(runtimeUpdatesWithCloudIdentity);
  if (hasCloudIdentityUpdates) {
    writeCloudIdentity(cloudIdentityUpdates);
  }

  const currentRuntimeConfig = normalizeConfig({
    ...currentRuntimeSource,
    ...(Object.prototype.hasOwnProperty.call(runtimeUpdates, "default_browse_path")
      ? { default_browse_path: runtimeUpdates.default_browse_path }
      : {}),
  });
  let mergedRuntimeConfig = currentRuntimeConfig;
  if (hasRuntimeUpdates || !existsSync(getResolvedConfigPath())) {
    const monotonicRemoteSetupCompleted =
      currentRuntimeConfig.remote_access_setup_completed_once === true ||
      runtimeUpdates.remote_access_setup_completed_once === true;
    mergedRuntimeConfig = normalizeConfig({
      ...currentRuntimeConfig,
      ...runtimeUpdates,
      ...(monotonicRemoteSetupCompleted
        ? { remote_access_setup_completed_once: true }
        : {}),
      session_defaults: Object.prototype.hasOwnProperty.call(
        runtimeUpdates,
        "session_defaults"
      )
        ? runtimeUpdates.session_defaults
        : currentRuntimeConfig.session_defaults,
    });
    writeConfigFile(mergedRuntimeConfig, rawRuntimeConfig);
  }
  return readConfig();
}

/**
 * Get a single config value, with optional env var override.
 * Env var takes precedence over stored config.
 */
export function getConfigValue(key, envVar) {
  if (key === "backend_url") return resolveCloudBackendUrl();
  if (envVar && process.env[envVar]) return process.env[envVar];
  const config = readConfig();
  return config[key] ?? null;
}

function buildDirectoryError(label, suffix, resolvedPath) {
  if (label === "Path") {
    return `${label} ${suffix}: ${resolvedPath}`;
  }
  return `${label} ${suffix}: ${resolvedPath}`;
}

export function resolveDirectoryPath(rawPath, label = "Path") {
  const requested = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!requested) {
    throw new Error(`${label} required`);
  }
  const resolvedPath = resolve(requested);
  const stats = statSync(resolvedPath, { throwIfNoEntry: false });
  if (!stats) {
    throw new Error(buildDirectoryError(label, "does not exist", resolvedPath));
  }
  if (!stats.isDirectory()) {
    throw new Error(
      buildDirectoryError(label, "is not a directory", resolvedPath)
    );
  }
  return realpathSync(resolvedPath);
}

export async function resolveDirectoryPathAsync(rawPath, label = "Path") {
  const requested = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!requested) {
    throw new Error(`${label} required`);
  }
  const resolvedPath = resolve(requested);
  const stats = await statAsync(resolvedPath).catch((err) => {
    if (err?.code === "ENOENT") {
      return null;
    }
    throw err;
  });
  if (!stats) {
    throw new Error(buildDirectoryError(label, "does not exist", resolvedPath));
  }
  if (!stats.isDirectory()) {
    throw new Error(
      buildDirectoryError(label, "is not a directory", resolvedPath)
    );
  }
  return realpathAsync(resolvedPath);
}

export function resolveHomePath() {
  return realpathSync(homedir());
}

export async function resolveHomePathAsync() {
  return realpathAsync(homedir());
}

export function deriveDefaultBrowseRootPath(configDir = getConfigDir()) {
  void configDir;
  return deriveProductDefaultBrowsePath();
}

export function resolveBuiltInDefaultBrowsePath() {
  return ensureProductDefaultBrowsePath();
}

export async function resolveBuiltInDefaultBrowsePathAsync() {
  const defaultRoot = deriveDefaultBrowseRootPath();
  await mkdirAsync(defaultRoot, { recursive: true });
  return realpathAsync(defaultRoot);
}

export function resolveDefaultBrowsePath() {
  const configured = getConfigValue(
    "default_browse_path",
    "OYSTERUN_DEFAULT_BROWSE_PATH"
  );
  if (
    configured === null ||
    configured === undefined ||
    String(configured).trim() === ""
  ) {
    return resolveBuiltInDefaultBrowsePath();
  }
  return resolveDirectoryPath(
    String(configured),
    "Configured default browse path"
  );
}

export async function resolveDefaultBrowsePathAsync() {
  const configured = getConfigValue(
    "default_browse_path",
    "OYSTERUN_DEFAULT_BROWSE_PATH"
  );
  if (
    configured === null ||
    configured === undefined ||
    String(configured).trim() === ""
  ) {
    return resolveBuiltInDefaultBrowsePathAsync();
  }
  return resolveDirectoryPathAsync(
    String(configured),
    "Configured default browse path"
  );
}
