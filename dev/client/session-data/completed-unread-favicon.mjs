export const OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH =
  "/static/favicons/oysterun_logo_v5.PNG";

// R1025-F14 (Owner): one rule for every Oysterun browser page (Chat, Sessions
// list, Mail, Explorer, Web, Preferences, ...). The red dot shows while a live
// Session has an unread completed reply that is newer than what was "seen"
// (unread while some Oysterun page had focus) and no Oysterun page has focus.
// Focusing any Oysterun page removes it everywhere; it comes back only for a
// newer reply. Read state itself is unchanged (opening the Session's chat).
// The cross-tab facts come from notifications/web-favicon-coordination.mjs.

/** Unread live replies as seen entries: `{ session_id, stream_seq }`. */
export function unreadCompletedReplies(previews = []) {
  return previews
    .filter(
      (entry) =>
        entry?.has_unread_completed_message === true &&
        Number.isSafeInteger(entry.latest_completed_stream_seq)
    )
    .map((entry) => ({
      session_id: entry.session_id,
      stream_seq: entry.latest_completed_stream_seq,
    }));
}

/**
 * `true` or `false` for the dot; `null` while the unread data is not ready
 * (no dot is invented).
 */
export function decideOysterunUnreadFavicon({
  decorationReady,
  previews = [],
  seen = new Map(),
  oysterunFocused,
}) {
  if (typeof oysterunFocused !== "boolean" || !(seen instanceof Map)) {
    throw new Error("Unread favicon decision input is invalid.");
  }
  if (decorationReady !== true) return null;
  if (oysterunFocused) return false;
  return unreadCompletedReplies(previews).some(
    (entry) => entry.stream_seq > (seen.get(entry.session_id) || 0)
  );
}

/**
 * One document's favicon owner. `getSnapshot`/`subscribe` give the document's
 * Session data (previews, decoration_status); `apply(displayed)` installs the
 * icon. The focus that leaves one Oysterun tab for another is not a gap: the
 * dot waits `holdMs` after the last focused moment before it shows.
 */
export function createOysterunUnreadFaviconController({
  coordinator,
  getSnapshot,
  subscribe,
  apply,
  refreshOnFocus = () => {},
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  now = () => Date.now(),
  setTimeoutImpl = globalThis.setTimeout.bind(globalThis),
  clearTimeoutImpl = globalThis.clearTimeout.bind(globalThis),
  holdMs = 300,
}) {
  let shared = { otherTabFocused: false, seen: new Map() };
  let displayed = null;
  let lastFocusedAt = -Infinity;
  let holdTimer = null;
  let stopped = false;
  const unsubscribers = [];

  const selfFocused = () =>
    documentRef.visibilityState === "visible" && documentRef.hasFocus() === true;
  const focused = () => selfFocused() || shared.otherTabFocused;
  const snapshotReady = (snapshot) => snapshot?.decoration_status === "ready";

  const setDisplayed = (next) => {
    if (next === null || next === displayed) return;
    displayed = next;
    apply(next);
  };

  const recompute = () => {
    if (stopped) return;
    const snapshot = getSnapshot();
    if (focused()) {
      lastFocusedAt = now();
      if (snapshotReady(snapshot)) {
        void coordinator
          .markSeen(unreadCompletedReplies(snapshot.previews))
          .catch(() => undefined);
      }
      setDisplayed(false);
      return;
    }
    const wait = lastFocusedAt + holdMs - now();
    if (wait > 0) {
      setDisplayed(false);
      if (!holdTimer) {
        holdTimer = setTimeoutImpl(() => {
          holdTimer = null;
          void sync();
        }, wait);
      }
      return;
    }
    setDisplayed(
      decideOysterunUnreadFavicon({
        decorationReady: snapshotReady(snapshot),
        previews: snapshot?.previews,
        seen: shared.seen,
        oysterunFocused: false,
      })
    );
  };

  // The hold starts when the last focus ends, here or in another tab.
  const sync = async () => {
    const wasFocused = focused();
    try {
      shared = await coordinator.read();
    } catch {
      // Keep the last shared state; the next change or refresh tries again.
    }
    if (wasFocused && !focused()) lastFocusedAt = now();
    recompute();
  };

  let selfWasFocused = false;
  const onFocusChange = () => {
    if (selfWasFocused && !selfFocused()) lastFocusedAt = now();
    selfWasFocused = selfFocused();
    void coordinator
      .setFocused(selfFocused())
      .catch(() => undefined)
      .finally(() => void sync());
    if (selfFocused()) {
      recompute();
      refreshOnFocus();
    }
  };

  return {
    start() {
      unsubscribers.push(subscribe(() => recompute()));
      unsubscribers.push(coordinator.subscribe(() => void sync()));
      for (const type of ["focus", "blur", "pagehide"]) {
        windowRef.addEventListener(type, onFocusChange);
        unsubscribers.push(() => windowRef.removeEventListener(type, onFocusChange));
      }
      documentRef.addEventListener("visibilitychange", onFocusChange);
      unsubscribers.push(() =>
        documentRef.removeEventListener("visibilitychange", onFocusChange)
      );
      onFocusChange();
      void sync();
    },
    stop() {
      stopped = true;
      if (holdTimer) clearTimeoutImpl(holdTimer);
      unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
    },
    recompute,
    sync,
  };
}

// Pure image renderer shared by every document. Callers retain their own
// cache and DOM installation lifecycle.
export async function renderCompletedUnreadFavicon(
  size,
  {
    ImageConstructor = globalThis.Image,
    documentRef = globalThis.document,
    logoPath = OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH,
  } = {}
) {
  if (size !== 16 && size !== 32) {
    throw new Error("Completed unread favicon size must be 16 or 32 pixels.");
  }
  const image = new ImageConstructor();
  image.src = logoPath;
  await image.decode();
  const canvas = documentRef.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return logoPath;
  context.drawImage(image, 0, 0, size, size);
  const scale = size / 32;
  context.beginPath();
  context.arc(25 * scale, 7 * scale, 6 * scale, 0, Math.PI * 2);
  context.fillStyle = "#ffffff";
  context.fill();
  context.beginPath();
  context.arc(25 * scale, 7 * scale, 4.5 * scale, 0, Math.PI * 2);
  context.fillStyle = "#e11d48";
  context.fill();
  return canvas.toDataURL("image/png");
}
