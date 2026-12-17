// P760 (Owner decision A, 2026-12-05): the provider records folder trust itself, the
// same way as when the user accepts its trust dialog in a terminal. Oysterun never writes
// ~/.claude.json or ~/.codex/config.toml (no backups, no locks); it only asks:
// - Claude Code: the session start option `workspaceTrust` (accepted for the folder), so
//   Claude writes ~/.claude.json under its own lock;
// - Codex with a writable sandbox: Codex records trust itself when the thread starts;
// - Codex read-only: the thread's own config carries the trust and nothing is written.
// After the provider is ready Oysterun reads the provider's file once and warns when the
// trust it asked for was not recorded (for example a Claude version that dropped the
// option); the Session still runs.
import { existsSync, readFileSync, realpathSync, statSync } from "fs";
import { homedir } from "os";
import { dirname, join, resolve } from "path";

export const PROVIDER_TRUST_CONTRACT = "p760_provider_records_folder_trust_v1";

const SUPPORTED_TRUST_PROVIDERS = new Set(["claude", "codex"]);
const CODEX_WRITABLE_SANDBOXES = new Set(["workspace-write", "danger-full-access"]);

class ProviderTrustError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "ProviderTrustError";
    this.code = code;
  }
}

function normalizeProviderId(provider) {
  return typeof provider === "string" && provider.trim()
    ? provider.trim()
    : "claude";
}

function normalizeEnv(env) {
  return env && typeof env === "object" && !Array.isArray(env) ? env : {};
}

function providerHomeFromEnv(env) {
  const rawHome = typeof env.HOME === "string" && env.HOME.trim()
    ? env.HOME
    : homedir();
  return resolve(rawHome);
}

function resolveAgentRootRealpath(cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) {
    throw new ProviderTrustError("agent root is required", "agent_root_missing");
  }
  const agentRoot = realpathSync(resolve(cwd));
  if (!statSync(agentRoot).isDirectory()) {
    throw new ProviderTrustError(
      "agent root must resolve to a directory",
      "agent_root_not_directory"
    );
  }
  return agentRoot;
}

// The folder a provider's trust dialog trusts for a working directory: the repository root
// when the folder is inside a Git repository (so a repository and its worktrees agree, as
// Claude documents for workspaceTrust), otherwise the folder itself.
export function providerTrustDirectory(cwd) {
  const agentRoot = resolveAgentRootRealpath(cwd);
  for (let directory = agentRoot; ; directory = dirname(directory)) {
    if (existsSync(join(directory, ".git"))) return directory;
    if (dirname(directory) === directory) return agentRoot;
  }
}

// Claude Code start option: the host attests that the user accepted folder trust.
export function claudeWorkspaceTrustOption(cwd) {
  return { accepted: true, directory: providerTrustDirectory(cwd) };
}

// Codex thread config: a read-only thread carries the trust for its own run (nothing is
// written); a writable thread lets Codex record it. Both the folder and its repository
// root are named.
export function codexThreadTrustConfig(cwd, sandboxMode) {
  // No working folder means no folder to trust.
  if (CODEX_WRITABLE_SANDBOXES.has(sandboxMode) || !cwd) return null;
  const agentRoot = resolveAgentRootRealpath(cwd);
  const keys = new Set([agentRoot, providerTrustDirectory(cwd)]);
  return { projects: Object.fromEntries([...keys].map((key) => [key, { trust_level: "trusted" }])) };
}

// What Oysterun asked the provider to do for this Session.
export function providerTrustRequest({ provider, sandboxMode }) {
  const normalized = normalizeProviderId(provider);
  if (normalized === "claude") return "provider_records";
  if (normalized === "codex") {
    return CODEX_WRITABLE_SANDBOXES.has(sandboxMode) ? "provider_records" : "thread_config";
  }
  return "unsupported";
}

function resolveProviderTrustConfigPath(provider, env) {
  if (provider === "codex") {
    const codexHome =
      typeof env.CODEX_HOME === "string" && env.CODEX_HOME.trim()
        ? resolve(env.CODEX_HOME)
        : join(providerHomeFromEnv(env), ".codex");
    return join(codexHome, "config.toml");
  }
  if (provider === "claude") {
    return join(providerHomeFromEnv(env), ".claude.json");
  }
  return null;
}

function buildBaseResult({ provider, agentRootRealpath, configPath }) {
  return {
    contract: PROVIDER_TRUST_CONTRACT,
    provider,
    supported: SUPPORTED_TRUST_PROVIDERS.has(provider),
    agent_root_realpath: agentRootRealpath,
    config_path: configPath,
    status: "not_trusted",
    reason: "trust_entry_missing",
    error_code: null,
    warning: null,
    raw_secret_material_exposed: false,
  };
}

function parseTomlQuotedKey(value) {
  try {
    return JSON.parse(value);
  } catch {
    throw new ProviderTrustError(
      "Codex project trust key is malformed",
      "codex_config_parse_failed"
    );
  }
}

function assertReadableCodexToml(source) {
  const lines = String(source || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!trimmed.startsWith("[")) continue;
    if (!/^(\[\[[^\[\]\n]+\]\]|\[[^\[\]\n]+\])$/.test(trimmed)) {
      throw new ProviderTrustError(
        "Codex config contains an unreadable table header",
        "codex_config_parse_failed"
      );
    }
    if (trimmed.startsWith("[projects.")) {
      const match = trimmed.match(/^\[projects\.("(?:[^"\\]|\\.)*")\]$/);
      if (!match) {
        throw new ProviderTrustError(
          "Codex project trust table is malformed",
          "codex_config_parse_failed"
        );
      }
      parseTomlQuotedKey(match[1]);
    }
  }
}

