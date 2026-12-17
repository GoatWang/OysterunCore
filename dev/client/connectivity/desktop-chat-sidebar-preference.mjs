export const DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY =
  "oysterun.desktop_chat_sidebar_expanded.v1";

const readStorage = (windowTarget) => {
  try {
    return windowTarget?.localStorage;
  } catch {
    return undefined;
  }
};

export function readDesktopChatSidebarPreference(windowTarget = globalThis) {
  try {
    const stored = readStorage(windowTarget)?.getItem(
      DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY
    );
    if (stored === "false") return false;
    if (stored === "true") return true;
  } catch {
    // Browser privacy modes may expose localStorage while rejecting reads.
  }
  return true;
}

export function writeDesktopChatSidebarPreference(
  expanded,
  windowTarget = globalThis
) {
  try {
    const storage = readStorage(windowTarget);
    if (typeof storage?.setItem !== "function") return false;
    storage.setItem(
      DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY,
      expanded === true ? "true" : "false"
    );
    return true;
  } catch {
    // Preference persistence must never make Chat unavailable.
    return false;
  }
}

export function subscribeDesktopChatSidebarPreference(
  listener,
  windowTarget = globalThis
) {
  if (typeof listener !== "function") {
    throw new TypeError("Desktop Chat sidebar preference listener is required");
  }
  if (typeof windowTarget?.addEventListener !== "function") return () => {};
  const onStorage = (event) => {
    if (event?.key !== DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY) return;
    listener(readDesktopChatSidebarPreference(windowTarget));
  };
  windowTarget.addEventListener("storage", onStorage);
  return () => windowTarget.removeEventListener("storage", onStorage);
}
