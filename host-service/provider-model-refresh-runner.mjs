import { hostStoragePath } from "./storage-layout.mjs";
import {
  nextProviderModelRefreshTime,
  providerModelRefreshZone,
  PROVIDER_MODEL_REFRESH_SCHEDULING_AUTHORITY,
} from "./provider-model-refresh-schedule.mjs";
import { appendFileSync, mkdirSync } from "fs";
import { dirname, join } from "path";
import {
  CLAUDE_ACP_RUNNER_PACKAGE,
  CLAUDE_ACP_RUNNER_VERSION,
  discoverClaudeAcpProviderModels,
} from "./claude-acp-model-discovery.mjs";
import { getConfigDir, readConfig } from "./config.mjs";
import { discoverCodexProviderModels } from "./codex-model-discovery.mjs";
import { discoverGrokProviderModels } from "./grok-acp-model-discovery.mjs";
import { discoverAgyProviderModels } from "./agy-acp-model-discovery.mjs";
import { discoverOpencodeProviderModels } from "./opencode-acp-model-discovery.mjs";
import {
  readProviderModelParams,
  writeProviderModelParams,
} from "./provider-model-params.mjs";
import { formatProviderDiscoveryUserError } from "./provider-discovery-presentation.mjs";
import {
  createProviderUnavailableError,
  getConfiguredProviderCommand,
  isProviderCommandAvailable,
  requireProvider,
} from "./provider-registry.mjs";

const MAX_ERROR_LENGTH = 500;
const PROVIDER_MODEL_REFRESH_OPERATION_LOG_NAME =
  "provider_model_refresh.jsonl";
const PRODUCT_PROVIDER_REFRESH_IDS = Object.freeze(["claude", "codex", "xai", "agy", "opencode"]);
// P455 (Owner 2026-11-08, option B): an installed provider with an empty model list gets it
// built automatically. A failed build is retried no sooner than 1, 5, 15, then every 60 minutes.
export const INSTALLED_EMPTY_CATALOG_RETRY_MS = Object.freeze([60_000, 300_000, 900_000, 3_600_000]);
// GET /providers waits for that build at most this long; a longer build goes on in the background.
export const PROVIDERS_EMPTY_CATALOG_WAIT_MS = 20_000;

function truncateError(err) {
  const message = err?.message || String(err);
  return message.length > MAX_ERROR_LENGTH
    ? `${message.slice(0, MAX_ERROR_LENGTH)}...`
    : message;
}

function formatUserFacingRefreshError(providerId, err) {
  return truncateError({
    message: formatProviderDiscoveryUserError(providerId, err),
  });
}

