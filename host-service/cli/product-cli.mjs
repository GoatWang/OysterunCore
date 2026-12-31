import { HostIdentityError, displayHostOrigin, hostOrigin, isLoopback, isManaged, isPermanent, selectHostRoute } from "./host-route.mjs";
import { localListenerBindingPath } from "../host-listener-identity.mjs";
import { randomUUID } from "node:crypto";
import { oysterunProductSkillRoot } from "../provider-skill-roots.mjs";
import { prepareGlobalCliProfileStorage } from "../cli-profile-storage.mjs";
import { assertStorageRoot, hostStoragePath } from "../storage-layout.mjs";
import { acquireStorageLock, hostStorageLockPath } from "../storage-lock.mjs";
import { resolveCliProfilePath } from "../storage-layout.mjs";
import { writeAtomicJsonFile } from "../atomic-file.mjs";
import { statSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, basename } from "node:path";
import { buildMultipartFormDataBuffer } from "../bug-report-store.mjs";
import {
  getConfigDir,
  getConfigPath,
  getDefaultProviderPermissionPolicy,
  readRawConfigSource,
} from "../config.mjs";
import { parseSessionTagsCliValue } from "../session-tags.mjs";
import { parseSchedulerRunTimeoutDuration } from "../scheduler-run-timeout-policy.mjs";

export const P86_CLI_CONTRACT = "p86_product_cli_module_action_v1";
export const P86_CLI_PROFILE_CONTRACT = "p86_cli_profile_0600_token_fallback_v1";
export const P86_CLI_OPERATION_INTERFACE_SPEC =
  "docs/routec/oysterun_operation_interface_spec.md";

// P337: `oysterun <module> [<action>] --help|-h` prints this usage and nothing
// else; it reads no profile or config and sends no request. Each entry is
// [action, options]. A new module needs an entry here to exist.
const SESSION_TARGET = "[--session-id <id> | --session-ref <name>]";
const CONFIRM = "--confirm | --dry-run";
const TAGS = "[--tags 'first,second' | --clear-tags]";
const START_TAGS = "(--tags 'first,second' | --clear-tags)";
const BOOL = "true|false";
const SCHEDULE_RULE =
  "[--frequency once|daily|weekly|monthly|cron] [--run-at <iso>] [--time HH:mm] [--weekdays monday,wednesday] [--day-of-month 1-31] [--cron \"0 9 * * 1,3,5\"] [--timezone <tz>]";
const SCHEDULE_FIELDS =
  `[--title <title>] [--prompt <text>] ${SCHEDULE_RULE} [--start-at <iso>] [--end-at <iso>] [--run-timeout <duration>] [--enabled ${BOOL}]`;
export const PRODUCT_CLI_USAGE = Object.freeze({
  auth: [
    ["login", "[--host <url>] (--password <password> | --bootstrap-token <token>)"],
    ["status", "[--host <url>]"],
    ["logout", "[--host <url>] [--forget]"],
  ],
  sessions: [
    ["list", ""],
    ["history", "[--limit 1..100]"],
    ["start", `--agent-id <id> [--agent-folder <path>] [--session-name <name>] [--provider <provider>] [--model <model>] [--reasoning-effort <effort>] [--permission-mode <mode>] [--approval-policy <policy>] [--sandbox-mode <mode>] [--web-access <mode>] [--notifications-enabled ${BOOL}] [--telegram-enabled ${BOOL}] ${START_TAGS}`],
    ["status", SESSION_TARGET],
    ["url", SESSION_TARGET],
    ["profile get", SESSION_TARGET],
    ["profile update", `${SESSION_TARGET} [--session-name <name>] ${TAGS} [--notifications-enabled ${BOOL}] [--web-enabled ${BOOL}] [--web-access <mode>] [--web-password <password>] [--allowed-paths <a,b>] [--telegram-enabled ${BOOL}] [--persist-config ${BOOL}]`],
    ["rename", `${SESSION_TARGET} --session-name <name>`],
    ["model set", `${SESSION_TARGET} --model <model> [--reasoning-effort <effort>] [--persist-config ${BOOL}]`],
    ["model cancel", SESSION_TARGET],
    ["stop", `${SESSION_TARGET} ${CONFIRM}`],
    ["interrupt", `${SESSION_TARGET} ${CONFIRM}`],
    ["restart", `${SESSION_TARGET} ${CONFIRM}`],
    ["resume", `--session-id <history_id> | --session-ref <history_name> [--provider <provider>] [--model <model>] ${TAGS}`],
    ["telegram get", SESSION_TARGET],
    ["telegram enable", `${SESSION_TARGET} [--persist-config ${BOOL}] [--persist-shared-config ${BOOL}] [--update-config ${BOOL}]`],
    ["telegram disable", `${SESSION_TARGET} [--persist-config ${BOOL}] [--persist-shared-config ${BOOL}] [--update-config ${BOOL}]`],
    ["telegram update", `${SESSION_TARGET} [--telegram-enabled ${BOOL}] [--telegram-bot-token <token>] [--telegram-allowed-users <a,b>] [--telegram-send-tool-messages ${BOOL}] [--persist-config ${BOOL}] [--persist-shared-config ${BOOL}] [--update-config ${BOOL}]`],
  ],
  chat: [
    ["send", `${SESSION_TARGET} --text <text> [--nickname <name>] [--no-callback]`],
    ["recent", `${SESSION_TARGET} [--limit 1..100]`],
    ["messages", `${SESSION_TARGET} [--limit 1..100] [--after-seq <seq>] [--next-batch <opaque>]`],
    ["messages-around", `${SESSION_TARGET} --event-id <matrix_event_id> [--before 0..25] [--after 0..25]`],
    ["search", `${SESSION_TARGET} --query <text> [--sender <matrix_sender>] [--limit 1..100] [--next-batch <opaque>] | --all-sessions [--session-id <id>] --query <text> [--next-batch <opaque>]`],
    ["callback get", `${SESSION_TARGET} --id <callback_id>`],
    ["callback list", `${SESSION_TARGET} [--state <state>] [--limit <n>] [--cursor <opaque>]`],
    ["callback cancel", `${SESSION_TARGET} --id <callback_id>`],
    ["loop list", SESSION_TARGET],
    ["loop create", `${SESSION_TARGET} --interval <n>s|m|h|d --text <prompt> [--start-at <iso>] [--end-at <iso>] [--enabled ${BOOL}]`],
    ["loop update", `${SESSION_TARGET} --loop-id <id> [--interval <n>s|m|h|d] [--text <prompt>] [--enabled ${BOOL}]`],
    ["loop enable", `${SESSION_TARGET} --loop-id <id>`],
    ["loop disable", `${SESSION_TARGET} --loop-id <id>`],
    ["loop delete", `${SESSION_TARGET} --loop-id <id> ${CONFIRM}`],
  ],
  scheduler: [
    ["list", ""],
    // P607: create requires --title (--name is an alias); update may leave an untitled schedule untitled.
    ["create", `${SESSION_TARGET} --title <title> ${SCHEDULE_FIELDS.replace("[--title <title>] ", "")}`],
    ["get", "--schedule-id <id>"],
    ["update", `--schedule-id <id> ${SCHEDULE_FIELDS}`],
    ["enable", "--schedule-id <id>"],
    ["disable", `--schedule-id <id> ${CONFIRM}`],
    ["delete", `--schedule-id <id> ${CONFIRM}`],
    ["test-run", "--schedule-id <id>"],
    ["runs", "--schedule-id <id> [--limit <n>]"],
    ["run-log", "--schedule-id <id> --run-id <id>"],
  ],
  mail: [
    ["send", "--title <title> --html-file <path>.html [--summary <text>] [--severity <level>] [--site-url <url>] [--idempotency-key <key>]"],
    ["unread-count", ""],
    ["list", "[--filter <filter>] [--limit <n>]"],
    ["get", "--mail-id <id>"],
    ["read", "--mail-id <id>"],
    ["unread", "--mail-id <id>"],
    ["archive", "--mail-id <id>"],
    ["unarchive", "--mail-id <id>"],
    ["update", "--mail-id <id> [--title <title>] [--summary <text>] [--html-file <path>.html]"],
    ["delete", `--mail-id <id> ${CONFIRM}`],
  ],
  notifications: [
    ["status", ""],
    ["send", "--text <text> [--title <title>] [--url <path>] [--dry-run]"],
  ],
  website: [
    ["status", "[--agent-id <id>] [--agent-folder <path>]"],
    ["url", "[--agent-id <id>] [--agent-folder <path>] [--path <path>]"],
    ["validate", "[--agent-id <id>] [--agent-folder <path>]"],
    ["init", "[--agent-id <id>] [--agent-folder <path>] [--access <access>] [--dry-run]"],
    ["enable", "[--agent-id <id>] [--agent-folder <path>] [--dry-run]"],
    ["disable", `[--agent-id <id>] [--agent-folder <path>] ${CONFIRM}`],
    ["access get", "[--agent-id <id>] [--agent-folder <path>]"],
    ["access set", `[--agent-id <id>] [--agent-folder <path>] --access <access> ${CONFIRM}`],
    ["password set", `[--agent-id <id>] [--agent-folder <path>] --password <password> ${CONFIRM}`],
  ],
  telegram: [
    ["status", ""],
  ],
  usage: [
    ["tokens", "[--range today|week|month|year] [--provider claude|codex|xai|agy|opencode] [--session-id <id>] [--group work|folder]"],
    ["limits", "[--provider claude|codex|xai|agy|opencode]"],
    ["tunnel", "[--days 1..30]"],
  ],
  skills: [
    ["status", ""],
    ["update", "--all"],
  ],
  "bug-report": [
    ["get", ""],
    ["upload", "--file <path> [--replace]"],
    [
      "draft",
      `[--title <text>] [--surface <surface>] [--what-happened <text>] [--steps <text>] [--expected <text>] [--email <email>] [--env-notes <text>] [--attach <path> ...] [--upload-id <id> ...] [--input-file <json>] [--include-diagnostics ${BOOL}] [--replace] [--open]`,
    ],
    ["clear", CONFIRM],
  ],
});

export const PRODUCT_CLI_MODULES = new Set(Object.keys(PRODUCT_CLI_USAGE));

export function formatProductCliUsage(module) {
  const lines = [`Usage: oysterun ${module} <action> [options]`, "", "Actions:"];
  for (const [action, usage] of PRODUCT_CLI_USAGE[module]) {
    lines.push(`  oysterun ${module} ${action}${usage ? ` ${usage}` : ""}`);
  }
  lines.push(
    "",
    "Common options: --host <url>, --token <token>, --json.",
    "Choose another Host with --host <its Host address>; the CLI picks the connection.",
    "Inside a Session or Scheduler run, omit --host for its own Host. A terminal uses the selected local Host configuration, else its last Host login.",
    "Each Host keeps its own terminal login (auth login --host <url>). --profile is retired.",
    "Without --session-id or --session-ref, a live Session targets itself.",
    "--help or -h prints this usage only; it never runs the action.",
    ""
  );
  if (module === "auth") {
    lines.splice(
      lines.length - 1,
      0,
      "auth logout --forget deletes this Host's saved login; without it, logout only clears the token."
    );
  }
  return lines.join("\n");
}

const SECRET_KEY_PATTERN =
  /(token|password|secret|cookie|authorization|auth[_-]?header|bot[_-]?token)/i;
const COMMAND_TARGET = Symbol("command Host target");
const DANGEROUS_OPERATIONS = new Set([
  "sessions stop",
  "sessions interrupt",
  "sessions restart",
  "chat loop delete",
  "scheduler delete",
  "scheduler disable",
  "mail delete",
  "website access set",
  "website disable",
  "website password set",
  "bug-report clear",
]);
const REPEATABLE_OPTIONS = new Set(["attach", "uploadId"]);
const CHAT_SEARCH_DEFAULT_LIMIT = 20;
const CHAT_SEARCH_MAX_LIMIT = 100;
const CHAT_RECENT_DEFAULT_LIMIT = 10;
const CHAT_RECENT_MAX_LIMIT = 100;
const CHAT_MESSAGES_AROUND_DEFAULT_RADIUS = 5;
const CHAT_MESSAGES_AROUND_MAX_RADIUS = 25;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function fail(message, code = 2) {
  const error = new Error(message);
  error.exitCode = code;
  throw error;
}

function toSnakeCase(value) {
  return String(value || "").replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
}

function optionValue(options, ...keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      return options[key];
    }
  }
  return undefined;
}

function requireOption(options, label, ...keys) {
  const value = optionValue(options, ...keys);
  const normalized = normalizeString(value);
  if (!normalized) fail(`${label} is required`);
  return normalized;
}

function optionalOption(options, ...keys) {
  const value = optionValue(options, ...keys);
  return value === undefined ? "" : normalizeString(value);
}

const SESSION_TARGET_OPTIONS = new Map([
  ["sessionId", "--session-id"],
  ["sessionRef", "--session-ref"],
  ["session", "--session"],
]);

function assertSessionTargetValues(options) {
  for (const [key, flag] of SESSION_TARGET_OPTIONS) {
    if (Object.prototype.hasOwnProperty.call(options, key) && !normalizeString(options[key])) {
      fail(`${flag} requires a value`);
    }
  }
}

function positiveIntegerOption(options, fallback, max, label, ...keys) {
  const raw = optionValue(options, ...keys);
  if (raw === undefined || raw === null || raw === "") return fallback;
  const normalized = String(raw).trim();
  if (!/^\d+$/.test(normalized)) fail(`${label} must be a positive integer`);
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    fail(`${label} must be a positive integer`);
  }
  return Math.min(parsed, max);
}

function boundedPositiveIntegerOption(options, fallback, max, label, ...keys) {
  const raw = optionValue(options, ...keys);
  if (raw === undefined || raw === null || raw === "") return fallback;
  const normalized = String(raw).trim();
  if (!/^\d+$/.test(normalized)) fail(`${label} must be a positive integer`);
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    fail(`${label} must be between 1 and ${max}`);
  }
  return parsed;
}

