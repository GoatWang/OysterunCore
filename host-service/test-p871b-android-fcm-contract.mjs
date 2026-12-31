import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { checkTrackedPathsAndContent } from "../tool_scripts/check_oysteruncore_boundary.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

function readRepoFile(relPath) {
  return readFileSync(join(REPO_ROOT, relPath), "utf8");
}

// 1. Host device-neutral test notification copy & HTTP 429 + Retry-After preservation (§3.A & Dependencies)
{
  const serverSource = readRepoFile("host-service/server.mjs");
  assert.match(
    serverSource,
    /This device can receive Oysterun notifications from this Host\./,
    "Host test notification copy must be device-neutral"
  );
  assert.doesNotMatch(
    serverSource,
    /This iPhone can receive Oysterun APNs notifications from this Host\./,
    "Host test notification copy must not hardcode iPhone APNs"
  );
  assert.match(
    serverSource,
    /Number\.isInteger\(err\?\.statusCode\) && err\.statusCode >= 400 && err\.statusCode <= 599/,
    "POST /devices/push/test must preserve Cloud HTTP 429 and 4xx/5xx status codes instead of flattening to 400"
  );
  assert.match(
    serverSource,
    /res\.setHeader\("Retry-After", String\(err\.retryAfterSeconds\)\)/,
    "POST /devices/push/test must forward Retry-After on HTTP 429"
  );
}

// 2. Public boundary guard blocks google-services.json everywhere (§3.D)
{
  const result = checkTrackedPathsAndContent({
    repoRoot: REPO_ROOT,
    paths: [
      "dev/client/web-chat/android/app/google-services.json",
      "some/other/dir/google-services.json",
    ],
  });
  assert.equal(result.ok, false, "Boundary guard must reject google-services.json");
  const rules = result.violations.map((v) => `${v.kind}:${v.rule}`);
  assert.ok(
    rules.includes("forbidden_exact_path:dev/client/web-chat/android/app/google-services.json"),
    "Exact Android google-services.json path must be forbidden"
  );
  assert.ok(
    rules.includes("forbidden_basename:google-services.json"),
    "Basename google-services.json must be forbidden anywhere in repo"
  );
}

// 3. Android Manifest & Gradle contracts (§3.B)
{
  const manifest = readRepoFile("dev/client/web-chat/android/app/src/main/AndroidManifest.xml");
  assert.match(
    manifest,
    /android\.permission\.POST_NOTIFICATIONS/,
    "AndroidManifest must declare POST_NOTIFICATIONS"
  );
  assert.match(
    manifest,
    /com\.capacitorjs\.plugins\.pushnotifications\.MessagingService[\s\S]*?tools:node="remove"/,
    "AndroidManifest must remove default Capacitor MessagingService via tools:node=\"remove\""
  );
  assert.match(
    manifest,
    /android:name="\.OysterunMessagingService"[\s\S]*?com\.google\.firebase\.MESSAGING_EVENT/,
    "AndroidManifest must register OysterunMessagingService for MESSAGING_EVENT"
  );

  const buildGradle = readRepoFile("dev/client/web-chat/android/app/build.gradle");
  assert.match(
    buildGradle,
    /com\.google\.android\.play:integrity:/,
    "app/build.gradle must declare Play Integrity dependency"
  );
  assert.match(
    buildGradle,
    /com\.google\.firebase:firebase-messaging:/,
    "app/build.gradle must declare explicit Firebase Messaging dependency"
  );
  assert.match(
    buildGradle,
    /servicesJSON\.isFile\(\)/,
    "app/build.gradle must check google-services.json with explicit isFile()"
  );
  assert.match(
    buildGradle,
    /release Android builds require google-services\.json/,
    "app/build.gradle must fail closed on release tasks when google-services.json is absent"
  );
  assert.doesNotMatch(
    buildGradle,
    /catch\s*\(\s*Exception\s+e\s*\)/,
    "app/build.gradle must not swallow google-services plugin errors in a broad try/catch"
  );
}

