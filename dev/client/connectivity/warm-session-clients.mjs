// P408: the Chat page keeps the Matrix clients of the most recently opened
// other Sessions running ("warm"), so switching back shows their latest
// messages at once (Owner Q1 A: 5, not counting the current Session).
// A warm client has no UI: it sends no read receipt, read-visit or typing and
// plays no notification (nothing in the page listens to it until it becomes
// current again). This module owns only the bookkeeping; the caller provides
// how a client is retired (store save, stop, probe disposal).

export const WARM_SESSION_CLIENT_LIMIT = 5;

function normalizeSessionId(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

export function createWarmSessionClientPool({
  limit = WARM_SESSION_CLIENT_LIMIT,
  retire,
  now = () => Date.now(),
} = {}) {
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error("Warm Session client limit must be a non-negative integer.");
  }
  if (typeof retire !== "function") {
    throw new Error("Warm Session client pool requires a retire function.");
  }
  // Insertion order is the least-recently-used order.
  const entries = new Map();

  function remove(sessionId, reason) {
    const entry = entries.get(sessionId);
    if (!entry) return false;
    entries.delete(sessionId);
    retire(entry, reason);
    return true;
  }

  return {
    /** Keeps the client of a Session the page is leaving; the oldest beyond the limit is retired. */
    park(sessionId, value) {
      const id = normalizeSessionId(sessionId);
      if (!id) throw new Error("A warm Session client requires a Session id.");
      if (entries.has(id)) remove(id, "replaced");
      if (limit === 0) {
        retire({ sessionId: id, ...value, parkedAt: now() }, "limit");
        return;
      }
      entries.set(id, { sessionId: id, ...value, parkedAt: now() });
      while (entries.size > limit) {
        remove(entries.keys().next().value, "limit");
      }
    },

    /** Takes the warm client of the Session the page switches to (it is no longer warm). */
    take(sessionId) {
      const id = normalizeSessionId(sessionId);
      const entry = entries.get(id);
      if (!entry) return undefined;
      entries.delete(id);
      return entry;
    },

    /** Retires one Session's warm client (stopped, token rejected, unusable). */
    drop(sessionId, reason) {
      return remove(normalizeSessionId(sessionId), reason);
    },

    /** Retires every warm client whose Session is no longer live. */
    retainLive(liveSessionIds, reason = "session_not_live") {
      const live = new Set([...liveSessionIds].map(normalizeSessionId));
      for (const id of [...entries.keys()]) {
        if (!live.has(id)) remove(id, reason);
      }
    },

    /** Retires every warm client (page teardown, sign-out). */
    clear(reason = "cleared") {
      for (const id of [...entries.keys()]) remove(id, reason);
    },

    has(sessionId) {
      return entries.has(normalizeSessionId(sessionId));
    },

    sessionIds() {
      return [...entries.keys()];
    },

    get size() {
      return entries.size;
    },
  };
}

/**
 * Whether a warm client can be shown as it is: running, holding the bound
 * room, and its sync loop not stopped or failed (RECONNECTING recovers by
 * itself and is nudged by the caller).
 */
export function isWarmSessionClientUsable({ clientRunning, syncState, hasRoom }) {
  if (clientRunning !== true || hasRoom !== true) return false;
  return ["SYNCING", "PREPARED", "CATCHUP", "RECONNECTING"].includes(String(syncState || ""));
}
