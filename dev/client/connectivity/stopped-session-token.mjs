// P491: a Session which becomes stopped cannot keep using the live Matrix
// facade token cached while it was running. Keep this policy independent of
// React so both the list transition and the /sync failure are cheap to test.

export function reconcileStoppedSessionTokens(rows, { forget, retainLive }) {
  const liveSessionIds = [];
  for (const row of rows) {
    if (row?.running === true) {
      liveSessionIds.push(row.session_id);
    } else if (row?.running === false) {
      forget(row.session_id);
    }
  }
  retainLive(liveSessionIds);
}

export function isStoppedSessionForbiddenSyncError(error) {
  if (!error || typeof error !== "object") return false;
  const status = error.httpStatus ?? error.status;
  return status === 403 && error.errcode === "M_FORBIDDEN";
}

// Correction 3: every entry point (Sessions page, sidebar Stopped row, message
// search, browser history) opens a Session through ClientRoot. A target the
// ready list does not show running is stopped: listed with running=false, or
// only in the Stopped history. Its cached live bootstrap and warm client are
// retired before any cache or warm-pool lookup, so the open starts with a fresh
// bootstrap instead of a /sync on the old live token.
export function isStoppedSessionTarget(rows, sessionId) {
  if (!sessionId) return false;
  return !rows.some((row) => row?.session_id === sessionId && row?.running === true);
}

export function retireStoppedSessionTarget({ rows, sessionId, forgetToken, forgetCommitted, dropWarmClient }) {
  if (!isStoppedSessionTarget(rows, sessionId)) return false;
  forgetToken(sessionId);
  forgetCommitted(sessionId);
  dropWarmClient(sessionId);
  return true;
}

// P493: the other direction. A read-only bootstrap belongs to a Session that was
// stopped when it was fetched; the Session may have been resumed elsewhere since
// (CLI, another page or device). It is never reused: the next open asks the Host
// for a new bootstrap, and the Host answers live or read-only.
export function isReusableMatrixBootstrap(bootstrap) {
  return Boolean(bootstrap) && bootstrap.read_only !== true;
}

// P493: the shown read-only Chat becomes live when its Session is resumed
// elsewhere. The signal is the Sessions collection the Host already pushes (the
// resume admits the Session as a running row); the page-visible / App-foreground
// re-check asks the Host directly. One rebuild per resume: a Session seen
// running again is not rebuilt a second time until it is seen not running.
export function createReadOnlyResumeWatch() {
  let rebuiltForSessionId = null;
  return {
    /** True when the shown read-only Session's row is running and no rebuild was started for it yet. */
    shouldRebuild({ readOnly, sessionId, rows }) {
      if (!readOnly || !sessionId) return false;
      const running = rows.some((row) => row?.session_id === sessionId && row?.kind === "running");
      if (!running) {
        if (rebuiltForSessionId === sessionId) rebuiltForSessionId = null;
        return false;
      }
      if (rebuiltForSessionId === sessionId) return false;
      rebuiltForSessionId = sessionId;
      return true;
    },
    /** The shown Chat is live: a later stop and resume is a new resume. */
    reset() {
      rebuiltForSessionId = null;
    },
    /** The Host said the shown read-only Session is live (re-check on visible / foreground). */
    shouldRebuildFromHostStatus({ readOnly, sessionId, status }) {
      if (!readOnly || !sessionId || status?.session_id !== sessionId || status?.alive !== true) return false;
      if (rebuiltForSessionId === sessionId) return false;
      rebuiltForSessionId = sessionId;
      return true;
    },
  };
}
