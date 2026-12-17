import { guardProviderChildStdin } from "./provider-child-stdin.mjs";
import { ownDiscoveryProcess, spawnDiscoveryProcess, collectDiscoveryCleanup } from "./model-discovery-process.mjs";
import { EventEmitter } from "events";
import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { readConfig } from "./config.mjs";
import { normalizeProviderModelCatalog } from "./provider-model-params.mjs";
import { classifyClaudeModelProbeError, sanitizeProviderErrorText } from "./claude-acp-model-error-classification.mjs";
import { resolveProviderCommand } from "./provider-command-detection.mjs";

export const CLAUDE_ACP_RUNNER_PACKAGE =
  "@agentclientprotocol/claude-agent-acp";
export const CLAUDE_ACP_RUNNER_VERSION = "0.93.0";
export const CLAUDE_ACP_RUNNER_BIN = "claude-agent-acp";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TIMEOUT_MS = 5000;

export class ClaudeAcpModelDiscoveryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ClaudeAcpModelDiscoveryError";
    this.code = code;
    this.details = details;
  }
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function nodeModulePackagePath(packageName) {
  return join(...packageName.split("/"));
}

function readJsonFile(path, options = {}) {
  const readFileSyncFn = options.readFileSyncFn || readFileSync;
  try {
    return JSON.parse(readFileSyncFn(path, "utf-8"));
  } catch (err) {
    const reason = normalizeString(err?.code) || normalizeString(err?.name) || "read_error";
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_package_metadata_unreadable",
      `Claude ACP package metadata is unreadable (${reason})`
    );
  }
}

export function readManagedClaudeAcpDependencyState(options = {}) {
  const hostServiceDir = options.hostServiceDir || MODULE_DIR;
  const packageJsonPath =
    options.packageJsonPath || join(hostServiceDir, "package.json");
  const packageLockPath =
    options.packageLockPath || join(hostServiceDir, "package-lock.json");
  const packageJson = readJsonFile(packageJsonPath, options);
  const packageLock = readJsonFile(packageLockPath, options);
  const dependencyVersion =
    normalizeString(packageJson.dependencies?.[CLAUDE_ACP_RUNNER_PACKAGE]) ||
    null;
  const lockBlock =
    packageLock.packages?.[`node_modules/${CLAUDE_ACP_RUNNER_PACKAGE}`] || null;
  const lockVersion = normalizeString(lockBlock?.version);
  const lockBin = lockBlock?.bin?.[CLAUDE_ACP_RUNNER_BIN] || null;
  return {
    package_name: CLAUDE_ACP_RUNNER_PACKAGE,
    expected_version: CLAUDE_ACP_RUNNER_VERSION,
    dependency_version: dependencyVersion,
    lock_version: lockVersion,
    lock_bin_present: typeof lockBin === "string" && lockBin.trim().length > 0,
    pinned:
      dependencyVersion === CLAUDE_ACP_RUNNER_VERSION &&
      lockVersion === CLAUDE_ACP_RUNNER_VERSION,
  };
}

function readManagedClaudeAcpPackageDependencyState(options = {}) {
  const hostServiceDir = options.hostServiceDir || MODULE_DIR;
  const packageJsonPath =
    options.packageJsonPath || join(hostServiceDir, "package.json");
  const packageJson = readJsonFile(packageJsonPath, options);
  const dependencyVersion =
    normalizeString(packageJson.dependencies?.[CLAUDE_ACP_RUNNER_PACKAGE]) ||
    null;
  return {
    package_name: CLAUDE_ACP_RUNNER_PACKAGE,
    expected_version: CLAUDE_ACP_RUNNER_VERSION,
    dependency_version: dependencyVersion,
    lock_version: null,
    lock_bin_present: null,
    pinned: dependencyVersion === CLAUDE_ACP_RUNNER_VERSION,
  };
}

function assertManagedClaudeAcpDependencyPinned(options = {}) {
  const state = readManagedClaudeAcpDependencyState(options);
  if (state.dependency_version !== CLAUDE_ACP_RUNNER_VERSION) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_dependency_unpinned",
      `Managed Claude ACP runner dependency must be pinned to ${CLAUDE_ACP_RUNNER_VERSION}`,
      state
    );
  }
  if (state.lock_version !== CLAUDE_ACP_RUNNER_VERSION) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_lock_unpinned",
      `Managed Claude ACP runner lock entry must be pinned to ${CLAUDE_ACP_RUNNER_VERSION}`,
      state
    );
  }
  if (state.lock_bin_present !== true) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_lock_bin_missing",
      "Managed Claude ACP runner lock entry does not expose a claude-agent-acp bin",
      state
    );
  }
  return state;
}

