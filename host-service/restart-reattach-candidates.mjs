// P450 / P591: which Sessions of a restart's original snapshot the one
// automatic re-attach starts again, and how the Host records the result.
//
// P591 (Owner 2026-11-17, Q1 A / Q2 A): a Session that came back in this
// restart and exited later stays stopped, and a Session that is no longer
// desired-open (stopped by the user) is never started again. A Session that
// never came back keeps the P450 single retry.

// The settled state of one snapshot Session from its live runtime (or null)
// and this Host's desired-open restore outcome (or null).
export function restartReattachSettledState(session, outcome) {
  if (session?.providerAuthRequired) return { state: "failed", reason: "provider_sign_in_required" };
  if (session?.alive === true && session._ready === true) return { state: "ready", reason: null };
  if (outcome?.state === "failed") return { state: "failed", reason: outcome.reason || "provider_runtime_restore_failed" };
  if (!session) return { state: "failed", reason: "provider_runtime_exited" };
  if (session.hostRestartRestore?.restore_status === "provider_runtime_restore_failed") {
    return { state: "failed", reason: session.hostRestartRestore.restore_error || "provider_runtime_restore_failed" };
  }
  return { state: "starting", reason: null };
}

// Wait for the provider's own ready/failure signal. The total restore limit
// bounds a runtime that never reports either. Inspect all pending IDs together.
async function waitForStartingRestartSessions(rows, settledState, totalMs, {
  now = Date.now, sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const pending = new Set(rows.map(row => row.session_id));
  const deadline = now() + totalMs;
  while (pending.size) {
    for (const id of pending) {
      if (settledState(id).state !== "starting") pending.delete(id);
    }
    const remaining = deadline - now();
    if (!pending.size || remaining <= 0) break;
    await sleep(Math.min(1000, remaining));
  }
  return pending;
}

// Selection inputs:
// rows                 snapshot rows that were alive or ready before the restart
// settledState(id)     { state: "ready" | "starting" | "failed", reason }
// restoreOutcome(id)   this Host's desired-open restore outcome, or null
// desiredOpenIds       Set of Session ids in the desired-open list, or null
//                      when that list cannot be read
// savedResumeIds       Map of Session id to the saved provider resume id
export function selectRestartReattachCandidates({
  rows,
  settledState,
  restoreOutcome,
  desiredOpenIds,
  savedResumeIds,
  normalize = (value) => (typeof value === "string" && value.trim() ? value.trim() : null),
}) {
  const candidates = [];
  const skipped = [];
  for (const row of rows) {
    const current = settledState(row.session_id);
    const entry = { session_id: row.session_id, session_name: row.session_name || null, provider: row.provider || null };
    if (current.state === "ready") { skipped.push({ ...entry, reason: "already_running" }); continue; }
    if (current.state === "starting") { skipped.push({ ...entry, reason: "still_starting" }); continue; }
    if (current.reason === "provider_sign_in_required") { skipped.push({ ...entry, reason: current.reason }); continue; }
    // Only a Session the Host is still asked to keep open may be started again.
    if (!desiredOpenIds) { skipped.push({ ...entry, reason: "desired_open_unavailable" }); continue; }
    if (!desiredOpenIds.has(row.session_id)) { skipped.push({ ...entry, reason: "not_desired_open" }); continue; }
    // It was ready in this restart and stopped afterwards: it keeps its stop reason.
    if (restoreOutcome(row.session_id)?.state === "ready") {
      skipped.push({ ...entry, reason: "exited_after_restore" });
      continue;
    }
    const saved = normalize(savedResumeIds.get(row.session_id));
    const snapshotResume = normalize(row.provider_resume_id);
    if (saved && snapshotResume && saved !== snapshotResume) {
      skipped.push({ ...entry, reason: "changed_since_snapshot" });
      continue;
    }
    candidates.push(row);
  }
  return { candidates, skipped };
}

// One consumed snapshot, one decision after the original providers settle,
// and one final observation after the eligible retries settle.
export async function reattachConsumedRestartSessions({ state, sessionManager, getSessionHistory,
  totalMs, clock, record, restore }) {
  const settledState = id => restartReattachSettledState(
    sessionManager.getSession(id), sessionManager.getDesiredOpenRestoreOutcome(id));
  const attemptedAt = new Date().toISOString();
  const rows = (state.runtime_snapshot?.sessions || [])
    .filter((row) => row?.session_id && (row.alive_before_restart || row.ready_before_restart));
  // P828: protect snapshot Sessions from TTL pruning while P450 single retry runs.
  const rowIds = rows.map((row) => row.session_id);
  sessionManager.beginDesiredOpenReattachProtection?.(rowIds);
  try {
    const expired = await waitForStartingRestartSessions(rows, settledState, totalMs, clock);
    const { candidates, skipped } = selectRestartReattachCandidates({
      rows,
      settledState: (id) => {
        const current = settledState(id);
        return current.state === "starting" && expired.has(id)
          ? { state: "failed", reason: "restore_timeout" } : current;
      },
      restoreOutcome: (sessionId) => sessionManager.getDesiredOpenRestoreOutcome(sessionId),
      desiredOpenIds: sessionManager.listDesiredOpenSessionIds(),
      savedResumeIds: new Map(getSessionHistory().map((record) => [record.session_id, record.provider_resume_id])),
    });
    // Durable before any provider starts: a crash here cannot re-attach twice.
    record({
      status: "running", attempted_at: attemptedAt, candidate_ids: candidates.map((row) => row.session_id), skipped,
    });
    for (const row of candidates) {
      // A runtime that failed but did not exit is stopped before its single retry.
      if (sessionManager.getSession(row.session_id)) {
        try { await sessionManager.killSession(row.session_id); } catch { /* absence is the goal */ }
      }
      sessionManager.clearDesiredOpenRestoreFailure(row.session_id);
    }
    while (sessionManager.providerUpdateFinished) await sessionManager.providerUpdateFinished;
    const restored = candidates.length
      ? await restore(candidates, attemptedAt)
      : { restored: [], failed: [], skipped: [] };
    await waitForStartingRestartSessions(restored.restored, settledState, totalMs, clock);
    const attemptedIds = new Set([...restored.restored, ...restored.failed].map(row => row.session_id));
    const names = new Map(candidates.map((row) => [row.session_id, row.session_name || null]));
    const reattached = [];
    const stillFailed = restored.failed.map((row) => ({ session_id: row.session_id,
      session_name: names.get(row.session_id) || null, reason: row.reason || "provider_runtime_restore_failed" }));
    for (const row of restored.restored) {
      const settled = settledState(row.session_id);
      if (settled.state === "ready") reattached.push({ session_id: row.session_id, session_name: names.get(row.session_id) || null });
      else stillFailed.push({ session_id: row.session_id, session_name: names.get(row.session_id) || null,
        reason: settled.state === "starting" ? "did_not_become_ready" : settled.reason });
    }
    // P828: start the 60-minute TTL from the final P450 retry failure timestamp.
    for (const failure of stillFailed) {
      sessionManager.finalizeDesiredOpenRestoreFailure?.(failure.session_id, {
        reason: failure.reason,
      });
    }
    const reasons = new Map([...skipped, ...restored.skipped, ...stillFailed].map((row) => [row.session_id, row.reason]));
    // A missing folder removes the Session from desired-open during the first pass.
    // Keep that observed cause when explaining why it could not be retried.
    for (const failure of state.restore_result?.session_restore?.failed || []) {
      if (failure.reason === "agent_folder_missing" && reasons.get(failure.session_id) === "not_desired_open") {
        reasons.set(failure.session_id, failure.reason);
      }
    }
    // Every snapshot Session that is not running at the end, with its reason.
    // P591: a Session that came back and stopped later keeps its own recorded stop reason (e.g. out of memory).
    const stopRecords = new Map(getSessionHistory().map((record) => [record.session_id, record]));
    const notRunning = rows.map((row) => ({ row, settled: settledState(row.session_id) }))
      .filter(({ settled }) => settled.state !== "ready")
      .map(({ row, settled }) => {
        const reason = settled.state === "starting" ? "did_not_become_ready"
          : reasons.get(row.session_id) && reasons.get(row.session_id) !== "still_starting"
            ? reasons.get(row.session_id) : settled.reason;
        const stopRecord = reason === "exited_after_restore" ? stopRecords.get(row.session_id) : null;
        return { session_id: row.session_id, session_name: row.session_name || null, reason,
          retried: attemptedIds.has(row.session_id),
          ...(reason === "exited_after_restore" ? {
            stop_reason: stopRecord?.restore_failed_reason || null,
            stop_oom_confirmed: stopRecord?.restore_failed_oom_confirmed === true,
          } : {}) };
      });
    const result = { status: "completed", attempted_at: attemptedAt, completed_at: new Date().toISOString(),
      reattached, still_failed: stillFailed, skipped, not_running: notRunning };
    record(result);
    return result;
  } finally {
    sessionManager.endDesiredOpenReattachProtection?.(rowIds);
  }
}
