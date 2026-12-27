// P494 item 2: on Linux with systemd, a user-level boot item starts the
// production Host once at boot through the same start lifecycle as
// `oysterun service:start`. The pid-file supervisor and every service:* command
// stay unchanged; the item only runs tool_scripts/start_oysterun.sh at boot.
// It needs systemd user linger so the user manager runs without a login.
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { writeAtomicJsonFile, writeAtomicTextFile } from "./atomic-file.mjs";
import { serviceDefinitionLaunchPathEntries } from "./service-definition-migration.mjs";

export const BOOT_UNIT_NAME = "oysterun-host.service";
const MANAGED_MARKER = "# Managed by Oysterun (P494). Starts the Oysterun Host once at boot.";

export const BOOT_AUTOSTART_STATES = Object.freeze(["enabled", "linger_required", "not_installed", "unsupported"]);

export function bootAutostartPaths({ homeDir = homedir() } = {}) {
  const unitDir = join(homeDir, ".config", "systemd", "user");
  return {
    unitDir,
    unitPath: join(unitDir, BOOT_UNIT_NAME),
    wantsPath: join(unitDir, "default.target.wants", BOOT_UNIT_NAME),
  };
}

// The systemd booted-system check (sd_booted) and the linger flag are files;
// reading them needs no bus or session.
export function systemdAvailable({ systemdRunDir = "/run/systemd/system" } = {}) {
  return existsSync(systemdRunDir);
}

export function lingerEnabled({ userName = userInfo().username, lingerDir = "/var/lib/systemd/linger" } = {}) {
  return existsSync(join(lingerDir, userName));
}

export function lingerCommand(userName = userInfo().username) {
  return `sudo loginctl enable-linger ${userName}`;
}

function assertSingleLineUnitValue(value, label) {
  if (typeof value !== "string" || !value || /[\n\r\0]/.test(value)) {
    throw new Error(`Boot item ${label} is missing or not a single line.`);
  }
  return value;
}

function unitValue(value, label) {
  return assertSingleLineUnitValue(value, label).replace(/%/g, "%%");
}

function quotedAssignment(name, value) {
  const escaped = unitValue(value, name).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `Environment="${name}=${escaped}"`;
}

const ROLLBACK_COMPAT_UNIT_ENV_KEYS = Object.freeze(["OYSTERUN_TMUX_COMMAND", "TERMINFO_DIRS"]);

