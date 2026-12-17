// R1025-F14 (Owner): the red favicon dot is the same on every Oysterun page in
// every tab of this origin. Two facts are shared between the tabs:
// - which tabs have focus now (a record per focused tab, refreshed while
//   focused and ignored after a TTL, so a crashed tab cannot hide the dot);
// - "seen": per Session, the newest completed reply that was unread while an
//   Oysterun page had focus. The dot comes back only for a newer reply.
// Like the P403 claims they live in IndexedDB (localStorage is not consistent
// between tab processes); a BroadcastChannel only prompts the other tabs to
// read them again.

export const WEB_FAVICON_DB_NAME = "oysterun-web-favicon-v1";
export const WEB_FAVICON_CHANNEL_NAME = "oysterun-web-favicon-v1";
export const WEB_FAVICON_FOCUS_TTL_MS = 15_000;
export const WEB_FAVICON_FOCUS_REFRESH_MS = 5_000;
const FOCUS_STORE = "focus";
const SEEN_STORE = "seen";

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbTransaction(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

function normalizeIdentity(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

/** False where the browser offers no IndexedDB; the favicon dot then stays off. */
export function webFaviconCoordinationAvailable(indexedDBImpl = globalThis.indexedDB) {
  return Boolean(indexedDBImpl) && typeof indexedDBImpl.open === "function";
}

/** The origin's focus and seen records in IndexedDB. */
export function createIndexedDbFaviconStore(indexedDBImpl = globalThis.indexedDB) {
  if (!indexedDBImpl || typeof indexedDBImpl.open !== "function") {
    throw new Error("Favicon coordination requires IndexedDB.");
  }
  let database;
  const open = () => {
    database ??= new Promise((resolve, reject) => {
      const request = indexedDBImpl.open(WEB_FAVICON_DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(FOCUS_STORE);
        request.result.createObjectStore(SEEN_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return database;
  };
  return {
    async setFocus(tabId, at) {
      const transaction = (await open()).transaction(FOCUS_STORE, "readwrite");
      const store = transaction.objectStore(FOCUS_STORE);
      if (at === null) store.delete(tabId);
      else store.put({ at }, tabId);
      await idbTransaction(transaction);
    },
    /** Focused tabs other than `tabId`; expired records are removed. */
    async readFocusedTabs(tabId, currentTime, ttlMs) {
      const transaction = (await open()).transaction(FOCUS_STORE, "readwrite");
      const focused = [];
      const request = transaction.objectStore(FOCUS_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (!(currentTime - Number(cursor.value?.at) < ttlMs)) cursor.delete();
        else if (cursor.key !== tabId) focused.push(cursor.key);
        cursor.continue();
      };
      await idbTransaction(transaction);
      return focused;
    },
    async readSeen() {
      const transaction = (await open()).transaction(SEEN_STORE, "readonly");
      const seen = new Map();
      const request = transaction.objectStore(SEEN_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        seen.set(cursor.key, Number(cursor.value?.stream_seq) || 0);
        cursor.continue();
      };
      await idbTransaction(transaction);
      return seen;
    },
    /** Raises each Session's seen sequence (one transaction; never lowers it). */
    async mergeSeen(entries) {
      const transaction = (await open()).transaction(SEEN_STORE, "readwrite");
      const store = transaction.objectStore(SEEN_STORE);
      let changed = false;
      for (const { session_id: sessionId, stream_seq: streamSeq } of entries) {
        const existing = await idbRequest(store.get(sessionId));
        if (Number(existing?.stream_seq) >= streamSeq) continue;
        store.put({ stream_seq: streamSeq }, sessionId);
        changed = true;
      }
      await idbTransaction(transaction);
      return changed;
    },
  };
}

/**
 * One tab's view of the shared favicon state. `subscribe` listeners run when
 * another tab reports a change (BroadcastChannel) and every refresh interval,
 * so an expired focus record is noticed.
 */
export function createWebFaviconCoordinator({
  store = createIndexedDbFaviconStore(),
  createChannel = (name) =>
    typeof globalThis.BroadcastChannel === "function"
      ? new globalThis.BroadcastChannel(name)
      : null,
  now = () => Date.now(),
  setIntervalImpl = globalThis.setInterval.bind(globalThis),
  clearIntervalImpl = globalThis.clearInterval.bind(globalThis),
  tabId = `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
} = {}) {
  const channel = createChannel(WEB_FAVICON_CHANNEL_NAME);
  const listeners = new Set();
  let focused = false;
  const notifyOthers = () => channel?.postMessage({ from: tabId });
  const notifySelf = () => listeners.forEach((listener) => listener());
  if (channel) {
    channel.onmessage = (event) => {
      if (event?.data?.from !== tabId) notifySelf();
    };
  }
  const timer = setIntervalImpl(() => {
    if (focused) void store.setFocus(tabId, now()).catch(() => undefined);
    notifySelf();
  }, WEB_FAVICON_FOCUS_REFRESH_MS);

  return {
    tabId,
    async setFocused(value) {
      const next = value === true;
      if (next === focused) return;
      focused = next;
      await store.setFocus(tabId, next ? now() : null);
      notifyOthers();
    },
    /** `{ otherTabFocused, seen }` from the shared records. */
    async read() {
      const [others, seen] = await Promise.all([
        store.readFocusedTabs(tabId, now(), WEB_FAVICON_FOCUS_TTL_MS),
        store.readSeen(),
      ]);
      return { otherTabFocused: others.length > 0, seen };
    },
    async markSeen(entries) {
      const valid = entries.filter(
        (entry) =>
          normalizeIdentity(entry?.session_id) &&
          Number.isSafeInteger(entry.stream_seq) &&
          entry.stream_seq > 0
      );
      if (!valid.length) return;
      if (await store.mergeSeen(valid)) notifyOthers();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      clearIntervalImpl(timer);
      listeners.clear();
      if (focused) void store.setFocus(tabId, null).catch(() => undefined);
      focused = false;
      channel?.close?.();
    },
  };
}
