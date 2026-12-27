import { execFileSync } from "node:child_process";

// P423 (agy Stop, item 7): agy moves each tool command into its own session
// and process group (setsid), so signalling agy, its group or its session does
// not end them. They stay children of agy, so the Host ends exactly the
// descendants of one provider process by parent/child relation, never by name.
//
// P876 (Verifier V3-12/V3-13): extend verified owned process-group + descendant
// termination to ALL direct scheduler providers (including Codex), retaining
// verified (pid, lstart) ownership across reparenting so grandchildren cannot
// survive timeout or Host shutdown.

const DEFAULT_KILL_GRACE_MS = 2_000;
const DEFAULT_OWNED_GRACEFUL_MS = 5_000;
const DEFAULT_OWNED_FORCED_MS = 2_000;
const DEFAULT_POLL_MS = 50;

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

export function readProcessTableWithIdentity(options = {}) {
  if (typeof options.processTableWithIdentityFn === "function") {
    return options.processTableWithIdentityFn();
  }
  const text =
    typeof options.processTableFn === "function"
      ? options.processTableFn()
      : execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,stat=,lstart="], {
          encoding: "utf8",
          timeout: 2_000,
          stdio: ["ignore", "pipe", "ignore"],
        });
  const entries = [];
  for (const rawLine of String(text).split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    entries.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      pgid: Number(match[3]),
      stat: match[4],
      start: match[5].trim(),
    });
  }
  return entries;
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

function isZombieStat(stat) {
  return typeof stat === "string" && stat.startsWith("Z");
}

// Snapshot all currently live verified owned PIDs for a spawned provider process:
// - rootPid itself (if still live and non-zombie)
// - any process in processGroupId (if detached into its own PGID > 1)
// - any previously tracked PID whose (pid, start) identity still matches (survives reparenting to PID 1)
// - transitive closure of all children/grandchildren of any owned PID
export function listOwnedProcessTree(
  rootPid,
  { processGroupId = null, tracked = new Map(), processTableWithIdentityFn, processTableFn } = {}
) {
  const selfPid = process.pid;
  let table;
  try {
    table = readProcessTableWithIdentity({ processTableWithIdentityFn, processTableFn });
  } catch {
    return { livePids: [], tracked };
  }
  const byPid = new Map();
  for (const entry of table) {
    if (entry.pid > 1 && entry.pid !== selfPid) byPid.set(entry.pid, entry);
  }
  const owned = new Set();
  const rootEntry =
    Number.isInteger(rootPid) && rootPid > 1 && rootPid !== selfPid
      ? byPid.get(rootPid)
      : null;
  if (rootEntry && !isZombieStat(rootEntry.stat)) {
    const prev = tracked.get(rootEntry.pid);
    if (!prev || prev.start === rootEntry.start) {
      owned.add(rootEntry.pid);
      tracked.set(rootEntry.pid, { pid: rootEntry.pid, start: rootEntry.start });
    }
  }
  const validPgid =
    Number.isInteger(processGroupId) &&
    processGroupId > 1 &&
    processGroupId !== selfPid
      ? processGroupId
      : null;
  if (validPgid) {
    for (const entry of byPid.values()) {
      if (entry.pgid === validPgid && !isZombieStat(entry.stat)) {
        const prev = tracked.get(entry.pid);
        if (!prev || prev.start === entry.start) {
          owned.add(entry.pid);
          tracked.set(entry.pid, { pid: entry.pid, start: entry.start });
        }
      }
    }
  }
  // Retain verified tracked PIDs across reparenting (e.g. parent exited and child reparented to PID 1).
  for (const [pid, identity] of tracked.entries()) {
    const entry = byPid.get(pid);
    if (!entry || entry.start !== identity.start || isZombieStat(entry.stat)) continue;
    owned.add(pid);
  }
  // Transitive closure of descendants of every owned PID (also include rootPid as parent even if zombie/exiting).
  const parentPool = new Set(owned);
  if (Number.isInteger(rootPid) && rootPid > 1 && rootPid !== selfPid) {
    parentPool.add(rootPid);
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of byPid.values()) {
      if (!parentPool.has(entry.ppid) || owned.has(entry.pid) || isZombieStat(entry.stat)) {
        continue;
      }
      const prev = tracked.get(entry.pid);
      if (prev && prev.start !== entry.start) continue;
      owned.add(entry.pid);
      parentPool.add(entry.pid);
      tracked.set(entry.pid, { pid: entry.pid, start: entry.start });
      grew = true;
    }
  }
  return { livePids: [...owned], tracked };
}

