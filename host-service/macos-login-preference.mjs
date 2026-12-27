import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  canonicalPath,
  computeMacHostServiceLabel,
  computeMacLoginTriggerLabel,
  computeOpaqueHostId,
  ensurePrivateDir,
  getMacCoreLayoutPaths,
  readLocalHostIdFromConfigDir,
  resolveMacOsCoreRoot,
  writePrivateJsonAtomic,
} from "./macos-core-target.mjs";

// P879 Q9-1..Q9-5, Q9-11: Per-Host macOS login auto-start preference, strict
// duplicate-key JSON validation, conditional ETag/If-Match + Idempotency-Key
// concurrency control, two-role LaunchAgent trigger reconciliation, and legacy
// migration preservation.

export const MAC_LOGIN_STATE_SCHEMA = "oysterun.macos_login_preference.v1";
export const MAC_LOGIN_PUT_MAX_BYTES = 4096;
const IDEMPOTENCY_CACHE_LIMIT = 32;

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// Sanitize raw OS / filesystem errors (any POSIX errno, syscall diagnostics, or
// absolute/home filesystem paths) before returning them to P449 or inline Host
// Preferences UI (§04.4).
function containsRawOsErrorOrPath(text) {
  if (!isNonEmptyString(text)) return false;
  // Strip explicit http(s) URLs before checking for POSIX filesystem paths so
  // safe guide URLs never false-positive while any OS path is caught.
  const withoutUrls = text.replace(/\bhttps?:\/\/[^\s'"<>)]+/gi, " ");
  if (
    /\bE(?:ACCES|AGAIN|BADF|BUSY|DEADLK|EXIST|FAULT|FBIG|ILSEQ|INVAL|IO|ISDIR|LOOP|MFILE|MLINK|NAMETOOLONG|NFILE|NOENT|NOLCK|NOMEM|NOSPC|NOTDIR|NOTEMPTY|NOTSUP|OPNOTSUPP|PERM|PIPE|RANGE|ROFS|SPIPE|SRCH|STALE|TXTBSY|XDEV)\b/.test(
      withoutUrls
    ) ||
    /\bE[A-Z][A-Z0-9_]{1,15}\s*:/.test(withoutUrls)
  ) {
    return true;
  }
  if (
    /(?:^|[\s'"(=,:])(?:~\/|\/[A-Za-z0-9._-]+\/[A-Za-z0-9._~/@+-]*)/.test(withoutUrls) ||
    /(?:^|[\s'"(=,:])\/(?:Users|private|var|tmp|Library|Applications|opt|usr|Volumes|etc|System|Network|bin|sbin|dev|home|root|mnt|proc|sys)(?:\/|[\s'".,):;]|$)/.test(
      withoutUrls
    ) ||
    /[A-Za-z]:\\/.test(withoutUrls)
  ) {
    return true;
  }
  if (
    /\b(?:mkdir|open|unlink|rename|rmdir|chmod|chown|stat|lstat|realpath|symlink|readlink|writeFile|readFile|copyFile|scandir|fsync)\b\s*['"`~\/]/i.test(
      withoutUrls
    )
  ) {
    return true;
  }
  return false;
}

export function sanitizeMacLoginErrorMessage(
  err,
  fallback = "Saved preference, but macOS login registration could not be updated on this Mac."
) {
  const code = typeof err?.code === "string" ? err.code : "";
  const raw = typeof err === "string" ? err : typeof err?.message === "string" ? err.message : "";
  if (code === "launcher_binary_missing") {
    return "Saved preference, but the Oysterun background launcher is not installed on this Mac yet.";
  }
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return "Saved preference, but macOS did not allow updating Login Items on this Mac. Check folder permissions and try again.";
  }
  if (code === "EEXIST" || code === "ENOTDIR") {
    return "Saved preference, but the macOS LaunchAgents folder could not be prepared on this Mac.";
  }
  if (code === "ENOSPC") {
    return "Saved preference, but there is not enough free disk space to update macOS login registration.";
  }
  if (code === "ENOENT") {
    return "Saved preference, but a required macOS login registration file was not found on this Mac.";
  }
  // Unknown POSIX/filesystem error codes (e.g. EIO, EINVAL, EMFILE, ELOOP, EXDEV, ENAMETOOLONG)
  // or any raw filesystem path/syscall text must always degrade to the safe generic message.
  if ((/^E[A-Z][A-Z0-9_]{1,15}$/.test(code) || typeof err?.syscall === "string" || typeof err?.path === "string") || containsRawOsErrorOrPath(raw)) {
    return fallback;
  }
  return isNonEmptyString(raw) ? raw.trim() : fallback;
}

// Read real macOS boot UUID (kern.bootsessionuuid) and real Aqua GUI login session ID
// (launchctl print gui/<uid> asid or SECURITYSESSIONID) so CoreLauncher, App, and CLI
// stop share exact matching boot+GUI identity without hardcoded fallback constants (Finding 5).
export function readCurrentMacBootAndGuiSessionIds({ env = process.env, spawn = spawnSync } = {}) {
  let bootId = isNonEmptyString(env?.OYSTERUN_BOOT_ID) ? env.OYSTERUN_BOOT_ID.trim() : null;
  let guiSessionId = isNonEmptyString(env?.OYSTERUN_GUI_SESSION_ID)
    ? env.OYSTERUN_GUI_SESSION_ID.trim()
    : isNonEmptyString(env?.SECURITYSESSIONID)
      ? env.SECURITYSESSIONID.trim()
      : null;

  if (process.platform === "darwin") {
    if (!bootId) {
      const bootRes = spawn("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" });
      if (!bootRes.error && bootRes.status === 0 && isNonEmptyString(bootRes.stdout)) {
        bootId = bootRes.stdout.trim();
      }
    }
    if (!guiSessionId && typeof process.getuid === "function") {
      const uid = process.getuid();
      const guiRes = spawn("/bin/launchctl", ["print", `gui/${uid}`], { encoding: "utf8" });
      if (!guiRes.error && guiRes.status === 0) {
        const match = /\basid\s*=\s*([0-9]+)\b/.exec(String(guiRes.stdout || ""));
        if (match && match[1]) {
          guiSessionId = `asid:${match[1]}`;
        }
      }
    }
  }
  return { bootId, guiSessionId };
}

function resolveUnifiedLocalHostId(canonicalConfig, localHostId) {
  if (isNonEmptyString(localHostId)) return localHostId.trim();
  return readLocalHostIdFromConfigDir(canonicalConfig);
}

// Strict JSON parser that detects duplicate keys (including Unicode-escaped
// equivalents like "enabled" and "\u0065nabled") BEFORE object conversion (§04.2).
export function parseStrictMacLoginPutBody(rawText, { maxBytes = MAC_LOGIN_PUT_MAX_BYTES } = {}) {
  if (typeof rawText !== "string") {
    return { ok: false, status: 400, code: "invalid_json", error: "Request body must be a JSON object." };
  }
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    return { ok: false, status: 413, code: "payload_too_large", error: "Request body is too large." };
  }
  const s = rawText.trim();
  if (!s.startsWith("{") || !s.endsWith("}")) {
    return { ok: false, status: 400, code: "invalid_body", error: "Request body must be a JSON object with a single boolean enabled field." };
  }

  // Minimal strict RFC 8259 scanner for top-level object keys + values to catch duplicate keys.
  let i = 1;
  const n = s.length;
  const skipWs = () => {
    while (i < n && (s[i] === " " || s[i] === "\t" || s[i] === "\r" || s[i] === "\n")) i += 1;
  };
  const readJsonString = () => {
    if (s[i] !== '"') return null;
    const start = i;
    i += 1;
    while (i < n) {
      const ch = s[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        try {
          return JSON.parse(s.slice(start, i));
        } catch {
          return null;
        }
      }
      if (ch.charCodeAt(0) < 0x20) return null;
      i += 1;
    }
    return null;
  };

  const keys = [];
  let enabledValue = undefined;
  skipWs();
  if (s[i] === "}") {
    return { ok: false, status: 400, code: "missing_enabled", error: "enabled must be a boolean." };
  }
  while (i < n) {
    skipWs();
    const key = readJsonString();
    if (key === null) {
      return { ok: false, status: 400, code: "invalid_json", error: "Malformed JSON body." };
    }
    if (keys.includes(key)) {
      return { ok: false, status: 400, code: "duplicate_json_key", error: `Duplicate JSON key "${key}" is not allowed.` };
    }
    keys.push(key);
    skipWs();
    if (s[i] !== ":") {
      return { ok: false, status: 400, code: "invalid_json", error: "Malformed JSON body." };
    }
    i += 1;
    skipWs();
    if (s.startsWith("true", i)) {
      i += 4;
      if (key === "enabled") enabledValue = true;
    } else if (s.startsWith("false", i)) {
      i += 5;
      if (key === "enabled") enabledValue = false;
    } else {
      // Any non-boolean value for enabled or extra key fails closed after syntax check.
      try {
        JSON.parse(rawText);
      } catch {
        return { ok: false, status: 400, code: "invalid_json", error: "Malformed JSON body." };
      }
      if (key !== "enabled") {
        return { ok: false, status: 400, code: "unexpected_fields", error: `Unexpected field "${key}"; only boolean enabled is accepted.` };
      }
      return { ok: false, status: 400, code: "invalid_enabled_type", error: "enabled must be a boolean." };
    }
    skipWs();
    if (s[i] === ",") {
      i += 1;
      continue;
    }
    if (s[i] === "}") {
      i += 1;
      break;
    }
    return { ok: false, status: 400, code: "invalid_json", error: "Malformed JSON body." };
  }
  skipWs();
  if (i !== n) {
    return { ok: false, status: 400, code: "invalid_json", error: "Unexpected trailing characters in JSON body." };
  }
  // Confirm JSON.parse agrees 100%.
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, status: 400, code: "invalid_json", error: "Malformed JSON body." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, code: "invalid_body", error: "Request body must be a JSON object." };
  }
  const unexpected = keys.filter((k) => k !== "enabled");
  if (unexpected.length > 0) {
    return {
      ok: false,
      status: 400,
      code: "unexpected_fields",
      error: `Unexpected field(s): ${unexpected.join(", ")}; only boolean enabled is accepted.`,
    };
  }
  if (typeof enabledValue !== "boolean" || typeof parsed.enabled !== "boolean") {
    return { ok: false, status: 400, code: "invalid_enabled_type", error: "enabled must be a boolean." };
  }
  return { ok: true, enabled: enabledValue };
}

