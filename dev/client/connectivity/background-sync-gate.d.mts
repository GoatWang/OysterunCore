export const DIRECT_BACKGROUND_SYNC_SLOTS: number;

export type BackgroundSyncGateClient = {
  wrapFetch(fetchFn: typeof fetch): typeof fetch;
  setBackground(value: boolean): void;
  isBehind(): boolean;
};

export function retryReconnectingClientsOnReturn(
  clients: Iterable<{ getSyncState(): string | null; retryImmediately(): boolean }>
): number;

export function createBackgroundSyncGate(input?: { maxConcurrent?: number }): {
  client(): BackgroundSyncGateClient;
  endForegroundLongPollsStartedBefore(at: number): void;
  status(): { active: number; waiting: number; maxConcurrent: number };
};
