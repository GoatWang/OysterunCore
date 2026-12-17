// P403: one decision for every Oysterun web page (Chat pages and Host pages)
// in every tab of this origin. A new reply, Mail item or Agent notification
// plays one sound and shows one banner in total, and no banner while some tab
// is watching the reply's Session (its Chat page is visible and focused).
// Claims live in IndexedDB (consistent across tabs; localStorage is not
// between tab processes); navigator.locks serializes check, effect and claim
// where the browser provides it (secure contexts). Which Session a tab is
// watching changes at human speed and lives in localStorage.

export const WEB_NOTIFICATION_WATCHING_KEY_PREFIX =
  "oysterun-web-notification-watching-v1:";
export const WEB_NOTIFICATION_CLAIM_DB_NAME = "oysterun-web-notification-v1";
const CLAIM_STORE = "claims";
export const WEB_NOTIFICATION_CLAIM_LOCK_NAME =
  "oysterun-web-notification-claim-v1";
export const WEB_NOTIFICATION_CLAIM_TTL_MS = 10 * 60 * 1000;
export const WEB_NOTIFICATION_WATCHING_TTL_MS = 15_000;
export const WEB_NOTIFICATION_WATCHING_REFRESH_MS = 5_000;

function normalizeIdentity(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function readJson(storage, key) {
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function storageKeys(storage, prefix) {
  const keys = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && key.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

/** The shared identity of one notification: reply event, Mail item or Agent send. */
export function webNotificationClaimId(kind, id) {
  const normalizedKind = normalizeIdentity(kind);
  const normalizedId = normalizeIdentity(id);
  if (!["reply", "mail", "agent"].includes(normalizedKind) || !normalizedId) {
    throw new Error("Web notification claim requires a kind and an id.");
  }
  return `${normalizedKind}:${normalizedId}`;
}

/** A Chat page is "being watched" when its tab is visible and its window has focus. */
export function isDocumentWatched(documentObject = globalThis.document) {
  return (
    documentObject?.visibilityState === "visible" &&
    typeof documentObject.hasFocus === "function" &&
    documentObject.hasFocus() === true
  );
}

/**
 * Final requirement table: every new notification sounds (when the Web sound
 * switch is on); it shows a banner (when banners are on) unless it is a reply
 * of a Session that some tab is watching.
 */
export function decideWebNotificationPresentation({
  sessionId = "",
  watchedSessionIds = [],
  bannerEnabled,
  soundEnabled,
}) {
  if (typeof bannerEnabled !== "boolean" || typeof soundEnabled !== "boolean") {
    throw new Error("Web notification decision requires banner and sound settings.");
  }
  const normalizedSessionId = normalizeIdentity(sessionId);
  const watched =
    Boolean(normalizedSessionId) && watchedSessionIds.includes(normalizedSessionId);
  return {
    banner: bannerEnabled && !watched,
    sound: soundEnabled,
    watched,
  };
}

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

/**
 * The origin's claim records in IndexedDB. `insertIfAbsent` is one readwrite
 * transaction, so two tabs can never both insert the same live claim.
 */
export function createIndexedDbClaimStore(indexedDBImpl = globalThis.indexedDB) {
  if (!indexedDBImpl || typeof indexedDBImpl.open !== "function") {
    throw new Error("Web notification coordination requires IndexedDB.");
  }
  let database;
  const open = () => {
    database ??= new Promise((resolve, reject) => {
      const request = indexedDBImpl.open(WEB_NOTIFICATION_CLAIM_DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(CLAIM_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return database;
  };
  const isLive = (record, currentTime, ttlMs) =>
    Boolean(record) && currentTime - Number(record.at) < ttlMs;
  return {
    async has(key, currentTime, ttlMs) {
      const transaction = (await open()).transaction(CLAIM_STORE, "readonly");
      return isLive(await idbRequest(transaction.objectStore(CLAIM_STORE).get(key)), currentTime, ttlMs);
    },
    async put(key, record) {
      const transaction = (await open()).transaction(CLAIM_STORE, "readwrite");
      transaction.objectStore(CLAIM_STORE).put(record, key);
      await idbTransaction(transaction);
    },
    async remove(key) {
      const transaction = (await open()).transaction(CLAIM_STORE, "readwrite");
      transaction.objectStore(CLAIM_STORE).delete(key);
      await idbTransaction(transaction);
    },
    async insertIfAbsent(key, record, currentTime, ttlMs) {
      const transaction = (await open()).transaction(CLAIM_STORE, "readwrite");
      const store = transaction.objectStore(CLAIM_STORE);
      const existing = await idbRequest(store.get(key));
      const inserted = !isLive(existing, currentTime, ttlMs);
      if (inserted) store.put(record, key);
      await idbTransaction(transaction);
      return inserted;
    },
    async prune(currentTime, ttlMs) {
      const transaction = (await open()).transaction(CLAIM_STORE, "readwrite");
      const request = transaction.objectStore(CLAIM_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (!isLive(cursor.value, currentTime, ttlMs)) cursor.delete();
        cursor.continue();
      };
      await idbTransaction(transaction);
    },
  };
}

export function createWebNotificationCoordinator({
  storage = globalThis.localStorage,
  locks = globalThis.navigator?.locks,
  claimStore = createIndexedDbClaimStore(),
  now = () => Date.now(),
  tabId = `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
} = {}) {
  if (!storage || typeof storage.getItem !== "function") {
    throw new Error("Web notification coordination requires localStorage.");
  }
  const watchingKey = `${WEB_NOTIFICATION_WATCHING_KEY_PREFIX}${tabId}`;

  /**
   * Claims `effect` (`sound` or `banner`) of one notification for this tab.
   * `perform` produces the effect; it returns false when the effect did not
   * happen (for example the browser blocked autoplay in this tab).
   */
  function claim(effect, claimId, perform) {
    if (!["sound", "banner"].includes(effect)) {
      throw new Error("Web notification claim effect must be sound or banner.");
    }
    const key = `${effect}:${claimId}`;
    const record = () => ({ at: now(), tab: tabId });
    if (locks && typeof locks.request === "function") {
      // Serialized: a tab whose effect fails leaves the claim to the next tab.
      return locks.request(WEB_NOTIFICATION_CLAIM_LOCK_NAME, async () => {
        await claimStore.prune(now(), WEB_NOTIFICATION_CLAIM_TTL_MS);
        if (await claimStore.has(key, now(), WEB_NOTIFICATION_CLAIM_TTL_MS)) return false;
        if ((await perform()) !== true) return false;
        await claimStore.put(key, record());
        return true;
      });
    }
    // No Web Locks (insecure context): claim first in one transaction; a
    // failed effect gives the claim back.
    return (async () => {
      await claimStore.prune(now(), WEB_NOTIFICATION_CLAIM_TTL_MS);
      if (!(await claimStore.insertIfAbsent(key, record(), now(), WEB_NOTIFICATION_CLAIM_TTL_MS))) {
        return false;
      }
      if ((await perform()) === true) return true;
      await claimStore.remove(key);
      return false;
    })();
  }

  function setWatchedSession(sessionId) {
    const normalizedSessionId = normalizeIdentity(sessionId);
    if (!normalizedSessionId) {
      storage.removeItem(watchingKey);
      return;
    }
    storage.setItem(
      watchingKey,
      JSON.stringify({ session_id: normalizedSessionId, at: now() })
    );
  }

  function getWatchedSessionIds() {
    const currentTime = now();
    const sessions = [];
    for (const key of storageKeys(storage, WEB_NOTIFICATION_WATCHING_KEY_PREFIX)) {
      const record = readJson(storage, key);
      const sessionId = normalizeIdentity(record?.session_id);
      if (!sessionId || !(currentTime - Number(record.at) < WEB_NOTIFICATION_WATCHING_TTL_MS)) {
        storage.removeItem(key);
        continue;
      }
      sessions.push(sessionId);
    }
    return sessions;
  }

  return { tabId, claim, setWatchedSession, getWatchedSessionIds };
}

/**
 * Plays the page notification sound once. Resolves true when playback
 * started and false when the browser blocked it (autoplay before the page was
 * clicked); `onStatus` receives `played` or `blocked_by_browser`.
 */
export function playWebNotificationSound(
  audioElement,
  {
    onStatus,
    timeoutMs = 3000,
    setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
  } = {}
) {
  if (!audioElement || typeof audioElement.play !== "function") {
    return Promise.resolve(false);
  }
  try {
    audioElement.currentTime = 0;
  } catch {
    // A not-yet-loaded element cannot seek; it plays from the start anyway.
  }
  // The claim lock waits for this result; a play() that never settles must
  // not hold the other tabs.
  const timeout = new Promise((_, reject) => {
    setTimeoutImpl?.(() => reject(new Error("Notification sound did not start.")), timeoutMs);
  });
  return Promise.race([Promise.resolve().then(() => audioElement.play()), timeout])
    .then(
      () => {
        onStatus?.("played");
        return true;
      },
      (err) => {
        onStatus?.("blocked_by_browser");
        // eslint-disable-next-line no-console
        console.warn("Oysterun web notification sound was blocked", err);
        return false;
      }
    );
}
