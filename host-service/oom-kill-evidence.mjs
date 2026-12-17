// P591 (Owner 2026-11-17, OOM option 2): when a provider process ends by a signal the Host did not send, the Host
// already reports "suspected out of memory" (P507). On Linux the kernel counts every OOM kill in the Host's cgroup v2
// group (memory.events "oom_kill"; the provider processes share the Host's group), so an exit can be confirmed as out
// of memory. Everything else stays "suspected": macOS (no per-user OOM counter), an unreadable counter, or no new OOM
// kill since the last reading. The OOM killer always sends SIGKILL, so another signal is never confirmed; a manual
// `kill -9` does not move the counter, and each counted kill is attributed to at most one exit.
import { readFileSync } from "node:fs";
import { join } from "node:path";

// memory.events of the cgroup v2 group in /proc/self/cgroup ("0::/path"), or null when not readable.
export function readCgroupOomKillCount({
  platform = process.platform,
  readText = (path) => readFileSync(path, "utf8"),
  procCgroupPath = "/proc/self/cgroup",
  cgroupRoot = "/sys/fs/cgroup",
} = {}) {
  if (platform !== "linux") return null;
  try {
    const line = readText(procCgroupPath)
      .split("\n")
      .find((entry) => entry.startsWith("0::"));
    if (!line) return null;
    const group = line.slice(3).trim();
    const events = readText(join(cgroupRoot, group, "memory.events"));
    const match = events.match(/^oom_kill (\d+)$/m);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Attributes counted OOM kills to provider exits. `baseline` is the count at the last reading: refreshed on a timer
 * (so an older kill cannot be claimed by a later manual kill) and after every signal exit (each kill is claimed once).
 */
export function createOomKillAttributor({
  platform = process.platform,
  readCount = () => readCgroupOomKillCount({ platform }),
  refreshMs = 5_000,
  setIntervalFn = setInterval,
} = {}) {
  let baseline = platform === "linux" ? readCount() : null;
  const timer =
    platform === "linux" && refreshMs > 0
      ? setIntervalFn(() => {
          const count = readCount();
          if (count !== null) baseline = count;
        }, refreshMs)
      : null;
  timer?.unref?.();
  return {
    /** true only when Linux confirms a new OOM kill for this SIGKILL exit; false = suspected. */
    confirmSignalExit(signal) {
      if (platform !== "linux") return false;
      const count = readCount();
      const confirmed =
        signal === "SIGKILL" && count !== null && baseline !== null && count > baseline;
      if (count !== null) baseline = confirmed ? baseline + 1 : count;
      return confirmed;
    },
    stop() {
      if (timer) clearInterval(timer);
    },
  };
}