function validateBootUnitCompatOverrides(environmentOverrides) {
  if (!environmentOverrides || typeof environmentOverrides !== "object") return [];
  const entries = [];
  for (const [key, value] of Object.entries(environmentOverrides)) {
    if (value === null || value === undefined || value === "") continue;
    if (!ROLLBACK_COMPAT_UNIT_ENV_KEYS.includes(key)) {
      throw new Error(`Boot item rollback environment key is not permitted: ${key}`);
    }
    if (key === "OYSTERUN_TMUX_COMMAND" && !isAbsolute(String(value))) {
      throw new Error("Boot item OYSTERUN_TMUX_COMMAND must be an absolute path.");
    }
    // Validate raw value once; escape `%` -> `%%` strictly once at serialization inside quotedAssignment().
    entries.push([key, assertSingleLineUnitValue(String(value), key)]);
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

export function renderBootUnit({
  nodeBin,
  packageRoot,
  configDir,
  homeDir = homedir(),
  bashPath = "/bin/bash",
  environmentOverrides = null,
}) {
  for (const [label, value] of Object.entries({ nodeBin, packageRoot, configDir, homeDir, bashPath })) {
    if (typeof value !== "string" || !isAbsolute(value)) throw new Error(`Boot item ${label} must be an absolute path.`);
  }
  // P758: like the macOS LaunchAgent (P659), the item records only Oysterun-owned
  // folders: the Node's folder and the fixed system folders. Provider folders are
  // resolved at every Host launch, so moving a provider never leaves a stale PATH here.
  const launchPath = serviceDefinitionLaunchPathEntries(nodeBin).join(":");
  const startScript = join(packageRoot, "tool_scripts", "start_oysterun.sh");
  const compatLines = validateBootUnitCompatOverrides(environmentOverrides).map(([k, v]) =>
    quotedAssignment(k, v)
  );
  return [
    MANAGED_MARKER,
    "# The Host keeps its own pid-file supervisor; oysterun service:* commands manage it as before.",
    "[Unit]",
    "Description=Oysterun Host (start at boot)",
    // Without linger the user manager starts at the first login instead of at
    // boot; the item must not start the Host then (start at boot not enabled).
    "ConditionPathExists=/var/lib/systemd/linger/%u",
    "",
    "[Service]",
    "Type=oneshot",
    "RemainAfterExit=yes",
    // The started Host is a detached pid-file process; stopping this unit must
    // not stop it, so `oysterun service:*` stays its only lifecycle owner.
    "KillMode=process",
    "TimeoutStartSec=600",
    quotedAssignment("HOME", homeDir),
    quotedAssignment("OYSTERUN_CONFIG_DIR", configDir),
    quotedAssignment("OYSTERUN_STACK", "production"),
    quotedAssignment("OYSTERUN_NODE_BIN", nodeBin),
    quotedAssignment("OYSTERUN_BOOTSTRAP_NODE_BIN", nodeBin),
    quotedAssignment("PATH", launchPath),
    ...compatLines,
    // start_oysterun.sh, not `oysterun service:start`: the same start lifecycle
    // without printing a login QR into the journal.
    `ExecStart=${unitValue(bashPath, "bash")} ${unitValue(startScript, "start script")} --stack production`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

// P881 fix-r3: propagate Host-internal rollback tmux compatibility into an
// existing Oysterun-managed systemd user unit without touching PATH or foreign units.
export function applyRollbackEnvironmentOverridesToBootUnit({
  homeDir = homedir(),
  environmentOverrides = null,
  run = defaultRun,
} = {}) {
  const entries = validateBootUnitCompatOverrides(environmentOverrides);
  if (entries.length === 0) return { applied: false, reason: "no_overrides" };
  const paths = bootAutostartPaths({ homeDir });
  if (!existsSync(paths.unitPath)) return { applied: false, reason: "not_installed" };
  const current = readFileSync(paths.unitPath, "utf8");
  if (!current.startsWith(MANAGED_MARKER)) return { applied: false, reason: "foreign" };

  const lines = current.split("\n");
  const overrideMap = new Map(entries);
  const filtered = lines.filter((line) => {
    for (const key of overrideMap.keys()) {
      if (line.startsWith(`Environment="${key}=`) || line.startsWith(`Environment=${key}=`)) {
        return false;
      }
    }
    return true;
  });
  const insertAt = filtered.findIndex((line) => line.startsWith("ExecStart="));
  if (insertAt < 0) {
    throw new Error(`Managed boot unit ${paths.unitPath} is missing ExecStart=`);
  }
  const insertedLines = entries.map(([k, v]) => quotedAssignment(k, v));
  filtered.splice(insertAt, 0, ...insertedLines);
  const updated = filtered.join("\n");
  const changed = writeUnitFiles(updated, paths, { enable: false });
  if (changed && typeof run === "function") {
    try {
      reloadUserManager(run);
    } catch {
      /* daemon-reload best-effort when user bus is unavailable */
    }
  }
  return {
    applied: true,
    changed,
    unitPath: paths.unitPath,
    appliedKeys: entries.map(([k]) => k),
  };
}

export function bootAutostartStatus({
  platform = process.platform,
  homeDir = homedir(),
  userName = userInfo().username,
  systemdRunDir,
  lingerDir,
} = {}) {
  if (platform !== "linux") return null;
  if (!systemdAvailable({ systemdRunDir })) return "unsupported";
  const { unitPath, wantsPath } = bootAutostartPaths({ homeDir });
  if (!existsSync(unitPath) || !readFileSync(unitPath, "utf8").startsWith(MANAGED_MARKER)) return "not_installed";
  if (!isWantsLink(wantsPath, unitPath)) return "not_installed";
  return lingerEnabled({ userName, lingerDir }) ? "enabled" : "linger_required";
}

export function bootAutostartMessage(state, userName = userInfo().username) {
  switch (state) {
    case "enabled":
      return "Start at boot: enabled. The Host starts by itself after this server restarts.";
    case "linger_required":
      return `Start at boot: not enabled yet. Run this once, then the Host starts by itself after a restart:\n  ${lingerCommand(userName)}`;
    case "not_installed":
      return "Start at boot: not set up. Run Setup again (or the installer with --reinstall) to set it up.";
    case "unsupported":
      return "Start at boot: this system does not support it (no systemd). After a restart, run: oysterun service:start";
    default:
      throw new Error(`Unknown boot start state: ${state}`);
  }
}

// P494-B: one sentence for the update result. The web overlay joins result
// lines into one paragraph, so the command sits inside the sentence instead of
// ending it. Only states that need the user are reported.
export function bootAutostartUpdateNotice(state, userName = userInfo().username) {
  if (state === "linger_required") {
    return `Start at boot is not enabled yet: run ${lingerCommand(userName)} once on this server, then the Host starts by itself after a restart.`;
  }
  if (state === "unsupported") {
    return "Start at boot is not supported on this system (no systemd), so run oysterun service:start after each restart of this server.";
  }
  return null;
}

function isWantsLink(wantsPath, unitPath) {
  try {
    return lstatSync(wantsPath).isSymbolicLink() && readlinkSync(wantsPath) === unitPath;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function reloadUserManager(run) {
  // Boot reads the files directly; a reload only refreshes an already running
  // user manager. Without a user bus there is nothing to reload.
  run("systemctl", ["--user", "daemon-reload"]);
}

const defaultRun = (command, args) =>
  spawnSync(command, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 15000 });

// `enable` (Setup, first creation) also creates the default.target link; a
// refresh rewrites only the unit text, so an item the user disabled stays off.
function writeUnitFiles(unit, paths, { enable }) {
  mkdirSync(dirname(paths.wantsPath), { recursive: true });
  const current = existsSync(paths.unitPath) ? readFileSync(paths.unitPath, "utf8") : null;
  if (current !== null && !current.startsWith(MANAGED_MARKER)) {
    throw new Error(`${paths.unitPath} exists and is not managed by Oysterun; it was left unchanged.`);
  }
  const changed = current !== unit;
  if (changed) writeAtomicTextFile(paths.unitPath, unit, "utf8", { mode: 0o600 });
  if (enable && !isWantsLink(paths.wantsPath, paths.unitPath)) {
    rmSync(paths.wantsPath, { force: true });
    symlinkSync(paths.unitPath, paths.wantsPath);
    return true;
  }
  return changed;
}

// P494-B: the durable record that this Host's boot item was set up once (by
// Setup, by the first start after an update to this release, or found already
// installed). Without it the first start creates the item; with it a start
// never creates one again, so an item the user removed stays removed. It lives
// in the Host config folder and goes away only with a complete uninstall.
export function bootAutostartRecordPath(configDir) {
  return join(configDir, "state", "installation", "linux-boot-autostart.json");
}

function writeRecord(configDir, createdBy) {
  writeAtomicJsonFile(bootAutostartRecordPath(configDir), {
    schema: "oysterun.linux_boot_autostart_record.v1",
    created_by: createdBy,
    recorded_at: new Date().toISOString(),
  });
}

function createBootAutostart(options, homeDir, { run, userName, systemdRunDir, lingerDir }) {
  const paths = bootAutostartPaths({ homeDir });
  if (writeUnitFiles(renderBootUnit({ ...options, homeDir }), paths, { enable: true })) reloadUserManager(run);
  if (!lingerEnabled({ userName, lingerDir })) run("loginctl", ["--no-ask-password", "enable-linger"]);
  return bootAutostartStatus({ platform: "linux", homeDir, userName, systemdRunDir, lingerDir });
}

// Setup and `oysterun service:install`: write the boot item and try to turn on
// linger as this user. When the system does not allow it, the state stays
// linger_required and the caller shows the exact one-time command.
export function installBootAutostart(options, { run = defaultRun, userName = userInfo().username, systemdRunDir, lingerDir } = {}) {
  const homeDir = options.homeDir ?? homedir();
  if (!systemdAvailable({ systemdRunDir })) return "unsupported";
  const state = createBootAutostart(options, homeDir, { run, userName, systemdRunDir, lingerDir });
  writeRecord(options.configDir, "setup");
  return state;
}

// Every production Host start (an update ends with one):
// - no record and no item (a Host set up before this release, first update):
//   create it exactly like Setup, then record that;
// - an item Oysterun wrote: rewrite its text for the install that is starting,
//   never re-enable it or linger;
// - recorded but no item (the user removed it): leave it removed;
// - a unit of the same name Oysterun did not write: leave it alone.
export function ensureBootAutostartOnStart(options, { run = defaultRun, userName = userInfo().username, systemdRunDir, lingerDir } = {}) {
  const homeDir = options.homeDir ?? homedir();
  if (!systemdAvailable({ systemdRunDir })) return { action: "unsupported", state: "unsupported" };
  const paths = bootAutostartPaths({ homeDir });
  const recorded = existsSync(bootAutostartRecordPath(options.configDir));
  if (existsSync(paths.unitPath)) {
    if (!readFileSync(paths.unitPath, "utf8").startsWith(MANAGED_MARKER)) return { action: "foreign", state: "not_installed" };
    const changed = writeUnitFiles(renderBootUnit({ ...options, homeDir }), paths, { enable: false });
    if (changed) reloadUserManager(run);
    if (!recorded) writeRecord(options.configDir, "existing_item");
    return { action: changed ? "refreshed" : "unchanged",
      state: bootAutostartStatus({ platform: "linux", homeDir, userName, systemdRunDir, lingerDir }) };
  }
  if (recorded) return { action: "kept_removed", state: "not_installed" };
  const state = createBootAutostart(options, homeDir, { run, userName, systemdRunDir, lingerDir });
  writeRecord(options.configDir, "first_start_after_update");
  return { action: "created", state };
}

// `oysterun service:uninstall` (and `oysterun uninstall`). Linger is left as
// it is: it is a user setting other services may rely on. The record stays, so
// a later start does not set the item up again (Setup does, on request).
export function removeBootAutostart({ homeDir = homedir() } = {}, { run = defaultRun } = {}) {
  const paths = bootAutostartPaths({ homeDir });
  if (existsSync(paths.unitPath) && !readFileSync(paths.unitPath, "utf8").startsWith(MANAGED_MARKER)) {
    throw new Error(`${paths.unitPath} is not managed by Oysterun; it was left unchanged.`);
  }
  const existed = existsSync(paths.unitPath) || isWantsLink(paths.wantsPath, paths.unitPath);
  if (isWantsLink(paths.wantsPath, paths.unitPath)) rmSync(paths.wantsPath);
  rmSync(paths.unitPath, { force: true });
  if (existed) reloadUserManager(run);
  return existed;
}