export function resolveMacLoginStatePath({ configDir, localHostId = null, coreRoot = null, env = process.env, uid = null } = {}) {
  const canonicalConfig = canonicalPath(resolve(configDir));
  const effectiveLocalHostId = resolveUnifiedLocalHostId(canonicalConfig, localHostId);
  const opaqueHostId = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId: effectiveLocalHostId });
  const effectiveCoreRoot = coreRoot || env?.OYSTERUN_MACOS_CORE_ROOT || null;
  if (effectiveCoreRoot && existsSync(resolve(effectiveCoreRoot))) {
    const layout = getMacCoreLayoutPaths(effectiveCoreRoot);
    return join(layout.hostsDir, opaqueHostId, "login.json");
  }
  return join(canonicalConfig, "state", "mac-login.json");
}

export function buildMacLoginEtag({ hostKey, installGeneration, revision }) {
  return `"maclogin:${hostKey}:${installGeneration}:${revision}"`;
}

export function isMacLoginSupported({ platform = process.platform, env = process.env } = {}) {
  if (env?.OYSTERUN_MAC_LOGIN_SUPPORTED_OVERRIDE === "1") return true;
  if (env?.OYSTERUN_MAC_LOGIN_SUPPORTED_OVERRIDE === "0") return false;
  return platform === "darwin";
}

