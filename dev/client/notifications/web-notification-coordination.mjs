// P403 / P870: one decision for every Oysterun web page (Chat pages and Host pages)
// in every tab of this origin. A new reply, Mail item or Agent notification
// plays one sound and shows one banner in total, no banner while some tab
// is watching the reply's Session (its Chat page is visible and focused), and
// no notification for a Mail item while some tab is actively viewing it.
// Claims live in IndexedDB (consistent across tabs; localStorage is not
// between tab processes); navigator.locks uses separate locks for banner vs
// sound so a slow or timed-out sound attempt never blocks banner delivery.
// Foreground focused/unlocked tabs claim sound first; background tabs yield
// briefly and only play when no foreground tab played.

export const WEB_NOTIFICATION_WATCHING_KEY_PREFIX =
  "oysterun-web-notification-watching-v1:";
export const WEB_NOTIFICATION_WATCHING_MAIL_KEY_PREFIX =
  "oysterun-web-notification-watching-mail-v1:";
export const WEB_NOTIFICATION_CLAIM_DB_NAME = "oysterun-web-notification-v1";
const CLAIM_STORE = "claims";
export const WEB_NOTIFICATION_CLAIM_LOCK_NAME =
  "oysterun-web-notification-claim-v1";
export const WEB_NOTIFICATION_BANNER_LOCK_NAME =
  "oysterun-web-notification-claim-banner-v1";
export const WEB_NOTIFICATION_SOUND_LOCK_NAME =
  "oysterun-web-notification-claim-sound-v1";
export const WEB_NOTIFICATION_CLAIM_TTL_MS = 10 * 60 * 1000;
export const WEB_NOTIFICATION_WATCHING_TTL_MS = 15_000;
export const WEB_NOTIFICATION_WATCHING_REFRESH_MS = 5_000;
export const WEB_NOTIFICATION_FOCUSED_LOCKED_SOUND_YIELD_MS = 40;
export const WEB_NOTIFICATION_BACKGROUND_SOUND_YIELD_MS = 120;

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

/** The shared identity of one notification: reply event, Mail item, Agent send, or test. */
export function webNotificationClaimId(kind, id) {
  const normalizedKind = normalizeIdentity(kind);
  const normalizedId = normalizeIdentity(id);
  if (!["reply", "mail", "agent", "test"].includes(normalizedKind) || !normalizedId) {
    throw new Error("Web notification claim requires a kind and an id.");
  }
  return `${normalizedKind}:${normalizedId}`;
}

export function webNotificationClaimLockName(effect) {
  if (effect === "banner") return WEB_NOTIFICATION_BANNER_LOCK_NAME;
  if (effect === "sound") return WEB_NOTIFICATION_SOUND_LOCK_NAME;
  throw new Error("Web notification claim effect must be sound or banner.");
}

/** A Chat or Mail page is "being watched" when its tab is visible and its window has focus. */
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
 * of a Session that some tab is watching. A Mail item currently watched in any
 * tab is suppressed consistently across tabs.
 */
