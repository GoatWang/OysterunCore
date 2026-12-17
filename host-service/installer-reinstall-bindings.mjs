import { hostStoragePath } from "./storage-layout.mjs";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { routeCMatrixJsonStoragePath, routeCMatrixSQLiteStoragePath } from "./routec-matrix-storage-paths.mjs";

export function userHostDatabasePaths(configDir, configuredMatrixPath) {
  const matrixJson = routeCMatrixJsonStoragePath(configDir, configuredMatrixPath);
  return [hostStoragePath(configDir, "oysterun.sqlite"), matrixJson, routeCMatrixSQLiteStoragePath(matrixJson)]
    .flatMap(path => [path, `${path}-wal`, `${path}-shm`]);
}

export function assertReinstallHolder(runtime, { pid, command }) {
  if (Number(pid) !== runtime.pid && command.includes("server.mjs")) {
    throw new Error("Another Host process holds this Host's database; preserve it and resolve ownership before reinstall.");
  }
}

export function assertReinstallSupervisor(runtime, { pid, childPpid, command, cwd }) {
  if (Number(pid) === runtime.pid) return;
  if (Number(pid) !== runtime.ppid || Number(childPpid) !== Number(pid) ||
      !command.includes(join(runtime.repo_root, "tool_scripts", "run_oysterun_host.sh")) ||
      realpathSync(cwd) !== realpathSync(runtime.host_dir)) {
    throw new Error("Loaded service supervisor does not own the exact Host child and package.");
  }
}

export function assertReinstallPlist(plist, { activePackage, configDir, userHome }) {
  const expected = [join(activePackage, "tool_scripts", "run_oysterun_host.sh"), "--stack", "production"];
  const env = plist.EnvironmentVariables || {};
  if (plist.Label !== "com.oysterun.host" || JSON.stringify(plist.ProgramArguments) !== JSON.stringify(expected) ||
      !plist.WorkingDirectory ||
      ![realpathSync(activePackage), realpathSync(join(activePackage, "host-service"))].includes(realpathSync(plist.WorkingDirectory)) ||
      (env.OYSTERUN_CONFIG_DIR && realpathSync(env.OYSTERUN_CONFIG_DIR) !== realpathSync(configDir)) ||
      (env.HOME && realpathSync(env.HOME) !== realpathSync(userHome)) ||
      (env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH &&
       env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH !== routeCMatrixJsonStoragePath(configDir))) {
    throw new Error("Host LaunchAgent does not bind the exact existing user package/config.");
  }
}

export function assertHostStateHolder(runtime, { pid, command, cwd, configDir, activePackage, stackName }) {
  const runtimeStack = runtime?.stack_name ?? "production";
  if (!runtime || Number(pid) !== runtime.pid || runtimeStack !== stackName ||
      realpathSync(runtime.config_dir) !== realpathSync(configDir) ||
      realpathSync(runtime.repo_root) !== realpathSync(activePackage) ||
      realpathSync(runtime.host_dir) !== realpathSync(join(activePackage, "host-service")) ||
      realpathSync(cwd) !== realpathSync(runtime.host_dir) || !command.includes("server.mjs")) {
    throw new Error("Database holder is not the selected Host runtime; preserve it and stop its owning service first.");
  }
}
