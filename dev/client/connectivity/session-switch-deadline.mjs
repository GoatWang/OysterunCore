// P508: a Session switch never waits without a limit (P506 rule: every request
// has a deadline and is sent again when the connection path changes).
//
// The whole pending switch has one deadline, generous enough for a slow
// residential network (Owner 2026-11-11: a slow but working network must never
// turn into a failure). The Session's chat credentials request is never aborted
// for being slow: if it has not answered after a while, one more request is sent
// next to it and the first answer wins; a lost request (an error) uses that one
// retry at once. When the connection path changes or recovers, the request is
// sent again on the new path at once (that does not use the retry). A request
// that never settles cannot hold the switch: the caller stops waiting when the
// deadline ends.

// About 45–60 s requested by the Owner; 50 s leaves a 40 s answer room for the
// client start and the first sync. The production 8802 logs hold no client-side
// timing of this request (see the P508 timing delivery).
export const SESSION_SWITCH_DEADLINE_MS = 50_000;
// No answer yet: one more request goes out, the first keeps running.
export const SESSION_SWITCH_SECOND_REQUEST_MS = 25_000;

export class SessionSwitchDeadlineError extends Error {
  constructor(message = "The Session switch ran out of time.") {
    super(message);
    this.name = "SessionSwitchDeadlineError";
  }
}

function abortReason(signal) {
  return signal.reason ?? new DOMException("Session transition replaced.", "AbortError");
}

// A signal that aborts when `parent` aborts or after `ms`; `expired()` tells which.
export function createSessionSwitchDeadline(
  parent,
  ms = SESSION_SWITCH_DEADLINE_MS,
  timers = globalThis
) {
  const controller = new AbortController();
  let expired = false;
  const onParent = () => controller.abort(abortReason(parent));
  const timer = timers.setTimeout(() => {
    expired = true;
    controller.abort(new SessionSwitchDeadlineError());
  }, ms);
  if (parent.aborted) onParent();
  else parent.addEventListener("abort", onParent, { once: true });
  return {
    signal: controller.signal,
    expired: () => expired,
    dispose() {
      timers.clearTimeout(timer);
      parent.removeEventListener("abort", onParent);
    },
  };
}

// Settles like `promise`, or rejects as soon as `signal` aborts.
export function untilAborted(promise, signal) {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

export function connectionPathKey(status) {
  return [status?.active_path_kind || "", status?.connection_id || ""].join("|");
}

// Calls `listener` when the connection moves to another path or connection, or
// becomes connected again after a failure. The first status only sets the start.
export function watchConnectionPathChange(subscribe, listener) {
  if (typeof subscribe !== "function") return () => {};
  let key;
  let state;
  return subscribe((status) => {
    const nextKey = connectionPathKey(status);
    const nextState = status?.connection_state || "";
    const changed =
      key !== undefined &&
      (nextKey !== key || (nextState === "connected" && state !== "connected"));
    key = nextKey;
    state = nextState;
    if (changed) listener(status);
  });
}

function hasHttpStatus(error) {
  return [error?.httpStatus, error?.status].some((value) => Number.isInteger(value));
}

// Runs `request(attemptSignal)` until one attempt succeeds, inside `signal`.
export function requestWithSwitchRetry({
  request,
  signal,
  secondRequestMs = SESSION_SWITCH_SECOND_REQUEST_MS,
  retries = 1,
  subscribeConnection,
  timers = globalThis,
}) {
  return new Promise((resolve, reject) => {
    let retriesLeft = retries;
    let settled = false;
    let secondRequestTimer = null;
    const inFlight = new Set();
    const replaced = () => new DOMException("Session switch attempt replaced.", "AbortError");
    let unwatch = () => {};
    const onAbort = () => finish(reject, abortReason(signal));
    function finish(settle, value) {
      if (settled) return;
      settled = true;
      if (secondRequestTimer !== null) timers.clearTimeout(secondRequestTimer);
      signal.removeEventListener("abort", onAbort);
      unwatch();
      // Attempts still running are no longer awaited; cancel them where the path allows.
      for (const attempt of inFlight) attempt.abort(replaced());
      inFlight.clear();
      settle(value);
    }
    function useRetry() {
      if (retriesLeft <= 0) return false;
      retriesLeft -= 1;
      start();
      return true;
    }
    function onError(error) {
      // An HTTP answer is the Host's decision, not a lost request.
      if (hasHttpStatus(error)) return finish(reject, error);
      if (inFlight.size > 0) return; // another attempt may still answer
      if (useRetry()) return;
      finish(reject, error);
    }
    function start() {
      const attempt = new AbortController();
      inFlight.add(attempt);
      Promise.resolve()
        .then(() => request(attempt.signal))
        .then(
          (value) => {
            if (settled || !inFlight.delete(attempt)) return;
            finish(resolve, value);
          },
          (error) => {
            if (settled || !inFlight.delete(attempt)) return;
            onError(error);
          }
        );
    }
    if (signal.aborted) {
      settled = true;
      reject(abortReason(signal));
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    unwatch = watchConnectionPathChange(subscribeConnection, () => {
      if (settled) return;
      // The old path is gone: send again on the new one now (the retry stays available).
      for (const attempt of inFlight) attempt.abort(replaced());
      inFlight.clear();
      start();
    });
    start();
    secondRequestTimer = timers.setTimeout(() => {
      secondRequestTimer = null;
      if (!settled) useRetry();
    }, secondRequestMs);
  });
}

export const SESSION_SWITCH_TIMEOUT_MESSAGE =
  "The Host did not answer in time, so the Session did not open.";
export const SESSION_SWITCH_CONNECTION_MESSAGE =
  "The connection to the Host was interrupted, so the Session did not open.";

// A readable message for a switch that failed on the connection, or null to keep
// the error's own message (an answer from the Host, such as not permitted). The
// existing Retry (↻, "Retry opening Session") stays next to it.
export function readableSessionSwitchError(error) {
  if (!error || hasHttpStatus(error)) return null;
  if (error.name === "SessionSwitchDeadlineError" || error.name === "TimeoutError") {
    return SESSION_SWITCH_TIMEOUT_MESSAGE;
  }
  const message = typeof error.message === "string" ? error.message : "";
  if (/timed out/i.test(message)) return SESSION_SWITCH_TIMEOUT_MESSAGE;
  if (
    error.name === "AbortError" ||
    /abort/i.test(message) ||
    /failed to fetch|load failed|network ?error|networkerror|connection (was )?(lost|closed|reset)/i.test(message)
  ) {
    return SESSION_SWITCH_CONNECTION_MESSAGE;
  }
  return null;
}