// 4. Android Native 5 Foreground Presentation & Security Contracts (§3.B)
{
  const serviceJava = readRepoFile(
    "dev/client/web-chat/android/app/src/main/java/com/oysterun/app/OysterunMessagingService.java"
  );
  const serviceJavaNoComments = serviceJava
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(
    serviceJavaNoComments,
    /PushNotificationsPlugin\.sendRemoteMessage\s*\(/,
    "OysterunMessagingService.onMessageReceived must NEVER call PushNotificationsPlugin.sendRemoteMessage()"
  );
  assert.match(
    serviceJava,
    /PushNotificationsPlugin\.onNewToken\s*\(\s*token\s*\)/,
    "OysterunMessagingService.onNewToken must forward to PushNotificationsPlugin.onNewToken()"
  );
  assert.match(
    serviceJava,
    /launchIntent\.putExtra\("google\.message_id"/,
    "Self-built PendingIntent must carry google.message_id"
  );
  assert.match(
    serviceJava,
    /PendingIntent\.FLAG_IMMUTABLE/,
    "PendingIntent must set FLAG_IMMUTABLE"
  );
  assert.match(
    serviceJava,
    /AudioAttributes\.USAGE_NOTIFICATION/,
    "Same-session foreground sound must use USAGE_NOTIFICATION"
  );
  assert.doesNotMatch(
    serviceJava,
    /webView\.getUrl\s*\(/,
    "OysterunMessagingService must never call webView.getUrl() from FCM background thread"
  );

  const pluginJava = readRepoFile(
    "dev/client/web-chat/android/app/src/main/java/com/oysterun/app/OysterunAndroidPushPlugin.java"
  );
  assert.match(
    pluginJava,
    /getIdentifier\("gcm_defaultSenderId"/,
    "Play Integrity cloudProjectNumber must be read from R.string.gcm_defaultSenderId"
  );
  assert.match(
    pluginJava,
    /INTEGRITY_TOKEN_PROVIDER_INVALID/,
    "Play Integrity plugin must retry on INTEGRITY_TOKEN_PROVIDER_INVALID"
  );
  assert.match(
    pluginJava,
    /oysterun-android-push-identity-v1/,
    "Android push identity must use a dedicated AndroidKeyStore alias"
  );

  const channelsJava = readRepoFile(
    "dev/client/web-chat/android/app/src/main/java/com/oysterun/app/OysterunPushChannels.java"
  );
  assert.match(channelsJava, /oysterun_alerts_sound/);
  assert.match(channelsJava, /oysterun_alerts_silent/);
  assert.match(channelsJava, /Build\.VERSION_CODES\.O/);
}

// 5. Frontend Shared NativePushAdapter, P226 Stale-Phone Guard & 7 Untouched iOS Checks (§3.C)
{
  const runtimeTs = readRepoFile(
    "dev/client/web-chat/src/oysterun/OysterunNotificationRuntime.ts"
  );
  const hostClientTs = readRepoFile(
    "dev/client/web-chat/src/oysterun/OysterunHostClient.ts"
  );

  // Case-sensitive FCM token preservation vs APNs hex lowercasing
  assert.match(
    runtimeTs,
    /transport === 'fcm' \? rawToken\.trim\(\) : rawToken\.trim\(\)\.toLowerCase\(\)/,
    "NativePushAdapter must preserve case for FCM tokens and lowercase only APNs tokens"
  );

  // NEVER call PushNotifications.unregister() (would globally delete FCM token across Hosts)
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(
    stripComments(runtimeTs),
    /PushNotifications\.unregister\s*\(/,
    "Single-Host revocation/denial must NEVER call PushNotifications.unregister()"
  );
  assert.doesNotMatch(
    stripComments(hostClientTs),
    /PushNotifications\.unregister\s*\(/,
    "OysterunHostClient must NEVER call PushNotifications.unregister()"
  );

  // P226 stale-phone hijack guard: status & register read revocation BEFORE pairing
  assert.match(
    hostClientTs,
    /host_pairing_revoked/,
    "OysterunHostClient must explicitly recognize host_pairing_revoked"
  );
  assert.match(
    runtimeTs,
    /cloudStatus\.reason === 'host_pairing_revoked'/,
    "OysterunNotificationRuntime must block background re-pairing on host_pairing_revoked"
  );

  // Verify the 7 iOS-specific checks remain untouched and iOS-only
  assert.match(
    readRepoFile("dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"),
    /routeCChatShell && isOysterunCapacitorIOSRuntime\(\)/
  );
  assert.match(
    readRepoFile("dev/client/web-chat/src/app/features/settings/notifications/SystemNotification.tsx"),
    /const nativeIOS = isOysterunCapacitorIOSRuntime\(\);/
  );
  assert.match(
    readRepoFile("dev/client/web-chat/src/oysterun/surfaces/shared/SharedHostFrame.tsx"),
    /data-oysterun-capacitor-ios=\{String\(isOysterunCapacitorIOSRuntime\(\)\)\}/
  );
  assert.match(
    hostClientTs,
    /capacitor_ios_runtime: isOysterunCapacitorIOSRuntime\(\)/
  );
  assert.match(
    readRepoFile("dev/client/web-chat/src/oysterun/surfaces/mail/OriginalMailConsumer.ts"),
    /const isOysterunCapacitorIOSRuntime = \(\) => runtime\.internalBrowser\(\);/
  );

  // Verify FCM-capable Android disables Web <audio>/Banner/Favicon reactively ONLY when confirmed operational,
  // and syncs foreground SPA routes cleanly (P871-B fix-r2 Findings 3 & 4).
  const pluginJava2 = readRepoFile(
    "dev/client/web-chat/android/app/src/main/java/com/oysterun/app/OysterunAndroidPushPlugin.java"
  );
  assert.match(pluginJava2, /boolean operational = firebaseConfigured;/);
  assert.match(pluginJava2, /result\.put\("supported", operational\);/);
  assert.match(pluginJava2, /result\.put\("operational", operational\);/);
  assert.doesNotMatch(pluginJava2, /result\.put\("supported", true\);/);

  const hostPageNotif = readRepoFile(
    "dev/client/web-chat/src/oysterun/OysterunHostPageNotifications.tsx"
  );
  assert.match(hostPageNotif, /const nativePushRuntime = useOysterunNativePushRuntime\(\);/);
  assert.match(hostPageNotif, /if \(nativePushRuntime\) return undefined;/);
  assert.match(hostPageNotif, /useOysterunAndroidForegroundRouteSync\(/);

  const unreadFavicon = readRepoFile(
    "dev/client/web-chat/src/oysterun/OysterunUnreadFavicon.tsx"
  );
  assert.match(unreadFavicon, /const nativePushRuntime = useOysterunNativePushRuntime\(\);/);
  assert.match(unreadFavicon, /if \(nativePushRuntime\) return undefined;/);

  const clientNonUi = readRepoFile(
    "dev/client/web-chat/src/app/pages/client/ClientNonUIFeatures.tsx"
  );
  assert.match(clientNonUi, /useOysterunCapacitorAndroidFCMRuntime\(\)/);
  assert.match(clientNonUi, /useOysterunAndroidForegroundRouteSync\(/);

  const completeMsg = readRepoFile(
    "dev/client/web-chat/src/oysterun/OysterunCompleteMessageNotification.ts"
  );
  assert.match(completeMsg, /if \(isOysterunCapacitorAndroidFCMRuntime\(\)\) \{\s*return false;\s*\}/);
}

console.log("test-p871b-android-fcm-contract: PASS (all Host, Boundary, Android Native, and Web NativePushAdapter assertions verified)");
