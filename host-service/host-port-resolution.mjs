import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { assertReinstallSupervisor } from "./installer-reinstall-bindings.mjs";
import { recordedHostSurvivesPackageReplacement, retainedHostPidState } from "./host-process-identity.mjs";

export const DEFAULT_USER_HOST_PORT = 8802;
export const USER_HOST_PORT_CAPABILITY = 1;

function runtimeBoundToConfig(runtime, configDir) {
  return Boolean(runtime?.config_dir && configDir &&
    resolve(runtime.config_dir) === resolve(configDir) && [null, undefined, "production"].includes(runtime.stack_name) &&
    [null, undefined, "production", "com.oysterun.host"].includes(runtime.launch_label));
}

// Only ESRCH proves that no process holds the PID; EPERM means a live process
// owned by someone else, which is never treated as a stopped Host.
function pidDefinitelyAbsent(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === "ESRCH"; }
}

function assertUserHostRuntimeBinding(runtime, configDir, expectedPid = runtime?.pid) {
  if (!runtimeBoundToConfig(runtime, configDir) || runtime.pid !== Number(expectedPid) ||
      !Number.isInteger(runtime.pid) || runtime.pid <= 0 || !runtime.repo_root ||
      !runtime.host_dir || resolve(runtime.host_dir) !== resolve(runtime.repo_root, "host-service")) {
    throw new Error("Cannot bind the current Host process to its exact config and package.");
  }
}

export function assertUserHostProcess(runtime, configDir, expectedPid = runtime?.pid) {
  assertUserHostRuntimeBinding(runtime, configDir, expectedPid);
  process.kill(runtime.pid, 0);
  const command = execFileSync("/bin/ps", ["-p", String(runtime.pid), "-o", "command="], { encoding: "utf8" });
  const cwd = process.platform === "linux"
    ? execFileSync("/usr/bin/readlink", [`/proc/${runtime.pid}/cwd`], { encoding: "utf8" }).trim()
    : execFileSync("/usr/sbin/lsof", ["-a", "-p", String(runtime.pid), "-d", "cwd", "-Fn"], { encoding: "utf8" })
      .split("\n").find(line => line.startsWith("n"))?.slice(1);
  if ((!cwd || resolve(cwd) !== resolve(runtime.host_dir) || !command.includes("server.mjs")) &&
      !recordedHostSurvivesPackageReplacement(runtime.pid, runtime.started_at)) {
    throw new Error("Current listener process does not match the retained Host package and working directory.");
  }
  return runtime.pid;
}

// P494: after a reboot or kill -9 the retained runtime still names the old
// PID. When that PID no longer exists the Host is not running (null).
// P652: a live PID that another program reused (not server.mjs in this Host's
// host-service folder) also means the Host is not running; this Host's own
// process keeps every identity check.
export function boundUserHostPidOrNotRunning(runtime, configDir, { pidState = retainedHostPidState } = {}) {
  if (runtime === null) return null;
  assertUserHostRuntimeBinding(runtime, configDir);
  if (pidDefinitelyAbsent(runtime.pid)) return null;
  if (pidState(runtime.pid, runtime.host_dir) === "other") return null;
  return assertUserHostProcess(runtime, configDir);
}

export function assertUserHostServicePid(runtime, configDir, servicePid) {
  assertUserHostProcess(runtime, configDir);
  const pid = Number(servicePid);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("Invalid service PID.");
  if (pid === runtime.pid) return runtime.pid;
  const command = execFileSync("/bin/ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
  const childPpid = execFileSync("/bin/ps", ["-p", String(runtime.pid), "-o", "ppid="], { encoding: "utf8" }).trim();
  const cwd = process.platform === "linux"
    ? execFileSync("/usr/bin/readlink", [`/proc/${pid}/cwd`], { encoding: "utf8" }).trim()
    : execFileSync("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" })
      .split("\n").find(line => line.startsWith("n"))?.slice(1);
  assertReinstallSupervisor(runtime, { pid, command, childPpid, cwd });
  return runtime.pid;
}

export function parseHostPort(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (!/^[0-9]+$/.test(String(value))) return null;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

// Desired configuration does not establish process ownership. Callers retain
// their existing service-token, listener, operation and restore preflights.
export function resolveUserHostPort({ config = null, runtime = null, configDir } = {}) {
  if (config && Object.hasOwn(config, "port")) {
    const port = parseHostPort(config.port);
    if (port === null) throw new Error("Invalid Host config port; select an integer from 1 to 65535 in config.json.");
    return port;
  }
  if (config === null && runtime === null) return DEFAULT_USER_HOST_PORT;
  const port = parseHostPort(runtime?.port);
  if (port !== null && runtimeBoundToConfig(runtime, configDir)) return port;
  throw new Error("Existing Host config has no port and no bound runtime port; restore its original port before running service commands.");
}

export function readUserHostPort({ configPath, runtimePath, configDir, existingServicePaths = [] }) {
  const read = (path) => {
    if (!existsSync(path)) return null;
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Invalid Host config or runtime object; preserve it and repair the configuration.");
    }
    return value;
  };
  const config = read(configPath);
  const runtime = read(runtimePath);
  if (!config && runtime) throw new Error("Existing Host runtime has no configuration; restore its original config before retrying.");
  if (!config && !runtime && existingServicePaths.some(path => existsSync(path))) {
    throw new Error("Existing Host service has no config/runtime port; restore its original configuration before retrying.");
  }
  const port = resolveUserHostPort({ config, runtime, configDir });
  // Without a configured port only a live, owned Host proves the runtime port.
  // A vanished owner (ESRCH) is refused here, never read as "stopped": every
  // caller (Setup, config writes, start) could otherwise persist an unproved
  // port. The lifecycle "stopped" reading (P494) needs a configured port.
  if (config && !Object.hasOwn(config, "port")) assertUserHostProcess(runtime, configDir);
  // A retained PID is not ownership proof. A live or inaccessible PID with a
  // different runtime port must not cause status/update to probe another Host.
  // P652: a PID reused by another program is not a running Host.
  if (runtime && Number.isInteger(runtime.pid) && runtime.pid > 0) {
    if (!pidDefinitelyAbsent(runtime.pid) && retainedHostPidState(runtime.pid, runtime.host_dir) === "host" &&
        (parseHostPort(runtime.port) !== port ||
        !runtimeBoundToConfig(runtime, configDir))) {
      throw new Error("Host config and running service disagree; preserve the running Host and restore its bound configuration before retrying.");
    }
  }
  return port;
}
