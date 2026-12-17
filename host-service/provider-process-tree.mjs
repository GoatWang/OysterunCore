import { execFileSync } from "node:child_process";

// P423 (agy Stop, item 7): agy moves each tool command into its own session
// and process group (setsid), so signalling agy, its group or its session does
// not end them. They stay children of agy, so the Host ends exactly the
// descendants of one provider process by parent/child relation, never by name.

const DEFAULT_KILL_GRACE_MS = 2_000;

export function readProcessTable(options = {}) {
  const text =
    typeof options.processTableFn === "function"
      ? options.processTableFn()
      : execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
  return String(text)
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)/))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]) }));
}

// Descendants of rootPid, parents before children. The root is not included.
export function listDescendantPids(rootPid, options = {}) {
  if (!Number.isInteger(rootPid) || rootPid <= 1) return [];
  const table = readProcessTable(options);
  const seen = new Set([rootPid]);
  const descendants = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of table) {
      if (seen.has(entry.ppid) && !seen.has(entry.pid)) {
        seen.add(entry.pid);
        descendants.push(entry.pid);
        grew = true;
      }
    }
  }
  return descendants;
}

// SIGTERM now, SIGKILL after the grace period for whatever is still there.
// Returns the PIDs that received SIGTERM.
export function terminateProcesses(pids, options = {}) {
  const killFn =
    typeof options.killFn === "function"
      ? options.killFn
      : (pid, signal) => process.kill(pid, signal);
  const signalled = [];
  for (const pid of pids) {
    try {
      killFn(pid, "SIGTERM");
      signalled.push(pid);
    } catch (error) {
      if (error?.code !== "ESRCH") throw error;
    }
  }
  if (signalled.length) {
    const timer = (options.setTimeoutFn || setTimeout)(() => {
      for (const pid of signalled) {
        try {
          killFn(pid, "SIGKILL");
        } catch {
          // Already exited; a timer callback must never throw into the Host.
        }
      }
    }, options.graceMs ?? DEFAULT_KILL_GRACE_MS);
    timer?.unref?.();
  }
  return signalled;
}
