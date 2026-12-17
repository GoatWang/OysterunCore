// Owner 2026-11-08 (option A): a Host whose Matrix store went back to an earlier point (for
// example a restore) answers a saved sync position beyond its stream with 400 M_INVALID_PARAM.
// The client then drops its saved sync state and starts one fresh full sync; a second reset in
// the same tab within the guard window is not attempted, so it cannot loop.
export const SYNC_POSITION_RESET_GUARD_MS = 2 * 60 * 1000;

export function isSyncPositionBeyondStream({ url, status, body }) {
  if (status !== 400) return false;
  const parsed = new URL(url, 'http://local.invalid');
  if (!parsed.pathname.endsWith('/_matrix/client/v3/sync') || !parsed.searchParams.get('since')) return false;
  return (
    body?.errcode === 'M_INVALID_PARAM' &&
    /since checkpoint token is beyond the current stream checkpoint/.test(String(body?.error ?? ''))
  );
}

export function createSyncPositionReset({ storageKey, storage, reset, now = Date.now }) {
  let started = false;
  return {
    wrapFetch(fetchFn) {
      return async (input, init) => {
        const response = await fetchFn(input, init);
        if (response.status !== 400 || started) return response;
        let body;
        try {
          body = await response.clone().json();
        } catch {
          return response;
        }
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (!isSyncPositionBeyondStream({ url, status: response.status, body })) return response;
        const last = Number(storage.getItem(storageKey) || 0);
        if (last && now() - last < SYNC_POSITION_RESET_GUARD_MS) return response;
        started = true;
        storage.setItem(storageKey, String(now()));
        await reset();
        return response;
      };
    },
  };
}
