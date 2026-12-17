import { guardProviderChildStdin } from "./provider-child-stdin.mjs";
import { ownDiscoveryProcess, spawnDiscoveryProcess, collectDiscoveryCleanup } from "./model-discovery-process.mjs";

import { getConfigDir, readConfig } from "./config.mjs";
import { normalizeProviderModelCatalog } from "./provider-model-params.mjs";
import { resolveProviderCommand } from "./provider-command-detection.mjs";
import { agyUpdateRequiredMessage, inspectAgyCommandVersion } from "./agy-version.mjs";
import {
  AGY_REASONING_EFFORT_OPTIONS,
  buildAgyAcpCommandArgs,
  isAgyAuthenticationRequiredError,
} from "./adapters/agy-acp-adapter.mjs";

// P423 item 4: agy's model list comes from `agy acp` session/new. The probe
// conversation is closed again; Oysterun never calls authenticate or logout.

const DEFAULT_TIMEOUT_MS = 20_000;

export class AgyAcpModelDiscoveryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AgyAcpModelDiscoveryError";
    this.code = code;
    this.details = details;
  }
}

function configOption(configOptions, id) {
  return (Array.isArray(configOptions) ? configOptions : []).find(
    (option) => String(option?.id || "").trim().toLowerCase() === id
  );
}

// Catalog entries are agy's base model ids (the `model` config option). A
// model's thinking levels are the levels for which agy also lists the combined
// `<model>-<level>` id; a model without any (GPT-OSS) has no effort control.
export function normalizeAgyAcpModelState(sessionResult) {
  const modelOption = configOption(sessionResult?.configOptions, "model");
  if (!modelOption || !Array.isArray(modelOption.options) || modelOption.options.length === 0) {
    throw new AgyAcpModelDiscoveryError(
      "agy_acp_model_state_missing",
      "agy ACP session/new did not include the model option"
    );
  }
  const availableModels = sessionResult?.models?.availableModels;
  if (!Array.isArray(availableModels)) {
    throw new AgyAcpModelDiscoveryError(
      "agy_acp_available_models_missing",
      "agy ACP session/new did not include models.availableModels"
    );
  }
  const availableIds = new Set(
    availableModels.map((entry) => (typeof entry?.modelId === "string" ? entry.modelId : null)).filter(Boolean)
  );
  const thoughtLevel = configOption(sessionResult?.configOptions, "thought_level");
  const currentLevel = typeof thoughtLevel?.currentValue === "string" ? thoughtLevel.currentValue : null;
  const currentModelId = typeof modelOption.currentValue === "string" ? modelOption.currentValue : null;
  const models = modelOption.options.map((option) => {
    if (typeof option?.value !== "string" || !option.value.trim()) {
      throw new AgyAcpModelDiscoveryError(
        "agy_acp_model_state_malformed",
        "agy ACP model option entry did not include a value"
      );
    }
    const id = option.value.trim();
    const reasoningEffortOptions = AGY_REASONING_EFFORT_OPTIONS.filter((level) =>
      availableIds.has(`${id}-${level}`)
    );
    return {
      id,
      label: typeof option.name === "string" && option.name.trim() ? option.name.trim() : id,
      reasoningEffortOptions,
      defaultReasoningEffort: reasoningEffortOptions.includes(currentLevel)
        ? currentLevel
        : reasoningEffortOptions[0] || null,
      isDefault: id === currentModelId,
    };
  });
  return {
    models: normalizeProviderModelCatalog("agy", models),
    current_model_id: currentModelId,
    available_models_count: availableIds.size,
  };
}

