import { guardProviderChildStdin } from "./provider-child-stdin.mjs";
import { ownDiscoveryProcess, spawnDiscoveryProcess, collectDiscoveryCleanup } from "./model-discovery-process.mjs";

import { getConfigDir, readConfig } from "./config.mjs";
import { normalizeProviderModelCatalog } from "./provider-model-params.mjs";
import { resolveProviderCommand } from "./provider-command-detection.mjs";
import { buildOpencodeAcpCommandArgs, buildOpencodeAcpLaunchEnv } from "./adapters/opencode-acp-adapter.mjs";
import { readOpencodeSignedInProviders } from "./opencode-auth.mjs";

// P486 Q1 / QU3: Session Setup lists only models of the providers signed in to
// OpenCode (opencode-auth.mjs: auth.json names on 1.x, `opencode auth list` on
// 2.x), never OpenCode's free default, and each model's
// own effort values. The list comes from `opencode acp`: session/new gives the
// model option; selecting each model shows that model's effort option (its
// current value is the model's default). The probe conversation is closed.

const DEFAULT_TIMEOUT_MS = 30_000;

export class OpencodeAcpModelDiscoveryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "OpencodeAcpModelDiscoveryError";
    this.code = code;
    this.details = details;
  }
}

function configOption(configOptions, id) {
  return (Array.isArray(configOptions) ? configOptions : []).find(
    (option) => String(option?.id || "").trim().toLowerCase() === id
  );
}

// `default` is OpenCode's "use the model default" value; Oysterun shows the
// model's actual default level instead.
export function opencodeEffortState(configOptions) {
  const effort = configOption(configOptions, "effort");
  const options = (Array.isArray(effort?.options) ? effort.options : [])
    .map((entry) => (typeof entry?.value === "string" ? entry.value.trim().toLowerCase() : ""))
    .filter((value) => value && value !== "default");
  const current = typeof effort?.currentValue === "string" ? effort.currentValue.trim().toLowerCase() : null;
  return { options, defaultValue: current && options.includes(current) ? current : null };
}

export function filterOpencodeModelOptions(modelOption, signedInProviders) {
  if (!modelOption || !Array.isArray(modelOption.options)) {
    throw new OpencodeAcpModelDiscoveryError(
      "opencode_acp_model_state_missing",
      "OpenCode ACP session/new did not include the model option"
    );
  }
  const signedIn = new Set(signedInProviders);
  return modelOption.options
    .map((option) => {
      if (typeof option?.value !== "string" || !option.value.includes("/")) {
        throw new OpencodeAcpModelDiscoveryError(
          "opencode_acp_model_state_malformed",
          "OpenCode ACP model option entry did not include a provider/model value"
        );
      }
      const id = option.value.trim();
      return { id, label: typeof option.name === "string" && option.name.trim() ? option.name.trim() : id };
    })
    .filter((model) => signedIn.has(model.id.slice(0, model.id.indexOf("/"))));
}

class JsonRpcLineClient {
  constructor(proc) {
    this.proc = proc;
    guardProviderChildStdin(proc, "opencode-model-discovery");
    this.buffer = "";
    this.pending = new Map();
    this.terminalError = null;
    this.nextId = 1;
    proc.stdout.on("data", (chunk) => this.consume(String(chunk)));
    proc.on("exit", (code, signal) =>
      this.failTransport(
        new OpencodeAcpModelDiscoveryError(
          "opencode_acp_discovery_exit",
          `OpenCode ACP exited during model discovery (code=${code}, signal=${signal || "none"})`
        )
      )
    );
    proc.on("error", (error) =>
      this.failTransport(new OpencodeAcpModelDiscoveryError("opencode_acp_discovery_error", error.message))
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
        const error = new OpencodeAcpModelDiscoveryError(
          "opencode_acp_discovery_rpc_error",
          message.error.message || "OpenCode ACP model discovery failed"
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

function withDeadline(promise, deadlineMs) {
  const remaining = deadlineMs - Date.now();
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new OpencodeAcpModelDiscoveryError("opencode_acp_discovery_timeout", "OpenCode ACP model discovery timed out")),
        Math.max(0, remaining)
      );
      timer.unref?.();
    }),
  ]);
}

export async function discoverOpencodeProviderModels(options = {}) {
  const config = options.config || readConfig();
  const commandResolution = resolveProviderCommand("opencode", {
    config,
    ...(options.command ? { configuredCommand: options.command } : {}),
  });
  const command = commandResolution.command;
  if (commandResolution.status !== "resolved" || !command) {
    throw new OpencodeAcpModelDiscoveryError("opencode_command_unavailable", "The opencode command is not configured");
  }
  const signedIn = await (options.readSignedInFn || readOpencodeSignedInProviders)({
    command,
    env: { ...process.env, ...(options.env || {}) },
  });
  if (signedIn.status !== "signed_in") {
    throw new OpencodeAcpModelDiscoveryError(
      "opencode_authentication_required",
      "OpenCode is not signed in to any provider. Run opencode auth login in a terminal."
    );
  }
  const configDir = options.configDir || getConfigDir();
  const cwd = options.cwd || configDir;
  const proc = (options.spawnFn || spawnDiscoveryProcess)(command, buildOpencodeAcpCommandArgs(), {
    cwd,
    env: buildOpencodeAcpLaunchEnv({ ...process.env, ...(options.env || {}) }),
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const ownedProcess = ownDiscoveryProcess(proc, options.processCleanup);
  const processCleanup = {};
  const deadlineMs = Date.now() + (Number.isInteger(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS);
  let discoveryError;
  try {
    const client = new JsonRpcLineClient(proc);
    const initialize = await withDeadline(
      client.request("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "Oysterun Host", version: "p486" },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      }),
      deadlineMs
    );
    const sessionResult = await withDeadline(client.request("session/new", { cwd, mcpServers: [] }), deadlineMs);
    const sessionId = typeof sessionResult?.sessionId === "string" ? sessionResult.sessionId : "";
    const modelOption = configOption(sessionResult?.configOptions, "model");
    const listed = filterOpencodeModelOptions(modelOption, signedIn.providers);
    // Default model (Owner A, 2026-11-13): only OpenCode's own configured
    // default (the model a new conversation starts with) is marked; without one
    // no model is the default and Session Setup asks for a choice.
    const configuredId = typeof modelOption?.currentValue === "string" ? modelOption.currentValue.trim() : "";
    const defaultId = listed.some((model) => model.id === configuredId) ? configuredId : null;
    const models = [];
    for (const model of listed) {
      const selected = await withDeadline(
        client.request("session/set_config_option", { sessionId, configId: "model", value: model.id }),
        deadlineMs
      );
      const effort = opencodeEffortState(selected?.configOptions);
      models.push({
        id: model.id,
        label: model.label,
        reasoningEffortOptions: effort.options,
        defaultReasoningEffort: effort.defaultValue,
        isDefault: model.id === defaultId,
      });
    }
    if (sessionId) await withDeadline(client.request("session/close", { sessionId }), deadlineMs);
    return {
      process_cleanup: processCleanup,
      models: normalizeProviderModelCatalog("opencode", models),
      signed_in_providers: signedIn.providers,
      command_available: true,
      acp_model_state_supported: true,
      opencode_version: typeof initialize?.agentInfo?.version === "string" ? initialize.agentInfo.version : null,
    };
  } catch (err) {
    discoveryError = err;
    throw err;
  } finally {
    Object.assign(processCleanup, await collectDiscoveryCleanup(ownedProcess));
    if (discoveryError) discoveryError.details = { ...discoveryError.details, process_cleanup: processCleanup };
  }
}
