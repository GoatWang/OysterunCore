// P389: the Chat page reports its own Matrix sync loop state through the
// browser transport diagnostics (no user-visible UI). matrix-js-sdk runs one
// loop: sync request -> store.setSyncData -> store.save -> next request. The
// probe records which of these the loop is in, when the last sync request was
// sent and answered, and the error when the loop stopped, and reports it when
// the page returns to the foreground, when the loop stalls while visible, when
// the sync state turns to an error, and when a store operation fails.
//
// P389 root cause: on the iPhone App, iOS suspends the page while
// store.save() is writing the sync cache to IndexedDB; that write never
// completes after the App returns, and matrix-js-sdk awaits it inside the sync
// loop, so the loop stops without an error. The store is only a cache (the SDK
// itself degrades to memory on IndexedDB errors), so the loop's wait for a
// store write is released after STORE_RELEASE_AFTER_MS while the write goes
// on, and a call made while an earlier write of the same kind is still
// unfinished does not wait at all.
const MATRIX_SYNC_PATH = /\/_matrix\/client\/[^/]+\/sync(?:\?|$)/;
const REPORTED_SYNC_STATES = new Set(["ERROR", "RECONNECTING", "STOPPED"]);
export const MATRIX_SYNC_LOOP_STALL_MS = 90_000;
export const STORE_RELEASE_AFTER_MS = 10_000;
const STALL_CHECK_INTERVAL_MS = 15_000;

function errorCode(error) {
  // Matrix errcode, then a string code, then the error name (a DOMException's
  // numeric code, such as 20 for an abort, says less than its name).
  const code = typeof error?.code === "string" ? error.code : null;
  const value = error?.errcode || code || error?.name || "error";
  return String(value).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "error";
}

function elapsed(now, at) {
  return at === null ? undefined : Math.max(0, Math.round(now - at));
}

