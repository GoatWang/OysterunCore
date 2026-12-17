import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { compareOpencodeVersions, parseOpencodeVersionOutput } from "./opencode-version.mjs";

// P486 Q1 (Owner 2026-11-12): the user signs in to OpenCode's providers with
// `opencode auth login` in a terminal. Oysterun reads only the provider names,
// never a credential value. A revoked sign-in is only seen when a message
// fails with `Token refresh failed`.
//
// P643 (Owner 2026-11-22): OpenCode 1.x keeps the sign-ins in auth.json under
// its data folder (mode 0600); Oysterun reads its top-level keys. OpenCode 2.x
// keeps them in its own database and no longer writes auth.json; Oysterun
// reads them with the official `opencode auth list --format json` (integration
// ids with at least one connection; the output has no credential value).

const OPENCODE_AUTH_LIST_FIRST_VERSION = "2.0.0";
const OPENCODE_AUTH_PROBE_TIMEOUT_MS = 15_000;
const PROVIDER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function opencodeAuthPath(env = process.env) {
  const dataHome = typeof env?.XDG_DATA_HOME === "string" && isAbsolute(env.XDG_DATA_HOME)
    ? env.XDG_DATA_HOME
    : join(typeof env?.HOME === "string" && env.HOME ? env.HOME : homedir(), ".local", "share");
  return join(dataHome, "opencode", "auth.json");
}

// OpenCode 1.x. Resolves { status, providers }: `signed_in` with the provider
// names, `not_signed_in` (no file or no entry), or `unreadable`.
export function readOpencodeAuthJsonProviders(options = {}) {
  const path = options.authPath || opencodeAuthPath(options.env);
  let text;
  try {
    text = (options.readFileFn || readFileSync)(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { status: "not_signed_in", providers: [] };
    return { status: "unreadable", providers: [], error_code: error?.code || "opencode_auth_read_failed" };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: "unreadable", providers: [], error_code: "opencode_auth_invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "unreadable", providers: [], error_code: "opencode_auth_invalid_shape" };
  }
  const providers = Object.keys(parsed).filter((key) => PROVIDER_NAME_PATTERN.test(key)).sort();
  return { status: providers.length ? "signed_in" : "not_signed_in", providers };
}

// OpenCode 2.x `opencode auth list --format json`: an array of integrations
// `{ id, name, connections: [{ type, id, label, method }] }`. Every entry is
// checked; an unexpected shape is `unreadable`, never guessed around.
export function parseOpencodeAuthListJson(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout || ""));
  } catch {
    return { status: "unreadable", providers: [], error_code: "opencode_auth_list_invalid_json" };
  }
  if (!Array.isArray(parsed)) {
    return { status: "unreadable", providers: [], error_code: "opencode_auth_list_invalid_shape" };
  }
  const providers = new Set();
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !PROVIDER_NAME_PATTERN.test(entry.id)
      || !Array.isArray(entry.connections)) {
      return { status: "unreadable", providers: [], error_code: "opencode_auth_list_invalid_shape" };
    }
    if (entry.connections.length) providers.add(entry.id);
  }
  const sorted = [...providers].sort();
  return { status: sorted.length ? "signed_in" : "not_signed_in", providers: sorted };
}

const execFileAsync = promisify(execFile);

async function runOpencode(execFileFn, command, args, env) {
  const { stdout } = await execFileFn(command, args, {
    encoding: "utf-8",
    env: { ...env, OPENCODE_DISABLE_AUTOUPDATE: "1" },
    timeout: OPENCODE_AUTH_PROBE_TIMEOUT_MS,
    killSignal: "SIGTERM",
    maxBuffer: 1024 * 1024,
  });
  return stdout;
}

// Resolves { status, providers[, error_code][, source] } for the resolved
// `opencode` command: 2.x through `opencode auth list`, 1.x through auth.json.
export async function readOpencodeSignedInProviders(options = {}) {
  const command = options.command;
  if (typeof command !== "string" || !command) {
    throw new Error("readOpencodeSignedInProviders requires the resolved opencode command");
  }
  const execFileFn = options.execFileFn || execFileAsync;
  const env = options.env || process.env;
  let versionOutput;
  try {
    versionOutput = await runOpencode(execFileFn, command, ["--version"], env);
  } catch (error) {
    return { status: "unreadable", providers: [], error_code: error?.code ? `opencode_version_${error.code}` : "opencode_version_probe_failed" };
  }
  const parsed = parseOpencodeVersionOutput(versionOutput);
  if (!parsed) return { status: "unreadable", providers: [], error_code: "opencode_version_invalid_output" };
  if (compareOpencodeVersions(parsed.version, OPENCODE_AUTH_LIST_FIRST_VERSION) < 0) {
    return { ...readOpencodeAuthJsonProviders({ ...options, env }), source: "auth_json" };
  }
  let stdout;
  try {
    stdout = await runOpencode(execFileFn, command, ["auth", "list", "--format", "json"], env);
  } catch (error) {
    return { status: "unreadable", providers: [], error_code: error?.code ? `opencode_auth_list_${error.code}` : "opencode_auth_list_failed", source: "auth_list" };
  }
  return { ...parseOpencodeAuthListJson(stdout), source: "auth_list" };
}
