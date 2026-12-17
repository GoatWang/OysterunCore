import assert from "node:assert/strict";
import test from "node:test";

import {
  readBrowserNotificationSoundStatus,
  recordBrowserNotificationSoundStatus,
  resolveBrowserNotificationCapability,
} from "./browser-notification-capability.mjs";

function createWindow({
  secure,
  permission = "default",
  notificationSupported = true,
  origin = secure ? "https://h-route.tunnel.oysterun.com" : "http://192.0.2.10:8802",
}) {
  const windowObject = {
    isSecureContext: secure,
    location: new URL(origin),
  };
  if (notificationSupported) {
    function Notification() {}
    Notification.permission = permission;
    Notification.requestPermission = async () => permission;
    windowObject.Notification = Notification;
  }
  return windowObject;
}

test("enables system notifications only for a secure granted origin", () => {
  const capability = resolveBrowserNotificationCapability({
    windowObject: createWindow({ secure: true, permission: "granted" }),
    navigatorObject: { serviceWorker: {} },
    serviceWorkerState: "ready",
  });

  assert.equal(capability.state, "enabled");
  assert.equal(capability.systemNotificationAvailable, true);
  assert.equal(capability.serviceWorkerState, "ready");
  assert.equal(
    capability.deliveryMode,
    "System notification + optional in-page sound"
  );
});

test("degrades ordinary HTTP origins to in-page sound without claiming system delivery", () => {
  const capability = resolveBrowserNotificationCapability({
    windowObject: createWindow({ secure: false, permission: "granted" }),
    navigatorObject: { serviceWorker: {} },
  });

  assert.equal(capability.state, "insecure");
  assert.equal(capability.systemNotificationAvailable, false);
  assert.equal(
    capability.serviceWorkerState,
    "unavailable_insecure_origin"
  );
  assert.equal(capability.deliveryMode, "Optional in-page sound only");
});

test("reports blocked, promptable, and unsupported states consistently", () => {
  assert.equal(
    resolveBrowserNotificationCapability({
      windowObject: createWindow({ secure: true, permission: "denied" }),
      navigatorObject: {},
    }).state,
    "blocked"
  );
  assert.equal(
    resolveBrowserNotificationCapability({
      windowObject: createWindow({ secure: true, permission: "default" }),
      navigatorObject: {},
    }).state,
    "promptable"
  );
  assert.equal(
    resolveBrowserNotificationCapability({
      windowObject: createWindow({
        secure: true,
        notificationSupported: false,
      }),
      navigatorObject: {},
    }).state,
    "unsupported"
  );
});

test("reports optional sound outcome without retaining Browser error content", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  };

  assert.equal(
    readBrowserNotificationSoundStatus({ enabled: true, storage }),
    "enabled_not_tested"
  );
  recordBrowserNotificationSoundStatus("blocked_by_browser", { storage });
  assert.equal(
    readBrowserNotificationSoundStatus({ enabled: true, storage }),
    "blocked_by_browser"
  );
  assert.equal(
    readBrowserNotificationSoundStatus({ enabled: false, storage }),
    "disabled"
  );
  assert.equal(JSON.stringify([...values.values()]).includes("error"), false);
});
