// Owner 2026-11-03 (iPhone App): entering a Chat could show its loading screen
// forever after the App came back from the background or the Host restarted;
// only restarting the App helped. The Managed transport reconnects by itself,
// but nothing rebuilt the chat client. These pieces decide when the Chat
// rebuilds its client once and when it stops waiting and offers Retry.

// Opening a Chat (bootstrap, client start, first sync and the bound room)
// normally takes seconds; past this the Chat shows the existing error with
// Retry instead of loading forever. A Host restart is not counted.
export const ROUTEC_ROOM_ENTRY_TIMEOUT_MS = 60_000;
// One client rebuild. A rebuild whose bootstrap request never answers (sent
// while the Host was still starting; VM-P454 2026-11-03, scenario D run 1) is
// given up, so the next attempt can run.
export const ROUTEC_RECOVERY_TIMEOUT_MS = 30_000;
// The homeserver versions check (one small request) before the Chat client.
export const ROUTEC_SPEC_VERSIONS_TIMEOUT_MS = 30_000;
// While the error with Retry is shown on a visible Chat page, the Chat also
// tries again by itself: the Host can come back without any connection change
// the page sees (VM-P454 2026-11-03, scenario C run 3). It stops after the
// window; Retry always works.
export const ROUTEC_ROOM_ENTRY_AUTO_RETRY_MS = 15_000;
export const ROUTEC_ROOM_ENTRY_AUTO_RETRY_WINDOW_MS = 10 * 60_000;
// A sync that keeps reconnecting this long after the App is back is stuck.
export const ROUTEC_SYNC_RECONNECTING_STUCK_MS = 20_000;

export type RouteCRoomEntryRecoveryInput = {
  // The page is a Chat whose room entry is not ready.
  pending: boolean;
  hasClient: boolean;
  syncState: string | null;
  reconnectingSinceMs: number | null;
  boundRoomMissing: boolean;
  // The Host is restarting (P437); the Chat waits for it instead.
  hostReconnecting: boolean;
  // The 15 s automatic retry or the Managed connection coming back. A client
  // still in its first sync, or reconnecting by itself, is left alone then:
  // rebuilding it aborts that sync, so a first sync longer than the retry
  // interval never finished (VM-P447 2026-11-03, large Session).
  periodic?: boolean;
  nowMs: number;
};

export function routeCRoomEntryNeedsRecovery(input: RouteCRoomEntryRecoveryInput): boolean {
  if (!input.pending || input.hostReconnecting) return false;
  if (!input.hasClient || input.boundRoomMissing) return true;
  if (input.syncState === 'ERROR' || input.syncState === 'STOPPED') return true;
  if (input.periodic) return false;
  return input.syncState === 'RECONNECTING' && input.reconnectingSinceMs !== null &&
    input.nowMs - input.reconnectingSinceMs >= ROUTEC_SYNC_RECONNECTING_STUCK_MS;
}

/**
 * One client rebuild at a time. A second request while one runs joins it. A
 * newer generation (abort) makes the older run discard the client it built,
 * so two clients never stay alive together.
 */
export function createRouteCSingleFlightRecovery<T>(
  run: (trigger: string, isCurrent: () => boolean) => Promise<T>,
  {
    timeoutMs,
    setTimer = (callback: () => void, ms: number) => setTimeout(callback, ms) as unknown as number,
    clearTimer = (id: number) => clearTimeout(id),
  }: {
    timeoutMs?: number;
    setTimer?: (callback: () => void, ms: number) => number;
    clearTimer?: (id: number) => void;
  } = {}
) {
  let generation = 0;
  let inFlight: Promise<T> | null = null;
  return {
    run(trigger: string): Promise<T> {
      if (inFlight) return inFlight;
      generation += 1;
      const mine = generation;
      let timer: number | null = null;
      const attempt = run(trigger, () => mine === generation);
      const limited = timeoutMs
        ? Promise.race([
            attempt,
            new Promise<never>((_, reject) => {
              timer = setTimer(() => {
                // Given up: the late result is discarded (not current).
                if (mine === generation) generation += 1;
                reject(new Error('The chat client did not open in time.'));
              }, timeoutMs);
            }),
          ])
        : attempt;
      const promise = limited.finally(() => {
        if (timer !== null) clearTimer(timer);
        if (inFlight === promise) inFlight = null;
      });
      inFlight = promise;
      return promise;
    },
    abort() {
      generation += 1;
      inFlight = null;
    },
    get running() {
      return inFlight !== null;
    },
  };
}

/**
 * The overall deadline for a pending room entry. It runs only while the entry
 * is pending and the Host is not restarting, and starts again from zero after
 * the Host is back or the person presses Retry.
 */
export function createRouteCRoomEntryDeadline({
  timeoutMs = ROUTEC_ROOM_ENTRY_TIMEOUT_MS,
  onTimeout,
  setTimer = (callback: () => void, ms: number) => setTimeout(callback, ms) as unknown as number,
  clearTimer = (id: number) => clearTimeout(id),
}: {
  timeoutMs?: number;
  onTimeout: () => void;
  setTimer?: (callback: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}) {
  let timer: number | null = null;
  const stop = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  return {
    update({ pending, hostReconnecting }: { pending: boolean; hostReconnecting: boolean }) {
      if (!pending || hostReconnecting) {
        stop();
        return;
      }
      if (timer !== null) return;
      timer = setTimer(() => {
        timer = null;
        onTimeout();
      }, timeoutMs);
    },
    restart() {
      stop();
    },
    stop,
  };
}
