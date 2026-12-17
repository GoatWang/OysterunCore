// Desired-open membership is restore intent, not a live runtime. The Host
// owns the bounded reconciliation and explicitly reports when it is active.
export function selectRunningDesiredOpenSessions(restore) {
  if (
    restore?.running !== true ||
    restore.status !== "restoring" ||
    restore.completed_at ||
    !Array.isArray(restore.sessions)
  ) {
    return [];
  }
  return restore.sessions.filter(
    (entry) => entry?.state === "pending" || entry?.state === "restoring"
  );
}