export function createMatrixSyncLoopProbe({
  report,
  now = () => Date.now(),
  stallAfterMs = MATRIX_SYNC_LOOP_STALL_MS,
  checkEveryMs = STALL_CHECK_INTERVAL_MS,
  storeReleaseAfterMs = STORE_RELEASE_AFTER_MS,
  windowRef = globalThis,
  documentRef = globalThis.document,
} = {}) {
  if (typeof report !== "function") {
    throw new Error("Matrix sync loop probe requires a report function");
  }
  const state = {
    client: null,
    stage: "idle",
    stageSince: now(),
    lastSyncRequestAt: null,
    lastSyncResponseAt: null,
    syncState: "none",
    lastErrorCode: null,
    stallReported: false,
  };
  const cleanups = [];

  const enterStage = (stage) => {
    state.stage = stage;
    state.stageSince = now();
  };

  const loopRunning = () => {
    const running = state.client?.syncApi?.running;
    return typeof running === "boolean" ? String(running) : "unknown";
  };

  const snapshot = (reason, extra = {}) => {
    const at = now();
    const event = {
      event_type: "matrix_sync_loop_state",
      reason,
      sync_state: state.syncState,
      stage: state.stage,
      loop_running: loopRunning(),
      stage_duration_ms: elapsed(at, state.stageSince),
      since_last_sync_request_ms: elapsed(at, state.lastSyncRequestAt),
      since_last_sync_response_ms: elapsed(at, state.lastSyncResponseAt),
      ...extra,
    };
    if (state.lastErrorCode && !event.error_code) event.error_code = state.lastErrorCode;
    for (const key of Object.keys(event)) if (event[key] === undefined) delete event[key];
    report(event);
    return event;
  };

  const isStalled = () => {
    const at = now();
    if (state.stage !== "idle") return at - state.stageSince >= stallAfterMs;
    const since = state.lastSyncRequestAt ?? state.stageSince;
    return at - since >= stallAfterMs;
  };

  const unfinishedStoreWrites = new Map();

  const wrapStoreMethod = (store, method, stage) => {
    const original = store[method];
    if (typeof original !== "function") {
      throw new Error(`Matrix store has no ${method}()`);
    }
    store[method] = function probedStoreMethod(...args) {
      const earlierUnfinished = unfinishedStoreWrites.get(method);
      enterStage(stage);
      let result;
      try {
        result = original.apply(this, args);
      } catch (error) {
        state.lastErrorCode = errorCode(error);
        snapshot("store_error", { error_code: state.lastErrorCode });
        enterStage("idle");
        throw error;
      }
      let settled = false;
      const operation = Promise.resolve(result).then(
        (value) => {
          settled = true;
          if (unfinishedStoreWrites.get(method) === operation) unfinishedStoreWrites.delete(method);
          if (state.stage === stage) enterStage("idle");
          return value;
        },
        (error) => {
          settled = true;
          if (unfinishedStoreWrites.get(method) === operation) unfinishedStoreWrites.delete(method);
          state.lastErrorCode = errorCode(error);
          snapshot("store_error", { error_code: state.lastErrorCode });
          if (state.stage === stage) enterStage("idle");
          throw error;
        },
      );
      unfinishedStoreWrites.set(method, operation);
      // An earlier write of this kind never finished: the store is stuck, so
      // the loop does not wait for this one either.
      if (earlierUnfinished) {
        operation.catch(() => {});
        enterStage("idle");
        return Promise.resolve(undefined);
      }
      return new Promise((resolve, reject) => {
        const timer = windowRef.setTimeout(() => {
          if (settled) return;
          snapshot("store_released");
          enterStage("idle");
          resolve(undefined);
        }, storeReleaseAfterMs);
        operation.then(
          (value) => {
            windowRef.clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            windowRef.clearTimeout(timer);
            reject(error);
          },
        );
      });
    };
  };

  return {
    // The Matrix client's fetchFn: sync requests are timed, others pass through.
    wrapFetch(fetchFn) {
      return (input, init) => {
        const url = typeof input === "string" ? input : input?.url || String(input);
        if (!MATRIX_SYNC_PATH.test(url)) return fetchFn(input, init);
        state.lastSyncRequestAt = now();
        state.stallReported = false;
        enterStage("sync_request");
        return Promise.resolve()
          .then(() => fetchFn(input, init))
          .then(
            (response) => {
              state.lastSyncResponseAt = now();
              if (state.stage === "sync_request") enterStage("idle");
              return response;
            },
            (error) => {
              state.lastErrorCode = errorCode(error);
              if (state.stage === "sync_request") enterStage("idle");
              throw error;
            },
          );
      };
    },

    wrapStore(store) {
      wrapStoreMethod(store, "setSyncData", "store_set_sync_data");
      wrapStoreMethod(store, "save", "store_save");
      return store;
    },

    attach(client) {
      state.client = client;
      const onSync = (syncState, _previous, data) => {
        state.syncState = String(syncState || "none").toUpperCase();
        if (REPORTED_SYNC_STATES.has(state.syncState)) {
          if (data?.error) state.lastErrorCode = errorCode(data.error);
          snapshot("sync_state");
        }
      };
      client.on("sync", onSync);
      cleanups.push(() => client.removeListener("sync", onSync));

      const onForeground = () => {
        if (documentRef?.visibilityState === "hidden") return;
        snapshot("foreground");
      };
      documentRef?.addEventListener?.("visibilitychange", onForeground);
      windowRef?.addEventListener?.("pageshow", onForeground);
      cleanups.push(() => {
        documentRef?.removeEventListener?.("visibilitychange", onForeground);
        windowRef?.removeEventListener?.("pageshow", onForeground);
      });

      const timer = windowRef.setInterval(() => {
        if (documentRef?.visibilityState === "hidden" || state.stallReported) return;
        if (!isStalled()) return;
        state.stallReported = true;
        snapshot("stalled");
      }, checkEveryMs);
      cleanups.push(() => windowRef.clearInterval(timer));
      return this;
    },

    snapshot,

    dispose() {
      while (cleanups.length) cleanups.pop()();
    },
  };
}