function nonNegativeIntegerOption(options, fallback, max, label, ...keys) {
  const raw = optionValue(options, ...keys);
  if (raw === undefined || raw === null || raw === "") return fallback;
  const normalized = String(raw).trim();
  if (!/^\d+$/.test(normalized)) fail(`${label} must be a non-negative integer`);
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    fail(`${label} must be a non-negative integer`);
  }
  if (parsed > max) fail(`${label} must be between 0 and ${max}`);
  return parsed;
}

function parseBooleanOption(options, key, fallback = null) {
  if (!Object.prototype.hasOwnProperty.call(options, key)) return fallback;
  const value = options[key];
  if (typeof value === "boolean") return value;
  const normalized = normalizeString(value).toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  fail(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} must be boolean`);
}

// P890: track --tags / --clear-tags occurrences in a WeakMap so parseCliArgv's
// returned options object keeps its exact own-property/Symbol shape and deepEqual.
const START_TAG_META = new WeakMap();
const START_TAGS_REQUIRED_MESSAGE =
  "sessions start requires an explicit tag choice: pass --tags 'first,second' or --clear-tags for no tags";

function assertSessionStartTagSelection(options) {
  const meta = START_TAG_META.get(options);
  const hasTags =
    Object.prototype.hasOwnProperty.call(options, "tags") || (meta?.tagsCount ?? 0) > 0;
  const hasClearTags =
    Object.prototype.hasOwnProperty.call(options, "clearTags") ||
    (meta?.clearTagsCount ?? 0) > 0;

  if (hasTags && hasClearTags) {
    fail(
      "--tags and --clear-tags are mutually exclusive; choose either --tags 'first,second' or --clear-tags for no tags",
      2
    );
  }
  if (!hasTags && !hasClearTags) {
    fail(START_TAGS_REQUIRED_MESSAGE, 2);
  }
  if ((meta?.tagsCount ?? 0) > 1) {
    fail(
      "--tags may only be specified once on sessions start; pass a single comma-separated list like --tags 'first,second'",
      2
    );
  }
  if ((meta?.clearTagsCount ?? 0) > 1) {
    fail("--clear-tags may only be specified once on sessions start", 2);
  }
  if (hasClearTags) {
    if (meta?.clearTagsEmptyFollowing) {
      fail(
        "--clear-tags does not accept an empty value; pass --clear-tags for no tags or --tags 'first,second'",
        2
      );
    }
    const clearTags = parseBooleanOption(options, "clearTags", false);
    if (clearTags !== true) {
      fail(START_TAGS_REQUIRED_MESSAGE, 2);
    }
    return;
  }
  // Single --tags, --tags '', --tags=, spaces, and invalid lists stay unified on
  // parseSessionTagsCliValue's existing invalid-list error & exit code.
  parseSessionTagsCliValue(options.tags);
}

export function parseCliArgv(argv = []) {
  const positionals = [];
  const options = {};
  const setOption = (key, value, { emptyFollowing = false } = {}) => {
    if (key === "tags" || key === "clearTags") {
      let meta = START_TAG_META.get(options);
      if (!meta) {
        meta = { tagsCount: 0, clearTagsCount: 0, clearTagsEmptyFollowing: false };
        START_TAG_META.set(options, meta);
      }
      if (key === "tags") meta.tagsCount += 1;
      if (key === "clearTags") {
        meta.clearTagsCount += 1;
        if (emptyFollowing) meta.clearTagsEmptyFollowing = true;
      }
    }
    if (["host", "origin", "target"].includes(key) && Object.hasOwn(options, key) && value !== options[key]) {
      options.invalidHostSelection = true;
    }
    // An empty explicit target must not be hidden by a later duplicate flag.
    if (SESSION_TARGET_OPTIONS.has(key) &&
        Object.prototype.hasOwnProperty.call(options, key) && !normalizeString(options[key])) return;
    if (REPEATABLE_OPTIONS.has(key)) {
      if (Array.isArray(options[key])) options[key].push(value);
      else if (Object.prototype.hasOwnProperty.call(options, key)) options[key] = [options[key], value];
      else options[key] = [value];
      return;
    }
    options[key] = value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    // P337: a standalone `--help`/`-h` is always help and is never taken as
    // the previous option's value; only `--text=--help` is a value.
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (!arg.startsWith("--") || arg === "-") {
      positionals.push(arg);
      continue;
    }
    const raw = arg.slice(2);
    if (!raw) fail("empty option name");
    if (raw.startsWith("no-")) {
      setOption(toSnakeCase(raw.slice(3)), false);
      continue;
    }
    const equalsIndex = raw.indexOf("=");
    if (equalsIndex >= 0) {
      const key = toSnakeCase(raw.slice(0, equalsIndex));
      setOption(key, raw.slice(equalsIndex + 1));
      continue;
    }
    const key = toSnakeCase(raw);
    const next = argv[index + 1];
    if (!next || next.startsWith("--") || next === "-h") {
      setOption(key, true, { emptyFollowing: next === "" });
      continue;
    }
    setOption(key, next);
    index += 1;
  }
  return { positionals, options };
}

export function redact(value) {
  if (Array.isArray(value)) return value.map((entry) => redact(entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        SECRET_KEY_PATTERN.test(key) ? "[REDACTED]" : redact(entry),
      ])
    );
  }
  if (typeof value === "string" && /Bearer\s+[A-Za-z0-9._~+/=-]+/.test(value)) {
    return value.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [REDACTED]");
  }
  return value;
}

function defaultProfilePath(env = process.env) {
  return resolveCliProfilePath(env);
}

function readJsonFile(path, fallback) {
  if (!existsSync(path)) return fallback;
  let parsed;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); }
  catch { fail(`invalid JSON object in ${path}`); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail(`invalid JSON object in ${path}`);
  }
  return parsed;
}

function readProfiles(env = process.env) {
  const path = defaultProfilePath(env);
  const store = readJsonFile(path, {
    version: 1,
    contract: P86_CLI_PROFILE_CONTRACT,
    profiles: {},
  });
  if (!store.profiles || typeof store.profiles !== "object" || Array.isArray(store.profiles)) {
    store.profiles = {};
  }
  store.hosts ??= {};
  if (!store.hosts || typeof store.hosts !== "object" || Array.isArray(store.hosts)) fail("Invalid Host login store");
  return { path, store };
}

async function waitForProfileWriter(action) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { return action(); } catch (error) {
      if (error.code !== "EBUSY" || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
}

async function withProfileAuthLease(env, action) {
  await waitForProfileWriter(() => prepareGlobalCliProfileStorage(env));
  const releases = [];
  try {
    if (!normalizeString(env.OYSTERUN_CLI_PROFILE_PATH)) {
      const root = assertStorageRoot(join(homedir(), ".oysterun"));
      releases.push(await waitForProfileWriter(() => acquireStorageLock(hostStorageLockPath(root))));
    }
    const profilePath = defaultProfilePath(env);
    releases.push(await waitForProfileWriter(() => acquireStorageLock(`${profilePath}.lock`)));
    return await action({ profilePath });
  } finally { for (const release of releases.reverse()) release(); }
}

function writeProfiles(path, store) {
  writeAtomicJsonFile(path, store);
}

function explicitOrigin(options) {
  if (Object.hasOwn(options, "profile")) fail("--profile is retired. Use auth login --host <Host URL>.");
  const flags = ["host", "origin", "target"].filter(key => Object.hasOwn(options, key));
  const values = flags.map(key => hostOrigin(options[key]));
  if (options.invalidHostSelection || new Set(values).size > 1) fail("Conflicting Host target options");
  return values[0] || "";
}

const PIN_HEX_RE = /^[0-9a-f]{64}$/;

function canonicalLocalHostId(pin) {
  return typeof pin === "string" && PIN_HEX_RE.test(pin) ? `local-${pin}` : "";
}

function isVerifiedLocalPromotion(previousHostId, binding) {
  if (!binding || typeof previousHostId !== "string" || !previousHostId) return false;
  const localId = canonicalLocalHostId(binding.pin);
  if (!localId || previousHostId !== localId) return false;
  if (binding.local_host_id !== undefined && binding.local_host_id !== localId) return false;
  return typeof binding.host_id === "string" && binding.host_id.length > 0 && binding.host_id !== localId;
}

function isPromotedBindingHostId(previousHostId, binding) {
  return Boolean(
    binding &&
      typeof previousHostId === "string" &&
      previousHostId &&
      (previousHostId === binding.host_id || isVerifiedLocalPromotion(previousHostId, binding))
  );
}

function savedLocalPromotionProfile(store, binding) {
  if (!binding) return null;
  const localId = canonicalLocalHostId(binding.pin);
  if (!isVerifiedLocalPromotion(localId, binding)) return null;
  const row = store.hosts[localId];
  return row && row.host_id === localId ? row : null;
}

function selectProfileForTarget(store, origin, binding) {
  const byOrigin = savedAt(store, origin);
  if (!binding) return byOrigin || null;
  const byHostId = store.hosts[binding.host_id] || null;
  if (byOrigin) {
    if (byOrigin.host_id && !isPromotedBindingHostId(byOrigin.host_id, binding)) {
      return byOrigin;
    }
    if (byHostId) return byHostId;
    return byOrigin;
  }
  return byHostId || savedLocalPromotionProfile(store, binding);
}

function defaultLocalBindingForOrigin(origin) {
  try {
    const candidate = bindingAt(getConfigDir());
    return matchesBinding(candidate, origin) ? candidate : null;
  } catch {
    return null;
  }
}

function bindingAt(root) {
  const file = localListenerBindingPath(root);
  if (!existsSync(file)) return null;
  if (statSync(file).mode & 0o077) fail("Host listener binding must be private");
  const value = readJsonFile(file);
  const localId = canonicalLocalHostId(value.pin);
  if (value.version !== 1 || !value.host_id || !localId ||
      !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 || !Array.isArray(value.origins) ||
      (value.host_id.startsWith("local-") && value.host_id !== localId) ||
      (value.local_host_id !== undefined && value.local_host_id !== localId))
    fail("Invalid local Host binding");
  if (value.config_dir !== assertStorageRoot(root)) fail("Host listener configuration has moved");
  // The binding is the running Host's own record of its port (which an
  // environment override may set). Its Host ID must still be this folder's
  // registered identity, in the Host's own order (resolveCloudDeliveryConfig).
  const config = readJsonFile(hostStoragePath(root, "config.json"), {});
  const identity = readJsonFile(hostStoragePath(root, "cloud_identity.json"), {});
  const expected = normalizeString(config.host_id) || normalizeString(config.device_id) ||
    normalizeString(identity.host_id) || normalizeString(identity.device_id);
  // An unregistered Host names itself local-<key pin>.
  if (expected && !value.host_id.startsWith("local-") && expected !== value.host_id)
    fail("Host configuration conflicts with its listener binding");
  return value;
}

function matchesBinding(binding, origin) {
  return Boolean(binding && (binding.origins.includes(origin) || (isLoopback(origin) &&
    new URL(origin).protocol === "http:" && Number(new URL(origin).port) === binding.port)));
}

function savedAt(store, origin) {
  return Object.values(store.hosts).find(row => row.origin === origin || row.origins?.includes(origin));
}

function loginScope(options, env) {
  const explicit = explicitOrigin(options);
  const inherited = env.OYSTERUN_HOST_ORIGIN ? hostOrigin(env.OYSTERUN_HOST_ORIGIN) : "";
  const runtime = Boolean(resolveRuntimeCapabilityToken({ env }) || env.OYSTERUN_SESSION_ID || env.OYSTERUN_SCHEDULE_RUN_ID);
  const injected = env.OYSTERUN_CLI_HOST_BINDING ? JSON.parse(env.OYSTERUN_CLI_HOST_BINDING) : null;
  const own = runtime && (!explicit || explicit === inherited || matchesBinding(injected, explicit));
  // A Session or run naming another Host never reads the shared terminal login
  // store; its operator passes a separate store for that Host explicitly.
  const canUseStore = !runtime || Boolean(explicit && !own && normalizeString(env.OYSTERUN_CLI_PROFILE_PATH));
  return { explicit, inherited, runtime, injected, own, canUseStore };
}

function hostContext(scope, env) {
  const { runtime, injected, explicit, inherited } = scope;
  const root = env.OYSTERUN_CONFIG_DIR;
  const selectedRoot = Boolean(root && !runtime);
  let local = injected || (
    !runtime
      ? (selectedRoot || !explicit || isLoopback(explicit)
          ? bindingAt(root || getConfigDir())
          : defaultLocalBindingForOrigin(explicit))
      : null
  );
  if (injected && injected.local_host_id !== undefined && injected.local_host_id !== canonicalLocalHostId(injected.pin))
    fail("Host listener binding changed. Resume the Session for a new grant.");
  if (injected?.config_dir) {
    const injectedLocalId = canonicalLocalHostId(injected.pin);
    const current = bindingAt(injected.config_dir);
    if (
      !injectedLocalId ||
      !current ||
      current.pin !== injected.pin ||
      !isPromotedBindingHostId(injected.host_id, current)
    )
      fail("Host listener binding changed. Resume the Session for a new grant.");
    local = current;
  }
  if (selectedRoot && !local) fail("Selected Host configuration has no verified listener");
  if (selectedRoot && explicit && (!local || !matchesBinding(local, explicit)))
    fail("Explicit Host configuration conflicts with the requested Host or has no verified listener");
  if (selectedRoot && inherited && !matchesBinding(local, inherited)) fail("Inherited Host conflicts with selected configuration");
  const own = runtime ? Boolean(scope.own || (injected && matchesBinding(local, explicit))) : scope.own;
  const canUseStore = !runtime || Boolean(explicit && !own && normalizeString(env.OYSTERUN_CLI_PROFILE_PATH));
  return { ...scope, own, canUseStore, local, selectedRoot };
}

function loginStoreFor(scope, env) {
  return scope.canUseStore ? readProfiles(env).store : { hosts: {}, profiles: {} };
}

export function resolveTarget({ options = {}, env = process.env } = {}) {
  const context = hostContext(loginScope(options, env), env);
  return targetFromStore(context, loginStoreFor(context, env));
}

function targetFromStore({ explicit, inherited, runtime, injected, own, canUseStore, selectedRoot, local }, store) {
  const current = store.hosts[store.current_host];
  const eligibleLegacy = Object.values(store.profiles).filter(row => row?.token && isPermanent(row.origin));
  const legacyDefault = isPermanent(store.profiles.default?.origin) ? store.profiles.default.origin : eligibleLegacy[0]?.origin;
  const localOrigin = local?.origins.find(isPermanent) || (local ? `http://127.0.0.1:${local.port}` : "");
  const runtimeOrigin = own && injected && (!explicit || isLoopback(explicit)) ? `http://127.0.0.1:${local.port}` : inherited;
  const currentOrigin =
    current && local && !matchesBinding(local, current.origin) && isPromotedBindingHostId(current.host_id, local)
      ? localOrigin
      : current?.origin;
  let origin = (own && injected && explicit === inherited ? runtimeOrigin : explicit) || runtimeOrigin || (selectedRoot ? localOrigin : "") || currentOrigin ||
    (legacyDefault && isPermanent(legacyDefault) ? legacyDefault : "") || localOrigin;
  if (!origin) {
    if (selectedRoot && !local) fail("Selected Host configuration has no verified listener");
    const raw = readRawConfigSource();
    origin = raw.managed_endpoint || (raw.port ? `http://127.0.0.1:${raw.port}` : "");
  }
  if (!origin) fail("Host origin is required. Use auth login --host <Host URL> or select a local Host.");
  origin = hostOrigin(origin);
  const binding = matchesBinding(local, origin) ? local : null;
  const profile = canUseStore ? selectProfileForTarget(store, origin, binding) : null;
  return { origin, profile, binding, store, own, canUseStore, runtime, explicit, inherited,
    legacyRuntime: Boolean(own && !injected && origin === inherited),
    requireLocal: Boolean(selectedRoot || (own && injected) || isLoopback(origin) || (binding && isVerifiedLocalPromotion(profile?.host_id, binding))),
    envCredentials: Boolean(!runtime && ((inherited && origin === inherited) || binding)),
  };
}

