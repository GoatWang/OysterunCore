// Shared Layer 1 push-only draft persistence controller.
//
// Guarantees by construction:
// 1. Strictly one-way push (Local -> Adapter): never writes back into editor DOM/state.
// 2. Single-flight coalescing: at most one save is in flight at a time; edits during
//    an in-flight save coalesce into a single follow-up save with the latest snapshot.
// 3. IME composition safety: pauses debounced persistence while composing and resumes
//    cleanly on compositionend.
// 4. Lifecycle flush + cancellation: flush() returns an awaitable Promise (surviving
//    rapid close -> reopen); invalidate() bumps epoch, cancels timers/retries, and
//    aborts in-flight saves so Clear/Submit/Send can never be resurrected by stale saves.

export type DraftPersistenceSaveContext = {
  seq: number;
  signal: AbortSignal;
};

export type DraftPersistenceAdapter<TSnapshot, TResult = void> = {
  getSnapshot: () => TSnapshot;
  save: (snapshot: TSnapshot, ctx: DraftPersistenceSaveContext) => Promise<TResult> | TResult;
  onSaved?: (result: TResult, ctx: { seq: number; isSynced: boolean }) => void;
  onError?: (error: unknown, ctx: { seq: number; attempt: number; willRetry: boolean }) => void;
};

export type DraftPersistenceControllerOptions = {
  debounceMs?: number;
  retryDelaysMs?: readonly number[];
  now?: () => number;
};

export type DraftPersistenceController = {
  markDirty: () => void;
  setComposing: (composing: boolean) => void;
  flush: (options?: { force?: boolean }) => Promise<void>;
  waitForIdle: () => Promise<void>;
  invalidate: () => void;
  isDirty: () => boolean;
  getEditSeq: () => number;
  getSavedSeq: () => number;
  dispose: () => void;
};

const DEFAULT_DEBOUNCE_MS = 450;
const DEFAULT_RETRY_DELAYS_MS = [2000, 5000, 10000] as const;

