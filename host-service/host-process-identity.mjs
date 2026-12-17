import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

// P652 (Owner 2026-11-23): a retained Host PID (run/host-runtime.json or the stack pid file) is only proof that this
// Host is running when the live process IS this Host. After a crash, a forced quit or a reboot the operating system
// reuses PIDs, so a bare "process.kill(pid, 0) succeeded" made a stopped Host refuse to start. A live process that
// does not run server.mjs is never this Host. A server.mjs process stays "host" even when its working directory
// differs: during an update the still-running Host's cwd moves with its previous package (retained-host-state-holder),
// so a different folder is not proof that the Host stopped; the existing identity checks then decide as before.

export function readProcessIdentity(pid) {
  let command = "";
  try {
    command = execFileSync("/bin/ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
  if (!command) return null; // ps printed nothing: unreadable, not "another program".
  let cwd = null;
  try {
    cwd = process.platform === "linux"
      ? execFileSync("/usr/bin/readlink", [`/proc/${pid}/cwd`], { encoding: "utf8" }).trim()
      : execFileSync("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" })
        .split("\n").find((line) => line.startsWith("n"))?.slice(1) || null;
  } catch {
    cwd = null;
  }
  return { command, cwd };
}

/**
 * "absent": no process has this PID. "host": a live server.mjs process (this Host, possibly mid-update; callers keep
 * their identity checks), or a live process whose identity cannot be read. "other": a live process that does not run
 * server.mjs (a reused PID, also one owned by another user), so the Host is stopped.
 */
export function retainedHostPidState(pid, hostDir, {
  probe = (value) => process.kill(value, 0),
  identity = readProcessIdentity,
} = {}) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error("Invalid retained Host process identity");
  try {
    probe(pid);
  } catch (error) {
    if (error.code === "ESRCH") return "absent";
    if (error.code !== "EPERM") throw error;
  }
  const observed = identity(pid);
  if (!observed) {
    // The process may have exited between the probe and ps. A live process whose identity cannot be read is not
    // proof that the Host stopped: it counts as this Host and is refused (Verifier F1, as the update-path check).
    try {
      probe(pid);
    } catch (error) {
      if (error.code === "ESRCH") return "absent";
    }
    return "host";
  }
  return observed.command.includes("server.mjs") ? "host" : "other";
}

// P652: the update runner (runner_pid) and the lifecycle owner (lifecycle_owner_pid) of an update operation have the
// same problem: after the process ended, the operating system may give its PID to another program, and a bare
// process.kill(pid, 0) then reads the update as still running and blocks the user. When a PID is first recorded the
// operation stores that process's start time (lifecycleProcessIdentityRecord); "running" then means the same process.
// Records written before this field identify the process by its command line instead.
export const LIFECYCLE_PROCESS_COMMANDS = Object.freeze({
  runner: ["install_oysterun_update.mjs", "oysterun_update_restart_runner.mjs", "oysterun_continuity_transaction.mjs"],
  lifecycle_owner: ["server.mjs", "p233_legacy_bootstrap.mjs"],
});
export const PROCESS_START_UTC_ENCODING = "ps_lstart_C_TZ_UTC_v1";

// `ps -o lstart` prints the start time in the caller's time zone; compare in UTC so the recording and the checking
// process need not share one.
export function processStartUtc(pid) {
  return execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" },
  }).trim();
}

function normalizeIdentityRecord(record, pid) {
  return record && record.pid === pid && record.start_utc_encoding === PROCESS_START_UTC_ENCODING &&
    typeof record.start_utc === "string" && record.start_utc
    ? { pid, start_utc: record.start_utc, start_utc_encoding: PROCESS_START_UTC_ENCODING }
    : null;
}

/**
 * The identity stored next to a recorded PID. A PID already persisted keeps its stored identity (possibly none), so
 * a later write never adopts whatever process holds that PID now; a newly recorded PID names a process the writer
 * just started or is, so its start time is read now.
 */
export function lifecycleProcessIdentityRecord(pid, { previousPid = null, previous = null, startUtc = processStartUtc } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (pid === previousPid) return normalizeIdentityRecord(previous, pid);
  try {
    const start = startUtc(pid);
    return start ? { pid, start_utc: start, start_utc_encoding: PROCESS_START_UTC_ENCODING } : null;
  } catch {
    return null;
  }
}

/**
 * role "runner" or "lifecycle_owner". "absent": no recorded PID or no process has it. "running": the recorded
 * process (same start time; for older records a matching command; unverifiable stays running). "other": the PID now
 * belongs to another program or another user, so the recorded process ended.
 */
export function recordedLifecycleProcessState(operation, role, {
  probe = (value) => process.kill(value, 0),
  startUtc = processStartUtc,
  identity = readProcessIdentity,
} = {}) {
  const commands = LIFECYCLE_PROCESS_COMMANDS[role];
  if (!commands) throw new Error(`Unknown lifecycle process role: ${role}`);
  const pid = operation?.[`${role}_pid`];
  if (!Number.isInteger(pid) || pid <= 0) return "absent";
  const gone = () => {
    try { probe(pid); return false; } catch (error) { return error.code === "ESRCH"; }
  };
  try {
    probe(pid);
  } catch (error) {
    if (error.code === "ESRCH") return "absent";
    if (error.code === "EPERM") return "other";
    throw error;
  }
  const recorded = normalizeIdentityRecord(operation[`${role}_identity`], pid);
  if (recorded) {
    let observed;
    try { observed = startUtc(pid); } catch { return gone() ? "absent" : "running"; }
    return observed === recorded.start_utc ? "running" : "other";
  }
  const observed = identity(pid);
  if (!observed) return gone() ? "absent" : "running";
  return commands.some((name) => observed.command.includes(name)) ? "running" : "other";
}

// P659 (C12): `npm i -g oysterun` replaces the package folder under a running
// Host; npm renames the old folder before deleting it, so Linux reports the
// cwd as "<prefix>/.oysterun-<random>/host-service (deleted)" and macOS may
// report a path that no longer exists. cwd equality cannot hold, and the
// restart is what loads the new package. Accept the recorded Host by PID +
// command line + process start time instead: a reused PID started after the
// Host recorded itself (started_at).
export function cwdIsReplacedHostServiceFolder(cwd) {
  if (!cwd) return false;
  if (/\/host-service \(deleted\)$/.test(cwd)) return true;
  return /\/host-service$/.test(cwd) && !existsSync(cwd);
}

export function recordedHostSurvivesPackageReplacement(pid, recordedStartedAt, {
  identity = readProcessIdentity,
  startUtc = processStartUtc,
} = {}) {
  const observed = identity(pid);
  if (!observed || !observed.command.includes("server.mjs") || !cwdIsReplacedHostServiceFolder(observed.cwd)) return false;
  const recorded = Date.parse(recordedStartedAt || "");
  const started = Date.parse(`${startUtc(pid)} UTC`);
  // ps lstart has 1 s resolution; the Host records started_at after its process starts.
  return Number.isFinite(recorded) && Number.isFinite(started) && started <= recorded + 2000;
}