function resolveAuthToken({ options = {}, env = process.env, target }) {
  return optionalOption(options, "token") ||
    (target.envCredentials ? normalizeString(env.OYSTERUN_DASHBOARD_TOKEN) : "") ||
    (target.canUseStore ? normalizeString(target.profile?.token) : "");
}

// transport.route is an in-process seam for tests and embedders; argv and the
// environment cannot reach it.
function openRoute(spec, transport, fetchFn) {
  return transport?.route ? transport.route(spec, { fetchFn }) : selectHostRoute(spec, { fetchFn, ...transport });
}

async function routeFor(target, fetchFn) {
  if (!target.route) {
    target.route = await openRoute(target, target.transport, fetchFn);
    if (target.canUseStore && !target.profile && target.route.hostId) {
      target.profile = target.store.hosts[target.route.hostId] ||
        (target.binding && target.requireLocal && target.route.hostId === target.binding.host_id
          ? savedLocalPromotionProfile(target.store, target.binding)
          : null);
    }
    if (target.profile?.host_id && target.route.hostId) {
      const exact = target.profile.host_id === target.route.hostId;
      const promoted = Boolean(
        target.binding &&
        target.requireLocal &&
        target.route.hostId === target.binding.host_id &&
        isVerifiedLocalPromotion(target.profile.host_id, target.binding)
      );
      if (!exact && !promoted) fail("Host login belongs to a different Host");
      if (exact && !isLoopback(target.origin) && target.profile.host_id.startsWith("local-")) {
        fail("Host login belongs to a different Host");
      }
    }
  }
  return target.route;
}

// P702 (Owner 3C): each old profile becomes the login of the Host its saved
// address verifiably reaches now. Only a permanent Managed address or a saved
// stable ID can establish that; an old alias alone cannot. A record that is
// definitively rejected is marked and stays dormant; a network failure is
// retried by a later command. The newest valid record of a Host wins.
async function migrateSelectedLogin(scope, initialStore, env, fetchFn, transport) {
  if (!scope.canUseStore) return initialStore;
  const eligible = row => row?.token && !row.migration_rejected_at && isManagedSafe(row.origin) &&
    (isPermanent(row.origin) || Boolean(row.host_id)) && (!scope.runtime || row.origin === scope.explicit);
  if (!Object.values(initialStore.profiles).some(eligible)) return initialStore;
  return withProfileAuthLease(env, async () => {
    const { path, store } = readProfiles(env);
    const rows = Object.entries(store.profiles).filter(([, row]) => eligible(row))
      .sort(([, a], [, b]) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0));
    let changed = false;
    const reject = row => { row.migration_rejected_at = new Date().toISOString(); changed = true; };
    for (const [name, row] of rows) {
      let route;
      try {
        route = await openRoute({ origin: row.origin, profile: row }, transport, fetchFn);
        const id = route.hostId;
        if (!id || (row.host_id && row.host_id !== id)) { reject(row); continue; }
        // Every retained record is tried before it leaves the store, also when
        // this Host already has a login (an earlier pass may have migrated an
        // older record while this one failed temporarily). A valid record
        // replaces that login only when it is newer.
        const res = await route.request("/auth/status", { method: "GET", headers: { Authorization: `Bearer ${row.token}` } });
        if (res.status === 401 || res.status === 403) { reject(row); continue; }
        if (!res.ok) continue;
        if ((await readResponse(res)).authenticated !== true) { reject(row); continue; }
        const existing = store.hosts[id];
        if (!existing || (Date.parse(row.updated_at) || 0) > (Date.parse(existing.updated_at) || 0)) {
          store.hosts[id] = { host_id: id, origin: route.permanent, origins: [...new Set([row.origin, route.permanent, ...(existing?.origins || [])])],
            token: row.token, updated_at: row.updated_at || new Date().toISOString(), token_storage: "cli_profile_0600_fallback" };
        }
        if (!store.current_host) store.current_host = id;
        delete store.profiles[name];
        changed = true;
      } catch (error) {
        if (error instanceof HostIdentityError) reject(row);
        // Otherwise unreachable now: keep the record for a later retry.
      }
      finally { route?.close?.(); }
    }
    if (changed) {
      store.version = 2;
      writeProfiles(path, store);
    }
    return store;
  });
}

function isManagedSafe(value) {
  try { return hostOrigin(value) === value && isManaged(value); } catch { return false; }
}

function resolveRuntimeCapabilityToken({ env = process.env } = {}) {
  return (
    normalizeString(env.OYSTERUN_CAPABILITY_TOKEN) ||
    normalizeString(env.OYSTERUN_MAIL_WRITE_TOKEN)
  );
}

function hasExplicitDashboardAuth({ options = {}, env = process.env } = {}) {
  return Boolean(optionalOption(options, "token"));
}

function hasLiveSessionRuntimeCapabilityEnv(env = process.env) {
  return Boolean(
    normalizeString(env.OYSTERUN_HOST_ORIGIN) &&
      resolveRuntimeCapabilityToken({ env }) &&
      normalizeString(env.OYSTERUN_SESSION_ID)
  );
}

function hasSchedulerRunRuntimeCapabilityEnv(env = process.env) {
  return Boolean(
    normalizeString(env.OYSTERUN_HOST_ORIGIN) &&
      resolveRuntimeCapabilityToken({ env }) &&
      normalizeString(env.OYSTERUN_SCHEDULE_RUN_ID)
  );
}

function shouldPreferCurrentSessionRuntimeCapability(options = {}, env = process.env, target = null) {
  if (
    !(hasLiveSessionRuntimeCapabilityEnv(env) ||
      hasSchedulerRunRuntimeCapabilityEnv(env)) ||
    hasExplicitDashboardAuth({ options, env })
  ) {
    return false;
  }
  if (target) return Boolean(target.own);
  const scope = loginScope(options, env);
  if (scope.own) return true;
  if (scope.runtime && scope.injected?.config_dir && scope.explicit) {
    try {
      return hostContext(scope, env).own;
    } catch {
      return false;
    }
  }
  return false;
}

function resolveSessionId(options = {}, env = process.env) {
  return optionalOption(options, "sessionId") || normalizeString(env.OYSTERUN_SESSION_ID);
}

function requireSessionId(options = {}, env = process.env) {
  const value = resolveSessionId(options, env);
  if (!value) fail("session id is required");
  return value;
}

function resolveSessionRef(options = {}) {
  return optionalOption(options, "sessionRef", "session");
}

function requireSessionTarget(options = {}, env = process.env) {
  const sessionId = optionalOption(options, "sessionId");
  if (sessionId) return { session_id: sessionId };
  const sessionRef = resolveSessionRef(options);
  if (sessionRef) return { session_ref: sessionRef };
  const envSessionId = normalizeString(env.OYSTERUN_SESSION_ID);
  if (envSessionId) return { session_id: envSessionId };
  fail("session id or session ref is required");
}

function resolveAgentId(options = {}, env = process.env) {
  return optionalOption(options, "agentId", "agent") || normalizeString(env.OYSTERUN_AGENT_ID);
}

function requireAgentId(options = {}, env = process.env) {
  const value = resolveAgentId(options, env);
  if (!value) fail("agent id is required");
  return value;
}

async function readResponse(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function formatApiError(data) {
  const safe = redact(data);
  if (safe?.code === "dashboard_session_inactivity_expired") {
    return "Dashboard login expired after 30 days of inactivity. Run 'oysterun auth login' to sign in again.";
  }
  const primary = normalizeString(safe?.error) || normalizeString(safe?.message);
  if (!primary) return JSON.stringify(safe);
  const details = [];
  for (const key of [
    "code",
    "reason",
    "provider_error_message",
    "capability_scope",
    "session_id",
    "agent_id",
    "runtime_capability_auth",
  ]) {
    const value = safe?.[key];
    if (value !== undefined && value !== null && value !== "") {
      details.push(`${key}=${String(value)}`);
    }
  }
  const startupReason = normalizeString(safe?.provider_startup?.message);
  if (startupReason && startupReason !== primary) {
    details.push(`provider_startup_reason=${startupReason}`);
  }
  return details.length ? `${primary} (${details.join(", ")})` : primary;
}

function commandTarget(options, env) {
  return options[COMMAND_TARGET] ? options[COMMAND_TARGET]() : resolveTarget({ options, env });
}

export async function apiRequest({
  method,
  path,
  body,
  rawBody,
  contentType,
  options = {},
  env = process.env,
  fetchFn = fetch,
  auth = true,
  allowRuntimeCapability = true,
  preferRuntimeCapability = undefined,
  requestHeaders = {},
}) {
  const target = await commandTarget(options, env);
  if (auth && !target.profile && target.canUseStore && isManaged(target.origin) &&
      Object.keys(target.store.hosts).length) await routeFor(target, fetchFn);
  const effectivePreferRuntimeCapability =
    preferRuntimeCapability === undefined
      ? shouldPreferCurrentSessionRuntimeCapability(options, env, target)
      : Boolean(preferRuntimeCapability);
  const runtimeCapabilityTargetsHost = target.own;
  const runtimeCapabilityToken =
    auth && allowRuntimeCapability && runtimeCapabilityTargetsHost
      ? resolveRuntimeCapabilityToken({ env })
      : "";
  const usePreferredRuntimeCapability =
    effectivePreferRuntimeCapability && Boolean(runtimeCapabilityToken);
  const dashboardToken =
    auth && !usePreferredRuntimeCapability
      ? resolveAuthToken({ options, env, target })
      : "";
  const selectedRuntimeCapabilityToken =
    auth && !dashboardToken && runtimeCapabilityToken ? runtimeCapabilityToken : "";
  if (auth && !dashboardToken && !selectedRuntimeCapabilityToken) {
    fail("Dashboard token or scoped runtime capability token is required. Run `oysterun auth login`, pass --token, or run inside a Host session.");
  }
  const headers =
    rawBody !== undefined
      ? { ...(contentType ? { "Content-Type": contentType } : {}), ...requestHeaders }
      : { "Content-Type": "application/json", ...requestHeaders };
  if (auth) {
    headers.Authorization = `Bearer ${dashboardToken || selectedRuntimeCapabilityToken}`;
    if (selectedRuntimeCapabilityToken) {
      headers["X-Oysterun-Capability-Auth"] = "runtime";
    }
  }
  const route = await routeFor(target, fetchFn);
  const response = await route.request(path, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await readResponse(response);
  if (!response.ok) {
    const error = new Error(
      `${method} ${path} failed (${response.status}): ${formatApiError(data)}`
    );
    error.exitCode = response.status >= 500 ? 1 : 2;
    error.statusCode = response.status;
    error.response = data;
    throw error;
  }
  return { target, statusCode: response.status, data };
}

// P671: the address a user should open, as the Host reports it now (its custom
// Managed name once active, else its h- address), not the address this CLI
// reaches the Host at (OYSTERUN_HOST_ORIGIN, fixed when the Session started).
// A route-less local Host reports none; its only address is the CLI's own.
async function resolveHostUserOrigin({ options, env, fetchFn }) {
  const { target, data } = await apiRequest({ method: "GET", path: "/health", options, env, fetchFn, auth: false });
  const address = typeof data?.host_address === "string" ? data.host_address.trim() : "";
  const shareable = address || (!isLoopback(target.origin) && !isManaged(target.origin) ? target.origin : null);
  return shareable && !isLoopback(shareable) ? displayHostOrigin(shareable) : null;
}

async function awaitBackgroundMessageSearch({ response, clientId, options, env, fetchFn }) {
  let current = response;
  while (current.data?.contract === "oysterun.background_message_search.v1") {
    if (current.data.state === "complete") return { ...current, data: current.data.result };
    if (current.data.state === "failed" || current.data.state === "cancelled") {
      fail(current.data.error || "Search stopped");
    }
    await new Promise((resolve) => setTimeout(resolve, current.data.poll_after_ms || 1_000));
    current = await apiRequest({
      method: "GET",
      path: `/sessions/messages/search-jobs/${encodeURIComponent(current.data.job_id)}`,
      options,
      env,
      fetchFn,
      requestHeaders: { "X-Oysterun-Search-Client": clientId },
    });
  }
  return current;
}

function jsonEnvelope({ ok = true, command, result, error = null }) {
  return {
    ok,
    command,
    contract: P86_CLI_CONTRACT,
    result: redact(result),
    error: error ? redact(error) : null,
  };
}

function writeOutput({ stdout, options, command, result }) {
  if (options.json === true) {
    stdout.write(`${JSON.stringify(jsonEnvelope({ command, result }), null, 2)}\n`);
    return;
  }
  const safe = redact(result);
  const status = normalizeString(safe?.status) || normalizeString(safe?.result?.status) || "ok";
  stdout.write(`${status}\n`);
  if (safe && typeof safe === "object") {
    for (const key of ["session_id", "mail_id", "url", "target_url", "origin", "profile", "schedule_id"]) {
      const value = safe[key] ?? safe.result?.[key];
      if (value !== undefined && value !== null && value !== "") {
        stdout.write(`${key}: ${value}\n`);
      }
    }
    if (safe.status === "chat_search_results" && Array.isArray(safe.results)) {
      for (const searchResult of safe.results) {
        stdout.write(
          `${searchResult.event_id || "event"}: ${searchResult.preview || ""}\n`
        );
        if (searchResult.open_url) {
          stdout.write(`open_url: ${searchResult.open_url}\n`);
        }
      }
      if (safe.next_batch) {
        stdout.write(`next_batch: ${safe.next_batch}\n`);
      }
    }
  }
}

function writeError({ stderr, options, command, error }) {
  const payload = jsonEnvelope({
    ok: false,
    command,
    result: null,
    error: {
      message: error.message || String(error),
      code: error.code || null,
    },
  });
  if (options.json === true) {
    stderr.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    stderr.write(`oysterun: ${payload.error.message}\n`);
  }
}

export function requireConfirm(commandKey, options) {
  if (!DANGEROUS_OPERATIONS.has(commandKey)) return;
  if (options.dryRun === true) return;
  if (options.confirm === true) return;
  fail(`${commandKey} requires --confirm. Use --dry-run to preview without mutation.`);
}

function withDryRun(commandKey, options, request) {
  requireConfirm(commandKey, options);
  if (options.dryRun === true) {
    return {
      dry_run: true,
      command: commandKey,
      request: redact(request),
    };
  }
  return null;
}

function query(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value) !== "") {
      search.set(key, String(value));
    }
  }
  const value = search.toString();
  return value ? `?${value}` : "";
}