// Q9-11: Preserve legacy login intent without inferring from running state or
// fabricating fresh-install default ON when legacy evidence is absent/contradictory.
export function classifyLegacyMacLoginIntent({
  servicePlistExists = false,
  serviceRunAtLoad = null,
  serviceDisabledOverride = null,
  existingLoginState = null,
} = {}) {
  if (existingLoginState && typeof existingLoginState.enabled === "boolean") {
    return {
      enabled: existingLoginState.enabled,
      source: existingLoginState.source || "user",
      indeterminate: false,
    };
  }
  if (serviceDisabledOverride === true) {
    return { enabled: false, source: "migrated_preserved", indeterminate: false };
  }
  if (servicePlistExists && serviceRunAtLoad === true && serviceDisabledOverride !== true) {
    return { enabled: true, source: "migrated_preserved", indeterminate: false };
  }
  if (servicePlistExists && serviceRunAtLoad === false) {
    return { enabled: false, source: "migrated_preserved", indeterminate: false };
  }
  return { enabled: null, source: "unknown_legacy", indeterminate: true };
}

export function readMacLoginState({
  configDir,
  localHostId = null,
  coreRoot = null,
  env = process.env,
  uid = null,
  serviceLabel = null,
} = {}) {
  const canonicalConfig = canonicalPath(resolve(configDir));
  const effectiveLocalHostId = resolveUnifiedLocalHostId(canonicalConfig, localHostId);
  const hostKey = computeOpaqueHostId({ uid, configDir: canonicalConfig, localHostId: effectiveLocalHostId });
  const statePath = resolveMacLoginStatePath({
    configDir: canonicalConfig,
    localHostId: effectiveLocalHostId,
    coreRoot,
    env,
    uid,
  });
  const resolvedServiceLabel =
    isNonEmptyString(serviceLabel)
      ? serviceLabel.trim()
      : computeMacHostServiceLabel({ configDir: canonicalConfig, localHostId: effectiveLocalHostId, env });
  const triggerLabel = computeMacLoginTriggerLabel(resolvedServiceLabel);

  if (existsSync(statePath)) {
    const raw = JSON.parse(readFileSync(statePath, "utf8"));
    if (raw && typeof raw === "object" && raw.schema === MAC_LOGIN_STATE_SCHEMA) {
      const revision = Number.isInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1;
      const installGeneration = isNonEmptyString(raw.install_generation)
        ? raw.install_generation
        : "gen-1";
      return {
        ...raw,
        host_key: hostKey,
        service_label: raw.service_label || resolvedServiceLabel,
        trigger_label: raw.trigger_label || triggerLabel,
        install_generation: installGeneration,
        revision,
        etag: buildMacLoginEtag({ hostKey, installGeneration, revision }),
        service_installed: raw.service_installed !== false,
        idempotency_cache: Array.isArray(raw.idempotency_cache) ? raw.idempotency_cache : [],
        state_path: statePath,
      };
    }
  }

  // Missing state file: check if this is an already-initialized legacy Host vs fresh install.
  // Use a deterministic initial install_generation until the first persisted write so
  // read-before-write If-Match conditional PUTs match the exact ETag returned by GET.
  const hasExistingConfig =
    existsSync(join(canonicalConfig, "config", "host.json")) ||
    existsSync(join(canonicalConfig, "config.json"));
  const installGeneration = "initial";
  return {
    schema: MAC_LOGIN_STATE_SCHEMA,
    host_key: hostKey,
    service_label: resolvedServiceLabel,
    trigger_label: triggerLabel,
    install_generation: installGeneration,
    // Q9-2 vs Q9-11: fresh install defaults ON; existing legacy install without
    // recorded field stays indeterminate (null) instead of assuming ON.
    enabled: hasExistingConfig ? null : true,
    source: hasExistingConfig ? "unknown_legacy" : "fresh",
    revision: 1,
    etag: buildMacLoginEtag({ hostKey, installGeneration, revision: 1 }),
    service_installed: true,
    manual_stop_record: null,
    last_login_claim: null,
    pending_op: null,
    idempotency_cache: [],
    updated_at: null,
    state_path: statePath,
  };
}