function sanitizeOperationLogError(err) {
  return truncateError(err)
    .replace(/\b(token|password|credential|secret|api[_-]?key)(\s*[=:]\s*)[^\s,;]+/gi, "$1$2<redacted>")
    .replace(/(?:\/[^\s'",;:]+)+/g, "<path_redacted>");
}

function operationLogTimestamp(nowMs) {
  return new Date(nowMs).toISOString();
}

function durationMs(startedMs, finishedMs) {
  return Math.max(0, finishedMs - startedMs);
}

export function getProviderModelRefreshOperationLogPath(
  configDir = getConfigDir()
) {
  return hostStoragePath(
    configDir,
    "operation_logs",
    PROVIDER_MODEL_REFRESH_OPERATION_LOG_NAME
  );
}

function appendProviderModelRefreshOperationLog(row, options = {}) {
  const configDir = options.configDir || getConfigDir();
  const logPath =
    options.operationLogPath ||
    getProviderModelRefreshOperationLogPath(configDir);
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  appendFileSync(logPath, `${JSON.stringify(row)}\n`, { encoding: "utf8", mode: 0o600 });
  return logPath;
}

function normalizeRefreshProviderId(providerId) {
  if (providerId === undefined || providerId === null) return null;
  const normalized = String(providerId).trim().toLowerCase();
  if (!PRODUCT_PROVIDER_REFRESH_IDS.includes(normalized)) {
    throw new Error(`Unsupported provider model refresh provider: ${providerId}`);
  }
  return normalized;
}

export class ProviderModelRefreshRunner {
  constructor(options = {}) {
    this.configDir = options.configDir || null;
    this.backgroundRefreshEnabled =
      options.backgroundRefreshEnabled === undefined
        ? true
        : options.backgroundRefreshEnabled === true;
    this.backgroundRefreshSource =
      typeof options.backgroundRefreshSource === "string" &&
      options.backgroundRefreshSource.trim()
        ? options.backgroundRefreshSource.trim()
        : "constructor";
    this.backgroundRefreshDisabledReason =
      typeof options.backgroundRefreshDisabledReason === "string" &&
      options.backgroundRefreshDisabledReason.trim()
        ? options.backgroundRefreshDisabledReason.trim()
        : "background_provider_model_refresh_disabled";
    this.readConfigFn = options.readConfigFn || readConfig;
    this.readParamsFn = options.readParamsFn || readProviderModelParams;
    this.writeParamsFn = options.writeParamsFn || writeProviderModelParams;
    this.appendOperationLogFn =
      options.appendOperationLogFn || appendProviderModelRefreshOperationLog;
    this.getConfiguredProviderCommandFn =
      options.getConfiguredProviderCommandFn || getConfiguredProviderCommand;
    this.isProviderCommandAvailableFn =
      options.isProviderCommandAvailableFn || isProviderCommandAvailable;
    this.createProviderUnavailableErrorFn =
      options.createProviderUnavailableErrorFn || createProviderUnavailableError;
    this.discoverCodexProviderModelsFn =
      options.discoverCodexProviderModelsFn || discoverCodexProviderModels;
    this.discoverClaudeAcpProviderModelsFn =
      options.discoverClaudeAcpProviderModelsFn ||
      discoverClaudeAcpProviderModels;
    this.discoverGrokProviderModelsFn =
      options.discoverGrokProviderModelsFn || discoverGrokProviderModels;
    this.discoverAgyProviderModelsFn =
      options.discoverAgyProviderModelsFn || discoverAgyProviderModels;
    this.discoverOpencodeProviderModelsFn =
      options.discoverOpencodeProviderModelsFn || discoverOpencodeProviderModels;
    this.setTimeoutFn = options.setTimeoutFn || setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn || clearTimeout;
    this.nowFn = options.nowFn || Date.now;
    this.emptyCatalogBuilds = new Map();
    this.logger = options.logger || console;
    this.timer = null;
    this.started = false;
    this.activeProviders = new Set();
    this.refreshPromises = new Map();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
    this.nextRefreshAt = null;
    this.scheduleZone = providerModelRefreshZone();
    this.clockTimer = null;
  }

  start() {
    if (!this.backgroundRefreshEnabled) {
      this.persistSchedule();
      return {
        status: "disabled",
        reason: this.backgroundRefreshDisabledReason,
        explicit_refresh_available: true,
      };
    }
    if (this.started) {
      return { status: "already_started" };
    }
    this.started = true;
    this.scheduleNext();
    this.watchClock();
    this.startupRefresh = this.refreshEmptyCatalogs({ source: "host_start" })
      .catch((error) => this.logger.warn(`[provider-model-refresh] ${error.message}`));
    return { status: "started" };
  }

  stop() {
    this.started = false;
    if (this.clockTimer) this.clearTimeoutFn(this.clockTimer);
    this.clockTimer = null;
    this.nextRefreshAt = null;
    this.persistSchedule();
    if (this.timer) {
      this.clearTimeoutFn(this.timer);
      this.timer = null;
    }
  }

  computeNextDelay() {
    const now = this.nowFn();
    return nextProviderModelRefreshTime(now) - now;
  }

  getProviderRefreshStatus(providerId) {
    const provider = normalizeRefreshProviderId(providerId);
    const { params } = this.readParamsFn({ configDir: this.configDir });
    const runtime = params.provider_runtime?.[provider] || {};
    return {
      provider,
      refreshed_at: params.provider_models?.[provider]?.refreshed_at || runtime.last_success_at || null,
      last_attempt_at: runtime.last_attempt_at || null,
      last_attempt_source: runtime.last_attempt_source || null,
      last_attempt_status: runtime.probe_status || null,
      process_cleanup: runtime.process_cleanup || null,
      next_refresh_at: this.nextRefreshAt,
      refresh_due: this.nextRefreshAt ? Date.parse(this.nextRefreshAt) <= this.nowFn() : false,
      scheduling_authority: PROVIDER_MODEL_REFRESH_SCHEDULING_AUTHORITY,
    };
  }

  getAllProviderRefreshStatus() {
    return PRODUCT_PROVIDER_REFRESH_IDS.map((providerId) => this.getProviderRefreshStatus(providerId));
  }

  getTargetProviderIds({ provider = null } = {}) {
    const normalizedProvider = normalizeRefreshProviderId(provider);
    return normalizedProvider ? [normalizedProvider] : [...PRODUCT_PROVIDER_REFRESH_IDS];
  }

  persistSchedule() {
    this.writeParamsFn({ refresh: {
      next_refresh_at: this.nextRefreshAt,
      scheduling_authority: PROVIDER_MODEL_REFRESH_SCHEDULING_AUTHORITY,
      time_zone: this.scheduleZone,
    } }, { configDir: this.configDir });
  }

  assertProviderAvailable(config, providerId) {
    requireProvider(providerId, { config });
    const configuredCommand = this.getConfiguredProviderCommandFn(
      config,
      providerId
    );
    const commandAvailable = this.isProviderCommandAvailableFn(
      config,
      providerId
    );
    if (commandAvailable === true) {
      return {
        provider: providerId,
        command_available: true,
        configured_command_present: Boolean(configuredCommand),
      };
    }
    throw this.createProviderUnavailableErrorFn(providerId, {
      config,
      command: configuredCommand,
    });
  }

  buildProviderSpecs(config, attemptedAt) {
    const providerSpecs = [
      {
        provider: "claude",
        discover: () =>
          this.discoverClaudeAcpProviderModelsFn({
            config,
            configDir: this.configDir,
          }),
        buildUnavailablePatch: (err) => ({
          provider_runtime: {
            claude: {
              runner_available: false,
              runner_source: "managed_host_dependency",
              runner_package: CLAUDE_ACP_RUNNER_PACKAGE,
              runner_version: CLAUDE_ACP_RUNNER_VERSION,
              claude_cli_available: false,
              auth_compatibility_source: "claude_cli",
              acp_config_discovery_supported: false,
              probe_status: "skipped",
              refresh_skip_reason: "provider_unavailable",
              last_attempt_at: attemptedAt,
              last_error: sanitizeOperationLogError(err),
            },
          },
        }),
        buildSuccessPatch: (discovery) => ({
          provider_models: {
            claude: {
              source: "claude_acp_config_options",
              refreshed_at: attemptedAt,
              models: discovery.models,
              // P297: models the provider explicitly rejected in this refresh
              // stay out of the catalog, and setup defaults use only proven ids.
              excluded_models: Array.isArray(discovery.excluded_models)
                ? discovery.excluded_models
                : [],
              proven_model_ids: Array.isArray(discovery.proven_model_ids)
                ? discovery.proven_model_ids
                : discovery.models.map((model) => model.id),
            },
          },
          provider_runtime: {
            claude: {
              runner_available: discovery.runner_available === true,
              runner_source: discovery.runner_source || "managed_host_dependency",
              runner_package:
                discovery.runner_package || CLAUDE_ACP_RUNNER_PACKAGE,
              runner_version:
                discovery.runner_version || CLAUDE_ACP_RUNNER_VERSION,
              claude_cli_available: discovery.claude_cli_available === true,
              auth_compatibility_source:
                discovery.auth_compatibility_source || "claude_cli",
              acp_config_discovery_supported:
                discovery.acp_config_discovery_supported === true,
              config_options_count: Number.isInteger(
                discovery.config_options_count
              )
                ? discovery.config_options_count
                : 0,
              model_config_id: discovery.model_config_id || null,
              probe_status: "success",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_success_at: attemptedAt,
              last_error: null,
            },
          },
        }),
        buildErrorPatch: (err) => ({
          provider_runtime: {
            claude: {
              runner_available: err?.details?.runner_available === true,
              runner_source: "managed_host_dependency",
              runner_package: CLAUDE_ACP_RUNNER_PACKAGE,
              runner_version: CLAUDE_ACP_RUNNER_VERSION,
              claude_cli_available:
                err?.code === "claude_cli_auth_command_unavailable"
                  ? false
                  : err?.details?.claude_cli_available === true,
              auth_compatibility_source: "claude_cli",
              acp_config_discovery_supported: false,
              probe_status: "error",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_error: formatUserFacingRefreshError("claude", err),
            },
          },
        }),
      },
      {
        provider: "codex",
        discover: () =>
          this.discoverCodexProviderModelsFn({
            config,
            configDir: this.configDir,
          }),
        buildUnavailablePatch: (err) => ({
          provider_runtime: {
            codex: {
              command_available: false,
              configured_command_source: "config",
              app_server_discovery_supported: false,
              probe_status: "skipped",
              refresh_skip_reason: "provider_unavailable",
              last_attempt_at: attemptedAt,
              last_error: sanitizeOperationLogError(err),
            },
          },
        }),
        buildSuccessPatch: (discovery) => ({
          provider_models: {
            codex: {
              source: "codex_app_server_model_list",
              refreshed_at: attemptedAt,
              models: discovery.models,
            },
          },
          provider_runtime: {
            codex: {
              command_available: discovery.command_available === true,
              configured_command_source: "config",
              app_server_discovery_supported:
                discovery.app_server_discovery_supported === true,
              probe_status: "success",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_success_at: attemptedAt,
              last_error: null,
            },
          },
        }),
        buildErrorPatch: (err) => ({
          provider_runtime: {
            codex: {
              command_available: false,
              configured_command_source: "config",
              app_server_discovery_supported: false,
              probe_status: "error",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_error: formatUserFacingRefreshError("codex", err),
            },
          },
        }),
      },
      {
        provider: "xai",
        discover: () =>
          this.discoverGrokProviderModelsFn({
            config,
            configDir: this.configDir,
          }),
        buildUnavailablePatch: (err) => ({
          provider_runtime: {
            xai: {
              command_available: false,
              transport: "official_grok_cli_acp",
              acp_model_state_supported: false,
              auth_configuration_path: "grok login",
              probe_status: "skipped",
              refresh_skip_reason: "provider_unavailable",
              last_attempt_at: attemptedAt,
              last_error: sanitizeOperationLogError(err),
            },
          },
        }),
        buildSuccessPatch: (discovery) => ({
          provider_models: {
            xai: {
              source: "grok_acp_model_state_available_models",
              refreshed_at: attemptedAt,
              models: discovery.models,
            },
          },
          provider_runtime: {
            xai: {
              command_available: discovery.command_available === true,
              transport: "official_grok_cli_acp",
              acp_model_state_supported:
                discovery.acp_model_state_supported === true,
              auth_configuration_path: "grok login",
              leader_socket_scope: discovery.leader_socket_scope,
              probe_status: "success",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_success_at: attemptedAt,
              last_error: null,
            },
          },
        }),
        buildErrorPatch: (err) => ({
          provider_runtime: {
            xai: {
              command_available: true,
              transport: "official_grok_cli_acp",
              acp_model_state_supported: false,
              auth_configuration_path: "grok login",
              probe_status: "error",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_error: formatUserFacingRefreshError("xai", err),
            },
          },
        }),
      },
      {
        provider: "agy",
        discover: () =>
          this.discoverAgyProviderModelsFn({
            config,
            configDir: this.configDir,
          }),
        buildUnavailablePatch: (err) => ({
          provider_runtime: {
            agy: {
              command_available: false,
              transport: "agy_acp",
              acp_model_state_supported: false,
              auth_configuration_path: "agy",
              probe_status: "skipped",
              refresh_skip_reason: "provider_unavailable",
              last_attempt_at: attemptedAt,
              last_error: sanitizeOperationLogError(err),
            },
          },
        }),
        buildSuccessPatch: (discovery) => ({
          provider_models: {
            agy: {
              source: "agy_acp_session_new_model_option",
              refreshed_at: attemptedAt,
              models: discovery.models,
            },
          },
          provider_runtime: {
            agy: {
              command_available: discovery.command_available === true,
              transport: "agy_acp",
              acp_model_state_supported:
                discovery.acp_model_state_supported === true,
              auth_configuration_path: "agy",
              agy_version: discovery.agy_version || null,
              probe_status: "success",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_success_at: attemptedAt,
              last_error: null,
            },
          },
        }),
        buildErrorPatch: (err) => ({
          provider_runtime: {
            agy: {
              command_available: true,
              transport: "agy_acp",
              acp_model_state_supported: false,
              auth_configuration_path: "agy",
              authentication_required: err?.code === "agy_authentication_required",
              probe_status: "error",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_error: formatUserFacingRefreshError("agy", err),
            },
          },
        }),
      },
      {
        provider: "opencode",
        discover: () =>
          this.discoverOpencodeProviderModelsFn({
            config,
            configDir: this.configDir,
          }),
        buildUnavailablePatch: (err) => ({
          provider_runtime: {
            opencode: {
              command_available: false,
              transport: "opencode_acp",
              acp_model_state_supported: false,
              auth_configuration_path: "opencode auth login",
              probe_status: "skipped",
              refresh_skip_reason: "provider_unavailable",
              last_attempt_at: attemptedAt,
              last_error: sanitizeOperationLogError(err),
            },
          },
        }),
        buildSuccessPatch: (discovery) => ({
          provider_models: {
            opencode: {
              source: "opencode_acp_session_new_model_option",
              refreshed_at: attemptedAt,
              models: discovery.models,
            },
          },
          provider_runtime: {
            opencode: {
              command_available: discovery.command_available === true,
              transport: "opencode_acp",
              acp_model_state_supported:
                discovery.acp_model_state_supported === true,
              auth_configuration_path: "opencode auth login",
              opencode_version: discovery.opencode_version || null,
              signed_in_providers: discovery.signed_in_providers || [],
              probe_status: "success",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_success_at: attemptedAt,
              last_error: null,
            },
          },
        }),
        buildErrorPatch: (err) => ({
          // A provider signed out since the last refresh must not keep offering its models.
          ...(err?.code === "opencode_authentication_required"
            ? { provider_models: { opencode: { source: "opencode_acp_session_new_model_option",
              refreshed_at: attemptedAt, models: [] } } }
            : {}),
          provider_runtime: {
            opencode: {
              command_available: true,
              transport: "opencode_acp",
              acp_model_state_supported: false,
              auth_configuration_path: "opencode auth login",
              authentication_required: err?.code === "opencode_authentication_required",
              probe_status: "error",
              refresh_skip_reason: null,
              last_attempt_at: attemptedAt,
              last_error: formatUserFacingRefreshError("opencode", err),
            },
          },
        }),
      },
    ];
    return new Map(providerSpecs.map((spec) => [spec.provider, spec]));
  }

  applyPatch(aggregatePatch, patch) {
    Object.assign(
      aggregatePatch.provider_models,
      patch.provider_models || {}
    );
    Object.assign(
      aggregatePatch.provider_runtime,
      patch.provider_runtime || {}
    );
  }

  buildOverallStatus(outcomes) {
    if (!outcomes.length) {
      return { status: "skipped", reason: "refresh_not_due" };
    }
    if (outcomes.some((outcome) => outcome.status === "error")) {
      return { status: "error", reason: null };
    }
    if (outcomes.some((outcome) => outcome.status === "success")) {
      return { status: "refreshed", reason: null };
    }
    return { status: "skipped", reason: outcomes.every((outcome) => outcome.reason === "refresh_already_running")
      ? "refresh_already_running" : "all_providers_unavailable" };
  }

  async refreshEmptyCatalogs(options = {}) {
    const { params } = this.readParamsFn({ configDir: this.configDir });
    const config = this.readConfigFn();
    const providers = PRODUCT_PROVIDER_REFRESH_IDS.filter((id) =>
      !params.provider_models?.[id]?.models?.length && this.isProviderCommandAvailableFn(config, id)
    );
    return Promise.allSettled(providers.map((id) => this.refreshProvider(id, { ...options, join: true })));
  }

  async refreshProvider(providerId, options = {}) {
    // Join startup/Setup requests for the same provider. A timed-out caller does
    // not release discovery ownership or start another provider process.
    let pending = options.join === true ? this.refreshPromises.get(providerId) : null;
    if (!pending) {
      pending = this.runOnce({ ...options, provider: providerId,
        source: options.source || "manual_session_setup", force: options.force !== false });
      if (!this.refreshPromises.has(providerId)) this.refreshPromises.set(providerId, pending);
      const clear = () => { if (this.refreshPromises.get(providerId) === pending) this.refreshPromises.delete(providerId); };
      pending.then(clear, clear);
    }
    let timer;
    try {
      return await Promise.race([pending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${providerId} model refresh timed out after ${this.requestTimeoutMs}ms. Retry to check the model list.`)), this.requestTimeoutMs);
      })]);
    } finally { clearTimeout(timer); }
  }

  // Builds the model list of each given installed provider whose list is empty. Concurrent
  // callers join the same build; a failed build waits for its retry time before another try.
  async buildEmptyCatalogsForInstalledProviders(providerIds = []) {
    const { params } = this.readParamsFn({ configDir: this.configDir });
    const now = this.nowFn();
    const due = providerIds.filter((id) =>
      PRODUCT_PROVIDER_REFRESH_IDS.includes(id) &&
      !params.provider_models?.[id]?.models?.length &&
      (this.emptyCatalogBuilds.get(id)?.nextAttemptAt ?? 0) <= now
    );
    return Promise.allSettled(due.map(async (id) => {
      const inFlight = this.emptyCatalogBuilds.get(id)?.inFlight;
      if (inFlight) return inFlight;
      const attempt = (async () => {
        let built = false;
        try {
          const result = await this.refreshProvider(id, { source: "installed_provider_empty_catalog", join: true });
          built = result?.providers?.find((entry) => entry.provider === id)?.status === "success";
        } catch {
          built = false;
        }
        if (built) {
          this.emptyCatalogBuilds.delete(id);
          return true;
        }
        const failures = (this.emptyCatalogBuilds.get(id)?.failures ?? 0) + 1;
        const delay = INSTALLED_EMPTY_CATALOG_RETRY_MS[Math.min(failures, INSTALLED_EMPTY_CATALOG_RETRY_MS.length) - 1];
        this.emptyCatalogBuilds.set(id, { failures, nextAttemptAt: this.nowFn() + delay });
        return false;
      })();
      this.emptyCatalogBuilds.set(id, { ...(this.emptyCatalogBuilds.get(id) || { failures: 0, nextAttemptAt: 0 }), inFlight: attempt });
      return attempt;
    }));
  }

  async refreshSelectedProvider(providerId, options = {}) {
    return this.refreshProvider(providerId, options);
  }

  async refreshProviderCatalog(providerId, options = {}) {
    return this.refreshProvider(providerId, options);
  }

  async runProviderRefresh(providerId, options = {}) {
    return this.refreshProvider(providerId, options);
  }

  async runOnce(options = {}) {
    const targetProvider = normalizeRefreshProviderId(options.provider);
    const refreshSource =
      typeof options.source === "string" && options.source.trim()
        ? options.source.trim()
        : targetProvider
        ? "manual"
        : "explicit";
    const startedMs = this.nowFn();
    const startedAt = operationLogTimestamp(startedMs);
    // Reserve the batch synchronously: overlapping calls never queue a second
    // discovery, and one busy provider does not suppress the others.
    const targetProviders = this.getTargetProviderIds({ provider: targetProvider });
    const busyProviders = new Set(targetProviders.filter((id) => this.activeProviders.has(id)));
    const reservedProviders = targetProviders.filter((id) => !busyProviders.has(id));
    for (const id of reservedProviders) this.activeProviders.add(id);
    const attemptedAt = startedAt;
    try {
      const config = this.readConfigFn();
      const aggregatePatch = {
        provider_models: {},
        provider_runtime: {},
        refresh: {
          last_attempt_at: attemptedAt,
        },
      };
      // A skip owns admission evidence, not a later discovery completion.
      // Publish all skips before the first await (including providers later in
      // batch order), preserve their existing discovery metadata, and never
      // carry those non-owned runtime blocks into the delayed batch write.
      if (busyProviders.size) {
        const { params } = this.readParamsFn({ configDir: this.configDir });
        const skippedRuntime = {};
        for (const providerId of busyProviders) {
          skippedRuntime[providerId] = {
            ...params.provider_runtime?.[providerId],
            probe_status: 'skipped', refresh_skip_reason: 'refresh_already_running',
            last_attempt_at: attemptedAt, last_attempt_source: refreshSource,
            last_error: null,
          };
        }
        this.writeParamsFn({ provider_runtime: skippedRuntime }, { configDir: this.configDir });
      }
      const specs = this.buildProviderSpecs(config, attemptedAt);
      const outcomes = [];
      for (const providerId of targetProviders) {
        const spec = specs.get(providerId);
        const providerStartedMs = this.nowFn();
        if (busyProviders.has(providerId)) {
          outcomes.push({ provider: providerId, status: 'skipped', reason: 'refresh_already_running',
            model_count: 0, started_ms: providerStartedMs });
          continue;
        }

        try {
          this.assertProviderAvailable(config, providerId);
        } catch (err) {
          const patch = spec.buildUnavailablePatch(err);
          this.applyPatch(aggregatePatch, patch);
          outcomes.push({
            provider: spec.provider,
            status: "skipped",
            reason: "provider_unavailable",
            model_count: 0,
            error: err,
            started_ms: providerStartedMs,
          });
          continue;
        }
        try {
          const discovery = await spec.discover();
          if (!discovery.models?.length) throw new Error(`No available models returned by ${providerId}.`);
          const patch = spec.buildSuccessPatch(discovery);
          this.applyPatch(aggregatePatch, patch);
          outcomes.push({
            provider: spec.provider,
            status: "success",
            process_cleanup: discovery.process_cleanup,
            excluded_models: discovery.excluded_models || [],
            model_count: Array.isArray(discovery.models)
              ? discovery.models.length
              : 0,
            config_options_count: Number.isInteger(
              discovery.config_options_count
            )
              ? discovery.config_options_count
              : null,
            started_ms: providerStartedMs,
          });
        } catch (err) {
          const patch = spec.buildErrorPatch(err);
          this.applyPatch(aggregatePatch, patch);
          outcomes.push({
            provider: spec.provider,
            status: "error",
            process_cleanup: err.details?.process_cleanup,
            excluded_models: err.details?.excluded_models || [],
            model_count: 0,
            error: err,
            started_ms: providerStartedMs,
          });
        }
      }
      for (const outcome of outcomes) {
        if (busyProviders.has(outcome.provider)) continue;
        aggregatePatch.provider_runtime[outcome.provider].last_attempt_source = refreshSource;
        aggregatePatch.provider_runtime[outcome.provider].process_cleanup = outcome.process_cleanup || null;
      }
      const overall = this.buildOverallStatus(outcomes);
      if (overall.status === "refreshed") {
        aggregatePatch.refresh.last_success_at = attemptedAt;
      }
      const writeResult = this.writeParamsFn(aggregatePatch, {
        configDir: this.configDir,
      });
      const finishedMs = this.nowFn();
      for (const outcome of outcomes) {
        this.appendOperationLogFn(
          {
            schema_version: 1,
            operation: "provider_model_refresh",
            provider: outcome.provider,
            status: outcome.status,
            reason: outcome.reason || null,
            source: refreshSource,
            started_at: attemptedAt,
            finished_at: operationLogTimestamp(finishedMs),
            duration_ms: durationMs(outcome.started_ms, finishedMs),
            model_count: outcome.model_count,
            config_options_count: outcome.config_options_count ?? null,
            process_cleanup: outcome.process_cleanup,
            excluded_models: outcome.excluded_models || [],
            last_success_at:
              outcome.status === "success" ? attemptedAt : undefined,
            next_refresh_at: this.nextRefreshAt,
            scheduling_authority: PROVIDER_MODEL_REFRESH_SCHEDULING_AUTHORITY,
            params_path: writeResult.path,
            error:
              outcome.status === "success"
                ? null
                : outcome.error ? sanitizeOperationLogError(outcome.error) : null,
          },
          { configDir: this.configDir || getConfigDir() }
        );
      }
      for (const outcome of outcomes) {
        const cleanup = outcome.process_cleanup?.status;
        if (["unknown", "failed"].includes(cleanup) && this.logger?.warn) {
          this.logger.warn(
            `[provider-model-refresh] ${outcome.provider} model discovery process cleanup ${cleanup}: owned descendant absence is not confirmed`
          );
        }
      }
      for (const outcome of outcomes.filter(
        (entry) => entry.status === "error"
      )) {
        if (this.logger?.warn) {
          this.logger.warn(
            `[provider-model-refresh] ${outcome.provider} model refresh failed: ${truncateError(
              outcome.error
            )}`
          );
        }
      }
      return {
        status: overall.status,
        reason: overall.reason,
        params: writeResult.params,
        params_path: writeResult.path,
        provider: targetProvider,
        source: refreshSource,
        providers: outcomes.map((outcome) => ({
          provider: outcome.provider,
          status: outcome.status,
          reason: outcome.reason || null,
          model_count: outcome.model_count,
          process_cleanup: outcome.process_cleanup || null,
          excluded_models: outcome.excluded_models || [],
          error:
            outcome.status === "success"
              ? null
              : outcome.error
                ? formatUserFacingRefreshError(outcome.provider, outcome.error)
                : null,
        })),
      };
    } finally {
      for (const id of reservedProviders) this.activeProviders.delete(id);
    }
  }

  getStatus() {
    return {
      background_refresh_enabled: this.backgroundRefreshEnabled === true,
      background_refresh_source: this.backgroundRefreshSource,
      background_refresh_disabled_reason:
        this.backgroundRefreshEnabled === true
          ? null
          : this.backgroundRefreshDisabledReason,
      background_refresh_started: this.started === true,
      background_refresh_timer_active: Boolean(this.timer),
      explicit_refresh_available: true,
      refresh_running: this.activeProviders.size > 0,
      next_refresh_at: this.nextRefreshAt,
      time_zone: this.scheduleZone,
      scheduling_authority: PROVIDER_MODEL_REFRESH_SCHEDULING_AUTHORITY,
      providers: this.getAllProviderRefreshStatus(),
    };
  }

  // A bounded clock check only recalculates after a zone change. It never
  // retries discovery and does not append an operation result.
  watchClock() {
    if (!this.started) return;
    this.clockTimer = this.setTimeoutFn(() => {
      this.clockTimer = null;
      const zone = providerModelRefreshZone();
      if (zone !== this.scheduleZone) {
        if (this.timer) this.clearTimeoutFn(this.timer);
        this.timer = null;
        this.scheduleNext();
      }
      this.watchClock();
    }, 60_000);
    this.clockTimer?.unref?.();
  }

  scheduleNext() {
    if (!this.started || this.timer) return;
    const now = this.nowFn();
    const next = nextProviderModelRefreshTime(now);
    this.scheduleZone = providerModelRefreshZone();
    this.nextRefreshAt = new Date(next).toISOString();
    this.persistSchedule();
    const timer = this.setTimeoutFn(async () => {
      if (!this.started || this.timer !== timer) return;
      this.timer = null;
      // Advance the calendar before discovery so results and Preferences share
      // the next real timer even while a provider is unavailable or slow.
      this.scheduleNext();
      // Timers are notifications, not catch-up authority. Permit only normal
      // sub-second dispatch jitter at the scheduled instant; a suspended or
      // delayed Host skips the expired slot and keeps tomorrow's timer.
      if (this.nowFn() - next > 1000 || this.nowFn() < next) return;
      await this.runOnce({ source: "background", force: true });
    }, next - now);
    this.timer = timer;
    this.timer?.unref?.();
  }
}
