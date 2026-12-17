import { guardProviderChildStdin } from "./provider-child-stdin.mjs";
import { ownDiscoveryProcess, spawnDiscoveryProcess, collectDiscoveryCleanup } from "./model-discovery-process.mjs";

import { getConfigDir, readConfig } from "./config.mjs";
import { normalizeProviderModelCatalog } from "./provider-model-params.mjs";
import { resolveProviderCommand } from "./provider-command-detection.mjs";
import {
  createUnsupportedGrokVersionError,
  inspectGrokCommandVersion,
} from "./grok-version.mjs";

const DEFAULT_TIMEOUT_MS = 5_000;

export class GrokAcpModelDiscoveryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "GrokAcpModelDiscoveryError";
    this.code = code;
    this.details = details;
  }
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function structuredValue(entry) {
  if (typeof entry === "string") {
    return normalizeString(entry)?.toLowerCase() || null;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  return (
    normalizeString(entry.id || entry.value || entry.name)?.toLowerCase() || null
  );
}

function reasoningMetadata(entry) {
  const providerMetadata =
    entry?._meta && typeof entry._meta === "object" ? entry._meta : {};
  const state =
    entry.reasoningEffort ||
    entry.reasoning_effort ||
    providerMetadata.reasoningEffort ||
    {};
  const rawOptions =
    entry.reasoningEffortOptions ||
    entry.reasoning_effort_options ||
    entry.supportedReasoningEfforts ||
    entry.supported_reasoning_efforts ||
    state.availableValues ||
    state.available_values ||
    state.options ||
    providerMetadata.reasoningEfforts ||
    [];
  if (!Array.isArray(rawOptions)) {
    throw new GrokAcpModelDiscoveryError(
      "grok_acp_model_state_malformed",
      "Grok ACP reasoning-effort options must be an array"
    );
  }
  const reasoningEffortOptions = [];
  for (const option of rawOptions) {
    const value = structuredValue(option);
    if (value && !reasoningEffortOptions.includes(value)) {
      reasoningEffortOptions.push(value);
    }
  }
  const defaultReasoningEffort = structuredValue(
    entry.defaultReasoningEffort ||
      entry.default_reasoning_effort ||
      state.currentValue ||
      state.current_value ||
      state.defaultValue ||
      state.default_value ||
      providerMetadata.reasoningEffort ||
      rawOptions.find((option) => option?.default === true)
  );
  return {
    reasoningEffortOptions,
    defaultReasoningEffort:
      defaultReasoningEffort &&
      reasoningEffortOptions.includes(defaultReasoningEffort)
        ? defaultReasoningEffort
        : reasoningEffortOptions[0] || null,
  };
}

export function normalizeGrokAcpModelState(initializeResult) {
  const topLevelModelState = initializeResult?.modelState;
  const metadataModelState = initializeResult?._meta?.modelState;
  const hasTopLevelModelState =
    topLevelModelState !== undefined && topLevelModelState !== null;
  const modelState = hasTopLevelModelState
    ? topLevelModelState
    : metadataModelState;
  if (!modelState || typeof modelState !== "object" || Array.isArray(modelState)) {
    throw new GrokAcpModelDiscoveryError(
      "grok_acp_model_state_missing",
      "Grok ACP initialize response did not include modelState"
    );
  }
  if (!Array.isArray(modelState.availableModels)) {
    throw new GrokAcpModelDiscoveryError(
      "grok_acp_available_models_missing",
      "Grok ACP modelState did not include availableModels"
    );
  }
  const currentModelId =
    normalizeString(modelState.currentModelId || modelState.current_model_id)?.toLowerCase() ||
    null;
  const models = modelState.availableModels.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new GrokAcpModelDiscoveryError(
        "grok_acp_model_state_malformed",
        "Grok ACP availableModels returned an invalid model entry"
      );
    }
    const id = normalizeString(entry.modelId || entry.model_id);
    if (!id) {
      throw new GrokAcpModelDiscoveryError(
        "grok_acp_model_state_malformed",
        "Grok ACP model entry did not include modelId"
      );
    }
    const normalizedId = id.toLowerCase();
    return {
      id: normalizedId,
      label: normalizeString(entry.name || entry.label) || normalizedId,
      hidden: entry.hidden === true || entry.deprecated === true,
      isDefault:
        entry.isDefault === true ||
        entry.is_default === true ||
        normalizedId === currentModelId,
      ...reasoningMetadata(entry),
    };
  });
  return {
    models: normalizeProviderModelCatalog("xai", models),
    current_model_id: currentModelId,
    available_models_count: models.length,
    model_state_location:
      hasTopLevelModelState ? "modelState" : "_meta.modelState",
  };
}

