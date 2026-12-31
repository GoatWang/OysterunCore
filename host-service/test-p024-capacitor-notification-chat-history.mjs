// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const readRepoFile = (path) => readFileSync(join(root, path), "utf8");

const webChatNotificationSource = readRepoFile(
  "dev/client/web-chat/src/oysterun/OysterunCompleteMessageNotification.ts"
);
const webChatNotificationRuntimeSource = readRepoFile(
  "dev/client/web-chat/src/oysterun/OysterunNotificationRuntime.ts"
);
const webChatNonUIFeaturesSource = readRepoFile(
  "dev/client/web-chat/src/app/pages/client/ClientNonUIFeatures.tsx"
);
const capacitorBootstrapSource = readRepoFile(
  "dev/client/web-chat/capacitor-bootstrap/index.html"
);
const capacitorBootstrapNavigationSource = readRepoFile(
  "dev/client/web-chat/capacitor-bootstrap/oysterun-capacitor-bootstrap-navigation.js"
);
const roomViewHeaderSource = readRepoFile(
  "dev/client/web-chat/src/app/features/room/RoomViewHeader.tsx"
);
const roomTimelineSource = readRepoFile(
  "dev/client/web-chat/src/app/features/room/RoomTimeline.tsx"
);
const completeMessagePredicateSource = readRepoFile(
  "host-service/complete-message-notification-predicate.mjs"
);

const notificationTapRouteSource = completeMessagePredicateSource.slice(
  completeMessagePredicateSource.indexOf("function buildNotificationTapRoute"),
  completeMessagePredicateSource.indexOf(
    "export function isCompleteMessageNotifiableSemanticType"
  )
);

assert.match(
  webChatNotificationSource,
  /localNotificationActionPerformed[\s\S]{0,900}openOysterunSessionNotificationInPage\([\s\S]{0,900}openOysterunAppPath\(url, \{ replace: true \}\)/
);
assert.doesNotMatch(
  webChatNotificationSource,
  /localNotificationActionPerformed[\s\S]{0,700}window\.location\.assign\(url\)/
);
// P403 E / P289 / P903-I4: a Session Chat target validates N04 payload fields, opens in-page
// on any warm React page, and still replaces the document on cold action without the root opener.
assert.match(
  webChatNotificationRuntimeSource,
  /validateOysterunNotificationTapPayload[\s\S]{0,2400}oysterun_route[\s\S]{0,200}data\.url/
);
assert.match(
  webChatNotificationRuntimeSource,
  /pushNotificationActionPerformed[\s\S]{0,900}validate(?:ActiveHostRemotePushTap|OysterunNotificationTapPayload)\(data[\s\S]{0,2000}openOysterunSessionNotificationInPage\([\s\S]{0,700}openOysterunAppPath\(url, \{ replace: true \}\)/
);
assert.match(
  webChatNotificationRuntimeSource,
  /navigation_source: 'web_chat_capacitor_remote_push_action'/
);
assert.doesNotMatch(
  webChatNotificationRuntimeSource,
  /pushNotificationActionPerformed[\s\S]{0,1400}window\.location\.assign\(url\)/
);
assert.match(
  webChatNonUIFeaturesSource,
  /ensureOysterun(?:IOS|Native)PushRegistered\(\);/
);
assert.doesNotMatch(
  webChatNonUIFeaturesSource,
  /setOysterunInPageNotificationOpener/
);

assert.match(
  capacitorBootstrapSource,
  /openAppWithStoredDashboardToken\(origin, route, stage, options = \{\}\)/
);
assert.match(
  capacitorBootstrapSource,
  /options\.replaceHistory === true[\s\S]{0,180}window\.location\.replace\(appUrl\)[\s\S]{0,180}window\.location\.assign\(appUrl\)/
);
assert.equal(
  (
    capacitorBootstrapSource.match(
      /'push_route',\s*\{ replaceHistory: true, navigationClaim \}/g
    ) || []
  ).length,
  1,
  "validated relative push route must replace history (P903-I4 N04 rejects absolute URLs fail-closed)"
);
assert.match(
  capacitorBootstrapSource,
  /validateBootstrapNotificationTapPayload[\s\S]{0,3200}route\.includes\(':\/\/'\)/
);
assert.match(
  capacitorBootstrapSource,
  /openAppWithStoredDashboardToken\([\s\S]{0,260}'dashboard_token_restore'[\s\S]{0,120}\)/
);
assert.match(
  capacitorBootstrapSource,
  /COLD_START_PUSH_REPLAY_WINDOW_MS = 250/
);
assert.match(
  capacitorBootstrapSource,
  /bootstrapNavigation\.claim\(\s*'dashboard_token_restore'/
);
assert.match(
  capacitorBootstrapSource,
  /bootstrapNavigation\.claim\('push_route'/
);
assert.match(
  capacitorBootstrapSource,
  /if \(!isDashboardNavigationClaimCurrent\(options\.navigationClaim\)\)/
);
assert.match(
  capacitorBootstrapSource,
  /const initialPushActionClaimed = await bindPushTapRouting\(\);[\s\S]{0,100}if \(initialPushActionClaimed\) return;[\s\S]{0,100}restoreSavedDashboardSession\(\)/
);
assert.doesNotMatch(
  capacitorBootstrapSource,
  /bindPushTapRouting\(\);\s*void restoreSavedDashboardSession\(\);/
);

const navigationSandbox = { window: {} };
vm.runInNewContext(capacitorBootstrapNavigationSource, navigationSandbox);
const navigationCoordinator =
  navigationSandbox.window.OysterunCapacitorBootstrapNavigation.createNavigationCoordinator(
    {
      dashboard_token_restore: 10,
      push_route: 100,
    }
  );
const restoreClaim = navigationCoordinator.claim("dashboard_token_restore", {
  route: "/app",
});
assert.equal(navigationCoordinator.isCurrent(restoreClaim), true);
const pushClaim = navigationCoordinator.claim("push_route", {
  route: "/app/sessions/session-1/chat",
});
assert.equal(navigationCoordinator.isCurrent(pushClaim), true);
assert.equal(navigationCoordinator.isCurrent(restoreClaim), false);
assert.equal(
  navigationCoordinator.claim("dashboard_token_restore", { route: "/app" }),
  null,
  "default restore must not reclaim navigation after a notification action"
);
const laterPushClaim = navigationCoordinator.claim("push_route", {
  route: "/app/sessions/session-2/chat",
});
assert.equal(navigationCoordinator.isCurrent(pushClaim), false);
assert.equal(navigationCoordinator.isCurrent(laterPushClaim), true);

assert.match(roomViewHeaderSource, /<OysterunSessionSwitcher/);
assert.match(
  roomViewHeaderSource,
  /screenSize === ScreenSize\.Mobile && !routeCChatShell/
);
assert.match(roomViewHeaderSource, /<BackRouteHandler>/);
assert.match(
  notificationTapRouteSource,
  /\/app\/sessions\/\$\{encodedSessionId\}\/chat/
);
assert.doesNotMatch(notificationTapRouteSource, /focus_event_id/);
assert.match(completeMessagePredicateSource, /matrixEventId: eventId/);

console.log("P024 Capacitor notification Chat history contracts passed.");