export function decideWebNotificationPresentation({
  sessionId = "",
  watchedSessionIds = [],
  mailId = "",
  watchedMailIds = [],
  bannerEnabled,
  soundEnabled,
}) {
  if (typeof bannerEnabled !== "boolean" || typeof soundEnabled !== "boolean") {
    throw new Error("Web notification decision requires banner and sound settings.");
  }
  const normalizedSessionId = normalizeIdentity(sessionId);
  const normalizedMailId = normalizeIdentity(mailId);
  const watchedMail =
    Boolean(normalizedMailId) && watchedMailIds.includes(normalizedMailId);
  if (watchedMail) {
    return {
      banner: false,
      sound: false,
      watched: true,
    };
  }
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
      return isLive(
        await idbRequest(transaction.objectStore(CLAIM_STORE).get(key)),
        currentTime,
        ttlMs
      );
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

function defaultSoundPriority({ documentObject, isAudioUnlocked }) {
  if (!documentObject) return 0;
  const focused = isDocumentWatched(documentObject);
  const unlocked = typeof isAudioUnlocked === "function" ? isAudioUnlocked() === true : true;
  if (focused && unlocked) return 0;
  if (focused || (documentObject.visibilityState === "visible" && unlocked)) return 1;
  return 2;
}

export function createWebNotificationCoordinator({
  storage = globalThis.localStorage,
  locks = globalThis.navigator?.locks,
  claimStore = createIndexedDbClaimStore(),
  now = () => Date.now(),
  tabId = `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
  documentObject = globalThis.document,
  isAudioUnlocked,
  getSoundPriority,
  focusedLockedSoundYieldMs = WEB_NOTIFICATION_FOCUSED_LOCKED_SOUND_YIELD_MS,
  backgroundSoundYieldMs = WEB_NOTIFICATION_BACKGROUND_SOUND_YIELD_MS,
  setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
} = {}) {
  if (!storage || typeof storage.getItem !== "function") {
    throw new Error("Web notification coordination requires localStorage.");
  }
  const watchingKey = `${WEB_NOTIFICATION_WATCHING_KEY_PREFIX}${tabId}`;
  const watchingMailKey = `${WEB_NOTIFICATION_WATCHING_MAIL_KEY_PREFIX}${tabId}`;

  async function maybeYieldForForegroundSound(effect, options = {}) {
    if (effect !== "sound" || options.skipPriorityYield === true) return;
    const priority =
      typeof getSoundPriority === "function"
        ? Number(getSoundPriority())
        : defaultSoundPriority({ documentObject, isAudioUnlocked });
    const delayMs =
      priority <= 0
        ? 0
        : priority === 1
          ? Math.max(0, Number(focusedLockedSoundYieldMs) || 0)
          : Math.max(0, Number(backgroundSoundYieldMs) || 0);
    if (delayMs > 0 && typeof setTimeoutImpl === "function") {
      await new Promise((resolve) => setTimeoutImpl(resolve, delayMs));
    }
  }

  /**
   * Claims `effect` (`sound` or `banner`) of one notification for this tab.
   * `perform` produces the effect; it returns false when the effect did not
   * happen (for example the browser blocked autoplay in this tab).
   * P870: `sound` and `banner` use separate Web Locks so a slow sound attempt
   * never blocks banner delivery, and background/locked tabs briefly yield the
   * sound lock to foreground unlocked tabs.
   */
  async function claim(effect, claimId, perform, options = {}) {
    if (!["sound", "banner"].includes(effect)) {
      throw new Error("Web notification claim effect must be sound or banner.");
    }
    const key = `${effect}:${claimId}`;
    const record = () => ({ at: now(), tab: tabId });
    await maybeYieldForForegroundSound(effect, options);
    if (locks && typeof locks.request === "function") {
      const lockName = webNotificationClaimLockName(effect);
      // Serialized per effect: a tab whose effect fails leaves the claim to the next tab.
      return locks.request(lockName, async () => {
        await claimStore.prune(now(), WEB_NOTIFICATION_CLAIM_TTL_MS);
        if (await claimStore.has(key, now(), WEB_NOTIFICATION_CLAIM_TTL_MS)) return false;
        if ((await perform()) !== true) return false;
        await claimStore.put(key, record());
        return true;
      });
    }
    // No Web Locks (insecure context / HTTP): claim first in one transaction; a
    // failed effect gives the claim back.
    await claimStore.prune(now(), WEB_NOTIFICATION_CLAIM_TTL_MS);
    if (!(await claimStore.insertIfAbsent(key, record(), now(), WEB_NOTIFICATION_CLAIM_TTL_MS))) {
      return false;
    }
    if ((await perform()) === true) return true;
    await claimStore.remove(key);
    return false;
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

  function setWatchedMail(mailId) {
    const normalizedMailId = normalizeIdentity(mailId);
    if (!normalizedMailId) {
      storage.removeItem(watchingMailKey);
      return;
    }
    storage.setItem(
      watchingMailKey,
      JSON.stringify({ mail_id: normalizedMailId, at: now() })
    );
  }

  function getWatchedMailIds() {
    const currentTime = now();
    const mailIds = [];
    for (const key of storageKeys(storage, WEB_NOTIFICATION_WATCHING_MAIL_KEY_PREFIX)) {
      const record = readJson(storage, key);
      const mailId = normalizeIdentity(record?.mail_id);
      if (!mailId || !(currentTime - Number(record.at) < WEB_NOTIFICATION_WATCHING_TTL_MS)) {
        storage.removeItem(key);
        continue;
      }
      mailIds.push(mailId);
    }
    return mailIds;
  }

  return {
    tabId,
    claim,
    setWatchedSession,
    getWatchedSessionIds,
    setWatchedMail,
    getWatchedMailIds,
  };
}

export function classifyWebNotificationSoundError(err, audioElement) {
  if (err?.code === "OYSTERUN_SOUND_TIMEOUT") return "timeout";
  const name = String(err?.name || "");
  const message = String(err?.message || "");
  if (
    name === "NotAllowedError" ||
    /notallowed|autoplay|user didn't interact|gesture/i.test(message)
  ) {
    return "blocked_by_browser";
  }
  if (
    audioElement?.error ||
    name === "NotSupportedError" ||
    name === "AbortError" ||
    /supported source|decode|media|network|load/i.test(message)
  ) {
    return "media_error";
  }
  return "media_error";
}

function stopAudioElementSafely(audioElement) {
  try {
    audioElement?.pause?.();
  } catch {
    // Best-effort stop on timeout or error.
  }
  try {
    if (audioElement && "currentTime" in audioElement) {
      audioElement.currentTime = 0;
    }
  } catch {
    // Ignore unseekable media state.
  }
}

/**
 * Plays the page notification sound once. Resolves true when playback
 * started and false when blocked, timed out, or media-failed.
 * Clears its timeout on settlement, pauses the audio element on timeout, and
 * suppresses any late-resolving play() after timeout so handoff never double-plays.
 */
export function playWebNotificationSound(
  audioElement,
  {
    onStatus,
    timeoutMs = 3000,
    setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
    clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis),
  } = {}
) {
  if (!audioElement || typeof audioElement.play !== "function") {
    onStatus?.("media_error");
    return Promise.resolve(false);
  }
  if (audioElement.error) {
    onStatus?.("media_error");
    return Promise.resolve(false);
  }
  try {
    audioElement.currentTime = 0;
  } catch {
    // A not-yet-loaded element cannot seek; it plays from the start anyway.
  }
  let settled = false;
  let timedOut = false;
  let timerId;

  const clearTimer = () => {
    if (timerId !== undefined) {
      clearTimeoutImpl?.(timerId);
      timerId = undefined;
    }
  };

  return new Promise((resolve) => {
    timerId = setTimeoutImpl?.(() => {
      if (settled) return;
      settled = true;
      timedOut = true;
      timerId = undefined;
      stopAudioElementSafely(audioElement);
      onStatus?.("timeout");
      // eslint-disable-next-line no-console
      console.warn("Oysterun web notification sound timed out");
      resolve(false);
    }, timeoutMs);

    Promise.resolve()
      .then(() => audioElement.play())
      .then(
        () => {
          if (timedOut) {
            // A late-resolving play() after timeout must be halted immediately
            // so handing off to another tab never causes a delayed double-play.
            stopAudioElementSafely(audioElement);
            return;
          }
          if (settled) return;
          settled = true;
          clearTimer();
          onStatus?.("played");
          resolve(true);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimer();
          const status = classifyWebNotificationSoundError(err, audioElement);
          if (status === "media_error") {
            stopAudioElementSafely(audioElement);
          }
          onStatus?.(status);
          // eslint-disable-next-line no-console
          console.warn(`Oysterun web notification sound failed (${status})`, err);
          resolve(false);
        }
      );
  });
}

/**
 * Selects the best supported notification sound URL for the current browser
 * via `canPlayType`, ensuring Safari (no Ogg Vorbis) selects MP3/M4A cleanly.
 */
export function selectWebNotificationSoundSources(
  { oggUrl = "", mp3Url = "", m4aUrl = "" } = {},
  probeAudio
) {
  const candidates = [
    oggUrl ? { url: oggUrl, mime: 'audio/ogg; codecs="vorbis"', fallbackMime: "audio/ogg" } : null,
    mp3Url ? { url: mp3Url, mime: "audio/mpeg", fallbackMime: "audio/mp3" } : null,
    m4aUrl ? { url: m4aUrl, mime: 'audio/mp4; codecs="mp4a.40.2"', fallbackMime: "audio/mp4" } : null,
  ].filter(Boolean);
  if (!candidates.length) return [];
  const canPlay =
    typeof probeAudio?.canPlayType === "function"
      ? (mime) => String(probeAudio.canPlayType(mime) || "").trim().toLowerCase()
      : null;
  if (!canPlay) {
    return candidates.map((entry) => entry.url);
  }
  const scored = candidates.map((entry, index) => {
    const primary = canPlay(entry.mime);
    const secondary = primary || canPlay(entry.fallbackMime);
    const rank = secondary === "probably" ? 2 : secondary === "maybe" ? 1 : 0;
    return { url: entry.url, rank, index };
  });
  const supported = scored
    .filter((entry) => entry.rank > 0)
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((entry) => entry.url);
  if (supported.length > 0) return supported;
  return candidates.map((entry) => entry.url);
}

/**
 * P870 single root audio player:
 * - Auto-selects supported cross-browser audio format (Ogg / MP3 / M4A) via `canPlayType`.
 * - Unlocks on first pointerdown/keydown (or explicit user gesture such as Send test notification).
 * - Health-checks before play and on wake (`visibilitychange` / `pageshow`), rebuilding
 *   the Audio instance on media error, broken network state, or timeout.
 */
export function createWebNotificationAudioPlayer({
  oggUrl = "",
  mp3Url = "",
  m4aUrl = "",
  createAudio = (src) => (typeof Audio === "function" ? new Audio(src) : null),
  onStatus,
  timeoutMs = 3000,
  windowObject = globalThis.window,
  documentObject = globalThis.document,
  setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
  clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis),
} = {}) {
  let sources = [];
  let sourceIndex = 0;
  let audio = null;
  let needsRebuild = false;
  let unlocked = false;
  let unlockingPromise = null;
  let lifecycleBound = false;

  const ensureSources = () => {
    if (sources.length) return sources;
    let probe = null;
    try {
      probe = createAudio("");
    } catch {
      probe = null;
    }
    sources = selectWebNotificationSoundSources({ oggUrl, mp3Url, m4aUrl }, probe);
    return sources;
  };

  const isHealthy = (el) => {
    if (!el || typeof el.play !== "function") return false;
    if (el.error) return false;
    // HTMLMediaElement.NETWORK_NO_SOURCE === 3
    if (el.networkState === 3) return false;
    return true;
  };

  const rebuild = (nextIndex = sourceIndex) => {
    if (audio) {
      stopAudioElementSafely(audio);
      audio = null;
    }
    const available = ensureSources();
    if (!available.length) return null;
    sourceIndex = Math.max(0, nextIndex % available.length);
    const created = createAudio(available[sourceIndex]);
    if (created) {
      try {
        created.preload = "auto";
      } catch {
        // Ignore read-only preload on minimal test doubles.
      }
      if (typeof created.addEventListener === "function") {
        created.addEventListener("error", () => {
          needsRebuild = true;
        });
      }
    }
    audio = created;
    needsRebuild = false;
    return audio;
  };

  const ensureHealthyAudio = () => {
    if (!audio || needsRebuild || !isHealthy(audio)) {
      return rebuild(sourceIndex);
    }
    return audio;
  };

  const unlock = async () => {
    if (unlocked) return true;
    if (unlockingPromise) return unlockingPromise;
    unlockingPromise = (async () => {
      const el = ensureHealthyAudio();
      if (!el || typeof el.play !== "function") return false;
      const prevMuted = Boolean(el.muted);
      try {
        el.muted = true;
        await Promise.resolve(el.play());
        stopAudioElementSafely(el);
        unlocked = true;
        return true;
      } catch {
        return false;
      } finally {
        try {
          el.muted = prevMuted;
        } catch {
          // Ignore read-only muted on test doubles.
        }
        unlockingPromise = null;
      }
    })();
    return unlockingPromise;
  };

  const checkHealthOnWake = () => {
    if (audio && !isHealthy(audio)) {
      needsRebuild = true;
      rebuild(sourceIndex);
    } else if (needsRebuild) {
      rebuild(sourceIndex);
    }
  };

  const bindLifecycle = () => {
    if (lifecycleBound) return () => {};
    lifecycleBound = true;
    const onGesture = () => {
      void unlock();
    };
    const onVisibility = () => {
      if (documentObject?.visibilityState === "visible") checkHealthOnWake();
    };
    const onPageShow = () => {
      checkHealthOnWake();
    };
    windowObject?.addEventListener?.("pointerdown", onGesture, { capture: true, passive: true });
    windowObject?.addEventListener?.("keydown", onGesture, { capture: true, passive: true });
    windowObject?.addEventListener?.("pageshow", onPageShow);
    documentObject?.addEventListener?.("visibilitychange", onVisibility);
    return () => {
      lifecycleBound = false;
      windowObject?.removeEventListener?.("pointerdown", onGesture, { capture: true });
      windowObject?.removeEventListener?.("keydown", onGesture, { capture: true });
      windowObject?.removeEventListener?.("pageshow", onPageShow);
      documentObject?.removeEventListener?.("visibilitychange", onVisibility);
    };
  };

  const play = async ({ onStatus: callOnStatus, fromUserGesture = false } = {}) => {
    const available = ensureSources();
    if (!available.length) {
      (callOnStatus || onStatus)?.("media_error");
      return false;
    }
    const maxAttempts = Math.min(2, available.length);
    let lastStatus = "media_error";
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const el =
        attempt === 0 ? ensureHealthyAudio() : rebuild((sourceIndex + 1) % available.length);
      let attemptStatus = "";
      // eslint-disable-next-line no-await-in-loop
      const ok = await playWebNotificationSound(el, {
        timeoutMs,
        setTimeoutImpl,
        clearTimeoutImpl,
        onStatus: (status) => {
          attemptStatus = status;
        },
      });
      if (ok) {
        unlocked = true;
        (callOnStatus || onStatus)?.("played");
        return true;
      }
      lastStatus = attemptStatus || "media_error";
      if (lastStatus === "blocked_by_browser") {
        if (!fromUserGesture) unlocked = false;
        break;
      }
      // media_error or timeout: mark unhealthy so next play (or fallback source) uses a fresh instance.
      needsRebuild = true;
      if (lastStatus === "timeout") {
        rebuild(sourceIndex);
        break;
      }
    }
    (callOnStatus || onStatus)?.(lastStatus);
    return false;
  };

  return {
    play,
    unlock,
    bindLifecycle,
    checkHealthOnWake,
    isUnlocked: () => unlocked,
    getSelectedSources: () => [...ensureSources()],
    getCurrentSource: () => ensureSources()[sourceIndex] || "",
    dispose: () => {
      if (audio) {
        stopAudioElementSafely(audio);
        audio = null;
      }
    },
  };
}
