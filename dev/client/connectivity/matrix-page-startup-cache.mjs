// P408 requirements 1-2: a Chat page starts one Matrix client per Session it
// opens. The answers a client needs before its first sync are the same for
// every Session of the page, so later clients reuse them instead of asking
// again:
// - GET /versions and the Host's push rules (a fixed no-op set) are fetched
//   once per page and replayed;
// - the sync filter is created once per page. The Host facade answers every
//   Session with the same filter id, so a later client gets the page's filter
//   in its store and matrix-js-sdk uses it without the GET/POST round trips.
//   The definition is the one the first client POSTed (matrix-js-sdk later
//   changes its own stored copy in place for the initial sync).

export const PAGE_STARTUP_GET_PATHS = Object.freeze([
  "/_matrix/client/versions",
  "/_matrix/client/v3/pushrules/",
]);

const syncFilterName = (userId) => `FILTER_SYNC_${userId}`;
const FILTER_CREATE_PATH = /^\/_matrix\/client\/v3\/user\/[^/]+\/filter$/;

function validStartupBody(path, body) {
  try {
    const data = JSON.parse(body);
    if (path.endsWith("/versions")) {
      return Array.isArray(data?.versions) && data.versions.every(version => typeof version === "string");
    }
    return ["override", "content", "room", "sender", "underride"]
      .every(kind => Array.isArray(data?.global?.[kind]));
  } catch {
    return false;
  }
}

const matrixStartupCachedResponses = new WeakSet();

export function isMatrixPageStartupCachedResponse(response) {
  return Boolean(response && typeof response === "object" && matrixStartupCachedResponses.has(response));
}

export function createMatrixPageStartupCache() {
  const responses = new Map();
  let syncFilter;

  function startupFetch(fetchFn) {
    return (input, init) => {
      const method = String(init?.method ?? "GET").toUpperCase();
      const url = new URL(typeof input === "string" ? input : input?.url ?? String(input));
      if (method === "POST" && FILTER_CREATE_PATH.test(url.pathname) && !syncFilter) {
        return Promise.resolve(fetchFn(input, init)).then(async (response) => {
          if (response.ok && typeof init?.body === "string") {
            const { filter_id: filterId } = await response.clone().json();
            if (typeof filterId === "string" && filterId) {
              syncFilter = { filterId, definition: JSON.parse(init.body) };
            }
          }
          return response;
        });
      }
      if (method !== "GET" || !PAGE_STARTUP_GET_PATHS.includes(url.pathname)) {
        return fetchFn(input, init);
      }
      const key = `${url.origin}${url.pathname}`;
      let recorded = responses.get(key);
      let servedFromCache = Boolean(recorded);
      if (!recorded) {
        const storageKey = `oysterun.matrix-startup.v1:${key}`;
        let previous;
        try {
          const body = globalThis.localStorage?.getItem(storageKey);
          if (body && validStartupBody(url.pathname, body)) {
            previous = { status: 200, headers: [["content-type", "application/json"]], body };
          }
        } catch {
          // Browsers can disable persistent storage.
        }
        const refresh = Promise.resolve(fetchFn(input, init)).then(async (response) => {
          const snapshot = {
            status: response.status,
            statusText: response.statusText,
            headers: Array.from(response.headers),
            body: await response.text(),
          };
          if (response.ok && validStartupBody(url.pathname, snapshot.body)) {
            responses.set(key, Promise.resolve(snapshot));
            try {
              globalThis.localStorage?.setItem(storageKey, snapshot.body);
            } catch {
              // The page cache still works when storage is full.
            }
          } else if (!previous) {
            responses.delete(key);
          }
          return snapshot;
        });
        refresh.catch(() => {
          if (!previous) responses.delete(key);
        });
        servedFromCache = Boolean(previous);
        recorded = previous ? Promise.resolve(previous) : refresh;
        responses.set(key, recorded);
      }
      return recorded.then(({ status, statusText, headers, body }) => {
        const response = new Response(body, { status, statusText, headers });
        if (servedFromCache) matrixStartupCachedResponses.add(response);
        return response;
      });
    };
  }

  /** Before startClient: give the client the page's sync filter (if one was created). */
  function seedSyncFilter(mx, userId, FilterClass) {
    if (!syncFilter) return false;
    mx.store.setFilterIdByName(syncFilterName(userId), syncFilter.filterId);
    // A copy each time: matrix-js-sdk changes a stored filter's definition in place.
    mx.store.storeFilter(
      FilterClass.fromJson(userId, syncFilter.filterId, structuredClone(syncFilter.definition))
    );
    return true;
  }

  return { startupFetch, seedSyncFilter };
}
