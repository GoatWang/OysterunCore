// Owner-accepted mark-unread presentation duration; never changes unread state.
export const MARK_UNREAD_NOTICE_DURATION_MS = 5_000;

export function createNoticeLifetimeOwner(clock = globalThis) {
  let timer = null;
  let generation = 0;
  const clear = () => {
    generation += 1;
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
  };
  return {
    clear,
    replace(durationMs, expire) {
      clear();
      if (durationMs === null) return;
      const ownGeneration = generation;
      timer = clock.setTimeout(() => {
        if (generation !== ownGeneration) return;
        timer = null;
        expire();
      }, durationMs);
    },
  };
}
