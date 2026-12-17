import { hostStoragePath } from "./storage-layout.mjs";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { userHostDatabasePaths } from "./installer-reinstall-bindings.mjs";
import { retainedHostPidState } from "./host-process-identity.mjs";

// An unloaded service can still own open databases while its Host is exiting.
// Prove quiescence before npm removes that process's working package.
export function assertStoppedUserHostPackageReplacement(configDir, {
  configuredMatrixPath,
  inspect = spawnSync,
  probePid = (pid) => process.kill(pid, 0),
  pidState = (pid, hostDir) => retainedHostPidState(pid, hostDir, { probe: probePid }),
  platform = process.platform,
  findTool = (paths) => paths.find(existsSync),
} = {}) {
  if (!configDir || !isAbsolute(configDir)) throw new Error("Exact absolute Host config directory is required before package replacement.");
  const runtimePath = hostStoragePath(configDir, "run", "host-runtime.json");
  const runtimePresent = existsSync(runtimePath);
  let runtime = null;
  if (runtimePresent) {
    try { runtime = JSON.parse(readFileSync(runtimePath, "utf8")); }
    catch { throw new Error("Retained Host runtime could not be read; preserve its package and restore its exact ownership before retrying."); }
  }
  const assertAbsent = () => {
    if (!runtimePresent) return;
    if (!runtime || typeof runtime !== "object" || Array.isArray(runtime) ||
        typeof runtime.config_dir !== "string" || resolve(runtime.config_dir) !== resolve(configDir) ||
        ![null, undefined, "production"].includes(runtime.stack_name) ||
        !Number.isInteger(runtime.pid) || runtime.pid <= 0) {
      throw new Error("Retained Host runtime is ambiguous; preserve its package and restore its exact ownership before retrying.");
    }
    // P652: a PID reused by another program (not this Host's server.mjs) is a stopped Host.
    let state;
    try { state = pidState(runtime.pid, runtime.host_dir); }
    catch { state = "host"; }
    if (state !== "host") return;
    throw new Error("Retained Host process is not proven stopped; preserve its package and finish stopping its owning service before retrying.");
  };
  assertAbsent();
  const files = [...new Set([
    ...userHostDatabasePaths(configDir),
    ...userHostDatabasePaths(configDir, configuredMatrixPath),
  ])].filter(existsSync);
  if (files.length) {
    const lsof = findTool(["/usr/sbin/lsof", "/usr/bin/lsof", "/bin/lsof"]);
    const fuser = platform === "linux" && findTool(["/usr/bin/fuser", "/bin/fuser"]);
    if (!lsof && !fuser) throw new Error("Cannot inspect Host database holders; preserve its package before retrying.");
    const result = inspect(lsof || fuser, lsof ? ["-t", "--", ...files] : ["-s", ...files], { encoding: "utf8" });
    if (result.error || result.signal || ![0, 1].includes(result.status) ||
        typeof result.stdout !== "string" || typeof result.stderr !== "string" || result.stderr.trim()) {
      throw new Error("Host database-holder inspection failed; its active package was preserved.");
    }
    if (result.status === 0 || result.stdout?.trim()) {
      throw new Error("Host database files are still in use; preserve its package and finish stopping their owning process before retrying.");
    }
  }
  assertAbsent();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { assertStoppedUserHostPackageReplacement(process.argv[2], { configuredMatrixPath: process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH }); }
  catch (error) { console.error(`Stopped Host package inspection failed: ${error.message}`); process.exitCode = 1; }
}