export function initializeFreshMacLoginPreference({
  configDir,
  localHostId = null,
  coreRoot = null,
  env = process.env,
  uid = null,
  serviceLabel = null,
  forceFresh = false,
} = {}) {
  const existing = readMacLoginState({ configDir, localHostId, coreRoot, env, uid, serviceLabel });
  if (existsSync(existing.state_path)) {
    // Q9-2: Adding a second entry, updating, or repairing NEVER resets an existing choice.
    return existing;
  }
  if (!forceFresh && existing.source === "unknown_legacy") {
    return existing;
  }
  const next = {
    ...existing,
    enabled: true,
    source: "fresh",
    service_installed: true,
    updated_at: new Date().toISOString(),
  };
  const { state_path, ...persisted } = next;
  writePrivateJsonAtomic(state_path, persisted);
  return next;
}

// Q9-11: Persist verified legacy login intent from existing LaunchAgent / disabled state
// without guessing ON from running status or overwriting any existing login.json.
export function migrateLegacyMacLoginPreference({
  configDir,
  localHostId = null,
  coreRoot = null,
  homeDir = null,
  env = process.env,
  uid = null,
  serviceLabel = null,
  spawn = spawnSync,
} = {}) {
  const existing = readMacLoginState({ configDir, localHostId, coreRoot, env, uid, serviceLabel });
  if (existsSync(existing.state_path)) {
    return existing;
  }
  const launchAgentsDir = defaultLaunchAgentsDir({ homeDir, env });
  const legacyPlistPath = join(launchAgentsDir, `${existing.service_label}.plist`);
  const servicePlistExists = existsSync(legacyPlistPath);
  let serviceRunAtLoad = null;
  if (servicePlistExists) {
    try {
      const content = readFileSync(legacyPlistPath, "utf8");
      if (/<key>RunAtLoad<\/key>\s*<true\s*\/>/i.test(content)) serviceRunAtLoad = true;
      else if (/<key>RunAtLoad<\/key>\s*<false\s*\/>/i.test(content)) serviceRunAtLoad = false;
    } catch {
      serviceRunAtLoad = null;
    }
  }
  let serviceDisabledOverride = null;
  if (process.platform === "darwin" && env?.OYSTERUN_DISABLE_LIVE_LAUNCHCTL !== "1" && typeof process.getuid === "function") {
    const res = spawn("/bin/launchctl", ["print-disabled", `gui/${process.getuid()}`], { encoding: "utf8" });
    if (!res.error && res.status === 0) {
      const escaped = existing.service_label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = new RegExp(`"${escaped}"\\s*=>\\s*(disabled|enabled|true|false)`, "i").exec(String(res.stdout || ""));
      if (m) {
        serviceDisabledOverride = m[1].toLowerCase() === "disabled" || m[1].toLowerCase() === "true";
      }
    }
  }
  const classified = classifyLegacyMacLoginIntent({
    servicePlistExists,
    serviceRunAtLoad,
    serviceDisabledOverride,
    existingLoginState: null,
  });
  const next = {
    ...existing,
    enabled: classified.enabled,
    source: classified.source,
    updated_at: new Date().toISOString(),
  };
  if (!classified.indeterminate) {
    const { state_path, ...persisted } = next;
    writePrivateJsonAtomic(state_path, persisted);
  }
  return next;
}