function assertManagedClaudeAcpPackageDependencyPinned(options = {}) {
  const state = readManagedClaudeAcpPackageDependencyState(options);
  if (state.dependency_version !== CLAUDE_ACP_RUNNER_VERSION) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_dependency_unpinned",
      `Managed Claude ACP runner dependency must be pinned to ${CLAUDE_ACP_RUNNER_VERSION}`,
      state
    );
  }
  return state;
}

function resolvePackagedClaudeAcpRunner({
  hostServiceDir,
  binName,
  existsSyncFn,
  readFileSyncFn,
}) {
  const packageRootDir = dirname(hostServiceDir);
  const packageDir = join(
    packageRootDir,
    "node_modules",
    nodeModulePackagePath(CLAUDE_ACP_RUNNER_PACKAGE)
  );
  const packageJsonPath = join(packageDir, "package.json");
  if (!existsSyncFn(packageJsonPath)) return null;
  const packageJson = JSON.parse(readFileSyncFn(packageJsonPath, "utf-8"));
  if (
    packageJson.name !== CLAUDE_ACP_RUNNER_PACKAGE ||
    packageJson.version !== CLAUDE_ACP_RUNNER_VERSION
  ) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_packaged_runner_unpinned",
      "Packaged Claude ACP runner dependency does not match the pinned version",
      {
        package_json_path: packageJsonPath,
        package_name: packageJson.name || null,
        package_version: packageJson.version || null,
      }
    );
  }
  const declaredBin =
    typeof packageJson.bin === "string"
      ? packageJson.bin
      : packageJson.bin?.[CLAUDE_ACP_RUNNER_BIN];
  const runnerPath = declaredBin ? join(packageDir, declaredBin) : null;
  if (!runnerPath || !existsSyncFn(runnerPath)) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_packaged_runner_bin_missing",
      "Packaged Claude ACP runner declared bin target is missing",
      {
        package_json_path: packageJsonPath,
        declared_bin: declaredBin || null,
        runner_path: runnerPath,
      }
    );
  }
  return {
    runner_path: runnerPath,
    runner_source: "packaged_root_dependency",
    package_json_path: packageJsonPath,
    package_root_dir: packageRootDir,
  };
}