export function createDraftPersistenceController<TSnapshot, TResult = void>(
  adapter: DraftPersistenceAdapter<TSnapshot, TResult>,
  options: DraftPersistenceControllerOptions = {}
): DraftPersistenceController {
  const debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const now = options.now ?? (() => Date.now());

  let disposed = false;
  let composing = false;
  let generation = 0;
  let localEditSeq = 0;
  let savedEditSeq = 0;
  let lastDirtyAt = 0;
  let retryAttempt = 0;
  let forceFlushTargetSeq = 0;

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightPromise: Promise<void> | null = null;
  let inFlightAbort: AbortController | null = null;

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleDebounce = (delayMs = debounceMs) => {
    clearDebounce();
    if (disposed || composing || localEditSeq <= savedEditSeq) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (disposed || composing || localEditSeq <= savedEditSeq) return;
      if (inFlightPromise) return;
      void startDrainLoop(false);
    }, Math.max(0, delayMs));
  };

  const scheduleRetry = (expectedGeneration: number) => {
    clearRetry();
    if (disposed || expectedGeneration !== generation) return;
    if (retryAttempt >= retryDelaysMs.length) return;
    const delay = retryDelaysMs[retryAttempt];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed || expectedGeneration !== generation) return;
      if (composing || localEditSeq <= savedEditSeq) return;
      if (inFlightPromise) return;
      void startDrainLoop(false);
    }, Math.max(0, delay));
  };

  const startDrainLoop = (immediateFollowUp: boolean): Promise<void> => {
    if (immediateFollowUp) {
      forceFlushTargetSeq = Math.max(forceFlushTargetSeq, localEditSeq);
    }
    if (inFlightPromise) {
      return inFlightPromise;
    }

    const run = async () => {
      while (!disposed && localEditSeq > savedEditSeq) {
        const needsForcedFlush = savedEditSeq < forceFlushTargetSeq;
        if (composing && !needsForcedFlush) break;

        clearDebounce();
        clearRetry();

        const runGeneration = generation;
        const sentSeq = localEditSeq;
        const snapshot = adapter.getSnapshot();
        const controller = new AbortController();
        inFlightAbort = controller;

        let succeeded = false;
        try {
          const result = await adapter.save(snapshot, { seq: sentSeq, signal: controller.signal });
          if (disposed || runGeneration !== generation || controller.signal.aborted) {
            break;
          }
          savedEditSeq = Math.max(savedEditSeq, sentSeq);
          if (savedEditSeq >= forceFlushTargetSeq) {
            forceFlushTargetSeq = 0;
          }
          retryAttempt = 0;
          succeeded = true;
          adapter.onSaved?.(result, {
            seq: sentSeq,
            isSynced: localEditSeq === savedEditSeq,
          });
        } catch (err) {
          if (disposed || runGeneration !== generation || controller.signal.aborted) {
            break;
          }
          const willRetry = retryAttempt < retryDelaysMs.length;
          adapter.onError?.(err, {
            seq: sentSeq,
            attempt: retryAttempt + 1,
            willRetry,
          });
          if (willRetry && savedEditSeq >= forceFlushTargetSeq) {
            scheduleRetry(runGeneration);
          }
          break;
        } finally {
          if (inFlightAbort === controller) {
            inFlightAbort = null;
          }
        }

        if (!succeeded || disposed || runGeneration !== generation) break;

        if (localEditSeq <= savedEditSeq) {
          forceFlushTargetSeq = 0;
          break;
        }

        if (savedEditSeq < forceFlushTargetSeq) {
          // Immediately chain one coalesced follow-up save before releasing inFlightPromise.
          continue;
        }

        if (composing) {
          break;
        }

        const remaining = Math.max(0, debounceMs - (now() - lastDirtyAt));
        if (remaining === 0) {
          continue;
        }
        scheduleDebounce(remaining);
        break;
      }
      if (savedEditSeq >= forceFlushTargetSeq) {
        forceFlushTargetSeq = 0;
      }
    };

    const promise = run().finally(() => {
      if (inFlightPromise === promise) {
        inFlightPromise = null;
      }
    });
    inFlightPromise = promise;
    return promise;
  };

  return {
    markDirty() {
      if (disposed) return;
      localEditSeq += 1;
      lastDirtyAt = now();
      retryAttempt = 0;
      clearRetry();
      if (composing) {
        clearDebounce();
        return;
      }
      if (!inFlightPromise) {
        scheduleDebounce(debounceMs);
      }
    },

    setComposing(nextComposing: boolean) {
      if (disposed) return;
      composing = Boolean(nextComposing);
      if (composing) {
        clearDebounce();
        return;
      }
      if (localEditSeq > savedEditSeq && !inFlightPromise) {
        const remaining = Math.max(0, debounceMs - (now() - lastDirtyAt));
        scheduleDebounce(remaining);
      }
    },

    flush(flushOptions?: { force?: boolean }) {
      if (disposed) return Promise.resolve();
      const force = flushOptions?.force === true;
      if (composing && !force) {
        return inFlightPromise ?? Promise.resolve();
      }
      clearDebounce();
      clearRetry();
      if (localEditSeq <= savedEditSeq) {
        return inFlightPromise ?? Promise.resolve();
      }
      return startDrainLoop(true);
    },

    waitForIdle() {
      return inFlightPromise ?? Promise.resolve();
    },

    invalidate() {
      generation += 1;
      clearDebounce();
      clearRetry();
      forceFlushTargetSeq = 0;
      retryAttempt = 0;
      savedEditSeq = localEditSeq;
      if (inFlightAbort) {
        inFlightAbort.abort();
        inFlightAbort = null;
      }
    },

    isDirty() {
      return localEditSeq > savedEditSeq;
    },

    getEditSeq() {
      return localEditSeq;
    },

    getSavedSeq() {
      return savedEditSeq;
    },

    dispose() {
      disposed = true;
      generation += 1;
      clearDebounce();
      clearRetry();
      forceFlushTargetSeq = 0;
      if (inFlightAbort) {
        inFlightAbort.abort();
        inFlightAbort = null;
      }
    },
  };
}