// Q9-3: Manual Stop records current-login-session stop intent ONLY — NEVER disables
// next-login auto-start preference. Automatically binds unified localHostId and real
// OS boot UUID + Aqua GUI login session ID when not explicitly provided.
export function recordManualHostStop({
  configDir,
  localHostId = null,
  coreRoot = null,
  env = process.env,
  uid = null,
  bootId = null,
  guiSessionId = null,
  spawn = spawnSync,
} = {}) {
  const state = readMacLoginState({ configDir, localHostId, coreRoot, env, uid });
  const observedIds =
    !isNonEmptyString(bootId) || !isNonEmptyString(guiSessionId)
      ? readCurrentMacBootAndGuiSessionIds({ env, spawn })
      : { bootId: null, guiSessionId: null };
  const resolvedBootId = isNonEmptyString(bootId) ? bootId.trim() : observedIds.bootId;
  const resolvedGuiSessionId = isNonEmptyString(guiSessionId)
    ? guiSessionId.trim()
    : observedIds.guiSessionId;
  const next = {
    ...state,
    manual_stop_record: {
      stopped_at: new Date().toISOString(),
      boot_id: resolvedBootId || null,
      gui_session_id: resolvedGuiSessionId || null,
    },
    updated_at: new Date().toISOString(),
  };
  const { state_path, ...persisted } = next;
  writePrivateJsonAtomic(state_path, persisted);
  return next;
}

export function clearManualHostStop({
  configDir,
  localHostId = null,
  coreRoot = null,
  env = process.env,
  uid = null,
} = {}) {
  const state = readMacLoginState({ configDir, localHostId, coreRoot, env, uid });
  if (!state.manual_stop_record) return state;
  const next = {
    ...state,
    manual_stop_record: null,
    updated_at: new Date().toISOString(),
  };
  const { state_path, ...persisted } = next;
  writePrivateJsonAtomic(state_path, persisted);
  return next;
}

// Marks service uninstalled so next login will NOT recreate or start the service (§03.4, §09.2).
export function markMacLoginServiceInstalled({
  configDir,
  localHostId = null,
  coreRoot = null,
  env = process.env,
  uid = null,
  installed,
} = {}) {
  const state = readMacLoginState({ configDir, localHostId, coreRoot, env, uid });
  const next = {
    ...state,
    service_installed: Boolean(installed),
    updated_at: new Date().toISOString(),
  };
  const { state_path, ...persisted } = next;
  writePrivateJsonAtomic(state_path, persisted);
  return next;
}

// Evaluates whether a macOS GUI login trigger event should start Core + attach menu bar once (§03.2, Q9-3, Q9-5).
export function claimMacLoginStartupEvent({
  configDir,
  localHostId = null,
  coreRoot = null,
  env = process.env,
  uid = null,
  bootId,
  guiSessionId,
  approval = "approved",
} = {}) {
  const state = readMacLoginState({ configDir, localHostId, coreRoot, env, uid });
  if (!state.service_installed) {
    return { shouldStart: false, reason: "service_uninstalled", state };
  }
  if (state.enabled !== true) {
    return { shouldStart: false, reason: state.enabled === false ? "preference_disabled" : "preference_indeterminate", state };
  }
  if (approval !== "approved") {
    return { shouldStart: false, reason: `approval_${approval}`, state };
  }
  // Suppress if manually stopped during THIS exact login session (delayed login retry).
  if (
    state.manual_stop_record &&
    state.manual_stop_record.gui_session_id &&
    guiSessionId &&
    state.manual_stop_record.gui_session_id === guiSessionId &&
    (!state.manual_stop_record.boot_id || !bootId || state.manual_stop_record.boot_id === bootId)
  ) {
    return { shouldStart: false, reason: "manual_stop_same_session", state };
  }
  // Dedupe: already claimed for this (bootId, guiSessionId).
  if (
    state.last_login_claim &&
    state.last_login_claim.gui_session_id === guiSessionId &&
    state.last_login_claim.boot_id === bootId
  ) {
    return { shouldStart: false, reason: "already_claimed_session", state };
  }
  const next = {
    ...state,
    // New login session clears any prior-session manual stop intent (Q9-3).
    manual_stop_record: null,
    last_login_claim: {
      boot_id: bootId || null,
      gui_session_id: guiSessionId || null,
      claimed_at: new Date().toISOString(),
    },
    updated_at: new Date().toISOString(),
  };
  const { state_path, ...persisted } = next;
  writePrivateJsonAtomic(state_path, persisted);
  return { shouldStart: true, reason: "claimed_new_login", state: next };
}