function codexProjectHeader(agentRootRealpath) {
  return `[projects.${JSON.stringify(agentRootRealpath)}]`;
}

function findCodexProjectBlock(source, agentRootRealpath) {
  const lines = String(source || "").split(/\r?\n/);
  const header = codexProjectHeader(agentRootRealpath);
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() === header) {
      start = index;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].trim().startsWith("[")) {
      end = index;
      break;
    }
  }
  return { lines, start, end };
}

function codexConfigHasTrust(source, agentRootRealpath) {
  assertReadableCodexToml(source);
  const block = findCodexProjectBlock(source, agentRootRealpath);
  if (!block) return false;
  for (let index = block.start + 1; index < block.end; index += 1) {
    if (/^\s*trust_level\s*=\s*"trusted"\s*(?:#.*)?$/.test(block.lines[index])) {
      return true;
    }
  }
  return false;
}

function claudeConfigHasTrust(source, agentRootRealpath) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    const parseErr = new ProviderTrustError(
      "Claude settings JSON is malformed",
      "claude_config_parse_failed"
    );
    parseErr.cause = err;
    throw parseErr;
  }
  return (
    parsed &&
    typeof parsed === "object" &&
    parsed.projects &&
    typeof parsed.projects === "object" &&
    parsed.projects[agentRootRealpath] &&
    parsed.projects[agentRootRealpath].hasTrustDialogAccepted === true
  );
}


// The folder, its repository root and every parent folder: a trust entry for any of them
// covers the folder, as the providers read it.
function trustCandidates(agentRootRealpath) {
  const candidates = [];
  for (let directory = agentRootRealpath; ; directory = dirname(directory)) {
    candidates.push(directory);
    if (dirname(directory) === directory) return candidates;
  }
}

function readProviderTrustStatus(base) {
  if (!existsSync(base.config_path)) {
    return { ...base, status: "not_trusted", reason: "config_missing" };
  }
  const source = readFileSync(base.config_path, "utf8");
  const has = base.provider === "codex" ? codexConfigHasTrust : claudeConfigHasTrust;
  const trusted = trustCandidates(base.agent_root_realpath).find((candidate) => has(source, candidate));
  return trusted
    ? { ...base, status: "trusted", reason: trusted === base.agent_root_realpath ? "exact_agent_root_trusted" : "parent_folder_trusted", trusted_directory: trusted }
    : { ...base, status: "not_trusted", reason: "trust_entry_missing" };
}

// Read-only: does the provider's own file record trust for this folder?
export function getProviderTrustedFolderStatus({ provider, cwd, env = process.env } = {}) {
  const normalizedProvider = normalizeProviderId(provider);
  const agentRootRealpath = resolveAgentRootRealpath(cwd);
  if (!SUPPORTED_TRUST_PROVIDERS.has(normalizedProvider)) {
    return { ...buildBaseResult({ provider: normalizedProvider, agentRootRealpath, configPath: null }),
      supported: false, status: "trusted", reason: "provider_trust_unsupported_noop" };
  }
  const base = buildBaseResult({
    provider: normalizedProvider,
    agentRootRealpath,
    configPath: resolveProviderTrustConfigPath(normalizedProvider, normalizeEnv(env)),
  });
  try {
    return readProviderTrustStatus(base);
  } catch (err) {
    return { ...base, status: "status_unreadable", reason: err?.code || "provider_trust_read_failed", error_code: err?.code || "provider_trust_read_failed" };
  }
}

const NOT_RECORDED_WARNINGS = {
  claude:
    "Claude Code did not record trust for this folder. This Claude version may no longer accept the trust option Oysterun passes; " +
    "Claude may ask before running commands from the project's allow list until the folder is trusted in a terminal.",
  codex:
    "Codex did not record trust for this folder; the project's .codex settings, hooks and rules may not load.",
};

// After the provider is ready: the trust Oysterun asked the provider to record is there.
export function checkProviderTrustAfterStart({ provider, cwd, env = process.env, request, getStatus = getProviderTrustedFolderStatus }) {
  const status = getStatus({ provider, cwd, env });
  const result = { ...status, request };
  if (request !== "provider_records" || status.status === "trusted" || !status.supported) return result;
  return {
    ...result,
    reason: status.status === "status_unreadable" ? status.reason : "provider_did_not_record_trust",
    warning: NOT_RECORDED_WARNINGS[status.provider],
  };
}

// P760 Owner decision B: a bypass_hook_trust the user set in their own Codex config wins.
// Codex 0.174.0 itself ignores this key in config.toml ("unrecognized configuration setting")
// and app-server config/read does not report it, so Oysterun reads only that one top-level
// key, read-only. A missing file or key is null; anything unreadable is an error, and the
// caller then does not add the option (fail safe).
export function readUserCodexBypassHookTrust({ env = process.env } = {}) {
  const configPath = resolveProviderTrustConfigPath("codex", normalizeEnv(env));
  if (!existsSync(configPath)) return { value: null, config_path: configPath };
  try {
    for (const rawLine of readFileSync(configPath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("[")) break; // only top-level keys
      const match = /^bypass_hook_trust\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line);
      if (!match) continue;
      if (match[1] === "true" || match[1] === "false") return { value: match[1] === "true", config_path: configPath };
      return { value: null, config_path: configPath, error: "bypass_hook_trust is not true or false" };
    }
    return { value: null, config_path: configPath };
  } catch (err) {
    return { value: null, config_path: configPath, error: err.message };
  }
}