async function searchCurrentSessionChatMessages({ options, env, fetchFn }) {
  const targetContext = await resolveSessionMessagesTarget({
    options,
    env,
    fetchFn,
  });
  const { sessionTarget, agentId } = targetContext;
  const searchQuery = requireOption(options, "query", "query", "q");
  const resultLimit = positiveIntegerOption(
    options,
    CHAT_SEARCH_DEFAULT_LIMIT,
    CHAT_SEARCH_MAX_LIMIT,
    "limit",
    "limit",
    "topN"
  );
  const nextBatch = optionalOption(options, "nextBatch");
  const sender = optionalOption(options, "sender");
  const response = await apiRequest({
    method: "GET",
    path: `/session/messages/search${query({
      ...sessionTarget,
      agent_id: agentId,
      q: searchQuery,
      limit: resultLimit,
      sender: sender || undefined,
      next_batch: nextBatch || undefined,
    })}`,
    options,
    env,
    fetchFn,
  });
  const body = response.data;
  const userOrigin = await resolveHostUserOrigin({ options, env, fetchFn });
  const results = (Array.isArray(body?.results) ? body.results : []).map(
    (result) => ({
      ...result,
      open_url: userOrigin && result?.open_path
        ? new URL(result.open_path, `${userOrigin}/`).toString()
        : null,
    })
  );
  return {
    ...body,
    count: results.length,
    ...(!userOrigin ? { message: "This Host has no shareable address." } : {}),
    results,
    messages: results,
    matches: results,
  };
}

// P398: one search across every Session this caller may read (running,
// stopped and older than History). Groups of the newest 3 hits per Session,
// 10 Sessions per page; --next-batch continues with the next Sessions. With
// --session-id it continues one Session's matches (20 per page) by the same
// rules, starting from that Session's session_next_batch.
function crossSessionSearchResults(group, origin) {
  return (Array.isArray(group.hits) ? group.hits : []).map((hit) => {
    const event = hit.event || {};
    const content = event.content && typeof event.content === "object" ? event.content : {};
    const openPath = `/app/sessions/${encodeURIComponent(group.session_id)}/chat?focus_event_id=${encodeURIComponent(event.event_id || "")}`;
    return {
      session_id: group.session_id,
      session_name: group.session_name,
      agent_id: group.agent_id,
      agent_folder: group.agent_folder,
      provider: group.provider,
      stopped: group.running !== true,
      stopped_at: Number.isFinite(group.stopped_at_ms) ? new Date(group.stopped_at_ms).toISOString() : null,
      last_active_at: Number.isFinite(group.last_active_at_ms) ? new Date(group.last_active_at_ms).toISOString() : null,
      session_hit_count: group.hit_count,
      event_id: event.event_id || null,
      sender: event.sender || null,
      origin_server_ts: event.origin_server_ts ?? null,
      category: hit.category || null,
      preview: typeof content.body === "string" ? content.body.slice(0, 500) : null,
      open_path: openPath,
      open_url: origin ? new URL(openPath, `${origin}/`).toString() : null,
    };
  });
}

async function searchAllSessionsChatMessages({ options, env, fetchFn }) {
  for (const [key, flag] of [
    ["sessionRef", "--session-ref"],
    ["session", "--session"],
    ["sender", "--sender"],
    ["limit", "--limit"],
  ]) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      fail(`--all-sessions searches every Session; ${flag} cannot be combined with it`);
    }
  }
  const searchQuery = requireOption(options, "query", "query", "q");
  const searchClientId = randomUUID();
  const nextBatch = optionalOption(options, "nextBatch");
  const sessionId = optionalOption(options, "sessionId");
  if (sessionId) {
    if (nextBatch && !/^\d+\.\d+$/.test(nextBatch)) {
      fail("--next-batch must come from a previous session_next_batch or next_batch");
    }
    const initialResponse = await apiRequest({
      method: "GET",
      path: `/sessions/messages/search${query({ q: searchQuery, scope: "session", session_id: sessionId, cursor: nextBatch || undefined })}`,
      options,
      env,
      fetchFn,
      requestHeaders: { "X-Oysterun-Search-Client": searchClientId },
    });
    const response = await awaitBackgroundMessageSearch({ response: initialResponse, clientId: searchClientId, options, env, fetchFn });
    const group = response.data?.group || {};
    const results = crossSessionSearchResults(group, await resolveHostUserOrigin({ options, env, fetchFn }));
    return {
      scope: "all_sessions_one_session",
      query: searchQuery,
      session_id: sessionId,
      session_hit_count: group.hit_count ?? null,
      count: results.length,
      results,
      matches: results,
      next_batch: typeof group.next_cursor === "string" ? group.next_cursor : null,
    };
  }
  if (nextBatch && !/^\d+$/.test(nextBatch)) fail("--next-batch must come from a previous next_batch");
  const initialResponse = await apiRequest({
    method: "GET",
    path: `/sessions/messages/search${query({ q: searchQuery, group_offset: nextBatch || undefined })}`,
    options,
    env,
    fetchFn,
    requestHeaders: { "X-Oysterun-Search-Client": searchClientId },
  });
  const response = await awaitBackgroundMessageSearch({ response: initialResponse, clientId: searchClientId, options, env, fetchFn });
  const body = response.data;
  const groups = Array.isArray(body?.groups) ? body.groups : [];
  const userOrigin = await resolveHostUserOrigin({ options, env, fetchFn });
  const results = groups.flatMap((group) =>
    crossSessionSearchResults(group, userOrigin).map((hit) => ({
      ...hit,
      session_remaining: Number.isSafeInteger(group.remaining) ? group.remaining : 0,
      session_next_batch: typeof group.next_cursor === "string" ? group.next_cursor : null,
    }))
  );
  return {
    scope: "all_sessions",
    query: searchQuery,
    session_count: body?.total_groups ?? groups.length,
    count: results.length,
    results,
    matches: results,
    next_batch: Number.isSafeInteger(body?.next_group_offset) ? String(body.next_group_offset) : null,
  };
}

async function readCurrentSessionMessagesAround({ options, env, fetchFn }) {
  const targetContext = await resolveSessionMessagesTarget({
    options,
    env,
    fetchFn,
  });
  const { sessionTarget, agentId } = targetContext;
  const targetId = requireOption(
    options,
    "event id",
    "eventId",
    "matrixEventId",
    "messageId",
    "id"
  );
  const beforeLimit = nonNegativeIntegerOption(
    options,
    CHAT_MESSAGES_AROUND_DEFAULT_RADIUS,
    CHAT_MESSAGES_AROUND_MAX_RADIUS,
    "before",
    "before"
  );
  const afterLimit = nonNegativeIntegerOption(
    options,
    CHAT_MESSAGES_AROUND_DEFAULT_RADIUS,
    CHAT_MESSAGES_AROUND_MAX_RADIUS,
    "after",
    "after"
  );
  const body = (
    await apiRequest({
      method: "GET",
      path: `/session/messages-around${query({
        ...sessionTarget,
        agent_id: agentId,
        event_id: targetId,
        before: beforeLimit,
        after: afterLimit,
      })}`,
      options,
      env,
      fetchFn,
    })
  ).data;
  const resolvedSessionId =
    normalizeString(body?.session_id) ||
    targetContext.sessionId ||
    sessionTarget.session_id ||
    null;
  const envSessionId = normalizeString(env.OYSTERUN_SESSION_ID);
  const crossSessionContext =
    Boolean(resolvedSessionId && envSessionId && resolvedSessionId !== envSessionId);

  return {
    ...body,
    session_id: resolvedSessionId,
    session_ref: body?.session_ref || sessionTarget.session_ref || null,
    agent_id: normalizeString(body?.agent_id) || agentId,
    cross_session_search: body?.cross_session_search ?? crossSessionContext,
    context_surface: body?.context_surface || (crossSessionContext
      ? "session_messages_matrix_target_session"
      : "session_messages_matrix_current_session"),
  };
}

function readTextInput(options, env = process.env) {
  return (
    optionalOption(options, "text", "body") ||
    normalizeString(env.OYSTERUN_CLI_TEXT)
  );
}

function optionalMailHtmlFilePath(options = {}) {
  return optionalOption(
    options,
    "htmlFile",
    "bodyHtmlFile",
    "bodyFile",
    "file"
  );
}

function assertMailHtmlOnlyOptions(options = {}, env = process.env, { requireBody = false } = {}) {
  const requestedFormat = optionalOption(options, "bodyFormat");
  if (requestedFormat && requestedFormat.toLowerCase() !== "html") {
    fail("mail body_format must be html; markdown, auto, and plain text Mail are not supported");
  }
  if (optionalOption(options, "text", "body") || normalizeString(env.OYSTERUN_CLI_TEXT)) {
    fail("mail send requires a .html file deliverable; use --html-file <path>.html");
  }
  const filePath = optionalMailHtmlFilePath(options);
  if (!filePath) {
    if (requireBody) {
      fail("mail send requires a .html file deliverable; use --html-file <path>.html");
    }
    return null;
  }
  if (!filePath.toLowerCase().endsWith(".html")) {
    fail("mail deliverable must use a .html extension");
  }
  return filePath;
}

function readMailHtmlBody(options = {}, env = process.env, { requireBody = false } = {}) {
  const filePath = assertMailHtmlOnlyOptions(options, env, { requireBody });
  if (!filePath) return null;
  const bodyHtml = readFileSync(filePath, "utf8");
  if (!normalizeString(bodyHtml)) {
    fail("mail html file must not be empty");
  }
  return bodyHtml;
}

function boolPayload(options, sourceKey, targetKey, payload) {
  if (Object.prototype.hasOwnProperty.call(options, sourceKey)) {
    payload[targetKey] = parseBooleanOption(options, sourceKey);
  }
}

function applySessionTagsOptions(options, body) {
  const hasTags = Object.prototype.hasOwnProperty.call(options, "tags");
  const clearTags = parseBooleanOption(options, "clearTags", false);
  if (hasTags && clearTags) fail("--tags and --clear-tags are mutually exclusive");
  if (hasTags) body.tags = parseSessionTagsCliValue(options.tags);
  if (clearTags) body.tags = [];
}

function sessionStartPayload(options, env = process.env) {
  const body = {
    agent_id: requireAgentId(options, env),
    install_oysterun_skills: !optionalOption(options, "provider") ||
      Boolean(oysterunProductSkillRoot(optionalOption(options, "provider"))),
  };
  const folder = optionalOption(options, "agentFolder", "folder");
  if (folder) body.agent_folder = folder;
  for (const [optionKey, fieldName] of [
    ["sessionName", "session_name"],
    ["provider", "provider"],
    ["model", "model"],
    ["reasoningEffort", "reasoning_effort"],
    ["permissionMode", "permission_mode"],
    ["approvalPolicy", "approval_policy"],
    ["sandboxMode", "sandbox_mode"],
    ["webAccess", "web_access"],
  ]) {
    const value = optionalOption(options, optionKey);
    if (value) body[fieldName] = value;
  }
  boolPayload(options, "notificationsEnabled", "notifications_enabled", body);
  boolPayload(options, "telegramEnabled", "telegram_enabled", body);
  boolPayload(options, "telegramSendToolMessages", "telegram_send_tool_messages", body);
  const telegramBotToken = optionalOption(options, "telegramBotToken");
  if (telegramBotToken) body.telegram_bot_token = telegramBotToken;
  const allowedUsers = optionalOption(options, "telegramAllowedUsers");
  if (allowedUsers) {
    body.telegram_allowed_users =
      allowedUsers === "." ? ["."] : allowedUsers.split(",").map((entry) => entry.trim()).filter(Boolean);
  }
  applySessionTagsOptions(options, body);
  return body;
}

