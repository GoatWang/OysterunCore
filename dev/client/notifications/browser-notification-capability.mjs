function normalizeNotificationPermission(notificationApi) {
  if (!notificationApi) return "unsupported";
  const permission = String(notificationApi.permission || "default");
  return ["default", "granted", "denied"].includes(permission)
    ? permission
    : "default";
}

export const BROWSER_NOTIFICATION_SOUND_STATUS_KEY =
  "oysterun-browser-notification-sound-status-v1";

const BROWSER_NOTIFICATION_SOUND_STATUSES = new Set([
  "enabled_not_tested",
  "played",
  "blocked_by_browser",
  "media_error",
  "timeout",
]);

function resolveBrowserStorage(options) {
  if (Object.prototype.hasOwnProperty.call(options, "storage")) {
    return options.storage;
  }
  try {
    return globalThis.window?.localStorage;
  } catch {
    return undefined;
  }
}

export function recordBrowserNotificationSoundStatus(
  status,
  options = {}
) {
  if (!BROWSER_NOTIFICATION_SOUND_STATUSES.has(status)) return;
  const storage = resolveBrowserStorage(options);
  try {
    storage?.setItem(BROWSER_NOTIFICATION_SOUND_STATUS_KEY, status);
  } catch {
    // Diagnostics are best-effort when storage is unavailable.
  }
}

export function readBrowserNotificationSoundStatus({
  enabled = true,
  ...options
} = {}) {
  if (!enabled) return "disabled";
  const storage = resolveBrowserStorage(options);
  try {
    const status = storage?.getItem(BROWSER_NOTIFICATION_SOUND_STATUS_KEY);
    return BROWSER_NOTIFICATION_SOUND_STATUSES.has(status)
      ? status
      : "enabled_not_tested";
  } catch {
    return "enabled_not_tested";
  }
}

export function resolveBrowserNotificationCapability({
  windowObject = globalThis.window,
  navigatorObject = globalThis.navigator,
  serviceWorkerState = "not_checked",
  optionalSoundEnabled = true,
  optionalSoundStatus,
} = {}) {
  const notificationApi = windowObject?.Notification;
  const supported =
    typeof notificationApi === "function" &&
    typeof notificationApi.requestPermission === "function";
  const secure = windowObject?.isSecureContext === true;
  const permission = supported
    ? normalizeNotificationPermission(notificationApi)
    : "unsupported";

  let state = "promptable";
  if (!supported) {
    state = "unsupported";
  } else if (!secure) {
    state = "insecure";
  } else if (permission === "granted") {
    state = "enabled";
  } else if (permission === "denied") {
    state = "blocked";
  }

  const resolvedServiceWorkerState = !secure
    ? "unavailable_insecure_origin"
    : !navigatorObject || !("serviceWorker" in navigatorObject)
      ? "unsupported"
      : serviceWorkerState || "not_checked";
  let storage;
  try {
    storage = windowObject?.localStorage;
  } catch {
    storage = undefined;
  }

  return {
    supported,
    secure,
    permission,
    state,
    systemNotificationAvailable: state === "enabled",
    serviceWorkerState: resolvedServiceWorkerState,
    optionalSoundState:
      optionalSoundStatus ||
      readBrowserNotificationSoundStatus({
        enabled: optionalSoundEnabled,
        storage,
      }),
    deliveryMode:
      state === "enabled"
        ? "System notification + optional in-page sound"
        : state === "insecure"
          ? "Optional in-page sound only"
          : "Unavailable",
    origin: String(windowObject?.location?.origin || ""),
    hostname: String(windowObject?.location?.hostname || ""),
    protocol: String(windowObject?.location?.protocol || ""),
  };
}
