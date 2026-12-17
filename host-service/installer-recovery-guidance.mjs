import { hostStoragePath } from "./storage-layout.mjs";
import { existsSync, readFileSync, realpathSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeDebugConfig } from "./config.mjs";
import { readHostRuntimeMetadata } from "./host-runtime-diagnostics.mjs";
import { readUpdateOperationState, isUpdateOperationBlocking } from "./update-reminder-state.mjs";
import { canReconcileFailedInitialPreflight, lifecycleOwnerAbsent } from "./initial-preflight-recovery.mjs";
import { retainedHostPidState } from "./host-process-identity.mjs";
import { assertInstallerReinstallTarget } from "./installer-reinstall-target.mjs";
import { lifecycleRecoveryExitText } from "./host-lifecycle-recovery.mjs";
import { lifecycleRecoveryPromptRefusalText } from "./lifecycle-recovery-prompt.mjs";

// Shared by advice and the real pre-removal check. This never reconciles,
// stops a service, writes configuration, or reads the default Host config.
export function inspectInstallerReinstall({ configDir, activePackage, installedVersion, selectedChannel, userHome, uid } = {}) {
  if (!configDir || !activePackage || !installedVersion || !userHome ||
      !/^\d+$/.test(String(uid)) || Number(uid) === 0 || !selectedChannel || !existsSync(hostStoragePath(configDir, "config.json"))) {
    throw new Error("Exact reinstall config, package, version, channel, user HOME and UID are required.");
  }
  if (configDir !== join(userHome, ".oysterun") || realpathSync(userHome) !== userHome) {
    throw new Error("--reinstall targets the default user Host only; it cannot remove another stack's service.");
  }
  for (const path of [userHome, configDir]) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== Number(uid)) {
      throw new Error("Reinstall HOME/config must be non-symlink directories owned by the exact target user.");
    }
  }
  if (selectedChannel === "beta") {
    const debugPath = hostStoragePath(configDir, "config.debug.json");
    const debug = normalizeDebugConfig(existsSync(debugPath) ? JSON.parse(readFileSync(debugPath, "utf8")) : {});
    if (debug.debug_host_preferences_beta_update_enabled !== true) {
      throw new Error("Enable Beta updates in Host Preferences before reinstalling this Host on the Beta channel.");
    }
  }
  const runtime = readHostRuntimeMetadata(configDir);
  if (!runtime?.config_dir || runtime.config_dir !== configDir ||
      runtime.stack_name !== "production" || !runtime.repo_root ||
      realpathSync(runtime.repo_root) !== realpathSync(activePackage) ||
      (runtime.package_version !== installedVersion && Number.isInteger(runtime.pid) && runtime.pid > 0 &&
        retainedHostPidState(runtime.pid, runtime.host_dir) === "host")) {
    throw new Error("Reinstall cannot bind this service to the existing user-owned package and config.");
  }
  const operation = readUpdateOperationState({ configDir });
  let operationId = "";
  if (isUpdateOperationBlocking(operation)) {
    if (!lifecycleOwnerAbsent(operation) && operation.lifecycle_owner_pid !== runtime.pid) {
      throw new Error("A separate live lifecycle owner still controls this update; preserve it instead of reinstalling.");
    }
    // Eligibility precedes normal service removal. The offline reconciliation
    // command still proves owner absence afterwards; this is not that proof.
    if (!canReconcileFailedInitialPreflight(operation, { currentVersion: runtime.package_version, ownerAbsent: true }) ||
        existsSync(hostStoragePath(configDir, "operation_logs", `continuity-${operation.operation_id}.json`))) {
      throw new Error("An update or restore has progressed beyond initial preflight; preserve it and use its supported recovery instead of reinstalling. " +
        lifecycleRecoveryExitText(operation) + lifecycleRecoveryPromptRefusalText({ operation, configDir }));
    }
    operationId = operation.operation_id;
  }
  assertInstallerReinstallTarget({ configDir, activePackage, userHome, uid });
  const cli = spawnSync(process.execPath, [join(activePackage, "bin/oysterun.mjs"), "--version"], {
    env: { ...process.env, OYSTERUN_CONFIG_DIR: configDir }, stdio: "ignore",
  });
  if (cli.error || cli.status !== 0) throw new Error("--reinstall requires the existing usable CLI and Host configuration.");
  return { operationId, operation, runtime };
}

export function eligibleInstallerReinstall(options) {
  try { return Boolean(inspectInstallerReinstall(options).operationId); }
  catch { return false; }
}

export function shellQuote(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'";
}

export function installerRecoveryGuidance(options) {
  const { configDir, selectedChannel, reinstall, retryCommand } = options;
  // Always name retained state, even if target eligibility cannot be proved.
  const operation = readUpdateOperationState({ configDir });
  const state = `Retained lifecycle state: ${operation.status || "none"}; phase: ${operation.phase || "none"}; next safe action: ${operation.next_safe_action || "none"}.`;
  try {
    const eligibility = inspectInstallerReinstall(options);
    if (eligibility.operationId || reinstall) {
      return `${state}\n${eligibility.operationId ? "Exact initial-preflight failure before update mutation." : "Exact reinstall target passed inspection; no blocking lifecycle operation."}\nNext: ${retryCommand} --reinstall\nConfiguration, Cloud identity, history and Agent folders are preserved; running Sessions will stop.`;
    }
  } catch (error) {
    return `${state}\nReinstall is not currently eligible: ${error.message}`;
  }
  return `${state}\nNo initial-preflight reinstall recovery is required. Preserve the Host and inspect the original failure before retrying${selectedChannel === "beta" ? " on Beta" : ""}.`;
}