function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

// Two-role LaunchAgent plist renderers (§03.2):
// 1. Execution service: RunAtLoad=false, KeepAlive=false (never resurrected after Stop; never restarted when toggling login).
// 2. Login trigger: RunAtLoad=true, KeepAlive=false, LimitLoadToSessionType=Aqua (only present when enabled=true).
export function renderMacExecutionServicePlist({
  serviceLabel,
  launcherBin,
  configDir,
  logPath,
  env = {},
} = {}) {
  const envEntries = Object.entries({
    OYSTERUN_CONFIG_DIR: configDir,
    ...env,
  })
    .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(serviceLabel)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(launcherBin)}</string>
    <string>run-host</string>
    <string>--config-dir</string>
    <string>${xmlEscape(configDir)}</string>
  </array>
  <key>RunAtLoad</key>
  <false/>
  <key>KeepAlive</key>
  <false/>
  <key>EnvironmentVariables</key>
  <dict>
${envEntries}
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
</dict>
</plist>
`;
}

export function renderMacLoginTriggerPlist({
  triggerLabel,
  launcherBin,
  configDir,
  hostKey,
  logPath,
} = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(triggerLabel)}</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(launcherBin)}</string>
    <string>login-trigger</string>
    <string>--config-dir</string>
    <string>${xmlEscape(configDir)}</string>
    <string>--host-key</string>
    <string>${xmlEscape(hostKey)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
</dict>
</plist>
`;
}

function defaultLaunchAgentsDir({ homeDir = null, env = process.env } = {}) {
  if (isNonEmptyString(env?.OYSTERUN_MAC_LAUNCH_AGENTS_DIR)) {
    return resolve(env.OYSTERUN_MAC_LAUNCH_AGENTS_DIR.trim());
  }
  return join(isNonEmptyString(homeDir) ? resolve(homeDir) : homedir(), "Library", "LaunchAgents");
}

// Separate observation of OS registration & approval status (§03.3, Q9-2, Q9-4).
export function observeMacLoginSystemState({
  state,
  homeDir = null,
  env = process.env,
  spawn = spawnSync,
  systemAdapter = null,
} = {}) {
  if (typeof systemAdapter?.observe === "function") {
    return systemAdapter.observe(state);
  }
  const launchAgentsDir = defaultLaunchAgentsDir({ homeDir, env });
  const triggerPlistPath = join(launchAgentsDir, `${state.trigger_label}.plist`);
  const triggerPlistExists = existsSync(triggerPlistPath);

  if (process.platform !== "darwin") {
    return {
      registration: triggerPlistExists ? "registered" : "not_registered",
      approval: "unknown",
      effective: "unknown",
      reason: "non_macos_platform",
      observed_generation: Date.now(),
    };
  }

  let disabledOverride = null;
  if (env?.OYSTERUN_DISABLE_LIVE_LAUNCHCTL !== "1") {
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    if (uid !== null) {
      const res = spawn("/bin/launchctl", ["print-disabled", `gui/${uid}`], { encoding: "utf8" });
      if (!res.error && res.status === 0) {
        const out = String(res.stdout || "");
        const escaped = state.trigger_label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const m = new RegExp(`"${escaped}"\\s*=>\\s*(disabled|enabled|true|false)`, "i").exec(out);
        if (m) {
          disabledOverride = m[1].toLowerCase() === "disabled" || m[1].toLowerCase() === "true";
        }
      }
    }
  }

  const registration = triggerPlistExists ? "registered" : "not_registered";
  let approval = "unknown";
  let effective = "unknown";
  let reason = null;

  if (disabledOverride === true) {
    approval = "denied";
    effective = "denied";
    reason = "macos_background_item_disabled";
  } else if (state.enabled === false) {
    approval = triggerPlistExists ? "unknown" : "approved";
    effective = triggerPlistExists ? "unknown" : "inactive";
    reason = triggerPlistExists ? "trigger_still_present" : null;
  } else if (state.enabled === true) {
    if (!state.service_installed) {
      approval = "approved";
      effective = "inactive";
      reason = "service_not_installed";
    } else if (triggerPlistExists) {
      approval = disabledOverride === false ? "approved" : "unknown";
      effective = disabledOverride === false ? "active" : "pending_approval";
      reason = disabledOverride === false ? null : "macos_approval_unverified";
    } else {
      approval = "unknown";
      effective = "inactive";
      reason = "trigger_not_registered";
    }
  } else {
    reason = "legacy_preference_indeterminate";
  }

  return {
    registration,
    approval,
    effective,
    reason,
    observed_generation: Date.now(),
  };
}

