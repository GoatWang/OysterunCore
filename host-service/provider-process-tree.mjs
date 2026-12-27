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

export function captureProcessStartIdentity(pid, options = {}) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return null;
  try {
    if (
      typeof options.processTableWithIdentityFn === "function" ||
      typeof options.processTableFn === "function"
    ) {
      const entries = readProcessTableWithIdentity(options);
      const entry = Array.isArray(entries)
        ? entries.find((item) => item && item.pid === pid)
        : null;
      return typeof entry?.start === "string" && entry.start.trim()
        ? entry.start.trim()
        : null;
    }
    const text = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 1_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const line = String(text)
      .split("\n")
      .map((item) => item.trim())
      .find(Boolean);
    return line || null;
  } catch {
    return null;
  }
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
//   * Accepts an optional spawn-time `initialRootStart` identity when available.
//   * Once `childExited` is true OR any valid snapshot observes `rootPid` absent
//     before `rootStart` is established, permanently forbids learning a first
//     root identity from any later occupant at `rootPid` (`rootIdentityLost = true`,
//     `groupInvalidated = true`).
//   * Once `rootPid` is observed absent or `childExited` is true, never treats a
//     later occupant at `rootPid` as our original root (blocks PID reuse including
//     same-second lstart collisions).
//   * Never adds an unverified or absent `rootPid` to the parent expansion pool.
//   * Never acquires an orphan process group by PGID number alone; validates
//     process-group continuity via an already-verified owned member immediately
//     before group recruitment or `-validPgid` signalling.
// - Retains verified previously tracked (pid, lstart) descendants across
//   reparenting to PID 1 and across failed process-table reads, while
//   immediately retiring any tracked descendant observed absent or replaced in
//   a valid process-table scan so a later occupant reusing the same PID (even
//   within the same 1-second lstart resolution) can never be re-admitted on
//   the stale (pid, lstart) entry alone.
export function listOwnedProcessTree(
  rootPid,
  {
    processGroupId = null,
    tracked = new Map(),
    state = null,
    initialRootStart = null,
    childExited = false,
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
  const normalizedInitialRootStart =
    typeof initialRootStart === "string" && initialRootStart.trim()
      ? initialRootStart.trim()
      : null;
  const ownershipState = state || {
    initialScanCompleted: false,
    rootStart:
      normalizedInitialRootStart ??
      (validRoot ? tracked.get(validRoot)?.start ?? null : null),
    rootObserved: false,
    rootObservedAbsent: false,
    rootIdentityLost: false,
    rootReplaced: false,
    groupInvalidated: false,
  };
  if (
    ownershipState.rootStart === null &&
    normalizedInitialRootStart !== null &&
    !ownershipState.rootIdentityLost &&
    !ownershipState.rootReplaced
  ) {
    ownershipState.rootStart = normalizedInitialRootStart;
  }

  // If the immediate child already exited before root identity was ever established,
  // permanently forbid learning any later occupant at rootPid or trusting validPgid.
  if (childExited && ownershipState.rootStart === null && !ownershipState.rootIdentityLost) {
    ownershipState.rootIdentityLost = true;
    ownershipState.groupInvalidated = true;
  }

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
      rootIdentityLost: ownershipState.rootIdentityLost,
      ownershipEstablished: ownershipState.rootObserved,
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
      rootIdentityLost: ownershipState.rootIdentityLost,
      ownershipEstablished: ownershipState.rootObserved,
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
  const retiredPids = new Set();
  const retiredIdentities = new Set();
  const replacedTrackedPids = new Set();
  const processIdentityKey = (pid, start) => `${pid}:${typeof start === "string" ? start : ""}`;
  const retireTracked = (pid) => {
    const prev = tracked.get(pid);
    if (!prev) return false;
    tracked.delete(pid);
    retiredPids.add(pid);
    retiredIdentities.add(processIdentityKey(pid, prev.start));
    return true;
  };
  let rootOwned = false;

  // 1. Verify rootPid identity strictly before adding to owned or verifiedParentPool.
  const rootEntry = validRoot ? byPid.get(validRoot) : null;
  if (!rootEntry) {
    if (validRoot) {
      ownershipState.rootObservedAbsent = true;
      retireTracked(validRoot);
      if (ownershipState.rootStart === null) {
        // First valid snapshot observed rootPid absent before identity was established.
        ownershipState.rootIdentityLost = true;
        ownershipState.groupInvalidated = true;
      }
    }
  } else {
    const expectedRootStart = ownershipState.rootStart ?? tracked.get(validRoot)?.start ?? null;
    if (ownershipState.rootReplaced || ownershipState.rootIdentityLost) {
      ownershipState.rootReplaced = true;
      ownershipState.groupInvalidated = true;
      retireTracked(validRoot);
      replacedTrackedPids.add(validRoot);
    } else if (ownershipState.rootObservedAbsent) {
      // A previously absent/reaped rootPid can never resurrect; any reappearance is reuse.
      ownershipState.rootReplaced = true;
      ownershipState.groupInvalidated = true;
      retireTracked(validRoot);
      replacedTrackedPids.add(validRoot);
    } else if (childExited) {
      // Immediate child has already exited/been reaped; any process now at rootPid
      // cannot be trusted as our original root.
      if (expectedRootStart === null) {
        ownershipState.rootIdentityLost = true;
      }
      ownershipState.rootReplaced = true;
      ownershipState.groupInvalidated = true;
      retireTracked(validRoot);
      replacedTrackedPids.add(validRoot);
    } else if (expectedRootStart !== null && rootEntry.start !== expectedRootStart) {
      // Root PID was reused by an unrelated process; reject root and its PGID permanently.
      ownershipState.rootReplaced = true;
      ownershipState.groupInvalidated = true;
      retireTracked(validRoot);
      replacedTrackedPids.add(validRoot);
    } else if (expectedRootStart === null && ownershipState.initialScanCompleted) {
      // Never learn a first root identity after an earlier valid snapshot.
      ownershipState.rootIdentityLost = true;
      ownershipState.rootReplaced = true;
      ownershipState.groupInvalidated = true;
      retireTracked(validRoot);
      replacedTrackedPids.add(validRoot);
    } else {
      ownershipState.rootStart = rootEntry.start;
      ownershipState.rootObserved = true;
      tracked.set(validRoot, { pid: validRoot, start: rootEntry.start });
      // Verified (pid, lstart) root (even if transiently zombie while unreaped) is a
      // verified parent; only live non-zombie root belongs in owned.
      verifiedParentPool.add(validRoot);
      if (!isZombieStat(rootEntry.stat)) {
        owned.add(validRoot);
        rootOwned = true;
      }
    }
  }

  // 2. Retain continuously present verified (pid, lstart) descendants across
  //    reparenting to PID 1, and immediately retire any tracked descendant
  //    observed absent or replaced in this valid process-table scan.
  for (const [pid, identity] of [...tracked.entries()]) {
    if (pid === validRoot) {
      if (
        ownershipState.rootReplaced ||
        ownershipState.rootIdentityLost ||
        ownershipState.rootObservedAbsent ||
        childExited
      ) {
        retireTracked(pid);
      }
      continue;
    }
    const entry = byPid.get(pid);
    if (!entry) {
      // Confirmed absence in a valid scan breaks continuity permanently for this
      // tracked identity; never re-admit a future occupant on (pid, lstart) alone.
      retireTracked(pid);
      continue;
    }
    if (entry.start !== identity.start) {
      // Confirmed replacement in a valid scan; retire the old identity and mark
      // the PID as replaced for this scan's process-group continuity check.
      retireTracked(pid);
      replacedTrackedPids.add(pid);
      continue;
    }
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
        replacedTrackedPids.delete(entry.pid);
        grew = true;
      }
    }
  };

  expandVerifiedDescendants();

  // 3. Validate process-group continuity strictly before recruiting group members or
  //    allowing -validPgid signalling. Never acquire an orphan group by PGID number alone.
  let groupSignalSafe = false;
  if (
    validPgid &&
    !ownershipState.rootReplaced &&
    !ownershipState.rootIdentityLost &&
    !ownershipState.groupInvalidated
  ) {
    const groupLeaderEntry = byPid.get(validPgid);
    const groupLeaderReplaced = Boolean(
      groupLeaderEntry && !verifiedParentPool.has(validPgid)
    );
    let groupHasReusedTrackedPid = false;
    for (const entry of byPid.values()) {
      if (entry.pgid !== validPgid) continue;
      const prev = tracked.get(entry.pid);
      if (
        (prev && prev.start !== entry.start) ||
        (replacedTrackedPids.has(entry.pid) && !verifiedParentPool.has(entry.pid))
      ) {
        groupHasReusedTrackedPid = true;
        break;
      }
    }
    if (groupLeaderReplaced || groupHasReusedTrackedPid) {
      ownershipState.groupInvalidated = true;
    } else {
      // Strictly require at least one already-verified owned member (or the still-unreaped
      // verified leader) holding validPgid to prove the kernel has not recycled the PGID.
      let hasVerifiedGroupMember = false;
      for (const pid of owned) {
        if (byPid.get(pid)?.pgid === validPgid) {
          hasVerifiedGroupMember = true;
          break;
        }
      }
      if (
        !hasVerifiedGroupMember &&
        !childExited &&
        verifiedParentPool.has(validPgid) &&
        byPid.get(validPgid)?.pgid === validPgid
      ) {
        hasVerifiedGroupMember = true;
      }
      if (hasVerifiedGroupMember) {
        let liveGroupMembers = 0;
        for (const entry of byPid.values()) {
          if (entry.pgid !== validPgid || isZombieStat(entry.stat)) continue;
          const prev = tracked.get(entry.pid);
          if (
            (prev && prev.start !== entry.start) ||
            (replacedTrackedPids.has(entry.pid) && !verifiedParentPool.has(entry.pid))
          ) {
            continue;
          }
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
        // Zero verified members hold validPgid; the kernel may now recycle it.
        ownershipState.groupInvalidated = true;
      }
    }
  }

  ownershipState.initialScanCompleted = true;
  const liveIdentities = [...owned].map((pid) => {
    const start = tracked.get(pid)?.start ?? byPid.get(pid)?.start ?? "";
    return { pid, start, key: processIdentityKey(pid, start) };
  });
  return {
    ok: true,
    status: "verified",
    error: null,
    livePids: [...owned],
    liveIdentities,
    retiredPids: [...retiredPids],
    retiredIdentities: [...retiredIdentities],
    groupSignalSafe,
    rootOwned,
    rootReplaced: ownershipState.rootReplaced,
    rootIdentityLost: ownershipState.rootIdentityLost,
    ownershipEstablished: ownershipState.rootObserved,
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
  initialRootStart = null,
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
    rootStart:
      typeof initialRootStart === "string" && initialRootStart.trim()
        ? initialRootStart.trim()
        : null,
    rootObserved: false,
    rootObservedAbsent: false,
    rootIdentityLost: false,
    rootReplaced: false,
    groupInvalidated: false,
  };
  const termSignalled = new Set();
  const killSignalled = new Set();
  let groupTermSignalled = false;
  let groupKillSignalled = false;
  let forceKilled = false;

  let lastScanError = null;
  const scan = () => {
    const result = listOwnedProcessTree(validRoot, {
      processGroupId: validPgid,
      tracked,
      state: ownershipState,
      childExited: Boolean(isChildExited()),
      processTableWithIdentityFn,
      processTableFn,
    });
    if (result.ok && Array.isArray(result.retiredIdentities)) {
      for (const identityKey of result.retiredIdentities) {
        termSignalled.delete(identityKey);
        killSignalled.delete(identityKey);
      }
    } else if (!result.ok && result.error) {
      lastScanError = result.error;
    }
    return result;
  };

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
    const targets = Array.isArray(scanResult.liveIdentities)
      ? scanResult.liveIdentities
      : scanResult.livePids.map((pid) => ({ pid, key: `${pid}:` }));
    for (const { pid, key } of targets) {
      if (!sentSet.has(key)) {
        safeSignal(killFn, pid, signal);
        sentSet.add(key);
        if (signal === "SIGKILL") forceKilled = true;
      }
    }
  };

  const isOwnershipUnestablishedAndTerminal = () =>
    !ownershipState.rootObserved &&
    tracked.size === 0 &&
    (ownershipState.rootIdentityLost ||
      ownershipState.rootObservedAbsent ||
      ownershipState.rootReplaced ||
      Boolean(isChildExited()));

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
        if (isOwnershipUnestablishedAndTerminal()) {
          return false;
        }
        if (isChildExited() && ownershipState.rootObserved && lastScan.livePids.length === 0) {
          return true;
        }
      } else if (isOwnershipUnestablishedAndTerminal()) {
        return false;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await delay(Math.min(pollMs, remaining));
    }
  };

  let allExited = isOwnershipUnestablishedAndTerminal()
    ? false
    : await waitUntilAllGone(gracefulMs, "SIGTERM");
  if (!allExited && !isOwnershipUnestablishedAndTerminal()) {
    lastScan = scan();
    if (lastScan.ok && lastScan.livePids.length > 0) {
      signalVerifiedScan(lastScan, "SIGKILL");
    }
    if (!isOwnershipUnestablishedAndTerminal()) {
      allExited = await waitUntilAllGone(forcedMs, "SIGKILL");
    }
  }
  if (!allExited && !isOwnershipUnestablishedAndTerminal()) {
    lastScan = scan();
  }
  if (!ownershipState.rootObserved && tracked.size === 0) {
    const verificationError = !lastScan.ok
      ? `process_table_read_failed: ${lastScan.error || lastScanError || "unknown error"}`
      : lastScanError
        ? `ownership_unestablished_after_process_table_error: ${lastScanError}`
        : "ownership_unestablished_before_root_exit";
    return {
      exited: false,
      forceKilled,
      remainingPids: [],
      unverifiedPids: validRoot ? [validRoot] : [],
      verificationStatus: "unverified",
      verificationError,
    };
  }
  if (!lastScan.ok) {
    return {
      exited: false,
      forceKilled,
      remainingPids: [],
      unverifiedPids: tracked.size > 0 ? [...tracked.keys()] : validRoot ? [validRoot] : [],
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