function commaListOption(options, ...keys) {
  const value = optionalOption(options, ...keys);
  if (!value) return null;
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function sessionProfileUpdatePayload(options, env = process.env) {
  const body = {};
  applySessionTagsOptions(options, body);
  boolPayload(options, "notificationsEnabled", "notifications_enabled", body);
  boolPayload(options, "webEnabled", "web_enabled", body);
  const webAccess = optionalOption(options, "webAccess", "access");
  if (webAccess) body.web_access = webAccess;
  const webPassword = optionalOption(options, "webPassword", "password");
  if (webPassword) body.web_password = webPassword;
  const allowedPaths = commaListOption(options, "allowedPaths");
  if (allowedPaths) body.allowed_paths = allowedPaths;
  boolPayload(options, "telegramEnabled", "telegram_enabled", body);
  boolPayload(options, "telegramSendToolMessages", "telegram_send_tool_messages", body);
  const telegramBotToken = optionalOption(options, "telegramBotToken");
  if (telegramBotToken) body.telegram_bot_token = telegramBotToken;
  const telegramAllowedUsers = optionalOption(options, "telegramAllowedUsers");
  if (telegramAllowedUsers) {
    body.telegram_allowed_users =
      telegramAllowedUsers === "."
        ? ["."]
        : telegramAllowedUsers.split(",").map((entry) => entry.trim()).filter(Boolean);
  }
  boolPayload(options, "updateConfig", "update_config", body);
  boolPayload(options, "persistConfig", "persist_config", body);
  boolPayload(options, "persistSharedConfig", "persist_shared_config", body);
  return body;
}

function hasSessionProfileUpdateBody(body) {
  return Object.keys(body).some((key) => ![
    "session_id",
    "session_ref",
    "update_config",
    "persist_config",
    "persist_shared_config",
  ].includes(key));
}

// The Host retains at most 100 stopped Sessions (session-history.mjs
// MAX_SESSION_HISTORY); `sessions history` lists them all, no pagination.
const SESSIONS_HISTORY_MAX_LIMIT = 100;
export function sessionHistoryStoppedReasonText(reason) {
  if (reason === "provider_runtime_exited_suspected_out_of_memory") {
    return "Provider process was killed by a signal; suspected out of memory.";
  }
  return null;
}

const SESSIONS_HISTORY_FIELDS = [
  "session_id",
  "session_name",
  "agent_id",
  "agent_folder",
  "runtime",
  "model",
  "last_active_at",
  "restore_failed",
  "restore_failed_reason",
  "resume_supported",
  "resume_unavailable_reason",
  "manual_start_supported",
  "manual_start_setup_reason",
];

// P309: read-only list of retained stopped Sessions of every Agent, newest
// first (the Host history order). Running Sessions are excluded; nothing is
// started or resumed.
async function runSessionsHistory({ options, env, fetchFn }) {
  const limit = boundedPositiveIntegerOption(
    options,
    SESSIONS_HISTORY_MAX_LIMIT,
    SESSIONS_HISTORY_MAX_LIMIT,
    "sessions history --limit",
    "limit"
  );
  const history = (await apiRequest({ method: "GET", path: "/sessions/history", options, env, fetchFn })).data;
  const live = (await apiRequest({ method: "GET", path: "/sessions", options, env, fetchFn })).data;
  if (!Array.isArray(history?.sessions)) fail("Host session history response is missing sessions");
  if (!Array.isArray(live?.sessions)) fail("Host live session response is missing sessions");
  const liveIds = new Set(
    live.sessions.map((entry) => normalizeString(entry.id || entry.sessionId || entry.session_id))
  );
  const stopped = history.sessions.filter((entry) => !liveIds.has(normalizeString(entry.session_id)));
  const sessions = stopped.slice(0, limit).map((entry) => ({
    ...Object.fromEntries(SESSIONS_HISTORY_FIELDS.map((field) => [field, entry[field] ?? null])),
    stopped_reason_text: sessionHistoryStoppedReasonText(entry.restore_failed_reason),
  }));
  return {
    status: "sessions_history",
    order: "newest_first",
    limit,
    retained_stopped_count: stopped.length,
    returned: sessions.length,
    sessions,
  };
}

function resolveHistorySessionRecord(data, sessionRef) {
  const normalizedRef = normalizeString(sessionRef);
  if (!normalizedRef) return null;
  const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
  const idMatches = sessions.filter((entry) => normalizeString(entry.session_id) === normalizedRef);
  if (idMatches.length === 1) return idMatches[0];
  const nameMatches = sessions.filter((entry) => normalizeString(entry.session_name) === normalizedRef);
  if (nameMatches.length === 1) return nameMatches[0];
  if (idMatches.length > 1 || nameMatches.length > 1) {
    fail(`session ref is ambiguous in history: ${normalizedRef}`);
  }
  return null;
}

async function resolveSessionResumeTarget({ options, env, fetchFn }) {
  const requestedSessionId =
    optionalOption(options, "sessionId") ||
    optionalOption(options, "sourceSessionId");
  const requestedSessionRef =
    optionalOption(options, "sourceSessionRef") ||
    resolveSessionRef(options);
  const sessionRef =
    requestedSessionId ||
    requestedSessionRef ||
    requireSessionId(options, env);
  const history = (await apiRequest({
    method: "GET",
    path: "/sessions/history",
    options,
    env,
    fetchFn,
  })).data;
  const record = resolveHistorySessionRecord(history, sessionRef);
  if (!record) fail(`session ref not found in history: ${sessionRef}`);
  const sessionId = normalizeString(record.session_id);
  if (!sessionId) fail(`history record for ${sessionRef} is missing session_id`);
  const agentId = normalizeString(record.agent_id) || requireAgentId(options, env);
  return { sessionId, agentId, record };
}

function buildSessionResumePayload({ options, env, resumeTarget }) {
  const body = sessionStartPayload(
    {
      ...options,
      agentId: resumeTarget.agentId,
    },
    env
  );
  body.session_id = resumeTarget.sessionId;
  body.source_session_id =
    optionalOption(options, "sourceSessionId") || resumeTarget.sessionId;

  const historyFolder = normalizeString(resumeTarget.record?.agent_folder);
  if (!body.agent_folder && historyFolder) {
    body.agent_folder = historyFolder;
  }

  const provider =
    optionalOption(options, "provider") ||
    normalizeString(resumeTarget.record?.runtime);
  const model =
    optionalOption(options, "model") ||
    normalizeString(resumeTarget.record?.model);
  if (!provider) {
    fail(`history record for ${resumeTarget.sessionId} is missing runtime`);
  }
  if (!model) {
    fail(`history record for ${resumeTarget.sessionId} is missing model`);
  }
  body.provider = provider;
  body.model = model;
  body.install_oysterun_skills = Boolean(oysterunProductSkillRoot(provider));

  // Current history retains the actual Session settings, including Debug policy.
  // Legacy records predate those fields; use the shared ordinary-mode policy.
  const record = resumeTarget.record;
  for (const field of ["reasoning_effort", "permission_mode", "approval_policy", "sandbox_mode"]) {
    if (!body[field] && normalizeString(record?.[field])) body[field] = record[field];
  }
  if (provider === "claude" && !body.permission_mode) {
    body.permission_mode = getDefaultProviderPermissionPolicy(provider);
  }
  if (["codex", "xai"].includes(provider) && !body.approval_policy) {
    body.approval_policy = getDefaultProviderPermissionPolicy(provider);
  }

  return body;
}

async function resolveLiveSessionTargetStatus({
  options,
  env,
  fetchFn,
  sessionTarget = null,
} = {}) {
  const target = sessionTarget || requireSessionTarget(options, env);
  return (await apiRequest({
    method: "GET",
    path: `/session/status${query(target)}`,
    options,
    env,
    fetchFn,
  })).data;
}

function resolveSessionUrlIdFromStatus(status, sessionTarget) {
  const requestedSessionId = normalizeString(sessionTarget?.session_id);
  const resolvedSessionId =
    normalizeString(status?.resolved_session_id) ||
    normalizeString(status?.session_ref_resolution?.resolved_session_id) ||
    normalizeString(status?.session_id);
  if (!resolvedSessionId) {
    fail("session status did not return a session id");
  }
  if (requestedSessionId && requestedSessionId !== resolvedSessionId) {
    fail("resolved session id does not match requested session id");
  }
  return resolvedSessionId;
}

async function resolveSessionMessagesTarget({ options, env }) {
  const sessionTarget = requireSessionTarget(options, env);
  // Host resolves durable target ownership. Explicit agent is only an assertion.
  const explicitAgentId = resolveAgentId(options, {});
  const sameCurrent = sessionTarget.session_id === normalizeString(env.OYSTERUN_SESSION_ID);
  return {
    sessionTarget,
    sessionId: sessionTarget.session_id || null,
    agentId: explicitAgentId || (sameCurrent ? normalizeString(env.OYSTERUN_AGENT_ID) : ""),
  };
}

async function runAuth({ action, options, env, fetchFn, stdout, lease = null }) {
  const target = await commandTarget(options, env);
  if ((action === "login" || action === "logout") && !lease)
    return withProfileAuthLease(env, held => runAuth({action, options, env, fetchFn, stdout, lease: held}));
  const commitMutation = callback => {
    if (!lease || lease.profilePath !== defaultProfilePath(env)) fail("CLI profile storage generation changed; retry auth");
    return callback();
  };
  if (target.runtime && !target.canUseStore) fail("A separate terminal login is required to manage dashboard logins");
  const { path: profilePath } = readProfiles(env);
  if (action === "login") {
    const password =
      optionalOption(options, "password") ||
      (target.envCredentials ? normalizeString(env.OYSTERUN_DASHBOARD_PASSWORD) : "");
    const bootstrapToken =
      optionalOption(options, "bootstrapToken") ||
      (target.envCredentials ? normalizeString(env.OYSTERUN_DASHBOARD_BOOTSTRAP_TOKEN) : "");
    if (!bootstrapToken && !password) {
      fail("auth login requires --password or --bootstrap-token");
    }
    // "admin" is the fixed internal account name, not a user input: a P296 Host
    // ignores it, while an older Host still compares it.
    const body = bootstrapToken ? { bootstrap_token: bootstrapToken } : { username: "admin", password };
    const route = await routeFor(target, fetchFn);
    const response = await route.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await readResponse(response);
    if (!response.ok || !normalizeString(data.token)) {
      fail(`auth login failed (${response.status}): ${data.error || "missing token"}`);
    }
    commitMutation(() => {
      const latest = readProfiles(env);
      if (latest.path !== profilePath) fail("CLI profile storage generation changed; retry login");
      latest.store.contract = P86_CLI_PROFILE_CONTRACT;
      latest.store.version = 2;
      const hostKey = route.hostId || route.permanent;
      const promotedLocalId =
        target.binding && route.hostId === target.binding.host_id &&
        isVerifiedLocalPromotion(canonicalLocalHostId(target.binding.pin), target.binding)
          ? canonicalLocalHostId(target.binding.pin)
          : "";
      const localListenerOrigin = target.binding?.port ? `http://127.0.0.1:${target.binding.port}` : null;
      latest.store.current_host = hostKey;
      latest.store.hosts[hostKey] = {
        host_id: route.hostId, origin: route.permanent,
        origins: [
          ...new Set([
            target.origin,
            route.permanent,
            ...(target.binding?.origins || []),
            ...(localListenerOrigin ? [localListenerOrigin] : []),
          ]),
        ],
        token: data.token,
        updated_at: new Date().toISOString(),
        token_storage: "cli_profile_0600_fallback",
      };
      if (promotedLocalId && promotedLocalId !== hostKey) {
        delete latest.store.hosts[promotedLocalId];
      }
      writeProfiles(profilePath, latest.store);
    });
    return {
      status: "auth_login_saved",
      host_id: target.route?.hostId || target.profile?.host_id || null,
      origin: target.origin,
      token_redacted: true,
      token_storage: "cli_profile_0600_fallback",
    };
  }
  if (action === "status") {
    const result = await apiRequest({
      method: "GET",
      path: "/auth/status",
      options,
      env,
      fetchFn,
      allowRuntimeCapability: false,
    });
    return {
      status: "auth_status",
      host_id: target.route?.hostId || target.profile?.host_id || null,
      origin: result.target.origin,
      authenticated: result.data.authenticated === true,
      user_id: result.data.user_id || null,
      ...(Number.isInteger(result.data.expires_at_ms)
        ? { expires_at_ms: result.data.expires_at_ms }
        : {}),
      token_redacted: true,
    };
  }
  if (action === "logout") {
    if (!target.profile && isManaged(target.origin)) await routeFor(target, fetchFn);
    if (!target.profile) fail("No saved login for the selected Host");
    const token = resolveAuthToken({ options, env, target });
    if (token) {
      await apiRequest({
        method: "POST",
        path: "/auth/logout",
        options,
        env,
        fetchFn,
        allowRuntimeCapability: false,
      });
    }
    commitMutation(() => {
      const latest = readProfiles(env);
      if (latest.path !== profilePath) fail("CLI profile storage generation changed; retry logout");
      // A later login owns its new profile; an older logout cannot erase it.
      const key = target.profile?.host_id || target.profile?.origin;
      const saved = key && latest.store.hosts[key];
      const localId = target.binding ? canonicalLocalHostId(target.binding.pin) : "";
      const promotedLocalId =
        target.binding &&
        key === target.binding.host_id &&
        (!target.route?.hostId || target.route.hostId === target.binding.host_id) &&
        isVerifiedLocalPromotion(localId, target.binding)
          ? localId
          : "";
      if (saved && saved.token === target.profile.token && (!token || token === saved.token)) {
        if (options.forget === true) {
          delete latest.store.hosts[key];
          if (latest.store.current_host === key) delete latest.store.current_host;
        } else {
          delete saved.token;
          saved.updated_at = new Date().toISOString();
        }
        if (
          promotedLocalId &&
          promotedLocalId !== key &&
          latest.store.hosts[promotedLocalId]?.host_id === promotedLocalId
        ) {
          delete latest.store.hosts[promotedLocalId];
          if (latest.store.current_host === promotedLocalId) {
            if (options.forget === true) delete latest.store.current_host;
            else latest.store.current_host = key;
          }
        }
        writeProfiles(profilePath, latest.store);
      }
    });
    return {
      status: "auth_logged_out",
      host_id: target.route?.hostId || target.profile?.host_id || null,
      origin: target.origin,
      forgotten: options.forget === true,
    };
  }
  fail(`unknown auth action: ${action}`);
}

async function runSessions({ action, rest, options, env, fetchFn }) {
  if (action === "list") {
    return (await apiRequest({ method: "GET", path: "/sessions", options, env, fetchFn })).data;
  }
  if (action === "history") {
    return await runSessionsHistory({ options, env, fetchFn });
  }
  if (action === "start") {
    return (await apiRequest({
      method: "POST",
      path: "/session/start",
      body: sessionStartPayload(options, env),
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "status") {
    return (await apiRequest({
      method: "GET",
      path: `/session/status${query(requireSessionTarget(options, env))}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "url") {
    const sessionTarget = requireSessionTarget(options, env);
    const status = await resolveLiveSessionTargetStatus({
      options,
      env,
      fetchFn,
      sessionTarget,
    });
    const sessionId = resolveSessionUrlIdFromStatus(status, sessionTarget);
    const userOrigin = await resolveHostUserOrigin({ options, env, fetchFn });
    return {
      status: "session_url",
      session_id: sessionId,
      session_ref: sessionTarget.session_ref || null,
      resolved_session_id: sessionId,
      session_ref_resolution: status?.session_ref_resolution || null,
      product_path: "/session/status",
      target_url: userOrigin ? `${userOrigin}/app/sessions/${encodeURIComponent(sessionId)}/chat` : null,
      ...(!userOrigin ? { message: "This Host has no shareable address." } : {}),
    };
  }
  if (action === "profile") {
    const profileAction = rest[0] || "";
    const sessionTarget = requireSessionTarget(options, env);
    if (profileAction === "get") {
      const status = await resolveLiveSessionTargetStatus({
        options,
        env,
        fetchFn,
        sessionTarget,
      });
      return {
        status: "session_profile",
        session_id: status.session_id || sessionTarget.session_id || null,
        session_ref: sessionTarget.session_ref || null,
        session_name: status.session_name || null,
        tags: Array.isArray(status.tags) ? status.tags : [],
        agent_id: status.agent_id || null,
        profile_config: status.profile_config || {},
        notification_settings: status.notification_settings || null,
        website: status.website || null,
        telegram: status.telegram || null,
        telegram_runtime: status.telegram_runtime || null,
      };
    }
    if (profileAction === "update") {
      const persistFlags = {};
      boolPayload(options, "updateConfig", "update_config", persistFlags);
      boolPayload(options, "persistConfig", "persist_config", persistFlags);
      boolPayload(options, "persistSharedConfig", "persist_shared_config", persistFlags);
      const sessionName = optionalOption(options, "sessionName", "name");
      const profileBody = {
        ...sessionTarget,
        ...sessionProfileUpdatePayload(options, env),
      };
      const result = {
        status: "session_profile_updated",
        session_id: sessionTarget.session_id || null,
        session_ref: sessionTarget.session_ref || null,
      };
      if (sessionName) {
        const renameResult = (await apiRequest({
          method: "POST",
          path: "/session/rename",
          body: {
            ...sessionTarget,
            session_name: sessionName,
            ...persistFlags,
          },
          options,
          env,
          fetchFn,
        })).data;
        result.rename = renameResult;
        result.session_id = renameResult.session_id || result.session_id;
        result.session_name = renameResult.session_name || sessionName;
      }
      if (hasSessionProfileUpdateBody(profileBody)) {
        const profileResult = (await apiRequest({
          method: "PATCH",
          path: "/session/profile-config",
          body: profileBody,
          options,
          env,
          fetchFn,
        })).data;
        result.profile_config_update = profileResult;
        result.session_id = profileResult.session_id || result.session_id;
        result.tags = Array.isArray(profileResult.tags)
          ? profileResult.tags
          : [];
      }
      if (!sessionName && !hasSessionProfileUpdateBody(profileBody)) {
        fail("profile update requires at least one typed field");
      }
      return result;
    }
    fail(`unknown sessions profile action: ${profileAction}`);
  }
  // P516: switch the live Session's model at the next turn boundary.
  if (action === "model") {
    const modelAction = rest[0] || "";
    const body = requireSessionTarget(options, env);
    if (modelAction === "set") {
      body.model = requireOption(options, "model", "model");
      if (options.reasoningEffort !== undefined) {
        body.reasoning_effort = options.reasoningEffort;
      }
      boolPayload(options, "persistConfig", "persist_config", body);
      return (await apiRequest({
        method: "POST",
        path: "/session/model",
        body,
        options,
        env,
        fetchFn,
      })).data;
    }
    if (modelAction === "cancel") {
      return (await apiRequest({
        method: "POST",
        path: "/session/model/cancel",
        body,
        options,
        env,
        fetchFn,
      })).data;
    }
    fail(`unknown sessions model action: ${modelAction}`);
  }
  if (action === "rename") {
    return (await apiRequest({
      method: "POST",
      path: "/session/rename",
      body: {
        ...requireSessionTarget(options, env),
        session_name: requireOption(options, "session name", "sessionName", "name"),
      },
      options,
      env,
      fetchFn,
    })).data;
  }
  for (const dangerous of ["stop", "interrupt", "restart"]) {
    if (action === dangerous) {
      const body = requireSessionTarget(options, env);
      const dry = withDryRun(`sessions ${dangerous}`, options, {
        method: "POST",
        path: `/session/${dangerous}`,
        body,
      });
      if (dry) return dry;
      return (await apiRequest({
        method: "POST",
        path: `/session/${dangerous}`,
        body,
        options,
        env,
        fetchFn,
      })).data;
    }
  }
  if (action === "resume") {
    const resumeTarget = await resolveSessionResumeTarget({
      options,
      env,
      fetchFn,
    });
    const body = buildSessionResumePayload({
      options,
      env,
      resumeTarget,
    });
    return (await apiRequest({
      method: "POST",
      path: "/session/resume",
      body,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "telegram") {
    const telegramAction = rest[0] || "";
    return runSessionTelegram({ action: telegramAction, options, env, fetchFn });
  }
  fail(`unknown sessions action: ${action}`);
}

async function runSessionTelegram({ action, options, env, fetchFn }) {
  const sessionTarget = requireSessionTarget(options, env);
  const target = await commandTarget(options, env);
  const preferRuntimeCapability = shouldPreferCurrentSessionRuntimeCapability(options, env, target);
  if (action === "get") {
    const status = (await apiRequest({
      method: "GET",
      path: `/session/status${query(sessionTarget)}`,
      options,
      env,
      fetchFn,
      preferRuntimeCapability,
    })).data;
    return {
      status: "session_telegram",
      session_id: status.session_id || sessionTarget.session_id || null,
      session_ref: sessionTarget.session_ref || null,
      telegram: status.telegram || {},
      telegram_runtime: status.telegram_runtime || {},
    };
  }
  if (!["enable", "disable", "update"].includes(action)) {
    fail(`unknown sessions telegram action: ${action}`);
  }
  const body = { ...sessionTarget };
  if (action === "enable") body.telegram_enabled = true;
  if (action === "disable") body.telegram_enabled = false;
  boolPayload(options, "updateConfig", "update_config", body);
  boolPayload(options, "persistConfig", "persist_config", body);
  boolPayload(options, "persistSharedConfig", "persist_shared_config", body);
  if (action === "update") {
    boolPayload(options, "telegramEnabled", "telegram_enabled", body);
    boolPayload(options, "telegramSendToolMessages", "telegram_send_tool_messages", body);
    const token = optionalOption(options, "telegramBotToken");
    if (token) body.telegram_bot_token = token;
    const allowed = optionalOption(options, "telegramAllowedUsers");
    if (allowed) {
      body.telegram_allowed_users =
        allowed === "." ? ["."] : allowed.split(",").map((entry) => entry.trim()).filter(Boolean);
    }
  }
  return (await apiRequest({
    method: "PATCH",
    path: "/session/profile-config",
    body,
    options,
    env,
    fetchFn,
    preferRuntimeCapability,
  })).data;
}

async function runChat({ action, rest, options, env, fetchFn }) {
  if (action === "callback") {
    const callbackAction = rest[0] || "";
    const callbackSessionTarget = requireSessionTarget(options, env);
    let callbackSessionId = callbackSessionTarget.session_id || "";
    if (!callbackSessionId && callbackSessionTarget.session_ref) {
      const status = await resolveLiveSessionTargetStatus({
        options,
        env,
        fetchFn,
        sessionTarget: callbackSessionTarget,
      });
      callbackSessionId = normalizeString(status?.session_id);
    }
    if (!callbackSessionId) fail("callback Session ID could not be resolved");
    if (callbackAction === "get") {
      return (await apiRequest({
        method: "GET",
        path: `/session/callback${query({
          id: requireOption(options, "id", "id"),
          session_id: callbackSessionId,
        })}`,
        options,
        env,
        fetchFn,
        preferRuntimeCapability: true,
      })).data;
    }
    if (callbackAction === "list") {
      return (await apiRequest({
        method: "GET",
        path: `/session/callbacks${query({
          session_id: callbackSessionId,
          state: optionalOption(options, "state"),
          limit: optionalOption(options, "limit"),
          cursor: optionalOption(options, "cursor"),
        })}`,
        options,
        env,
        fetchFn,
        preferRuntimeCapability: true,
      })).data;
    }
    if (callbackAction === "cancel") {
      return (await apiRequest({
        method: "POST",
        path: "/session/callback/cancel",
        body: {
          callback_id: requireOption(options, "id", "id"),
          session_id: callbackSessionId,
        },
        options,
        env,
        fetchFn,
        preferRuntimeCapability: true,
      })).data;
    }
    fail(`unknown chat callback action: ${callbackAction}`);
  }
  if (action === "send") {
    const schedulerRun = hasSchedulerRunRuntimeCapabilityEnv(env);
    if (Object.prototype.hasOwnProperty.call(options, "no_callback")) {
      fail("--no_callback is unsupported; use exact --no-callback");
    }
    if (
      Object.prototype.hasOwnProperty.call(options, "callback") &&
      options.callback !== false
    ) {
      fail("callback mode is unsupported; omit it or use exact --no-callback");
    }
    if (schedulerRun && Object.prototype.hasOwnProperty.call(options, "nickname")) {
      fail("Scheduler chat sender identity is Host-derived; --nickname is forbidden");
    }
    const callbackRequest = schedulerRun
      ? { callback_requested: false }
      : options.callback === false
        ? { callback_requested: false }
        : {};
    return (await apiRequest({
      method: "POST",
      path: "/session/send",
      body: {
        ...requireSessionTarget(options, env),
        text: requireOption(options, "text", "text"),
        ...(schedulerRun
          ? {}
          : {
              nickname: optionalOption(options, "nickname") || "Owner",
              client_message_id: randomUUID(),
            }),
        ...callbackRequest,
      },
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "recent") {
    const sessionTarget = requireSessionTarget(options, env);
    const explicitAgentId = resolveAgentId(options, {});
    const envSessionId = normalizeString(env.OYSTERUN_SESSION_ID);
    const envAgentId = normalizeString(env.OYSTERUN_AGENT_ID);
    const agentId =
      explicitAgentId ||
      (sessionTarget.session_id === envSessionId ? envAgentId : "");
    const limit = boundedPositiveIntegerOption(
      options,
      CHAT_RECENT_DEFAULT_LIMIT,
      CHAT_RECENT_MAX_LIMIT,
      "chat recent --limit",
      "limit"
    );
    return (await apiRequest({
      method: "GET",
      path: `/session/messages${query({
        ...sessionTarget,
        agent_id: agentId || undefined,
        limit,
        recent_tail: true,
      })}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "messages") {
    const targetContext = await resolveSessionMessagesTarget({
      options,
      env,
      fetchFn,
    });
    return (await apiRequest({
      method: "GET",
      path: `/session/messages${query({
        ...targetContext.sessionTarget,
        agent_id: targetContext.agentId,
        limit: optionalOption(options, "limit"),
        after_seq: optionalOption(options, "afterSeq"),
        next_batch: optionalOption(options, "nextBatch"),
      })}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "messages-around") {
    return readCurrentSessionMessagesAround({ options, env, fetchFn });
  }
  if (action === "search") {
    if (options.allSessions === true) {
      return searchAllSessionsChatMessages({ options, env, fetchFn });
    }
    if (Object.prototype.hasOwnProperty.call(options, "allSessions")) {
      fail("--all-sessions takes no value");
    }
    return searchCurrentSessionChatMessages({ options, env, fetchFn });
  }
  if (action === "loop") {
    const loopAction = rest[0] || "";
    return runLoop({ action: loopAction, options, env, fetchFn });
  }
  fail(`unknown chat action: ${action}`);
}

async function runLoop({ action, options, env, fetchFn }) {
  if (action === "list") {
    return (await apiRequest({
      method: "GET",
      path: `/session/loops${query({
        ...requireSessionTarget(options, env),
      })}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "create") {
    return (await apiRequest({
      method: "POST",
      path: "/session/loops",
      body: {
        ...requireSessionTarget(options, env),
        interval: requireOption(options, "interval", "interval"),
        command_text: requireOption(options, "text", "text", "prompt"),
        start_at: optionalOption(options, "startAt") || null,
        end_at: optionalOption(options, "endAt") || null,
        enabled: parseBooleanOption(options, "enabled", true) !== false,
      },
      options,
      env,
      fetchFn,
    })).data;
  }
  if (["update", "enable", "disable", "delete"].includes(action)) {
    const scheduleId = requireOption(options, "loop id", "loopId", "scheduleId", "id");
    const body = {
      ...requireSessionTarget(options, env),
    };
    if (action === "enable") body.enabled = true;
    if (action === "disable") body.enabled = false;
    if (action === "update") {
      const interval = optionalOption(options, "interval");
      const text = optionalOption(options, "text", "prompt");
      if (interval) body.interval = interval;
      if (text) body.command_text = text;
      boolPayload(options, "enabled", "enabled", body);
    }
    const dry = withDryRun(`chat loop ${action}`, options, {
      method: action === "delete" ? "DELETE" : "PATCH",
      path: `/session/loops/${encodeURIComponent(scheduleId)}`,
      body,
    });
    if (dry) return dry;
    return (await apiRequest({
      method: action === "delete" ? "DELETE" : "PATCH",
      path: `/session/loops/${encodeURIComponent(scheduleId)}`,
      body,
      options,
      env,
      fetchFn,
    })).data;
  }
  fail(`unknown chat loop action: ${action}`);
}

function schedulerPayload(options) {
  const body = {};
  for (const [optionKey, fieldName] of [
    ["agentId", "agent_id"],
    ["agentFolder", "agent_folder"],
    ["title", "title"],
    ["name", "title"],
    ["prompt", "prompt"],
    ["text", "prompt"],
    ["startAt", "start_at"],
    ["endAt", "end_at"],
    ["provider", "provider"],
    ["model", "model"],
    ["targetKind", "target_kind"],
    ["savedSessionId", "saved_session_id"],
    ["sessionSetupRecordId", "session_setup_record_id"],
    ["frequency", "frequency"],
    ["ruleType", "rule_type"],
    ["runAt", "run_at"],
    ["onceAt", "once_at"],
    ["time", "time"],
    ["timezone", "timezone"],
    ["weekday", "weekday"],
    ["dayOfMonth", "day_of_month"],
    ["monthDay", "month_day"],
    ["cron", "cron"],
    ["cronExpression", "cron_expression"],
  ]) {
    const value = optionalOption(options, optionKey);
    if (value) body[fieldName] = value;
  }
  const weekdays = commaListOption(options, "weekdays", "selectedWeekdays");
  if (weekdays) body.weekdays = weekdays;
  boolPayload(options, "enabled", "enabled", body);
  if (Object.prototype.hasOwnProperty.call(options, "runTimeout")) {
    try {
      body.run_timeout_seconds = parseSchedulerRunTimeoutDuration(
        options.runTimeout
      );
    } catch (error) {
      fail(error.message);
    }
  }
  return body;
}

function parseSchedulerJsonOption(options, key, bodyField) {
  const value = optionalOption(options, key);
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch (err) {
    fail(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} must be JSON: ${err.message}`);
  }
}

function applySchedulerJsonPayloadOptions(body, options) {
  const setupSnapshot = parseSchedulerJsonOption(options, "setupSnapshot", "setup_snapshot");
  if (setupSnapshot) body.setup_snapshot = setupSnapshot;
  const sessionSetupPayload = parseSchedulerJsonOption(
    options,
    "sessionSetupPayload",
    "session_setup_payload"
  );
  if (sessionSetupPayload) body.session_setup_payload = sessionSetupPayload;
}

function hasExplicitSchedulerTargetOptions(options = {}) {
  return Boolean(
    optionalOption(options, "targetKind") ||
      optionalOption(options, "savedSessionId") ||
      optionalOption(options, "sessionSetupRecordId") ||
      optionalOption(options, "setupSnapshot") ||
      optionalOption(options, "sessionSetupPayload")
  );
}

function schedulerSessionTargetFromOptions(options = {}, env = process.env) {
  const sessionId = optionalOption(options, "sessionId");
  if (sessionId) return { session_id: sessionId };
  const sessionRef = resolveSessionRef(options);
  if (sessionRef) return { session_ref: sessionRef };
  const envSessionId = normalizeString(env.OYSTERUN_SESSION_ID);
  if (envSessionId) return { session_id: envSessionId };
  return null;
}

function assertHostSchedulerRuleOptions(options = {}) {
  if (optionalOption(options, "interval")) {
    fail(
      "scheduler create/update does not support --interval. Use `chat loop create --interval ...` for in-session loops, or use scheduler rule fields such as --frequency daily --time HH:mm or --frequency once --run-at <ISO time>."
    );
  }
}

async function buildSchedulerRequestBody({ options, env, fetchFn, includeDefaultSessionTarget = false }) {
  assertHostSchedulerRuleOptions(options);
  const body = schedulerPayload(options);
  if (options.inheritCurrentRunSetup === true) {
    if (!hasSchedulerRunRuntimeCapabilityEnv(env)) {
      fail("--inherit-current-run-setup requires an authenticated Scheduler run");
    }
    if (
      !normalizeString(env.OYSTERUN_SCHEDULE_ID) ||
      !normalizeString(env.OYSTERUN_AGENT_ID)
    ) {
      fail("--inherit-current-run-setup requires exact current Schedule and Agent identity");
    }
    if (hasExplicitSchedulerTargetOptions(options)) {
      fail("--inherit-current-run-setup cannot be combined with caller-authored target setup");
    }
    body.inherit_current_run_setup = true;
  }
  applySchedulerJsonPayloadOptions(body, options);
  if (body.saved_session_id && !body.target_kind) {
    body.target_kind = "saved_session";
  }
  if (
    includeDefaultSessionTarget &&
    !hasExplicitSchedulerTargetOptions(options) &&
    options.inheritCurrentRunSetup !== true
  ) {
    const sessionTarget = schedulerSessionTargetFromOptions(options, env);
    if (sessionTarget) {
      let sessionId = sessionTarget.session_id || "";
      let agentId = optionalOption(options, "agentId") || "";
      const envSessionId = normalizeString(env.OYSTERUN_SESSION_ID);
      const envAgentId = normalizeString(env.OYSTERUN_AGENT_ID);
      if (!agentId && sessionId && sessionId === envSessionId) {
        agentId = envAgentId;
      }
      if (!sessionId || !agentId || sessionTarget.session_ref) {
        const status = await resolveLiveSessionTargetStatus({
          options,
          env,
          fetchFn,
          sessionTarget,
        });
        sessionId = normalizeString(status?.session_id) || sessionId;
        agentId = agentId || normalizeString(status?.agent_id);
      }
      if (!sessionId) fail("scheduler target session id is required");
      body.target_kind = "saved_session";
      body.saved_session_id = sessionId;
      if (agentId) body.agent_id = agentId;
    }
  }
  return body;
}

async function runScheduler({ action, options, env, fetchFn }) {
  if (action === "list") {
    return (await apiRequest({ method: "GET", path: "/scheduler/schedules", options, env, fetchFn })).data;
  }
  if (action === "create") {
    assertHostSchedulerRuleOptions(options);
    if (!optionalOption(options, "title", "name")) {
      fail("scheduler create requires --title <title> (at most 80 characters)");
    }
    return (await apiRequest({
      method: "POST",
      path: "/scheduler/schedules",
      body: await buildSchedulerRequestBody({
        options,
        env,
        fetchFn,
        includeDefaultSessionTarget: true,
      }),
      options,
      env,
      fetchFn,
    })).data;
  }
  const scheduleId = optionalOption(options, "scheduleId", "id");
  if (!scheduleId) fail("schedule id is required");
  if (action === "get") {
    return (await apiRequest({
      method: "GET",
      path: `/scheduler/schedules/${encodeURIComponent(scheduleId)}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (["update", "enable", "disable", "delete"].includes(action)) {
    const body = await buildSchedulerRequestBody({
      options,
      env,
      fetchFn,
      includeDefaultSessionTarget: false,
    });
    if (action === "enable") body.enabled = true;
    if (action === "disable") body.enabled = false;
    const dry = withDryRun(`scheduler ${action}`, options, {
      method: action === "delete" ? "DELETE" : "PATCH",
      path: `/scheduler/schedules/${encodeURIComponent(scheduleId)}`,
      body,
    });
    if (dry) return dry;
    return (await apiRequest({
      method: action === "delete" ? "DELETE" : "PATCH",
      path: `/scheduler/schedules/${encodeURIComponent(scheduleId)}`,
      body,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "test-run" || action === "run") {
    return (await apiRequest({
      method: "POST",
      path: `/scheduler/schedules/${encodeURIComponent(scheduleId)}/test-run`,
      body: {},
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "runs") {
    return (await apiRequest({
      method: "GET",
      path: `/scheduler/schedules/${encodeURIComponent(scheduleId)}/runs${query({
        limit: optionalOption(options, "limit"),
      })}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "run-log") {
    const runId = requireOption(options, "run id", "runId");
    return (await apiRequest({
      method: "GET",
      path: `/scheduler/schedules/${encodeURIComponent(scheduleId)}/runs/${encodeURIComponent(runId)}/log`,
      options,
      env,
      fetchFn,
    })).data;
  }
  fail(`unknown scheduler action: ${action}`);
}

function mailPayload(options, env, { creating = false } = {}) {
  const bodyHtml = readMailHtmlBody(options, env, { requireBody: creating });
  const payload = {
    title: optionalOption(options, "title"),
    summary: optionalOption(options, "summary"),
    source_name: optionalOption(options, "sourceName"),
    source_ref: optionalOption(options, "sourceRef"),
    agent_id: optionalOption(options, "agentId", "agent"),
    session_id: optionalOption(options, "sessionId"),
    site_url: optionalOption(options, "siteUrl", "url"),
    severity: optionalOption(options, "severity"),
  };
  if (creating) {
    payload.source_type = optionalOption(options, "sourceType") || "cli";
    payload.source_name ||= "Oysterun CLI";
    payload.idempotency_key = optionalOption(options, "idempotencyKey");
  } else {
    for (const key of Object.keys(payload)) {
      if (!payload[key]) delete payload[key];
    }
  }
  if (bodyHtml !== null) {
    payload.body_format = "html";
    payload.body_html = bodyHtml;
  }
  return payload;
}

async function runMail({ action, options, env, fetchFn }) {
  if (action === "send") {
    const body = mailPayload(options, env, { creating: true });
    if (!body.title) fail("title is required");
    return (await apiRequest({ method: "POST", path: "/mail/send", body, options, env, fetchFn })).data;
  }
  if (action === "unread-count") {
    return (await apiRequest({ method: "GET", path: "/mail/unread-count", options, env, fetchFn })).data;
  }
  if (action === "list") {
    return (await apiRequest({
      method: "GET",
      path: `/mail/items${query({ filter: optionalOption(options, "filter"), limit: optionalOption(options, "limit") })}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  const mailId = optionalOption(options, "mailId", "id");
  if (!mailId) fail("mail id is required");
  if (action === "get") {
    return (await apiRequest({ method: "GET", path: `/mail/items/${encodeURIComponent(mailId)}`, options, env, fetchFn })).data;
  }
  if (["read", "unread", "archive", "unarchive"].includes(action)) {
    return (await apiRequest({ method: "POST", path: `/mail/items/${encodeURIComponent(mailId)}/${action}`, body: {}, options, env, fetchFn })).data;
  }
  if (action === "update") {
    return (await apiRequest({ method: "PATCH", path: `/mail/items/${encodeURIComponent(mailId)}`, body: mailPayload(options, env), options, env, fetchFn })).data;
  }
  if (action === "delete") {
    const dry = withDryRun("mail delete", options, { method: "DELETE", path: `/mail/items/${mailId}` });
    if (dry) return dry;
    return (await apiRequest({ method: "DELETE", path: `/mail/items/${encodeURIComponent(mailId)}`, options, env, fetchFn })).data;
  }
  fail(`unknown mail action: ${action}`);
}

async function runNotifications({ action, options, env, fetchFn }) {
  if (action === "status") {
    return (await apiRequest({ method: "GET", path: "/notifications/status", options, env, fetchFn })).data;
  }
  if (action === "send") {
    for (const forbidden of [
      "target",
      "targets",
      "targetInstallationIds",
      "targetVersions",
      "installationId",
      "installationIds",
      "deviceId",
      "deviceIds",
      "recipients",
      "pushTargets",
    ]) {
      if (options[forbidden] !== undefined) {
        fail("CLI notifications send does not accept recipient or device overrides; manage recipients in Host Preferences -> Notification -> Push Devices.");
      }
    }
    const body = {
      title: optionalOption(options, "title") || "Oysterun",
      body: readTextInput(options, env),
      url: optionalOption(options, "url") || "/app",
      dry_run: options.dryRun === true,
    };
    if (!body.body) fail("body/text is required");
    return (await apiRequest({ method: "POST", path: "/notifications/send", body, options, env, fetchFn })).data;
  }
  fail(`unknown notifications action: ${action}`);
}

async function runWebsite({ action, rest, options, env, fetchFn }) {
  if (action === "status") {
    return (await apiRequest({
      method: "GET",
      path: `/website/status${query({
        agent_id: requireAgentId(options, env),
        agent_folder: optionalOption(options, "agentFolder", "folder"),
      })}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "url") {
    return (await apiRequest({
      method: "GET",
      path: `/website/url${query({
        agent_id: requireAgentId(options, env),
        agent_folder: optionalOption(options, "agentFolder", "folder"),
        path: optionalOption(options, "path"),
      })}`,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "validate") {
    return (await apiRequest({
      method: "POST",
      path: "/website/validate",
      body: {
        agent_id: requireAgentId(options, env),
        agent_folder: optionalOption(options, "agentFolder", "folder"),
      },
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "init") {
    return (await apiRequest({
      method: "POST",
      path: "/website/init",
      body: {
        agent_id: requireAgentId(options, env),
        agent_folder: optionalOption(options, "agentFolder", "folder"),
        access: optionalOption(options, "access") || "owner_only",
        dry_run: options.dryRun === true,
      },
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "enable" || action === "disable") {
    const body = {
      agent_id: requireAgentId(options, env),
      agent_folder: optionalOption(options, "agentFolder", "folder"),
      dry_run: options.dryRun === true,
    };
    const operation = `website ${action}`;
    const dry = withDryRun(operation, options, {
      method: "POST",
      path: `/website/${action}`,
      body,
    });
    if (dry) return dry;
    return (await apiRequest({
      method: "POST",
      path: `/website/${action}`,
      body,
      options,
      env,
      fetchFn,
    })).data;
  }
  if (action === "access") {
    const accessAction = rest[0] || "";
    if (accessAction === "get") {
      return (await apiRequest({
        method: "GET",
        path: `/website/access${query({ agent_id: requireAgentId(options, env) })}`,
        options,
        env,
        fetchFn,
      })).data;
    }
    if (accessAction === "set") {
      const body = {
        agent_id: requireAgentId(options, env),
        agent_folder: optionalOption(options, "agentFolder", "folder"),
        access: requireOption(options, "access", "access"),
        dry_run: options.dryRun === true,
      };
      const dry = withDryRun("website access set", options, { method: "PATCH", path: "/website/access", body });
      if (dry) return dry;
      return (await apiRequest({ method: "PATCH", path: "/website/access", body, options, env, fetchFn })).data;
    }
  }
  if (action === "password" && rest[0] === "set") {
    const body = {
      agent_id: requireAgentId(options, env),
      agent_folder: optionalOption(options, "agentFolder", "folder"),
      web_password: requireOption(options, "password", "password"),
      dry_run: options.dryRun === true,
    };
    const dry = withDryRun("website password set", options, { method: "POST", path: "/website/password", body });
    if (dry) return dry;
    return (await apiRequest({ method: "POST", path: "/website/password", body, options, env, fetchFn })).data;
  }
  fail(`unknown website action: ${action} ${rest.join(" ")}`.trim());
}

async function runTelegram({ action, options, env, fetchFn }) {
  if (action !== "status") fail(`unknown telegram action: ${action}`);
  const target = await commandTarget(options, env);
  if (shouldPreferCurrentSessionRuntimeCapability(options, env, target)) {
    return runSessionTelegram({ action: "get", options, env, fetchFn });
  }
  return (await apiRequest({ method: "GET", path: "/telegram/status", options, env, fetchFn })).data;
}

const USAGE_PROVIDERS = new Set(["claude", "codex", "xai", "agy", "opencode"]);

function usageProviderOption(options) {
  const provider = optionalOption(options, "provider");
  if (provider && !USAGE_PROVIDERS.has(provider)) {
    fail(`--provider must be one of ${[...USAGE_PROVIDERS].join(", ")}`);
  }
  return provider;
}

// P611: read-only token, plan-limit and tunnel-traffic usage, the same data as the Usage page.
async function runUsage({ action, options, env, fetchFn }) {
  if (action === "tokens") {
    const range = optionalOption(options, "range") || "today";
    if (!["today", "week", "month", "year"].includes(range)) fail("--range must be today, week, month or year");
    const group = optionalOption(options, "group") || "work";
    if (!["work", "folder"].includes(group)) fail("--group must be work or folder");
    const provider = usageProviderOption(options);
    const data = (await apiRequest({
      method: "GET",
      path: `/usage/statistics${query({ range, group, session_id: optionalOption(options, "sessionId") })}`,
      options,
      env,
      fetchFn,
    })).data;
    if (!provider) return data;
    const { totals: _hostTotals, ...rest } = data;
    return {
      ...rest,
      provider,
      providers: data.providers.filter((row) => row.provider === provider),
      buckets: data.buckets.map((bucket) => ({
        ...bucket,
        providers: Object.fromEntries(Object.entries(bucket.providers).filter(([name]) => name === provider)),
      })),
    };
  }
  if (action === "limits") {
    const provider = usageProviderOption(options);
    const data = (await apiRequest({ method: "GET", path: "/usage/plan-limits", options, env, fetchFn })).data;
    if (!provider) return data;
    return { ...data, providers: data.providers.filter((row) => row.provider === provider) };
  }
  if (action === "tunnel") {
    const rawDays = optionalOption(options, "days");
    const days = rawDays ? Number(rawDays) : 30;
    if (!Number.isInteger(days) || days < 1 || days > 30) fail("--days must be an integer from 1 to 30");
    const data = (await apiRequest({ method: "GET", path: "/usage/tunnel-traffic", options, env, fetchFn })).data;
    return Array.isArray(data.days) ? { ...data, days: data.days.slice(-days) } : data;
  }
  fail(`unknown usage action: ${action}`);
}

// P610: the Oysterun skill sets installed in every project folder.
async function runSkills({ action, options, env, fetchFn }) {
  if (action === "status") {
    return (await apiRequest({ method: "GET", path: "/skills/status", options, env, fetchFn })).data;
  }
  if (action === "update") {
    if (options.all !== true) fail("skills update requires --all");
    return (await apiRequest({ method: "POST", path: "/skills/update-all", body: { wait: true }, options, env, fetchFn })).data;
  }
  fail(`unknown skills action: ${action}`);
}

export async function dispatchProductCommand({ module, action, rest, options = {}, env = process.env, fetchFn = fetch, transport }) {
  if (module === "sessions" && action === "start") {
    assertSessionStartTagSelection(options);
  }
  const scope = loginScope(options, env);
  assertSessionTargetValues(options);
  // Local previews need no Host. For any command that does use one, finish
  // migration before choosing the Host, then reuse that target for all requests.
  const commandEnv = env;
  let context;
  function getContext() {
    if (!context) context = hostContext(scope, commandEnv);
    return context;
  }
  let target;
  async function getTarget() {
    if (!target) {
      const ctx = getContext();
      const store = await migrateSelectedLogin(ctx, loginStoreFor(ctx, commandEnv), commandEnv, fetchFn, transport);
      target = targetFromStore(ctx, store);
      target.transport = transport;
    }
    return target;
  }
  options = { ...options, [COMMAND_TARGET]: getTarget };
  try {
    const dangerousKey2 = `${module} ${action}`;
    const dangerousKey3 = rest?.[0] ? `${module} ${action} ${rest[0]}` : "";
    const isDangerous =
      DANGEROUS_OPERATIONS.has(dangerousKey2) ||
      Boolean(dangerousKey3 && DANGEROUS_OPERATIONS.has(dangerousKey3));
    const preview = options.dryRun === true || (isDangerous && !options.confirm);
    if (!preview) await getTarget();
    const effectiveOwn = target
      ? target.own
      : scope.runtime && scope.injected?.config_dir
        ? getContext().own
        : scope.own;
    if (scope.runtime && !effectiveOwn) {
      env = { ...env, OYSTERUN_SESSION_ID: "", OYSTERUN_AGENT_ID: "", OYSTERUN_CAPABILITY_TOKEN: "",
        OYSTERUN_SCHEDULE_ID: "", OYSTERUN_SCHEDULE_RUN_ID: "", OYSTERUN_MAIL_WRITE_TOKEN: "",
        OYSTERUN_DASHBOARD_TOKEN: "", OYSTERUN_DASHBOARD_PASSWORD: "", OYSTERUN_DASHBOARD_BOOTSTRAP_TOKEN: "" };
    }
    return await dispatchSelectedCommand({ module, action, rest, options, env, fetchFn });
  } finally { target?.route?.close?.(); }
}

async function dispatchSelectedCommand({ module, action, rest, options, env, fetchFn }) {
  // Validate before any resolution, confirmation/dry-run, or Host request.
  // Absent target options still use each command's existing defaults.
  assertSessionTargetValues(options);
  switch (module) {
    case "auth":
      return await runAuth({ action, options, env, fetchFn });
    case "sessions":
      return await runSessions({ action, rest, options, env, fetchFn });
    case "chat":
      return await runChat({ action, rest, options, env, fetchFn });
    case "scheduler":
      return await runScheduler({ action, options, env, fetchFn });
    case "mail":
      return await runMail({ action, options, env, fetchFn });
    case "notifications":
      return await runNotifications({ action, options, env, fetchFn });
    case "website":
      return await runWebsite({ action, rest, options, env, fetchFn });
    case "telegram":
      return await runTelegram({ action, options, env, fetchFn });
    case "usage":
      return await runUsage({ action, options, env, fetchFn });
    case "skills":
      return await runSkills({ action, options, env, fetchFn });
    case "bug-report":
      return await runBugReport({ action, options, env, fetchFn });
    default:
      fail(`unknown module: ${module}`);
  }
}

function listOptionValues(options, ...keys) {
  const out = [];
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(options, key)) continue;
    const val = options[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        const s = normalizeString(item);
        if (s) out.push(s);
      }
    } else {
      const s = normalizeString(val);
      if (s) out.push(s);
    }
  }
  return out;
}

async function uploadBugReportFileToHost({ filePath, replace = false, options, env, fetchFn }) {
  const normalizedPath = normalizeString(filePath);
  if (!normalizedPath) fail("--file is required");
  let buffer;
  try {
    buffer = readFileSync(normalizedPath);
  } catch (err) {
    fail(`Could not read attachment file "${normalizedPath}": ${err.message || String(err)}`);
  }
  const filename = basename(normalizedPath);
  const fields = [{ name: "filename", value: filename }];
  if (replace) fields.push({ name: "replace", value: "true" });
  const mp = buildMultipartFormDataBuffer(fields, [
    { name: "file", filename, contentType: "application/octet-stream", buffer },
  ]);
  const { data } = await apiRequest({
    method: "POST",
    path: "/bug-reports/uploads",
    rawBody: mp.body,
    contentType: mp.contentType,
    options,
    env,
    fetchFn,
  });
  return data;
}

async function runBugReport({ action, options, env, fetchFn }) {
  if (action === "submit") {
    fail(
      "bug-report does not support submit; use `oysterun bug-report draft --open` so the user can review and submit in the app."
    );
  }
  if (action === "get") {
    const { data } = await apiRequest({
      method: "GET",
      path: "/bug-reports/draft",
      options,
      env,
      fetchFn,
    });
    return {
      draft: data?.draft ?? null,
    };
  }
  if (action === "upload") {
    const filePath = requireOption(options, "--file", "file");
    const replace = options.replace === true;
    const data = await uploadBugReportFileToHost({ filePath, replace, options, env, fetchFn });
    const upload = data?.upload || {};
    return {
      upload,
      limits: data?.limits || null,
    };
  }
  if (action === "draft") {
    const payload = {};
    const inputFile = optionalOption(options, "inputFile");
    if (inputFile) {
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(inputFile, "utf8"));
      } catch (err) {
        fail(`Could not parse --input-file "${inputFile}": ${err.message || String(err)}`);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        fail("--input-file must contain a JSON object");
      }
      Object.assign(payload, parsed);
    }

    const stringFieldMap = [
      ["title", "title"],
      ["affected_surface", "surface"],
      ["what_happened", "whatHappened"],
      ["steps_to_reproduce", "steps"],
      ["expected_behavior", "expected"],
      ["contact_email", "email"],
      ["environment_notes", "envNotes"],
    ];
    for (const [bodyKey, optKey] of stringFieldMap) {
      if (Object.prototype.hasOwnProperty.call(options, optKey)) {
        payload[bodyKey] = String(options[optKey] ?? "");
      }
    }
    if (Object.prototype.hasOwnProperty.call(options, "includeDiagnostics")) {
      payload.include_diagnostics = parseBooleanOption(options, "includeDiagnostics", true);
    }

    const replace = options.replace === true;
    const open = options.open === true;
    if (replace) payload.replace = true;
    if (open) payload.open = true;

    const attachPaths = listOptionValues(options, "attach");
    const uploadIds = listOptionValues(options, "uploadId");
    const inputUploadIds = Array.isArray(payload.attachments)
      ? payload.attachments
          .map((entry) => (typeof entry === "string" ? entry : entry?.upload_id))
          .filter(Boolean)
      : [];

    const uploadedMeta = [];
    for (const attachPath of attachPaths) {
      const uploaded = await uploadBugReportFileToHost({
        filePath: attachPath,
        replace,
        options,
        env,
        fetchFn,
      });
      if (uploaded?.upload?.upload_id) {
        uploadedMeta.push(uploaded.upload);
        uploadIds.push(uploaded.upload.upload_id);
      }
    }

    const combinedAttachments = [...new Set([...inputUploadIds, ...uploadIds])];
    if (combinedAttachments.length > 0 || replace || Array.isArray(payload.attachments)) {
      payload.attachments = combinedAttachments;
    }

    const { data } = await apiRequest({
      method: "PUT",
      path: "/bug-reports/draft",
      body: payload,
      options,
      env,
      fetchFn,
    });
    return {
      draft: data?.draft ?? null,
      delivery: data?.delivery || "saved",
      active_browser_tabs: data?.active_browser_tabs ?? 0,
      uploaded: uploadedMeta,
    };
  }
  if (action === "clear") {
    const dry = withDryRun("bug-report clear", options, {
      method: "DELETE",
      path: "/bug-reports/draft",
    });
    if (dry) return dry;
    const { data } = await apiRequest({
      method: "DELETE",
      path: "/bug-reports/draft",
      options,
      env,
      fetchFn,
    });
    return {
      cleared: Boolean(data?.cleared),
      removed_attachments: data?.removed_attachments ?? 0,
    };
  }
  fail(`unknown bug-report action: ${action || "(empty)"}`);
}

export async function runProductCli({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
  fetchFn = fetch,
  transport,
} = {}) {
  const { positionals, options } = parseCliArgv(argv);
  const module = positionals[0] || "";
  const action = positionals[1] || "";
  const rest = positionals.slice(2);
  const command = [module, action, ...rest].filter(Boolean).join(" ");
  try {
    explicitOrigin(options);
    if (!PRODUCT_CLI_MODULES.has(module)) {
      fail(`unknown command: ${module || "(empty)"}`);
    }
    if (options.help === true) {
      stdout.write(formatProductCliUsage(module));
      return 0;
    }
    if (!action) fail(`${module} action is required`);
    const result = await dispatchProductCommand({
      module,
      action,
      rest,
      options,
      env,
      fetchFn,
      transport,
    });
    writeOutput({ stdout, options, command, result });
    return 0;
  } catch (err) {
    writeError({ stderr, options, command, error: err });
    return err.exitCode || 1;
  }
}