// Reconcile BOTH LaunchAgent roles (§03.2, Finding 4):
// 1. Execution service plist (RunAtLoad=false, KeepAlive=false) referencing verified launcherBin
// 2. Login trigger plist (Aqua, RunAtLoad=true, KeepAlive=false) ONLY when enabled=true & launcher exists
// Refuses to write broken plists referencing a non-existent launcher executable (prevents launchd exit 78).
export function reconcileMacLoginAgents({
  state,
  configDir,
  coreRoot = null,
  homeDir = null,
  env = process.env,
  systemAdapter = null,
} = {}) {
  if (typeof systemAdapter?.apply === "function") {
    return systemAdapter.apply(state);
  }
  const launchAgentsDir = defaultLaunchAgentsDir({ homeDir, env });
  const executionPlistPath = join(launchAgentsDir, `${state.service_label}.plist`);
  const triggerPlistPath = join(launchAgentsDir, `${state.trigger_label}.plist`);
  const canonicalConfig = canonicalPath(resolve(configDir));
  const effectiveCoreRoot = resolveMacOsCoreRoot({ homeDir, coreRoot, env, allowRoot: true });
  const launcherBin = getMacCoreLayoutPaths(effectiveCoreRoot).launcherBin;

  const launcherExecutableExists = (() => {
    if (!existsSync(launcherBin)) return false;
    try {
      accessSync(launcherBin, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  })();

  if (state.service_installed === false) {
    if (existsSync(triggerPlistPath)) rmSync(triggerPlistPath, { force: true });
    if (existsSync(executionPlistPath)) rmSync(executionPlistPath, { force: true });
    return { applied: true, executionPlistPath, triggerPlistPath, error: null };
  }

  if (state.enabled === true) {
    if (!launcherExecutableExists) {
      return {
        applied: false,
        code: "launcher_binary_missing",
        executionPlistPath,
        triggerPlistPath,
        error: "Saved preference, but the Oysterun background launcher is not installed on this Mac yet.",
      };
    }
    ensurePrivateDir(launchAgentsDir);
    const execLogPath = join(canonicalConfig, "logs", "oysterun-host-service.log");
    const triggerLogPath = join(canonicalConfig, "logs", "oysterun-login-trigger.log");
    const executionPlist = renderMacExecutionServicePlist({
      serviceLabel: state.service_label,
      launcherBin,
      configDir: canonicalConfig,
      logPath: execLogPath,
      env: { OYSTERUN_MACOS_CORE_ROOT: effectiveCoreRoot },
    });
    const triggerPlist = renderMacLoginTriggerPlist({
      triggerLabel: state.trigger_label,
      launcherBin,
      configDir: canonicalConfig,
      hostKey: state.host_key,
      logPath: triggerLogPath,
    });
    writeFileSync(executionPlistPath, executionPlist, { mode: 0o600 });
    writeFileSync(triggerPlistPath, triggerPlist, { mode: 0o600 });
    return { applied: true, executionPlistPath, triggerPlistPath, error: null };
  }

  // Disabled: remove ONLY login trigger plist; keep execution plist (and running Core!) intact.
  if (existsSync(triggerPlistPath)) {
    rmSync(triggerPlistPath, { force: true });
  }
  if (launcherExecutableExists && !existsSync(executionPlistPath)) {
    ensurePrivateDir(launchAgentsDir);
    const execLogPath = join(canonicalConfig, "logs", "oysterun-host-service.log");
    const executionPlist = renderMacExecutionServicePlist({
      serviceLabel: state.service_label,
      launcherBin,
      configDir: canonicalConfig,
      logPath: execLogPath,
      env: { OYSTERUN_MACOS_CORE_ROOT: effectiveCoreRoot },
    });
    writeFileSync(executionPlistPath, executionPlist, { mode: 0o600 });
  }
  return { applied: true, executionPlistPath, triggerPlistPath, error: null };
}

export function reconcileMacLoginTrigger(options = {}) {
  return reconcileMacLoginAgents(options);
}

export function buildMacLoginApiPayload({
  state,
  observation,
  running = true,
  saved = true,
  reconcileError = null,
} = {}) {
  return {
    host_key: state.host_key,
    enabled: state.enabled,
    source: state.source,
    revision: state.revision,
    etag: state.etag,
    service_installed: state.service_installed,
    registration: observation.registration,
    approval: observation.approval,
    effective: reconcileError ? "unknown" : observation.effective,
    reason: reconcileError ? reconcileError.code || "system_reconcile_failed" : observation.reason,
    observed_generation: observation.observed_generation,
    host_running: Boolean(running),
    saved: Boolean(saved),
    ...(reconcileError ? { warning: reconcileError.message } : {}),
  };
}

// Complete atomic conditional PUT handler (§04.2):
// - Validates strict single-field boolean body (zero duplicate keys / extra fields)
// - Validates Idempotency-Key (returns cached response on identical retry, 409 on conflicting value)
// - Validates If-Match against current ETag (412 Precondition Failed with fresh readback on stale revision)
// - Persists state atomically, then reconciles ONLY login trigger (NEVER restarts active Core!)
// - On OS registration failure: keeps saved=true with explicit reason/warning, NEVER reverts to old value
//   and NEVER falsely claims effective=active!
export function applyMacLoginPreferenceUpdate({
  configDir,
  localHostId = null,
  coreRoot = null,
  homeDir = null,
  env = process.env,
  uid = null,
  rawBody,
  ifMatch = null,
  idempotencyKey = null,
  running = true,
  systemAdapter = null,
} = {}) {
  if (!isMacLoginSupported({ env })) {
    return {
      status: 400,
      body: {
        error: "Mac login auto-start is only supported on macOS Hosts.",
        code: "mac_login_unsupported",
      },
    };
  }

  const parsed = parseStrictMacLoginPutBody(rawBody);
  if (!parsed.ok) {
    return { status: parsed.status, body: { error: parsed.error, code: parsed.code } };
  }

  const current = readMacLoginState({ configDir, localHostId, coreRoot, env, uid });
  const cleanIdemKey = isNonEmptyString(idempotencyKey) ? idempotencyKey.trim().slice(0, 128) : null;

  // Check idempotency cache BEFORE If-Match so retries after lost responses succeed cleanly!
  if (cleanIdemKey) {
    const existingHit = current.idempotency_cache.find((entry) => entry.key === cleanIdemKey);
    if (existingHit) {
      if (existingHit.enabled !== parsed.enabled) {
        return {
          status: 409,
          body: {
            error: "Idempotency-Key was already used with a different enabled value.",
            code: "idempotency_key_conflict",
          },
        };
      }
      const freshObs = observeMacLoginSystemState({ state: current, homeDir, env, systemAdapter });
      return {
        status: 200,
        etag: current.etag,
        body: {
          ...buildMacLoginApiPayload({ state: current, observation: freshObs, running, saved: true }),
          idempotent_replay: true,
        },
      };
    }
  }

  if (isNonEmptyString(ifMatch)) {
    const expected = ifMatch.trim();
    if (expected !== "*" && expected !== current.etag) {
      const freshObs = observeMacLoginSystemState({ state: current, homeDir, env, systemAdapter });
      return {
        status: 412,
        etag: current.etag,
        body: {
          error: "Mac login preference changed on another client; reloaded latest state.",
          code: "mac_login_revision_conflict",
          current: buildMacLoginApiPayload({ state: current, observation: freshObs, running, saved: false }),
        },
      };
    }
  }

  const nextRevision = current.enabled === parsed.enabled ? current.revision : current.revision + 1;
  const nextEtag = buildMacLoginEtag({
    hostKey: current.host_key,
    installGeneration: current.install_generation,
    revision: nextRevision,
  });

  const cacheEntries = cleanIdemKey
    ? [
        ...current.idempotency_cache.filter((e) => e.key !== cleanIdemKey),
        { key: cleanIdemKey, enabled: parsed.enabled, revision: nextRevision, recorded_at: new Date().toISOString() },
      ].slice(-IDEMPOTENCY_CACHE_LIMIT)
    : current.idempotency_cache;

  const nextState = {
    ...current,
    enabled: parsed.enabled,
    source: "user",
    revision: nextRevision,
    etag: nextEtag,
    pending_op: null,
    idempotency_cache: cacheEntries,
    updated_at: new Date().toISOString(),
  };

  // Persist preference atomically BEFORE OS trigger reconciliation.
  const { state_path, ...persisted } = nextState;
  writePrivateJsonAtomic(state_path, persisted);

  let reconcileError = null;
  try {
    const rec = reconcileMacLoginAgents({
      state: nextState,
      configDir,
      coreRoot,
      homeDir,
      env,
      systemAdapter,
    });
    if (rec && rec.applied === false) {
      reconcileError = {
        code: rec.code || "system_reconcile_failed",
        message: sanitizeMacLoginErrorMessage(
          { code: rec.code, message: rec.error },
          "Saved preference, but macOS login registration could not be updated."
        ),
      };
    }
  } catch (err) {
    reconcileError = {
      code: err?.code || "system_reconcile_failed",
      message: sanitizeMacLoginErrorMessage(
        err,
        "Saved preference, but macOS login registration failed."
      ),
    };
  }

  const observation = observeMacLoginSystemState({ state: nextState, homeDir, env, systemAdapter });
  return {
    status: 200,
    etag: nextState.etag,
    body: buildMacLoginApiPayload({
      state: nextState,
      observation,
      running,
      saved: true,
      reconcileError,
    }),
  };
}
