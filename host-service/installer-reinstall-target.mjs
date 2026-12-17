import { hostStoragePath } from "./storage-layout.mjs";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { readHostRuntimeMetadata } from "./host-runtime-diagnostics.mjs";
import { assertUserHostProcess, readUserHostPort } from "./host-port-resolution.mjs";
import { retainedHostPidState } from "./host-process-identity.mjs";
import { userHostDatabasePaths, assertReinstallHolder, assertReinstallSupervisor, assertReinstallPlist } from "./installer-reinstall-bindings.mjs";

export function assertInstallerReinstallTarget({ configDir, activePackage, userHome, uid }) {
  if (!configDir || !activePackage || !userHome || !/^\d+$/.test(String(uid))) throw new Error("Exact reinstall config, package, user HOME and UID are required.");
  const runtime = readHostRuntimeMetadata(configDir);
  if (!runtime?.repo_root || realpathSync(runtime.repo_root) !== realpathSync(activePackage)) throw new Error("Reinstall package differs from the retained Host.");
  readUserHostPort({ configPath: hostStoragePath(configDir, "config.json"), runtimePath: hostStoragePath(configDir, "run", "host-runtime.json"), configDir });
  // P652: only this Host's own live process is checked; a PID reused by another program is a stopped Host.
  if (retainedHostPidState(runtime.pid, runtime.host_dir) === "host") assertUserHostProcess(runtime, configDir);
  if (process.platform === "darwin") {
    const label = "com.oysterun.host";
    const plistPath = join(userHome, "Library", "LaunchAgents", `${label}.plist`);
    const loaded = spawnSync("/bin/launchctl", ["print", `gui/${uid}/${label}`], { encoding: "utf8" });
    if (loaded.status === 0) {
      const pid = loaded.stdout.match(/^\s*pid = (\d+)\s*$/m)?.[1];
      if (pid) {
        assertUserHostProcess(runtime, configDir);
        const command = execFileSync("/bin/ps", ["-p", pid, "-o", "command="], { encoding: "utf8" });
        const childPpid = execFileSync("/bin/ps", ["-p", String(runtime.pid), "-o", "ppid="], { encoding: "utf8" }).trim();
        const cwd = execFileSync("/usr/sbin/lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"], { encoding: "utf8" }).split("\n").find(line => line.startsWith("n"))?.slice(1);
        assertReinstallSupervisor(runtime, { pid, childPpid, command, cwd });
      }
      if (!existsSync(plistPath)) throw new Error("Loaded Host service has no bound LaunchAgent file.");
    }
    if (existsSync(plistPath)) {
      const plist = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath], { encoding: "utf8" }));
      assertReinstallPlist(plist, { activePackage, configDir, userHome });
    }
  }
  const files = userHostDatabasePaths(configDir).filter(existsSync);
  if (files.length) {
    const lsof = ["/usr/sbin/lsof", "/usr/bin/lsof", "/bin/lsof"].find(existsSync);
    if (!lsof) throw new Error("Cannot inspect exact Host database holders before reinstall.");
    const result = spawnSync(lsof, ["-t", ...files], { encoding: "utf8" });
    if (result.error || ![0, 1].includes(result.status)) throw new Error("Host database-holder inspection failed; no service was removed.");
    for (const pid of new Set(result.stdout.trim().split(/\s+/).filter(Boolean))) {
      if (!/^\d+$/.test(pid)) throw new Error("Host database-holder identity is not numeric.");
      if (Number(pid) !== runtime.pid) {
        const command = execFileSync("/bin/ps", ["-p", pid, "-o", "command="], { encoding: "utf8" });
        assertReinstallHolder(runtime, { pid, command });
      } else assertUserHostProcess(runtime, configDir, Number(pid));
    }
  }
}