export function resolveManagedClaudeAcpRunner(options = {}) {
  const existsSyncFn = options.existsSyncFn || existsSync;
  const readFileSyncFn = options.readFileSyncFn || readFileSync;
  const hostServiceDir = options.hostServiceDir || MODULE_DIR;
  const binName =
    options.platform === "win32" || process.platform === "win32"
      ? `${CLAUDE_ACP_RUNNER_BIN}.cmd`
      : CLAUDE_ACP_RUNNER_BIN;
  const explicitRunnerPath = normalizeString(options.runnerPath);
  const hostServiceBinPath = join(hostServiceDir, "node_modules", ".bin", binName);
  const packageLockPath =
    options.packageLockPath || join(hostServiceDir, "package-lock.json");
  const hostLockAvailable = existsSyncFn(packageLockPath);
  let dependencyState = null;
  if (explicitRunnerPath) {
    dependencyState = assertManagedClaudeAcpDependencyPinned({
      ...options,
      hostServiceDir,
    });
    if (!existsSyncFn(explicitRunnerPath)) {
      throw new ClaudeAcpModelDiscoveryError(
        "claude_acp_runner_unavailable",
        "Configured managed Claude ACP runner path does not exist",
        {
          ...dependencyState,
          runner_available: false,
          runner_source: "explicit_runner_path",
          runner_path: explicitRunnerPath,
        }
      );
    }
    return {
      runner_path: explicitRunnerPath,
      runner_source: "explicit_runner_path",
      package_name: CLAUDE_ACP_RUNNER_PACKAGE,
      package_version: CLAUDE_ACP_RUNNER_VERSION,
      dependency_state: dependencyState,
    };
  }
  if (existsSyncFn(hostServiceBinPath)) {
    dependencyState = assertManagedClaudeAcpDependencyPinned({
      ...options,
      hostServiceDir,
    });
    return {
      runner_path: hostServiceBinPath,
      runner_source: "managed_host_dependency",
      package_name: CLAUDE_ACP_RUNNER_PACKAGE,
      package_version: CLAUDE_ACP_RUNNER_VERSION,
      dependency_state: dependencyState,
    };
  }
  if (hostLockAvailable) {
    dependencyState = assertManagedClaudeAcpDependencyPinned({
      ...options,
      hostServiceDir,
    });
  }
  const packagedRunner = resolvePackagedClaudeAcpRunner({
    hostServiceDir,
    binName,
    existsSyncFn,
    readFileSyncFn,
  });
  if (packagedRunner && !dependencyState) {
    dependencyState = assertManagedClaudeAcpPackageDependencyPinned({
      ...options,
      hostServiceDir,
    });
  }
  if (!packagedRunner) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_runner_unavailable",
      "Managed Claude ACP runner is not materialized in host-service/node_modules or package-root node_modules",
      {
        ...(dependencyState ||
          assertManagedClaudeAcpPackageDependencyPinned({
            ...options,
            hostServiceDir,
          })),
        runner_available: false,
        runner_sources_checked: [
          "managed_host_dependency",
          "packaged_root_dependency",
        ],
        host_service_runner_path: hostServiceBinPath,
        packaged_package_json_path: join(
          dirname(hostServiceDir),
          "node_modules",
          nodeModulePackagePath(CLAUDE_ACP_RUNNER_PACKAGE),
          "package.json"
        ),
      }
    );
  }
  return {
    ...packagedRunner,
    package_name: CLAUDE_ACP_RUNNER_PACKAGE,
    package_version: CLAUDE_ACP_RUNNER_VERSION,
    dependency_state: dependencyState,
  };
}

export function resolveClaudeCliAuthCommand(options = {}) {
  const config = options.config || readConfig();
  const explicitCommand =
    normalizeString(options.claudeCommand) ||
    normalizeString(options.command);
  const command = explicitCommand || normalizeString(config.claude_command) || null;
  const resolution = resolveProviderCommand("claude", {
    ...options,
    config,
    configuredCommand: command,
    configuredIntent: explicitCommand ? "manual" : undefined,
  });
  if (resolution.status !== "resolved") {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_cli_auth_command_unavailable",
      command
        ? `Configured Claude CLI auth command could not be resolved: ${command}`
        : "Claude CLI command is unavailable for auth compatibility"
    );
  }
  return {
    configured_command_present: Boolean(command),
    resolved_command: resolution.command,
  };
}

function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new ClaudeAcpModelDiscoveryError(
            "claude_acp_discovery_timeout",
            `${label} timed out after ${timeoutMs}ms`
          )
        );
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]);
}

class JsonRpcLineClient extends EventEmitter {
  constructor(proc) {
    super();
    this.proc = proc;
    guardProviderChildStdin(proc, "claude-model-discovery");
    this.stdoutBuffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.terminalError = null;
    proc.stdout.on("data", (chunk) => this.consumeStdout(String(chunk)));
    proc.stderr.on("data", (chunk) => {
      this.emit("stderr", String(chunk));
    });
    proc.on("exit", (code, signal) => {
      const error = new ClaudeAcpModelDiscoveryError(
        "claude_acp_runner_exit",
        `Claude ACP runner exited during discovery (code=${code}, signal=${
          signal || "none"
        })`
      );
      this.terminalError ||= error;
      this.failPending(this.terminalError);
    });
    proc.on("error", (err) => {
      const error = new ClaudeAcpModelDiscoveryError(
        "claude_acp_runner_error",
        err.message
      );
      this.terminalError ||= error;
      this.failPending(this.terminalError);
    });
  }