class JsonRpcLineClient {
  constructor(proc) {
    this.proc = proc;
    guardProviderChildStdin(proc, "agy-model-discovery");
    this.buffer = "";
    this.pending = new Map();
    this.terminalError = null;
    this.nextId = 1;
    proc.stdout.on("data", (chunk) => this.consume(String(chunk)));
    proc.on("exit", (code, signal) =>
      this.failTransport(
        new AgyAcpModelDiscoveryError(
          "agy_acp_discovery_exit",
          `agy ACP exited during model discovery (code=${code}, signal=${signal || "none"})`
        )
      )
    );
    proc.on("error", (error) =>
      this.failTransport(new AgyAcpModelDiscoveryError("agy_acp_discovery_error", error.message))
    );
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
      if (message.method) continue;
      const pending = this.pending.get(String(message.id));
      if (!pending) continue;
      this.pending.delete(String(message.id));
      if (message.error) {
        const error = new AgyAcpModelDiscoveryError(
          "agy_acp_discovery_rpc_error",
          message.error.message || "agy ACP model discovery failed"
        );
        error.rpcCode = message.error.code;
        error.data = message.error.data;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
    }
  }

  request(method, params) {
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      if (this.terminalError) {
        reject(this.terminalError);
        return;
      }
      this.pending.set(id, { resolve, reject });
      try {
        this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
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
            new AgyAcpModelDiscoveryError(
              "agy_acp_discovery_timeout",
              `agy ACP model discovery timed out after ${timeoutMs}ms`
            )
          ),
        timeoutMs
      );
      timer.unref?.();
    }),
  ]);
}

export async function discoverAgyProviderModels(options = {}) {
  const config = options.config || readConfig();
  const commandResolution = resolveProviderCommand("agy", {
    config,
    ...(options.command ? { configuredCommand: options.command } : {}),
  });
  const command = commandResolution.command;
  if (commandResolution.status !== "resolved" || !command) {
    throw new AgyAcpModelDiscoveryError("agy_command_unavailable", "The agy command is not configured");
  }
  // P541: an agy older than the ACP server cannot answer `agy acp`; say so
  // plainly instead of reporting that the ACP process exited.
  let versionStatus;
  try {
    versionStatus = await (options.inspectVersionFn || inspectAgyCommandVersion)(command);
  } catch (error) {
    throw new AgyAcpModelDiscoveryError("agy_version_check_failed",
      "The Antigravity CLI (agy) did not complete its version check.", { cause: error?.message || String(error) });
  }
  if (versionStatus?.update_required) {
    throw new AgyAcpModelDiscoveryError("agy_update_required", agyUpdateRequiredMessage(versionStatus.version),
      { version: versionStatus.version });
  }
  const configDir = options.configDir || getConfigDir();
  const cwd = options.cwd || configDir;
  const proc = (options.spawnFn || spawnDiscoveryProcess)(command, buildAgyAcpCommandArgs(), {
    cwd,
    env: { ...process.env, ...(options.env || {}), AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const ownedProcess = ownDiscoveryProcess(proc, options.processCleanup);
  const processCleanup = {};
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  let discoveryError;
  try {
    const client = new JsonRpcLineClient(proc);
    const initialize = await withTimeout(
      client.request("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "Oysterun Host", version: "p423" },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      }),
      timeoutMs
    );
    let sessionResult;
    try {
      sessionResult = await withTimeout(client.request("session/new", { cwd, mcpServers: [] }), timeoutMs);
    } catch (error) {
      if (isAgyAuthenticationRequiredError({ code: error?.rpcCode, message: error?.message, data: error?.data })) {
        throw new AgyAcpModelDiscoveryError(
          "agy_authentication_required",
          "agy login is required. Run agy in a terminal to sign in."
        );
      }
      throw error;
    }
    const normalized = normalizeAgyAcpModelState(sessionResult);
    if (typeof sessionResult?.sessionId === "string" && sessionResult.sessionId) {
      await withTimeout(client.request("session/close", { sessionId: sessionResult.sessionId }), timeoutMs);
    }
    return {
      process_cleanup: processCleanup,
      ...normalized,
      command_available: true,
      acp_model_state_supported: true,
      agy_version: typeof initialize?.agentInfo?.version === "string" ? initialize.agentInfo.version : null,
    };
  } catch (err) {
    discoveryError = err;
    throw err;
  } finally {
    Object.assign(processCleanup, await collectDiscoveryCleanup(ownedProcess));
    if (discoveryError) discoveryError.details = { ...discoveryError.details, process_cleanup: processCleanup };
  }
}