function safeSignal(killFn, target, signal) {
  try {
    killFn(target, signal);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH" || error?.code === "EPERM") return false;
    throw error;
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Terminate a spawned direct provider process along with its dedicated process group
// and all verified owned descendants (including setsid/reparented grandchildren):
// 1. Snapshot verified (pid, lstart) tree BEFORE signalling.
// 2. Send SIGTERM strictly within owned process group & tracked tree.
// 3. Poll up to gracefulMs (re-scanning for late-spawned children and tracking reparented PIDs).
// 4. Escalate to SIGKILL strictly within owned process group & still-live verified tracked PIDs.
// 5. Poll up to forcedMs and verify ALL owned PIDs + immediate child have exited.
export async function terminateOwnedProcessTree({
  rootPid = null,
  processGroupId = null,
  child = null,
  isChildExited = () => true,
  waitForChildExit = null,
  useOsProcessTree = process.platform !== "win32",
  gracefulMs = DEFAULT_OWNED_GRACEFUL_MS,
  forcedMs = DEFAULT_OWNED_FORCED_MS,
  pollMs = DEFAULT_POLL_MS,
  killFn = (target, signal) => process.kill(target, signal),
  processTableWithIdentityFn,
  processTableFn,
} = {}) {
  const validRoot =
    Number.isInteger(rootPid) && rootPid > 1 && rootPid !== process.pid
      ? rootPid
      : null;
  const validPgid =
    Number.isInteger(processGroupId) &&
    processGroupId > 1 &&
    processGroupId !== process.pid
      ? processGroupId
      : null;

  if (!useOsProcessTree || !validRoot) {
    child?.kill?.("SIGTERM");
    let forceKilled = false;
    let exited = waitForChildExit ? await waitForChildExit(gracefulMs) : isChildExited();
    if (!exited) {
      forceKilled = true;
      child?.kill?.("SIGKILL");
      exited = waitForChildExit ? await waitForChildExit(forcedMs) : isChildExited();
    }
    return { exited: Boolean(exited), forceKilled, remainingPids: [] };
  }

  const tracked = new Map();
  const scan = () =>
    listOwnedProcessTree(validRoot, {
      processGroupId: validPgid,
      tracked,
      processTableWithIdentityFn,
      processTableFn,
    });

  const termSignalled = new Set();
  const sendSignalToOwned = (signal, pids) => {
    if (validPgid) safeSignal(killFn, -validPgid, signal);
    child?.kill?.(signal);
    for (const pid of pids) {
      safeSignal(killFn, pid, signal);
      if (signal === "SIGTERM") termSignalled.add(pid);
    }
  };

  // Initial pre-signal snapshot so grandchildren are recorded before parent exits/reparents them.
  let { livePids } = scan();
  sendSignalToOwned("SIGTERM", livePids);

  const waitUntilAllGone = async (budgetMs, sendLateTerm = false) => {
    const deadline = Date.now() + Math.max(0, budgetMs);
    for (;;) {
      ({ livePids } = scan());
      if (sendLateTerm) {
        for (const pid of livePids) {
          if (!termSignalled.has(pid)) {
            safeSignal(killFn, pid, "SIGTERM");
            termSignalled.add(pid);
          }
        }
      }
      if (isChildExited() && livePids.length === 0) return true;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await delay(Math.min(pollMs, remaining));
    }
  };

  let forceKilled = false;
  let allExited = await waitUntilAllGone(gracefulMs, true);
  if (!allExited) {
    forceKilled = true;
    ({ livePids } = scan());
    sendSignalToOwned("SIGKILL", livePids);
    allExited = await waitUntilAllGone(forcedMs, false);
  }
  ({ livePids } = scan());
  const exited = Boolean(allExited && isChildExited() && livePids.length === 0);
  return {
    exited,
    forceKilled,
    remainingPids: livePids,
  };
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
