// P682 (Owner 2026-11-26 "It take 40 secs to show the website option"): the last Website target found for each
// Session (memory only). A query that succeeds replaces it, also when the website was turned off; one that fails
// keeps it. One query at a time per Session. A Session whose target was never found queries again by itself when
// the Host connection comes back or moves to WebRTC, so the menu does not have to be opened again.
// Dependencies are passed in so the behaviour runs in tests without the Host client.

type ConnectionStatus = { active_path_kind?: unknown; connection_state?: unknown } | null | undefined;

export type OysterunWebsiteTargetStoreOptions<T> = {
  query: (sessionId: string) => Promise<T | undefined>;
  currentSessionId: () => string | undefined;
  subscribeConnection: (listener: (status: ConnectionStatus) => void) => () => void;
};

type Entry<T> = {
  known: boolean;
  target?: T;
  inFlight?: Promise<T | undefined>;
  retryOnConnection: boolean;
};

export function createOysterunWebsiteTargetStore<T>({
  query,
  currentSessionId,
  subscribeConnection,
}: OysterunWebsiteTargetStoreOptions<T>) {
  const entries = new Map<string, Entry<T>>();
  const listeners = new Set<() => void>();
  let unsubscribeConnection: (() => void) | undefined;

  const entryFor = (sessionId: string): Entry<T> => {
    let entry = entries.get(sessionId);
    if (!entry) {
      entry = { known: false, retryOnConnection: false };
      entries.set(sessionId, entry);
    }
    return entry;
  };
  const notify = () => {
    for (const listener of listeners) listener();
  };

  const refresh = (sessionId: string): Promise<T | undefined> => {
    const entry = entryFor(sessionId);
    if (entry.inFlight) return entry.inFlight;
    const request = query(sessionId)
      .then((target) => {
        entry.known = true;
        entry.target = target;
        entry.retryOnConnection = false;
        return target;
      })
      .catch((error: unknown) => {
        if (!entry.known) entry.retryOnConnection = true;
        throw error;
      })
      .finally(() => {
        if (entry.inFlight === request) entry.inFlight = undefined;
        notify();
      });
    entry.inFlight = request;
    return request;
  };

  const watchConnection = () => {
    if (unsubscribeConnection) return;
    let previousPath: unknown;
    let previousState: unknown;
    unsubscribeConnection = subscribeConnection((status) => {
      const path = status?.active_path_kind;
      const state = status?.connection_state;
      const movedToWebRtc = path === 'webrtc' && previousPath !== undefined && previousPath !== 'webrtc';
      const reconnected = state === 'connected' && previousState !== undefined && previousState !== 'connected';
      previousPath = path;
      previousState = state;
      if (!movedToWebRtc && !reconnected) return;
      const sessionId = currentSessionId();
      if (!sessionId) return;
      const entry = entries.get(sessionId);
      if (!entry?.retryOnConnection || entry.inFlight) return;
      refresh(sessionId).catch(() => undefined);
    });
  };

  return {
    getKnown(sessionId: string): { known: boolean; target?: T } {
      const entry = entries.get(sessionId);
      return entry ? { known: entry.known, target: entry.target } : { known: false };
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      watchConnection();
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
  };
}
