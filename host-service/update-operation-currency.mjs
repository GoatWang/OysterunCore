import { statSync } from "node:fs";

// P367: the last Host Preferences update operation is kept in state/lifecycle/update-operation-state.json across
// Host restarts and installer reinstalls (the Host Folder is preserved). Two decisions keep its result from being shown
// as the current state after the running package was replaced outside that operation:
//
// 1. An `update_complete` operation is turned into `version_mismatch` (requested version not running) only while the
//    running Host is that operation's replacement Host, i.e. the Host process started before the operation recorded its
//    result. A Host started afterwards (installer reinstall, another install) did not come from the operation.
// 2. A finished `update_complete` / `version_mismatch` result is not the current state once a different package runs:
//    another version, or (for a recorded mismatch) the same version installed again since the mismatch was recorded.
// Running, blocking and recovery operations are never affected.

const SUPERSEDABLE_STATUSES = new Set(["update_complete", "version_mismatch"]);

/** Identity of the package files the Host runs; changes when the package is installed again, not on restart. */
export function readRunningPackageFingerprint(packageJsonPath) {
  try {
    const stats = statSync(packageJsonPath);
    return `${stats.dev}:${stats.ino}:${Math.round(stats.ctimeMs)}`;
  } catch {
    return null;
  }
}

/** The running Host started before the operation recorded its result (it is the operation's replacement Host). */
export function isOperationReplacementHostRunning({ operation, hostStartedAtMs }) {
  const recordedAt = Date.parse(operation?.updated_at || "");
  if (!Number.isFinite(recordedAt) || !Number.isFinite(hostStartedAtMs)) return true;
  return hostStartedAtMs <= recordedAt;
}

/** The finished operation's result no longer describes the package the Host runs. */
export function isUpdateOperationSupersededByRunningPackage({
  operation,
  currentVersion,
  packageFingerprint,
}) {
  if (!operation?.operation_id || !SUPERSEDABLE_STATUSES.has(operation.status)) return false;
  if (operation.running === true) return false;
  const observed = operation.final_observed_version || null;
  if (operation.status === "update_complete") {
    const installed = observed || operation.target_version || null;
    return Boolean(installed && currentVersion && installed !== currentVersion);
  }
  if (observed && currentVersion && observed !== currentVersion) return true;
  const recordedFingerprint = operation.final_observed_package_fingerprint || null;
  return Boolean(recordedFingerprint && packageFingerprint && recordedFingerprint !== packageFingerprint);
}