class JsonRpcLineClient {
  constructor(proc) {
    this.proc = proc;
    guardProviderChildStdin(proc, "xai-model-discovery");
    this.buffer = "";
    this.pending = new Map();
    this.terminalError = null;
    this.nextId = 1;
    proc.stdout.on("data", (chunk) => this.consume(String(chunk)));
    proc.on("exit", (code, signal) => {
      const error = new GrokAcpModelDiscoveryError(
        "grok_acp_discovery_exit",
        `Grok ACP exited during model discovery (code=${code}, signal=${
          signal || "none"
        })`
      );
      this.failTransport(error);
    });
    proc.on("error", (error) => this.failTransport(new GrokAcpModelDiscoveryError(
      "grok_acp_discovery_error", error.message
    )));
  }

  failTransport(error) {
    this.terminalError ||= error;
    for (const pending of this.pending.values()) pending.reject(this.terminalError);
    this.pending.clear();
  }

  consume(text) {
    this.buffer += text;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const pending = this.pending.get(String(message.id));
      if (!pending) continue;
      this.pending.delete(String(message.id));
      if (message.error) {
        pending.reject(
          new GrokAcpModelDiscoveryError(
            "grok_acp_discovery_rpc_error",
            message.error.message || "Grok ACP model discovery failed"
          )
        );
      } else {
        pending.resolve(message.result);
      }
    }
  }

  request(method, params) {
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      if (this.terminalError) { reject(this.terminalError); return; }
      this.pending.set(id, { resolve, reject });
      try {
        this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (error) { this.pending.delete(id); reject(error); }
    });
  }
}

function withTimeout(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new GrokAcpModelDiscoveryError(
              "grok_acp_discovery_timeout",
              `Grok ACP model discovery timed out after ${timeoutMs}ms`
            )
          ),
        timeoutMs
      );
      timer.unref?.();
    }),
  ]);
}

export async function discoverGrokProviderModels(options = {}) {
  const config = options.config || readConfig();
  const commandResolution = resolveProviderCommand("xai", {
    config,
    ...(options.command ? { configuredCommand: options.command } : {}),
  });
  const command = commandResolution.command;
  if (commandResolution.status !== "resolved" || !command) {
    throw new GrokAcpModelDiscoveryError(
      "grok_command_unavailable",
      "The official Grok command is not configured"
    );
  }
  const versionStatus = (options.versionProbe || inspectGrokCommandVersion)(
    command
  );
  if (versionStatus?.supported !== true) {
    throw createUnsupportedGrokVersionError(versionStatus);
  }
  const configDir = options.configDir || getConfigDir();
  const proc = (options.spawnFn || spawnDiscoveryProcess)(
    command,
    ["--no-auto-update", "agent", "--no-leader", "stdio"],
    {
      cwd: options.cwd || configDir,
      env: { ...process.env, ...(options.env || {}) },
      stdio: ["pipe", "pipe", "pipe"],
    detached: true,
    ...(options.signal ? { signal: options.signal } : {}),
    }
  );
  const ownedProcess = ownDiscoveryProcess(proc, options.processCleanup);
  const processCleanup = {};
  let discoveryError;
  try {
    const client = new JsonRpcLineClient(proc);
    const result = await withTimeout(
      client.request("initialize", {
        protocolVersion: 1,
        clientInfo: {
          name: "oysterun",
          title: "Oysterun Host",
          version: "0.1.0",
        },
        clientCapabilities: {},
      }),
      Number.isInteger(options.timeoutMs)
        ? options.timeoutMs
        : DEFAULT_TIMEOUT_MS
    );
    return {
      process_cleanup: processCleanup,
      ...normalizeGrokAcpModelState(result),
      command_available: true,
      acp_model_state_supported: true,
      leader_socket_scope: "none_discovery_non_leader",
      grok_version: versionStatus.version,
      minimum_grok_version: versionStatus.minimum_version,
    };
  } catch (err) {
    discoveryError = err;
    throw err;
  } finally {
    Object.assign(processCleanup, await collectDiscoveryCleanup(ownedProcess));
    if (discoveryError) discoveryError.details = { ...discoveryError.details, process_cleanup: processCleanup };
  }
}
