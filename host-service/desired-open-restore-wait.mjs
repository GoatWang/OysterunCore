// P361: provider-independent desired-open restore waiting. A restoring Session
// is judged only from the common runtime signals every provider adapter emits:
// a "session.ready" event (or `_ready === true`), an "error", or an "exit".
// The per-Session pacing interval only decides when the next queued Session
// may start; it is never a failure. Only the total limit fails a slow Session.

export const RESTORE_MAX_CONCURRENCY = 4;
export const RESTORE_PACING_MS = 30_000;

export async function runRestoreWorkers(queue, start) {
  const records = queue.values();
  async function worker() {
    for (const record of records) await start(record);
  }
  await Promise.all(Array.from({ length: Math.min(RESTORE_MAX_CONCURRENCY, queue.length) }, worker));
}

export const DESIRED_OPEN_RESTORE_TOTAL_TIMEOUT_MS = 10 * 60 * 1000;

// Resolves { state: "ready" } or { state: "failed", reason }.
export function waitForDesiredOpenRestoreTerminal(
  session,
  { totalTimeoutMs, readFailureReason = () => null }
) {
  if (!session) {
    return Promise.resolve({ state: "failed", reason: "provider_runtime_exited" });
  }
  if (session._ready === true) return Promise.resolve({ state: "ready" });
  if (totalTimeoutMs === 0) {
    return Promise.resolve({ state: "failed", reason: "restore_timeout" });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => finish({ state: "failed", reason: "restore_timeout" }),
      totalTimeoutMs
    );
    timer.unref?.();
    function finish(outcome) {
      clearTimeout(timer);
      session.off("event", onEvent);
      session.off("error", onError);
      session.off("exit", onExit);
      resolve(outcome);
    }
    function onEvent(event) {
      if (event?.type === "session.ready") finish({ state: "ready" });
    }
    function onError() {
      finish({
        state: "failed",
        reason: readFailureReason() || "provider_runtime_restore_failed",
      });
    }
    function onExit() {
      finish({ state: "failed", reason: "provider_runtime_exited" });
    }
    session.on("event", onEvent);
    session.on("error", onError);
    session.on("exit", onExit);
  });
}

// Resolves when `terminal` settles or `pacingMs` has passed, whichever is
// first. The caller keeps `terminal` and settles the Session later.
export function waitForDesiredOpenRestorePacing(terminal, pacingMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, pacingMs);
    timer.unref?.();
    terminal.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      }
    );
  });
}