  consumeStdout(text) {
    this.stdoutBuffer += text;
    const lines = this.stdoutBuffer.split("\n");
    this.stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch (err) {
        this.failPending(
          new ClaudeAcpModelDiscoveryError(
            "claude_acp_runner_malformed_json",
            `Malformed Claude ACP runner JSON: ${err.message}`
          )
        );
        continue;
      }
      this.handleMessage(message);
    }
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }

  handleMessage(message) {
    if (
      message?.id !== undefined &&
      (Object.prototype.hasOwnProperty.call(message, "result") ||
        Object.prototype.hasOwnProperty.call(message, "error"))
    ) {
      const id = String(message.id);
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (message.error) {
        // Keep the provider's own reason (data.details) instead of only the
        // generic RPC message such as "Internal error". Both are sanitized.
        const rpcMessage = sanitizeProviderErrorText(
          message.error.message || JSON.stringify(message.error)
        );
        const rpcDetails = sanitizeProviderErrorText(
          typeof message.error.data?.details === "string"
            ? message.error.data.details
            : typeof message.error.data === "string"
            ? message.error.data
            : ""
        );
        pending.reject(
          new ClaudeAcpModelDiscoveryError(
            "claude_acp_runner_rpc_error",
            rpcDetails ? `${rpcMessage}: ${rpcDetails}` : rpcMessage,
            {
              rpc_code: message.error.code ?? null,
              rpc_message: rpcMessage,
              rpc_details: rpcDetails || null,
            }
          )
        );
        return;
      }
      pending.resolve(message.result);
    }
  }

  request(method, params = {}) {
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      if (this.terminalError) { reject(this.terminalError); return; }
      this.pending.set(id, { resolve, reject });
      try { this.writeJson({ jsonrpc: "2.0", id, method, params }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }

  notify(method, params = {}) {
    this.writeJson({ jsonrpc: "2.0", method, params });
  }

  writeJson(payload) {
    if (this.terminalError) throw this.terminalError;
    if (!this.proc.stdin?.writable) {
      throw new ClaudeAcpModelDiscoveryError(
        "claude_acp_runner_stdin_unavailable",
        "Claude ACP runner stdin is not writable"
      );
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

}

function configOptionsFromResult(result) {
  const direct = result?.configOptions || result?.config_options;
  if (Array.isArray(direct)) return direct;
  const nested =
    result?.session?.configOptions ||
    result?.session?.config_options ||
    result?.agent?.configOptions ||
    result?.agent?.config_options;
  return Array.isArray(nested) ? nested : [];
}

function isModelConfigOption(option) {
  if (!option || typeof option !== "object" || Array.isArray(option)) {
    return false;
  }
  const haystack = [
    option.id,
    option.name,
    option.label,
    option.category,
    option.type,
    option.configId,
    option.config_id,
  ]
    .map((value) => (typeof value === "string" ? value.toLowerCase() : ""))
    .join(" ");
  return /\bmodel\b/.test(haystack);
}

function isEffortConfigOption(option) {
  if (!option || typeof option !== "object" || Array.isArray(option)) {
    return false;
  }
  const haystack = [
    option.id,
    option.name,
    option.label,
    option.category,
    option.type,
    option.configId,
    option.config_id,
  ]
    .map((value) => (typeof value === "string" ? value.toLowerCase() : ""))
    .join(" ");
  return /\beffort\b|\bthought[_ -]?level\b/.test(haystack);
}

function configOptionValues(option) {
  const values = option?.options || option?.values || option?.choices;
  if (Array.isArray(values)) return values;
  if (values && typeof values === "object") {
    return Object.entries(values).map(([id, value]) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? { id, ...value }
        : { id, label: String(value) }
    );
  }
  return [];
}

function normalizeClaudeModelOption(entry, currentValue = null) {
  if (typeof entry === "string") {
    return {
      id: entry,
      label: entry,
      isDefault: currentValue === entry,
    };
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_config_options_malformed",
      "Claude ACP configOptions returned an invalid model option"
    );
  }
  const id =
    normalizeString(entry.id) ||
    normalizeString(entry.value) ||
    normalizeString(entry.name) ||
    normalizeString(entry.model) ||
    normalizeString(entry.label);
  if (!id) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_config_options_malformed",
      "Claude ACP model option did not include an id/value/name"
    );
  }
  return {
    id,
    label:
      normalizeString(entry.label) ||
      normalizeString(entry.name) ||
      normalizeString(entry.displayName) ||
      id,
    hidden: entry.hidden === true || entry.deprecated === true,
    isDefault:
      entry.isDefault === true ||
      entry.is_default === true ||
      currentValue === id,
  };
}

