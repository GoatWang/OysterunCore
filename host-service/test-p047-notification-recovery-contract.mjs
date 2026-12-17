// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(relativePath) {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");
}

test("Capacitor reconciliation is repeatable, single-flight, and foreground-aware", () => {
  const runtime = source(
    "dev/client/web-chat/src/oysterun/OysterunNotificationRuntime.ts"
  );
  const nonUiFeatures = source(
    "dev/client/web-chat/src/app/pages/client/ClientNonUIFeatures.tsx"
  );

  assert.match(
    runtime,
    /OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS = \[0, 3000, 10000\]/
  );
  assert.match(runtime, /OYSTERUN_IOS_APNS_INVALID_RETRY_COOLDOWN_MS/);
  assert.match(
    nonUiFeatures,
    /function OysterunIOSPushLifecycle\(\)[\s\S]*?ensureOysterunIOSPushRegistered\(\);[\s\S]*?\}, \[capacitorIOSRuntime\]\);/
  );
  const timelineFeature = nonUiFeatures.match(
    /function OysterunCompleteMessageNotifications\(\) \{([\s\S]*?)\n\}\n\ntype ClientNonUIFeaturesProps/
  );
  assert.ok(timelineFeature);
  assert.doesNotMatch(
    timelineFeature[1],
    /ensureOysterunIOSPushRegistered|bindOysterunIOSRemotePushNotificationActions/
  );
  assert.doesNotMatch(runtime, /console\.(?:log|warn|error)\([^)]*token\.value/);
});

test("Host dashboard follows the same APNs lifecycle and keeps diagnostics opt-in", () => {
  const runtime = source("dev/client/web-chat/src/oysterun/OysterunNotificationRuntime.ts");
  const config = source("host-service/config.mjs");
  const server = source("host-service/server.mjs");

  assert.match(
    runtime,
    /OYSTERUN_IOS_APNS_RECONCILE_RETRY_DELAYS_MS = \[0, 3000, 10000\]/
  );
  assert.match(config, /debug_notification_diagnostics_ui_enabled: false/);
  assert.match(server, /debug_notification_diagnostics_ui_enabled:/);
});

test("Browser UI and Chat delivery use the shared secure-origin capability resolver", () => {
  const delivery = source(
    "dev/client/web-chat/src/oysterun/OysterunCompleteMessageNotification.ts"
  );

  assert.match(delivery, /resolveBrowserNotificationCapability/);
  assert.match(delivery, /if \(!capability\.systemNotificationAvailable\)/);
  assert.doesNotMatch(delivery, /isLocalhostHostname/);
});

test("P047 docs identify the owning lifecycle and redaction boundary", () => {
  const docs = source("docs/routec/dev/notification_delivery.md");

  assert.match(docs, /Login\/logout is not an APNs repair operation/);
  assert.match(docs, /product route\s+effects/);
  assert.match(docs, /full-document navigation share one process-scoped/);
  assert.match(docs, /not part of page-render readiness/);
  assert.match(docs, /BadDeviceToken/);
  assert.match(docs, /Browser Secure-Origin Contract/);
  assert.match(docs, /debug_notification_diagnostics_ui_enabled/);
  assert.match(docs, /must not include the raw APNs token/);
});
