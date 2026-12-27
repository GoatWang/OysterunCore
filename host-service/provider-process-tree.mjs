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
// - Fails closed on process-table read errors (`ok: false, status: "unknown"`),
//   never treating a failed `ps` read as proof of exit.
// - Verifies (pid, lstart) identity BEFORE expanding descendants or trusting PGID:
//   * If rootPid is replaced by an unrelated process with a different lstart,
//     rejects the replacement root AND permanently invalidates its PGID.
//   * Never adds an unverified or absent rootPid to the parent expansion pool.
//   * Validates PGID continuity (no leader reuse, no identity contradiction, and
//     verified owned live membership) immediately before group recruitment or
//     group signalling; once group continuity is lost, falls back to signalling
//     only individually verified (pid, lstart) survivors.
// - Retains verified previously tracked (pid, lstart) descendants across
//   reparenting to PID 1.
export function listOwnedProcessTree(
  rootPid,
  {
    processGroupId = null,
    tracked = new Map(),
    state = null,
    processTableWithIdentityFn,
    processTableFn,
  } = {}
) {
  const selfPid = process.pid;
  const validRoot =
    Number.isInteger(rootPid) && rootPid > 1 && rootPid !== selfPid
      ? rootPid
      : null;
  const validPgid =
    Number.isInteger(processGroupId) &&
    processGroupId > 1 &&
    processGroupId !== selfPid
      ? processGroupId
      : null;
  const ownershipState = state || {
    initialScanCompleted: false,
    rootStart: validRoot ? tracked.get(validRoot)?.start ?? null : null,
    rootReplaced: false,
    groupInvalidated: false,
  };

  let table;
  try {
    table = readProcessTableWithIdentity({ processTableWithIdentityFn, processTableFn });
  } catch (error) {
    return {
      ok: false,
      status: "unknown",
      error: error?.message || String(error),
      livePids: [],
      groupSignalSafe: false,
      rootOwned: false,
      rootReplaced: ownershipState.rootReplaced,
      tracked,
    };
  }
  if (!Array.isArray(table)) {
    return {
      ok: false,
      status: "unknown",
      error: "process table reader returned non-array",
      livePids: [],
      groupSignalSafe: false,
      rootOwned: false,
      rootReplaced: ownershipState.rootReplaced,
      tracked,
    };
  }

  const byPid = new Map();
  for (const entry of table) {
    if (entry && Number.isInteger(entry.pid) && entry.pid > 1 && entry.pid !== selfPid) {
      byPid.set(entry.pid, entry);
    }
  }

  const owned = new Set();
  const verifiedParentPool = new Set();
  let rootOwned = false;

  // 1. Verify rootPid identity strictly before adding to owned or verifiedParentPool.
  const rootEntry = validRoot ? byPid.get(validRoot) : null;
  if (rootEntry) {
    const expectedRootStart = ownershipState.rootStart ?? tracked.get(validRoot)?.start ?? null;
    if (ownershipState.rootReplaced) {
      ownershipState.groupInvalidated = true;
    } else if (expectedRootStart !== null && rootEntry.start !== expectedRootStart) {
      // Root PID was reused by an unrelated process; reject root and its PGID permanently.
      ownershipState.rootReplaced = true;
      ownershipState.groupInvalidated = true;
    } else {
      ownershipState.rootStart = rootEntry.start;
      tracked.set(validRoot, { pid: validRoot, start: rootEntry.start });
      // Verified (pid, lstart) root (even if transiently zombie) is a verified parent;
      // only live non-zombie root belongs in owned.
      verifiedParentPool.add(validRoot);
      if (!isZombieStat(rootEntry.stat)) {
        owned.add(validRoot);
        rootOwned = true;
      }
    }
  }

  // 2. Retain previously tracked verified (pid, lstart) descendants across reparenting to PID 1.
  for (const [pid, identity] of tracked.entries()) {
    if (pid === validRoot && ownershipState.rootReplaced) continue;
    const entry = byPid.get(pid);
    if (!entry || entry.start !== identity.start) continue;
    verifiedParentPool.add(pid);
    if (!isZombieStat(entry.stat)) {
      owned.add(pid);
    }
  }

  // Helper: transitive closure strictly from verifiedParentPool (every parent has
  // confirmed (pid, lstart) identity in the current process table).
  const expandVerifiedDescendants = () => {
    for (let grew = true; grew; ) {
      grew = false;
      for (const entry of byPid.values()) {
        if (!verifiedParentPool.has(entry.ppid) || owned.has(entry.pid) || isZombieStat(entry.stat)) {
          continue;
        }
        const prev = tracked.get(entry.pid);
        if (prev && prev.start !== entry.start) continue;
        owned.add(entry.pid);
        verifiedParentPool.add(entry.pid);
        tracked.set(entry.pid, { pid: entry.pid, start: entry.start });
        grew = true;
      }
    }
  };

  expandVerifiedDescendants();

  // 3. Validate process-group continuity strictly before recruiting group members or
  //    allowing -validPgid signalling.
  let groupSignalSafe = false;
  if (validPgid && !ownershipState.rootReplaced && !ownershipState.groupInvalidated) {
    const groupLeaderEntry = byPid.get(validPgid);
    const groupLeaderReplaced = Boolean(
      groupLeaderEntry && !verifiedParentPool.has(validPgid)
    );
    let groupHasReusedTrackedPid = false;
    for (const entry of byPid.values()) {
      if (entry.pgid !== validPgid) continue;
      const prev = tracked.get(entry.pid);
      if (prev && prev.start !== entry.start) {
        groupHasReusedTrackedPid = true;
        break;
      }
    }
    if (groupLeaderReplaced || groupHasReusedTrackedPid) {
      ownershipState.groupInvalidated = true;
    } else {
      let hasVerifiedGroupMember = false;
      for (const pid of owned) {
        if (byPid.get(pid)?.pgid === validPgid) {
          hasVerifiedGroupMember = true;
          break;
        }
      }
      // On the very first scan only, if the detached leader already exited just before
      // snapshot 1 (leader absent, not replaced), any live processes still holding our
      // dedicated PGID are surviving group members. Once any scan has completed, require
      // at least one already-verified live member in validPgid to prove continuity.
      const allowInitialOrphanGroupCapture =
        !ownershipState.initialScanCompleted && !rootEntry && !groupLeaderEntry;
      if (hasVerifiedGroupMember || allowInitialOrphanGroupCapture) {
        let liveGroupMembers = 0;
        for (const entry of byPid.values()) {
          if (entry.pgid !== validPgid || isZombieStat(entry.stat)) continue;
          const prev = tracked.get(entry.pid);
          if (prev && prev.start !== entry.start) continue;
          owned.add(entry.pid);
          verifiedParentPool.add(entry.pid);
          tracked.set(entry.pid, { pid: entry.pid, start: entry.start });
          liveGroupMembers += 1;
        }
        if (liveGroupMembers > 0) {
          groupSignalSafe = true;
          expandVerifiedDescendants();
        } else {
          ownershipState.groupInvalidated = true;
        }
      } else {
        // Zero verified live members remain in validPgid; the kernel may now recycle it.
        ownershipState.groupInvalidated = true;
      }
    }
  }

  ownershipState.initialScanCompleted = true;
  return {
    ok: true,
    status: "verified",
    error: null,
    livePids: [...owned],
    groupSignalSafe,
    rootOwned,
    rootReplaced: ownershipState.rootReplaced,
    tracked,
  };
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
// 2. Send SIGTERM strictly to verified owned PIDs (and -validPgid ONLY when group
//    continuity is verified in the current scan).
// 3. Poll up to gracefulMs (re-scanning for late-spawned children, tracking reparented
//    PIDs, and retrying transient ps errors without ever treating a failed scan as exit).
// 4. Escalate to SIGKILL strictly to verified live owned PIDs (and -validPgid ONLY when
//    group continuity is verified); never blindly signal unverified PIDs during ps errors.
// 5. Poll up to forcedMs and require a confirming ps scan proving zero verified owned
//    survivors + immediate child exit before returning exited=true.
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
    return {
      exited: Boolean(exited),
      forceKilled,
      remainingPids: [],
      unverifiedPids: [],
      verificationStatus: exited ? "verified" : "child_alive",
      verificationError: null,
    };
  }

  const tracked = new Map();
  const ownershipState = {
    initialScanCompleted: false,
    rootStart: null,
    rootReplaced: false,
    groupInvalidated: false,
  };
  const scan = () =>
    listOwnedProcessTree(validRoot, {
      processGroupId: validPgid,
      tracked,
      state: ownershipState,
      processTableWithIdentityFn,
      processTableFn,
    });

  const termSignalled = new Set();
  const killSignalled = new Set();
  let groupTermSignalled = false;
  let groupKillSignalled = false;
  let forceKilled = false;

  const signalVerifiedScan = (scanResult, signal) => {
    if (!scanResult?.ok) return;
    if (validPgid && scanResult.groupSignalSafe) {
      if (signal === "SIGTERM" && !groupTermSignalled) {
        safeSignal(killFn, -validPgid, signal);
        groupTermSignalled = true;
      } else if (signal === "SIGKILL" && !groupKillSignalled) {
        safeSignal(killFn, -validPgid, signal);
        groupKillSignalled = true;
        forceKilled = true;
      }
    }
    if (scanResult.rootOwned && !isChildExited()) {
      child?.kill?.(signal);
      if (signal === "SIGKILL") forceKilled = true;
    }
    const sentSet = signal === "SIGTERM" ? termSignalled : killSignalled;
    for (const pid of scanResult.livePids) {
      if (!sentSet.has(pid)) {
        safeSignal(killFn, pid, signal);
        sentSet.add(pid);
        if (signal === "SIGKILL") forceKilled = true;
      }
    }
  };

  // Initial pre-signal snapshot so grandchildren are recorded before parent exits/reparents them.
  let lastScan = scan();
  if (lastScan.ok) {
    signalVerifiedScan(lastScan, "SIGTERM");
  }

  const waitUntilAllGone = async (budgetMs, activeSignal) => {
    const deadline = Date.now() + Math.max(0, budgetMs);
    for (;;) {
      lastScan = scan();
      if (lastScan.ok) {
        if (lastScan.livePids.length > 0) {
          signalVerifiedScan(lastScan, activeSignal);
        }
        if (isChildExited() && lastScan.livePids.length === 0) {
          return true;
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await delay(Math.min(pollMs, remaining));
    }
  };

  let allExited = await waitUntilAllGone(gracefulMs, "SIGTERM");
  if (!allExited) {
    lastScan = scan();
    if (lastScan.ok && lastScan.livePids.length > 0) {
      signalVerifiedScan(lastScan, "SIGKILL");
    }
    allExited = await waitUntilAllGone(forcedMs, "SIGKILL");
  }
  if (!allExited) {
    lastScan = scan();
  }
  if (!lastScan.ok) {
    return {
      exited: false,
      forceKilled,
      remainingPids: [],
      unverifiedPids: [...tracked.keys()],
      verificationStatus: "unverified",
      verificationError: `process_table_read_failed: ${lastScan.error || "unknown error"}`,
    };
  }
  const exited = Boolean(isChildExited() && lastScan.livePids.length === 0);
  return {
    exited,
    forceKilled,
    remainingPids: lastScan.livePids,
    unverifiedPids: [],
    verificationStatus: exited ? "verified" : "survivors_present",
    verificationError: null,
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