function normalizeClaudeEffortOption(entry) {
  const rawValue =
    typeof entry === "string"
      ? entry
      : normalizeString(entry?.value) ||
        normalizeString(entry?.id) ||
        normalizeString(entry?.name) ||
        normalizeString(entry?.label);
  const value = normalizeString(rawValue)?.toLowerCase() || null;
  if (value === "default" || value === "auto") return "auto";
  if (["low", "medium", "high", "max"].includes(value)) return value;
  return null;
}

export function extractClaudeAcpEffortConfig(configOptions = []) {
  if (!Array.isArray(configOptions)) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_config_options_malformed",
      "Claude ACP configOptions must be an array"
    );
  }
  const effortOption = configOptions.find(isEffortConfigOption);
  if (!effortOption) {
    return {
      reasoningEffortOptions: ["auto"],
      defaultReasoningEffort: "auto",
    };
  }
  const reasoningEffortOptions = [];
  for (const entry of configOptionValues(effortOption)) {
    const value = normalizeClaudeEffortOption(entry);
    if (value && !reasoningEffortOptions.includes(value)) {
      reasoningEffortOptions.push(value);
    }
  }
  if (!reasoningEffortOptions.includes("auto")) {
    reasoningEffortOptions.unshift("auto");
  }
  const currentValue = normalizeClaudeEffortOption(
    effortOption.currentValue || effortOption.current_value
  );
  return {
    reasoningEffortOptions,
    defaultReasoningEffort:
      currentValue && reasoningEffortOptions.includes(currentValue)
        ? currentValue
        : "auto",
  };
}

export function resolveClaudeAcpEffortConfigValue(
  configOptions = [],
  configuredEffort = "auto"
) {
  if (!Array.isArray(configOptions)) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_config_options_malformed",
      "Claude ACP configOptions must be an array"
    );
  }
  const requestedEffort = normalizeClaudeEffortOption(configuredEffort);
  if (!requestedEffort) {
    return {
      available: false,
      reason: "reasoning_effort_value_invalid",
      reasoningEffort: null,
      configOptionId: "",
      value: "",
      values: [],
      skipRequest: false,
    };
  }
  const effortOption = configOptions.find(isEffortConfigOption);
  const configOptionId = effortOption
    ? normalizeString(
        effortOption.configId ||
          effortOption.config_id ||
          effortOption.id ||
          effortOption.key ||
          effortOption.name
      ) || "effort"
    : "";
  const values = effortOption
    ? configOptionValues(effortOption)
        .map((entry) => {
          const rawValue =
            typeof entry === "string"
              ? normalizeString(entry)
              : normalizeString(entry?.value) ||
                normalizeString(entry?.id) ||
                normalizeString(entry?.name) ||
                normalizeString(entry?.label);
          const reasoningEffort = normalizeClaudeEffortOption(entry);
          return rawValue && reasoningEffort
            ? { rawValue, reasoningEffort }
            : null;
        })
        .filter(Boolean)
    : [];
  if (requestedEffort === "auto") {
    return {
      available: true,
      reason: "provider_default_not_overridden",
      reasoningEffort: "auto",
      configOptionId,
      value: "",
      values,
      skipRequest: true,
    };
  }
  if (!effortOption) {
    return {
      available: false,
      reason: "reasoning_effort_config_unavailable",
      reasoningEffort: requestedEffort,
      configOptionId: "",
      value: "",
      values,
      skipRequest: false,
    };
  }
  const match = values.find(
    (entry) => entry.reasoningEffort === requestedEffort
  );
  return {
    available: Boolean(match),
    reason: match
      ? "exact_acp_reasoning_effort_value"
      : "reasoning_effort_config_value_unavailable",
    reasoningEffort: requestedEffort,
    configOptionId,
    value: match?.rawValue || "",
    values,
    skipRequest: false,
  };
}

function getClaudeModelFamily(modelId = "") {
  const normalized = String(modelId).toLowerCase();
  for (const family of ["opus", "sonnet", "haiku"]) {
    if (normalized.includes(family)) return family;
  }
  return null;
}

