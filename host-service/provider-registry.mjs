import { execFileSync } from "child_process";
import { existsSync } from "fs";
import {
  getProviderApprovalPolicyOptions,
  getProviderModelCatalogSeed,
  getProviderPermissionModeOptions,
  normalizeProviderReasoningEffort,
  normalizeProviderModel,
  readDebugConfig,
} from "./config.mjs";
import { loadProviderModelCatalogState } from "./provider-model-params.mjs";
import { resolveProviderCommand } from "./provider-command-detection.mjs";
import { inspectGrokCommandVersion } from "./grok-version.mjs";

const PROVIDERS = {
  claude: {
    id: "claude",
    label: "Claude",
    description: "Uses the Claude Code CLI adapter.",
    runtimeSupported: true,
    coderSessionSupported: true,
    auth: {
      supported: true,
      startLoginSupported: false,
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: true,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: true,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: true,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: true,
      approvalPolicy: false,
      sandboxMode: false,
      dangerousMode: true,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: true,
      nativeArgs: true,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {},
    promptShortcuts: {
      directory: ".claude/commands",
      extension: ".md",
      recursive: true,
    },
  },
  codex: {
    id: "codex",
    label: "Codex",
    description: "Uses the Codex app-server adapter.",
    runtimeSupported: true,
    coderSessionSupported: true,
    auth: {
      supported: false,
      startLoginSupported: false,
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: true,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: true,
      nativeCommands: false,
      configOverrides: true,
      search: true,
      imageInput: true,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: true,
      approvalPolicy: true,
      sandboxMode: false,
      dangerousMode: true,
      additionalPaths: true,
      searchEnabled: true,
      imageInputEnabled: true,
      nativeArgs: true,
      nativeCommands: false,
      configOverrides: true,
    },
    nativeConfig: {
      authPath: "~/.codex/auth.json",
      configPath: "~/.codex/config.toml",
      sessionPath: "~/.codex/sessions",
    },
    promptShortcuts: {
      directory: ".codex/prompts",
      extension: ".md",
      recursive: true,
    },
  },
  xai: {
    id: "xai",
    label: "Grok",
    description: "Uses the official Grok CLI ACP transport.",
    runtimeSupported: true,
    coderSessionSupported: true,
    auth: {
      supported: true,
      startLoginSupported: false,
      configurationPath: "grok login (provider-owned CLI)",
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: true,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: false,
      audioInput: false,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: true,
      approvalPolicy: true,
      sandboxMode: false,
      dangerousMode: false,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: false,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {
      authPath: "~/.grok/auth.json (provider-owned; contents never exposed)",
    },
  },
  agy: {
    id: "agy",
    label: "Antigravity",
    description: "Uses the Google Antigravity agy ACP transport.",
    runtimeSupported: true,
    coderSessionSupported: true,
    auth: {
      supported: true,
      startLoginSupported: false,
      configurationPath: "agy (sign in from a terminal; provider-owned)",
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: false,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: false,
      audioInput: false,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: true,
      approvalPolicy: false,
      sandboxMode: false,
      dangerousMode: false,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: false,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {
      authPath: "~/.gemini/antigravity-cli (provider-owned; contents never exposed)",
    },
  },
  // P486: OpenCode over `opencode acp` with full permission (Owner Q2-A).
  opencode: {
    id: "opencode",
    label: "OpenCode",
    description: "Uses the OpenCode ACP transport.",
    runtimeSupported: true,
    coderSessionSupported: true,
    auth: {
      supported: true,
      startLoginSupported: false,
      configurationPath: "opencode auth login (sign in from a terminal; provider-owned)",
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: false,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: false,
      audioInput: false,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: true,
      approvalPolicy: false,
      sandboxMode: false,
      dangerousMode: false,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: false,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {
      authPath: "OpenCode 1.x ~/.local/share/opencode/auth.json; 2.x `opencode auth list` (provider-owned; contents never exposed)",
    },
  },
  "debug-fixture": {
    id: "debug-fixture",
    label: "Fake",
    runtimeSupported: true,
    coderSessionSupported: true,
    commandRequired: false,
    auth: {
      supported: false,
      startLoginSupported: false,
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: false,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: false,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: false,
      approvalPolicy: false,
      sandboxMode: false,
      dangerousMode: false,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: false,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {},
  },
  "debug-large-tool-spillover": {
    id: "debug-large-tool-spillover",
    label: "Spillover Fake",
    runtimeSupported: true,
    coderSessionSupported: true,
    commandRequired: false,
    auth: {
      supported: false,
      startLoginSupported: false,
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: false,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: false,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: false,
      approvalPolicy: false,
      sandboxMode: false,
      dangerousMode: false,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: false,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {},
  },
  "debug-p135-codex-replay": {
    id: "debug-p135-codex-replay",
    label: "P135 Codex Replay",
    runtimeSupported: true,
    coderSessionSupported: true,
    commandRequired: false,
    auth: {
      supported: false,
      startLoginSupported: false,
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: false,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: false,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: false,
      approvalPolicy: false,
      sandboxMode: false,
      dangerousMode: false,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: false,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {},
  },
  "debug-routec-structural-replay": {
    id: "debug-routec-structural-replay",
    label: "Route C Structural Replay",
    runtimeSupported: true,
    coderSessionSupported: true,
    commandRequired: false,
    auth: {
      supported: false,
      startLoginSupported: false,
    },
    capabilities: {
      interactiveSession: true,
      resume: true,
      permissionResponses: false,
      historyImport: false,
      interrupt: true,
      workspacePolicy: true,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
      search: false,
      imageInput: false,
      machineReadableStream: true,
    },
    controls: {
      model: true,
      reasoningEffort: false,
      approvalPolicy: false,
      sandboxMode: false,
      dangerousMode: false,
      additionalPaths: true,
      searchEnabled: false,
      imageInputEnabled: false,
      nativeArgs: false,
      nativeCommands: false,
      configOverrides: false,
    },
    nativeConfig: {},
  },
};

const PRODUCT_PROVIDER_IDS = Object.freeze(["claude", "codex", "xai", "agy", "opencode"]);
const DEBUG_FIXTURE_PROVIDER_IDS = Object.freeze(["debug-fixture"]);
const DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_IDS = Object.freeze([
  "debug-large-tool-spillover",
]);
const DEBUG_P135_CODEX_REPLAY_PROVIDER_IDS = Object.freeze([
  "debug-p135-codex-replay",
]);
const DEBUG_ROUTEC_STRUCTURAL_REPLAY_PROVIDER_IDS = Object.freeze([
  "debug-routec-structural-replay",
]);

export const PRODUCT_FIXTURE_PROVIDER_IDS = Object.freeze([
  ...DEBUG_FIXTURE_PROVIDER_IDS,
  ...DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_IDS,
  ...DEBUG_P135_CODEX_REPLAY_PROVIDER_IDS,
  ...DEBUG_ROUTEC_STRUCTURAL_REPLAY_PROVIDER_IDS,
]);

const PROVIDER_COMMAND_CONFIG_KEYS = Object.freeze({
  claude: "claude_command",
  codex: "codex_command",
  xai: "grok_command",
  agy: "agy_command",
  opencode: "opencode_command",
});

function findModelCatalogEntry(models, modelId) {
  if (typeof modelId !== "string" || !modelId.trim()) return null;
  return models.find((entry) => entry.id === modelId.trim().toLowerCase()) || null;
}

function catalogModelId(providerId, models, value) {
  const requested = typeof value === "string" ? value.trim().toLowerCase() : null;
  if (!requested) return null;
  if (findModelCatalogEntry(models, requested)) return requested;
  // Preserve Claude aliases/context variants only when their canonical model
  // is present in the provider's live list. Never synthesize availability.
  const canonical = normalizeProviderModel(providerId, requested);
  return findModelCatalogEntry(models, canonical)?.id || requested;
}

function getCatalogDefaultModel(providerId, models) {
  // P486 (Owner A, 2026-11-13): OpenCode's default is only its own configured
  // model, never the first listed one.
  if (providerId === "opencode") return models.find((model) => model.isDefault === true)?.id || null;
  return (models.find((model) => model.isDefault === true) || models[0])?.id || null;
}

function getProviderModelCatalogForRegistry(providerId, options = {}) {
  if (
    providerId === "debug-p135-codex-replay" ||
    providerId === "debug-routec-structural-replay"
  ) {
    return {
      models: getProviderModelCatalogSeed(providerId),
      status: {
        source:
          providerId === "debug-routec-structural-replay"
            ? "host_debug_routec_structural_replay_seed"
            : "host_debug_p135_codex_replay_seed",
        params_path: null,
        params_exists: false,
        available: true,
        stale: false,
        error: null,
      },
    };
  }
  const state = loadProviderModelCatalogState(providerId, {
    configDir: options.configDir,
    paramsPath: options.paramsPath,
  });
  return {
    models: state.models,
    status: state.status,
  };
}

function decorateProvider(provider, options = {}) {
  const config = options.config || {};
  const commandResolution =
    provider.commandRequired === false
      ? null
      : resolveProviderCommand(provider.id, { config });
  const grokVersionStatus =
    provider.id === "xai" &&
    commandResolution?.status === "resolved" &&
    (options.probeCommandVersions === true ||
      typeof options.grokVersionProbe === "function")
      ? (options.grokVersionProbe || inspectGrokCommandVersion)(
          commandResolution.command
        )
      : null;
  const catalogState = getProviderModelCatalogForRegistry(provider.id, options);
  const models = catalogState.models;
  const providerRuntimeStatus = catalogState.status?.runtime || null;
  const { runtime: _runtime, ...catalogStatus } = catalogState.status || {};
  const defaultModel = getCatalogDefaultModel(provider.id, models);
  const defaultModelEntry = findModelCatalogEntry(models, defaultModel);
  const savedDefaultModel = catalogModelId(provider.id, models,
    config?.session_defaults?.[provider.id]?.model_selection_source !== "provider_default" &&
    typeof config?.session_defaults?.[provider.id]?.model === "string" &&
    config.session_defaults[provider.id].model.trim()
      ? config.session_defaults[provider.id].model.trim().toLowerCase()
      : null);
  const savedDefaultModelEntry = findModelCatalogEntry(models, savedDefaultModel);
  const defaultReasoningEffort =
    defaultModelEntry?.defaultReasoningEffort || null;
  return {
    ...provider,
    defaultModel,
    defaultModelAvailable: Boolean(defaultModelEntry),
    defaultModelSelectionAutomatic: config?.session_defaults?.[provider.id]?.model_selection_source === "provider_default",
    savedDefaultModel,
    savedDefaultModelAvailable: Boolean(savedDefaultModelEntry),
    defaultReasoningEffort,
    modelOptions: models.map((entry) => entry.id),
    reasoningEffortOptions: defaultModelEntry
      ? [...defaultModelEntry.reasoningEffortOptions]
      : [],
    permissionModeOptions: getProviderPermissionModeOptions(provider.id),
    approvalPolicyOptions: getProviderApprovalPolicyOptions(provider.id),
    models,
    providerRuntimeStatus,
    modelCatalogStatus: {
      ...catalogStatus,
      default_model: defaultModel,
      default_model_available: Boolean(defaultModelEntry),
      saved_default_model: savedDefaultModel,
      saved_default_model_available: Boolean(savedDefaultModelEntry),
    },
    auth: { ...provider.auth },
    capabilities: { ...provider.capabilities },
    controls: { ...provider.controls },
    nativeConfig: { ...provider.nativeConfig },
    promptShortcuts: provider.promptShortcuts
      ? { ...provider.promptShortcuts }
      : null,
    commandResolution: commandResolution
      ? {
          provider: commandResolution.provider,
          status: commandResolution.status,
          command: commandResolution.command,
          source: commandResolution.source,
          executable: commandResolution.executable === true,
          intent: commandResolution.intent,
          ...(grokVersionStatus
            ? {
                version_status: grokVersionStatus.status,
                version: grokVersionStatus.version,
                minimum_version: grokVersionStatus.minimum_version,
                update_required: grokVersionStatus.update_required === true,
                supported_version: grokVersionStatus.supported === true,
                notice: grokVersionStatus.notice || null,
              }
            : {}),
        }
      : null,
  };
}

function normalizeDebugFixtureEnvFlag(env = process.env) {
  const rawValue = env?.OYSTERUN_DEBUG_FIXTURE_PROVIDER;
  if (typeof rawValue !== "string") return false;
  const normalized = rawValue.trim().toLowerCase();
  return ["1", "true", "yes", "on"].includes(normalized);
}

function normalizeDebugLargeToolSpilloverEnvFlag(env = process.env) {
  const rawValue = env?.OYSTERUN_DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER;
  if (typeof rawValue !== "string") return false;
  const normalized = rawValue.trim().toLowerCase();
  return ["1", "true", "yes", "on"].includes(normalized);
}

export function isDebugFixtureProviderEnabled(config = {}, env = process.env) {
  return (
    config?.debug_fixture_provider_enabled === true ||
    normalizeDebugFixtureEnvFlag(env)
  );
}

export function isDebugLargeToolSpilloverProviderEnabled(
  config = {},
  env = process.env
) {
  return (
    config?.debug_large_tool_spillover_provider_enabled === true ||
    normalizeDebugLargeToolSpilloverEnvFlag(env)
  );
}

export function isDebugP135CodexReplayProviderEnabled(config = {}) {
  return config?.debug_p135_codex_replay_provider_enabled === true;
}

export function isDebugRouteCStructuralReplayProviderEnabled(config = {}) {
  return config?.debug_routec_structural_replay_provider_enabled === true;
}

function shouldIncludeDebugFixtureProvider(options = {}) {
  if (options?.includeDebugFixtureProvider === true) return true;
  if (
    Object.prototype.hasOwnProperty.call(options || {}, "config") ||
    Object.prototype.hasOwnProperty.call(options || {}, "env")
  ) {
    return isDebugFixtureProviderEnabled(options.config || {}, options.env);
  }
  return false;
}

function shouldIncludeDebugLargeToolSpilloverProvider(options = {}) {
  if (options?.includeDebugLargeToolSpilloverProvider === true) return true;
  const hasConfig = Object.prototype.hasOwnProperty.call(
    options || {},
    "config"
  );
  const hasEnv = Object.prototype.hasOwnProperty.call(options || {}, "env");
  if (hasConfig || hasEnv) {
    return isDebugLargeToolSpilloverProviderEnabled(
      options.config || {},
      hasEnv ? options.env : {}
    );
  }
  return normalizeDebugLargeToolSpilloverEnvFlag(process.env);
}

function shouldIncludeDebugP135CodexReplayProvider(options = {}) {
  if (options?.includeDebugP135CodexReplayProvider === true) return true;
  if (Object.prototype.hasOwnProperty.call(options || {}, "config")) {
    return isDebugP135CodexReplayProviderEnabled(options.config || {});
  }
  return isDebugP135CodexReplayProviderEnabled(readDebugConfig());
}

function shouldIncludeDebugRouteCStructuralReplayProvider(options = {}) {
  if (options?.includeDebugRouteCStructuralReplayProvider === true) return true;
  if (Object.prototype.hasOwnProperty.call(options || {}, "config")) {
    return isDebugRouteCStructuralReplayProviderEnabled(options.config || {});
  }
  return isDebugRouteCStructuralReplayProviderEnabled(readDebugConfig());
}

function getAvailableProviderIds(options = {}) {
  const ids = [...PRODUCT_PROVIDER_IDS];
  if (shouldIncludeDebugFixtureProvider(options)) {
    ids.push(...DEBUG_FIXTURE_PROVIDER_IDS);
  }
  if (shouldIncludeDebugLargeToolSpilloverProvider(options)) {
    ids.push(...DEBUG_LARGE_TOOL_SPILLOVER_PROVIDER_IDS);
  }
  if (shouldIncludeDebugP135CodexReplayProvider(options)) {
    ids.push(...DEBUG_P135_CODEX_REPLAY_PROVIDER_IDS);
  }
  if (shouldIncludeDebugRouteCStructuralReplayProvider(options)) {
    ids.push(...DEBUG_ROUTEC_STRUCTURAL_REPLAY_PROVIDER_IDS);
  }
  return ids;
}

export function listProviders(options = {}) {
  return getAvailableProviderIds(options).map((id) =>
    decorateProvider(PROVIDERS[id], options)
  );
}

export function getProvider(id, options = {}) {
  if (id === undefined || id === null)
    return decorateProvider(PROVIDERS.claude, options);
  if (typeof id !== "string") return null;
  const normalized = id.trim();
  if (!normalized) return null;
  if (!getAvailableProviderIds(options).includes(normalized)) return null;
  const provider = PROVIDERS[normalized] || null;
  return provider ? decorateProvider(provider, options) : null;
}

export function requireProvider(id, options = {}) {
  const provider = getProvider(id, options);
  if (!provider) {
    throw new Error(`Unknown provider: ${id}`);
  }
  return provider;
}

export function resolveProviderModelCatalogSelection(
  providerId,
  selection = {},
  options = {}
) {
  const provider = requireProvider(providerId, options);
  if (!provider.models.length) {
    throw new Error(`No available models for ${providerId}. Refresh the provider model list and retry.`);
  }
  const explicitModel = catalogModelId(providerId, provider.models,
    typeof selection.model === "string" && selection.model.trim()
      ? selection.model.trim().toLowerCase()
      : null);
  // P486 (Owner A): OpenCode's configured default comes before the saved Host model.
  const requestedModel = explicitModel ||
    (providerId === "opencode"
      ? provider.defaultModel || (provider.savedDefaultModelAvailable ? provider.savedDefaultModel : null)
      : provider.savedDefaultModelAvailable
      ? provider.savedDefaultModel
      : provider.defaultModel);
  const modelEntry = provider.models.find(
    (entry) => entry.id === requestedModel
  );
  if (!modelEntry) {
    throw new Error(
      `Model "${requestedModel || ""}" is not in the current ${provider.label} provider catalog`
    );
  }
  const requestedReasoningEffort =
    selection.reasoningEffort ?? selection.reasoning_effort;
  if (modelEntry.reasoningEffortOptions.length === 0) {
    if (
      requestedReasoningEffort !== undefined &&
      requestedReasoningEffort !== null &&
      String(requestedReasoningEffort).trim() !== ""
    ) {
      throw new Error(
        `Reasoning effort is unavailable for model "${modelEntry.id}" in the current ${providerId} catalog`
      );
    }
    return {
      provider: providerId,
      model: modelEntry.id,
      reasoningEffort: null,
      modelEntry,
    };
  }
  const reasoningEffort =
    requestedReasoningEffort === undefined ||
    requestedReasoningEffort === null ||
    String(requestedReasoningEffort).trim() === ""
      ? modelEntry.defaultReasoningEffort
      : normalizeProviderReasoningEffort(
          providerId,
          requestedReasoningEffort,
          null
        );
  if (
    !reasoningEffort ||
    !modelEntry.reasoningEffortOptions.includes(reasoningEffort)
  ) {
    throw new Error(
      `Reasoning effort "${String(requestedReasoningEffort || "")}" is not in the current ${providerId} catalog for model "${modelEntry.id}"`
    );
  }
  return {
    provider: providerId,
    model: modelEntry.id,
    reasoningEffort,
    modelEntry,
  };
}

export function validateExplicitProviderReasoningEffort(
  providerId,
  modelId,
  value,
  options = {}
) {
  if (
    value === undefined ||
    value === null ||
    String(value).trim() === ""
  ) {
    return null;
  }
  return resolveProviderModelCatalogSelection(
    providerId,
    { model: modelId, reasoningEffort: value },
    options
  ).reasoningEffort;
}

export function getProviderCommandConfigKey(id, options = {}) {
  const provider = requireProvider(id, options);
  return PROVIDER_COMMAND_CONFIG_KEYS[provider.id] || null;
}

export function getConfiguredProviderCommand(config = {}, id) {
  const commandKey = getProviderCommandConfigKey(id, { config });
  if (!commandKey) {
    return null;
  }
  const rawValue = config?.[commandKey];
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return null;
  }
  return rawValue.trim();
}

export function isConfiguredCommandAvailable(command) {
  if (typeof command !== "string" || !command.trim()) {
    return false;
  }
  const normalized = command.trim();
  if (normalized.includes("/")) {
    return existsSync(normalized);
  }
  try {
    const resolved = execFileSync("which", [normalized], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return Boolean(resolved);
  } catch {
    return false;
  }
}

export function isProviderCommandAvailable(config = {}, id) {
  const provider = requireProvider(id, { config });
  if (provider.commandRequired === false) {
    return true;
  }
  return resolveProviderCommand(id, { config }).status === "resolved";
}

export function createProviderUnavailableError(id, details = {}) {
  const provider = requireProvider(id, { config: details.config || {} });
  const configuredCommand =
    typeof details.command === "string" && details.command.trim()
      ? details.command.trim()
      : null;
  const error = new Error(
    configuredCommand
      ? `Provider "${provider.label}" is unavailable because the configured command could not be resolved: ${configuredCommand}. Update Host Preferences or rerun host-service/setup.mjs.`
      : `Provider "${provider.label}" is unavailable on this Host. Run host-service/setup.mjs or set the provider command in Host Preferences.`
  );
  error.code = "provider_unavailable";
  error.statusCode = 503;
  error.providerId = provider.id;
  error.configKey = PROVIDER_COMMAND_CONFIG_KEYS[provider.id];
  error.command = configuredCommand;
  return error;
}

export function resolveProviderId(config = {}, overrides = {}) {
  if (Object.prototype.hasOwnProperty.call(overrides, "provider")) {
    return requireProvider(overrides.provider, { config }).id;
  }
  const interfaceConfig = config?.interface ?? {};
  if (
    typeof interfaceConfig.provider === "string" &&
    interfaceConfig.provider.trim()
  ) {
    return requireProvider(interfaceConfig.provider, { config }).id;
  }
  return "claude";
}
