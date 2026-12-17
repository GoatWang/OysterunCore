export const WARM_SESSION_CLIENT_LIMIT: number;

export type WarmSessionClientEntry<T> = T & { sessionId: string; parkedAt: number };

export type WarmSessionClientPool<T> = {
  park(sessionId: string, value: T): void;
  take(sessionId: string): WarmSessionClientEntry<T> | undefined;
  drop(sessionId: string, reason: string): boolean;
  retainLive(liveSessionIds: Iterable<string>, reason?: string): void;
  clear(reason?: string): void;
  has(sessionId: string): boolean;
  sessionIds(): string[];
  readonly size: number;
};

export function createWarmSessionClientPool<T>(input: {
  limit?: number;
  retire: (entry: WarmSessionClientEntry<T>, reason: string) => void;
  now?: () => number;
}): WarmSessionClientPool<T>;

export function isWarmSessionClientUsable(input: {
  clientRunning: boolean;
  syncState: string | null | undefined;
  hasRoom: boolean;
}): boolean;