export function extractClaudeAcpModelConfig(
  configOptions = [],
  effortConfigByModel = new Map(),
  { excludedModelIds = [] } = {}
) {
  if (!Array.isArray(configOptions)) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_config_options_malformed",
      "Claude ACP configOptions must be an array"
    );
  }
  const modelOption = configOptions.find(isModelConfigOption);
  if (!modelOption) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_model_config_missing",
      "Claude ACP did not expose a model config option"
    );
  }
  const values = configOptionValues(modelOption);
  if (values.length === 0) {
    throw new ClaudeAcpModelDiscoveryError(
      "claude_acp_model_config_empty",
      "Claude ACP model config option did not include selectable models"
    );
  }
  const currentValue =
    normalizeString(modelOption.currentValue) ||
    normalizeString(modelOption.current_value) ||
    null;
  const discoveredModels = values.map((entry) =>
    normalizeClaudeModelOption(entry, currentValue)
  );
  const models = normalizeProviderModelCatalog(
    "claude",
    discoveredModels.map((entry) => ({
      ...entry,
      ...(effortConfigByModel.get(entry.id) || {}),
    })),
    { excludedModelIds }
  );
  for (const model of models) {
    if (effortConfigByModel.has(model.id)) continue;
    const family = getClaudeModelFamily(model.id);
    if (!family) continue;
    const familyModel = discoveredModels.find(
      (entry) =>
        getClaudeModelFamily(entry.id) === family &&
        effortConfigByModel.has(entry.id)
    );
    if (!familyModel) continue;
    const effortConfig = effortConfigByModel.get(familyModel.id);
    model.reasoningEffortOptions = [...effortConfig.reasoningEffortOptions];
    model.defaultReasoningEffort = effortConfig.defaultReasoningEffort;
  }
  return {
    model_config_id:
      normalizeString(modelOption.id) ||
      normalizeString(modelOption.configId) ||
      normalizeString(modelOption.config_id) ||
      "model",
    config_options_count: configOptions.length,
    models,
  };
}

function excludedModelEntry(modelId, probe) {
  return {
    id: modelId,
    reason: probe.rule,
    category: probe.category,
    rpc_code: probe.rpc_code,
    details: probe.details || probe.message || null,
  };
}

function discoveryStoppedError(modelId, probe, excludedModels, cause) {
  const reason = probe.details || probe.message || "no provider detail";
  const error = new ClaudeAcpModelDiscoveryError(
    `claude_acp_model_probe_${probe.category}`,
    `Claude model discovery stopped at ${modelId} (${probe.category}${
      probe.stage ? `, ${probe.stage}` : ""
    }): ${reason}`,
    {
      ...(cause?.details || {}),
      model_id: modelId,
      probe_category: probe.category,
      probe_rule: probe.rule,
      probe_stage: probe.stage || "model_config_probe",
      cause_code: probe.error_code,
      excluded_models: [...excludedModels],
    }
  );
  return error;
}

export async function discoverClaudeAcpProviderModels(options = {}) {
  const timeoutMs = Number.isInteger(options.timeoutMs)
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS;
  const spawnFn = options.spawnFn || spawnDiscoveryProcess;
  const config = options.config || readConfig();
  const runnerResolution =
    options.runnerResolution || resolveManagedClaudeAcpRunner(options);
  const claudeCliResolution =
    options.claudeCliResolution || resolveClaudeCliAuthCommand({ ...options, config });
  const proc = spawnFn(runnerResolution.runner_path, [], {
    cwd: options.cwd || process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
    ...(options.signal ? { signal: options.signal } : {}),
    env: {
      ...process.env,
      ...(options.env || {}),
      OPENAB_AGENT_COMMAND: claudeCliResolution.resolved_command,
      CLAUDE_CODE_EXECUTABLE: claudeCliResolution.resolved_command,
    },
  });
  const ownedProcess = ownDiscoveryProcess(proc, options.processCleanup);
  const processCleanup = {};
  let discoveryError;
  try {
    const client = new JsonRpcLineClient(proc);
    const initializeResult = await withTimeout(
      client.request("initialize", {
        protocolVersion: 1,
        clientInfo: {
          name: "oysterun",
          title: "Oysterun Host",
          version: "0.1.0",
        },
        capabilities: {},
      }),
      timeoutMs,
      "Claude ACP initialize"
    );
    client.notify("initialized", {});
    const sessionResult = await withTimeout(
      client.request("session/new", {
        cwd: options.workspaceCwd || options.cwd || process.cwd(),
        mcpServers: [],
      }),
      timeoutMs,
      "Claude ACP session/new"
    );
    const configOptions = [
      ...configOptionsFromResult(initializeResult),
      ...configOptionsFromResult(sessionResult),
    ];
    const initialModelConfig = extractClaudeAcpModelConfig(configOptions);
    const sessionId =
      normalizeString(sessionResult?.sessionId) ||
      normalizeString(sessionResult?.session_id);
    if (!sessionId) {
      throw new ClaudeAcpModelDiscoveryError(
        "claude_acp_session_id_missing",
        "Claude ACP session/new did not return a session id"
      );
    }
    const modelOption = configOptions.find(isModelConfigOption);
    const currentModel =
      normalizeString(modelOption?.currentValue) ||
      normalizeString(modelOption?.current_value) ||
      null;
    const discoveredModelIds = configOptionValues(modelOption).map(
      (entry) => normalizeClaudeModelOption(entry).id
    );
    const effortConfigByModel = new Map();
    const excludedModels = [];
    let activeModel = currentModel;
    for (const modelId of discoveredModelIds) {
      let modelConfigOptions = configOptions;
      if (modelId !== activeModel) {
        let modelResult;
        try {
          modelResult = await withTimeout(
            client.request("session/set_config_option", {
              sessionId,
              configId: initialModelConfig.model_config_id,
              value: modelId,
            }),
            timeoutMs,
            `Claude ACP effort discovery for ${modelId}`
          );
        } catch (error) {
          // P297: decide at the single-model boundary. Only an explicit
          // model-local rejection excludes this model; activeModel is left
          // unchanged so the next model never reuses a rejected setting.
          const probe = classifyClaudeModelProbeError(error);
          if (probe.action !== "exclude_model") {
            throw discoveryStoppedError(modelId, probe, excludedModels, error);
          }
          excludedModels.push(excludedModelEntry(modelId, probe));
          continue;
        }
        modelConfigOptions = configOptionsFromResult(modelResult);
        activeModel = modelId;
      }
      effortConfigByModel.set(
        modelId,
        extractClaudeAcpEffortConfig(modelConfigOptions)
      );
    }
    if (currentModel && activeModel !== currentModel) {
      try {
        await withTimeout(
          client.request("session/set_config_option", {
            sessionId,
            configId: initialModelConfig.model_config_id,
            value: currentModel,
          }),
          timeoutMs,
          "Claude ACP model restoration after effort discovery"
        );
      } catch (error) {
        // A failed restoration is never reported as a complete success.
        const probe = classifyClaudeModelProbeError(error);
        throw discoveryStoppedError(currentModel, { ...probe, stage: "restore_original_model" },
          excludedModels, error);
      }
    }
    const excludedModelIds = excludedModels.map((entry) => entry.id);
    const provenModelIds = discoveredModelIds.filter((id) => effortConfigByModel.has(id));
    if (provenModelIds.length === 0) {
      throw new ClaudeAcpModelDiscoveryError(
        "claude_acp_no_accessible_models",
        `Claude did not expose an accessible model: ${excludedModels
          .map((entry) => `${entry.id} (${entry.details || entry.reason})`)
          .join("; ") || "no model configuration succeeded"}`,
        { excluded_models: excludedModels }
      );
    }
    const modelConfig = extractClaudeAcpModelConfig(
      configOptions,
      effortConfigByModel,
      { excludedModelIds }
    );
    return {
      excluded_models: excludedModels,
      proven_model_ids: provenModelIds,
      process_cleanup: processCleanup,
      provider: "claude",
      runner_available: true,
      runner_source: runnerResolution.runner_source,
      runner_package: runnerResolution.package_name,
      runner_version: runnerResolution.package_version,
      claude_cli_available: true,
      auth_compatibility_source: "claude_cli",
      acp_config_discovery_supported: true,
      config_options_count: modelConfig.config_options_count,
      model_config_id: modelConfig.model_config_id,
      models: modelConfig.models,
    };
  } catch (err) {
    discoveryError = err;
    throw err;
  } finally {
    Object.assign(processCleanup, await collectDiscoveryCleanup(ownedProcess));
    if (discoveryError) discoveryError.details = { ...discoveryError.details, process_cleanup: processCleanup };
  }
}
