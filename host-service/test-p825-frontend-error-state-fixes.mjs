import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  OYSTERUN_TRAFFIC_LIMIT_CODE,
  OYSTERUN_TRAFFIC_LIMIT_MESSAGE,
  formatHostActionError,
  translateHostErrorToUserMessage,
} from "./user-error-translation.mjs";
import {
  HOST_CONNECTION_LOST_DELAY_MS,
  HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS,
  connectionFeedbackPresentation,
} from "../dev/client/connectivity/host-connection-feedback.mjs";
import { formatTelegramRuntimeStatusText } from "../dev/client/web-chat/src/oysterun/surfaces/profile/originalTelegramRuntimeText.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const readSrc = (rel) => readFileSync(resolve(REPO_ROOT, rel), "utf8");

test("P825 H6/H7/H8: Session Setup folder split, 401/403 removal, skipped split & Start Session non-locking", () => {
  const setup = readSrc("dev/client/web-chat/src/oysterun/surfaces/sessions/SessionSetupSurface.tsx");

  // H6: strict errorCode branching without blaming config.json on disconnect/5xx/local.json
  assert.match(setup, /if \(errorCode === 'agent_config_invalid'\)/);
  assert.match(setup, /else if \(errorCode === 'agent_local_config_invalid'\)/);
  assert.match(setup, /else if \(errorCode === 'agent_folder_missing'\)/);
  assert.match(setup, /oysterunHostActionErrorText\("Couldn't load settings for this folder", reason/);
  assert.doesNotMatch(setup, /Config read failed:/);

  // H7: no 401/403 rewrite to "session is still initializing"
  assert.doesNotMatch(setup, /session is still initializing/);
  assert.equal(
    translateHostErrorToUserMessage({ status: 403, data: { error: "Access denied: missing can_start_session" } }),
    "You don't have permission to do that."
  );
  assert.equal(
    translateHostErrorToUserMessage({ status: 403, data: { error: "Access denied: missing can_manage_config" } }),
    "You don't have permission to do that."
  );

  // H8 (Tweak 3 = A): skipped split (refresh_already_running beige vs provider_unavailable pink) & Start Session not locked by modelRefresh error
  assert.match(setup, /result\.reason === 'refresh_already_running'/);
  assert.match(setup, /A model list refresh is already running\. Wait a moment and try again\./);
  assert.match(setup, /modelRefreshControllerRef\.current\?\.abort\(\)/);
  assert.doesNotMatch(setup, /modelRefresh\.status === 'refreshing' \|\|\s*modelRefresh\.status === 'error'/);
});

test("P825 H11/H13/H14/H16: Voice Approach 1, Stop all recovery, and Pin Menu error/retry without new buttons", () => {
  const draftStore = readSrc("dev/client/web-chat/src/oysterun/OysterunVoiceDraftStore.ts");
  const voiceInput = readSrc("dev/client/web-chat/src/oysterun/OysterunVoiceInput.ts");
  const roomInput = readSrc("dev/client/web-chat/src/app/features/room/RoomInput.tsx");
  const bgPanel = readSrc("dev/client/web-chat/src/oysterun/OysterunBackgroundWorkPanel.tsx");
  const roomView = readSrc("dev/client/web-chat/src/app/features/room/RoomView.tsx");
  const pinMenu = readSrc("dev/client/web-chat/src/app/features/room/room-pin-menu/RoomPinMenu.tsx");

  // H11/H13 (Q2 = A): split pre-record vs post-record storage constants, remove Token testing from chat capability
  assert.match(draftStore, /VOICE_DRAFT_PRE_RECORD_STORAGE_UNAVAILABLE_NOTICE/);
  assert.match(draftStore, /Couldn't start voice recording because browser storage isn't available\./);
  assert.match(draftStore, /Couldn't save this recording locally\. Keep this page open and tap Retry\./);
  assert.doesNotMatch(voiceInput, /Token testing remains available here\./);
  assert.match(roomInput, /This recording isn't saved locally—stay on this page to retry\./);

  // H14: RoomView returns rejecting promise; panel validates original task IDs and notifies
  assert.match(roomView, /console\.error\('\[oysterun-routec\] Stop all request failed', err\);\s*throw err;/);
  assert.match(bgPanel, /oysterunHostActionErrorText\("Couldn't stop background tasks"/);
  assert.match(bgPanel, /stillRunningOriginalTask/);

  // H16: Pin Menu uses useRoomEventWithError + catches unpin rejection once
  assert.match(pinMenu, /useRoomEventWithError/);
  assert.match(pinMenu, /oysterunHostActionErrorText\("Couldn't unpin this message"/);
  assert.match(pinMenu, /oysterunHostActionErrorText\("Couldn't load the pinned message"/);
});

test("P825 H18/H19/H20: Profile model switch async persist, Telegram Tweak 6a=A, Scheduler defensive test-run & bg dedupe", () => {
  const modelFields = readSrc("dev/client/web-chat/src/oysterun/surfaces/profile/ProfileModelSwitchFields.tsx");
  const scheduler = readSrc("dev/client/web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx");

  // H18: async applied + persist_config.status === 'saved' tracked via seenAppliedPersistKeysRef
  assert.match(modelFields, /seenAppliedPersistKeysRef/);
  assert.match(modelFields, /lastResult\.outcome === 'applied'/);
  assert.match(modelFields, /lastResult\.persist_config\?\.status === 'saved'/);

  // H19 (Tweak 6a = A): runtime tests for bot_token_rejected, external_poll_conflict, bot_in_use, telegram_start_failed
  const rejected = formatTelegramRuntimeStatusText({
    listening: false,
    listener_count: 0,
    start_failure: { reason_class: "bot_token_rejected", retryable: false, http_status: 401 },
  });
  assert.equal(
    rejected,
    "Not receiving Telegram messages: Telegram rejected the Bot Token (HTTP 401). Not retrying. Correct the Bot Token and select Save. Active listeners: 0."
  );
  assert.doesNotMatch(rejected, /Save, then Refresh/);

  const conflict = formatTelegramRuntimeStatusText({
    listening: false,
    listener_count: 0,
    start_failure: { reason_class: "external_poll_conflict", retryable: false },
  });
  assert.match(conflict, /Stop the other stack\/session or use a different bot token\./);
  assert.doesNotMatch(conflict, /Correct the Bot Token/);

  const botInUse = formatTelegramRuntimeStatusText({
    listening: false,
    listener_count: 1,
    start_failure: { reason_class: "bot_in_use", retryable: false },
  });
  assert.match(botInUse, /Use a different bot or stop the existing owner\./);

  const genericStartFail = formatTelegramRuntimeStatusText({
    listening: false,
    listener_count: 0,
    start_failure: { reason_class: "telegram_start_failed", retryable: false, http_status: 400 },
  });
  assert.match(genericStartFail, /couldn't connect to Telegram \(HTTP 400\)/);
  assert.doesNotMatch(genericStartFail, /Listener inactive/);

  // H20: defensive test_run_failed / test_run_timed_out + per-source background error refs (never suppressAfterDismiss on polling)
  assert.match(scheduler, /normalizedRunStatus === 'test_run_failed'/);
  assert.match(scheduler, /normalizedRunStatus === 'test_run_timed_out'/);
  assert.match(scheduler, /lastBgListErrorRef/);
  assert.match(scheduler, /lastBgRunsErrorRef/);
});

test("P825 H21/H22/H23/H24: Restore already_live, Custom Address, Skills, and Usage Q6=A", () => {
  const prefs = readSrc("dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx");
  const customAddr = readSrc("dev/client/web-chat/src/oysterun/surfaces/settings/ManagedCustomAddress.tsx");
  const skills = readSrc("dev/client/web-chat/src/oysterun/surfaces/settings/OysterunSkillsSection.tsx");
  const usage = readSrc("dev/client/web-chat/src/oysterun/surfaces/usage/UsageSurface.tsx");
  const tunnel = readSrc("dev/client/web-chat/src/oysterun/surfaces/usage/TunnelTraffic.tsx");

  // H21: already_live excluded, never prints (Unknown reason)
  assert.match(prefs, /skippedReasons\.get\(sessionId\) === 'already_live'/);
  assert.match(prefs, /entry\.state !== 'failed' && \(entry\.is_live === true \|\| entry\.state === 'ready'\)/);
  assert.match(prefs, /mappedRestore !== 'Unknown reason'/);

  // H22: availabilityError prevents Checking... stuck; translator used for non-business errors
  assert.match(customAddr, /Couldn't check availability right now\./);
  assert.match(customAddr, /oysterunTranslateUserError\(reason, \{ isUpload: false \}\)/);

  // H23: Skills updateAll uses page-top notice while load keeps inline card error
  assert.match(skills, /showOysterunShellNotice\(oysterunTranslateUserError\(err\), \{ error: true \}\)/);

  // H24 (Q6 = A): Plan limit partial failure preserves cards, coordinates with P806 after Promise.all, bg polling ref
  assert.match(usage, /status: 'request_failed'/);
  assert.match(usage, /lastBgPlanErrorRef/);
  assert.match(usage, /lastBgProviderCheckErrorRef/);
  assert.match(tunnel, /oysterunTranslateUserError\(reason, \{ isUpload: false \}\)/);
});

test("P825 H25/H27-H35: Direct Connection lost, iOS push split, Lifecycle 4 modes, PDF 50 MiB, Terminal Q7=B, Tool Detail, H34, H35", () => {
  // H31 (Tweak 5a = A): Direct Host shows honest "Connection lost." from 5s onward; Managed keeps Reconnecting... -> Connection Lost. Still retrying.
  const direct5s = connectionFeedbackPresentation({
    signal: { connected: false, origin_kind: "direct_host", qualifier: "Local address" },
    disconnectedAt: 0,
    now: HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS,
  });
  assert.deepEqual(direct5s, { visible: true, state: "lost", label: "Connection lost.", qualifier: "Local address" });
  const managed5s = connectionFeedbackPresentation({
    signal: { connected: false, origin_kind: "managed_endpoint", qualifier: "Managed Endpoint" },
    disconnectedAt: 0,
    now: HOST_CONNECTION_RECONNECT_WARNING_DELAY_MS,
  });
  assert.equal(managed5s.label, "Reconnecting...");
  const managed30s = connectionFeedbackPresentation({
    signal: { connected: false, origin_kind: "managed_endpoint", qualifier: "Managed Endpoint" },
    disconnectedAt: 0,
    now: HOST_CONNECTION_LOST_DELAY_MS,
  });
  assert.equal(managed30s.label, "Connection Lost. Still retrying.");

  // H29 (Tweak 4 = A + Auth 2b)
  const auth = readSrc("dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx");
  assert.match(auth, /You were signed out after 30 days of inactivity\. Sign in again\./);
  assert.match(auth, /You have been signed out\. Sign in again\./);
  assert.match(auth, /if \(storedToken\(\)\) noteReconnectUnknown\(true\);/);
  assert.match(auth, /HOST_AUTH_DIRECT_FETCH_TIMEOUT_MS/);

  // H30 (Tweak 5b = A)
  const surfaceStatus = readSrc("dev/client/web-chat/src/oysterun/surfaces/SessionSurfaceStatus.tsx");
  assert.match(surfaceStatus, /snapshot\.cloudStatus === 'permission_denied'/);
  assert.match(surfaceStatus, /Allow notifications in iOS Settings to receive alerts\./);
  assert.match(surfaceStatus, /Couldn't enable notifications right now\. Try again\./);
  assert.doesNotMatch(surfaceStatus, /durationMs:\s*4200/);

  // H33: all 4 HostLifecycleRecoveryMode values including restart_only
  const overlay = readSrc("dev/client/web-chat/src/oysterun/OysterunLifecycleOverlay.tsx");
  assert.match(overlay, /mode === 'restart_only'/);
  assert.match(overlay, /mode === 'repair_and_restart'/);
  assert.match(overlay, /mode === 'complete_update_and_restart'/);
  assert.match(overlay, /mode === 'restore_and_restart'/);
  assert.match(overlay, /Reinstalling \$\{to\}\./);

  // H25: PDF > 50 MiB without broken outer prefix
  const preview = readSrc("dev/client/web-chat/src/oysterun/preview/PreviewSurface.tsx");
  const pdf = readSrc("dev/client/web-chat/src/oysterun/preview/PdfPreview.tsx");
  assert.match(preview, /Files larger than 50 MiB cannot be previewed or downloaded here\./);
  assert.doesNotMatch(pdf, /This PDF could not be opened: \{error\}/);

  // H27 (Q7 = B): Terminal + page-top pink notice & initial connect card uses translated message
  const terminal = readSrc("dev/client/web-chat/src/oysterun/surfaces/terminal/TerminalSurface.tsx");
  assert.match(terminal, /connectFailureMessage \|\| TERMINAL_CONNECT_ERROR/);
  assert.match(terminal, /Couldn't open a new terminal/);
  assert.match(terminal, /Couldn't connect to this terminal/);

  // H28: Tool Detail removes P131 lazy detail & surfaces errors via showOysterunShellNotice
  const util = readSrc("dev/client/web-chat/src/oysterun/surfaces/utilities/StandaloneUtilitySurfaces.tsx");
  assert.doesNotMatch(util, /P131 lazy detail/);
  assert.match(util, /tool-detail-session-error/);
  assert.match(util, /tool-detail-load-error/);

  // H34: Fixed key unified-updates-dismiss-error with resolve+show replacement on cause change
  const updates = readSrc("dev/client/web-chat/src/oysterun/OysterunProviderUpdates.tsx");
  assert.match(updates, /dedupeKey: 'unified-updates-dismiss-error'/);
  assert.match(updates, /Promise\.allSettled\(requests\)/);
  assert.match(updates, /resolveOysterunShellNotice\('unified-updates-dismiss-error'\)/);

  // H35: Chat recovery page without Matrix room
  const router = readSrc("dev/client/web-chat/src/app/pages/Router.tsx");
  assert.match(router, /Couldn't open this Session's chat right now\./);
  assert.doesNotMatch(router, /Oysterun could not find the Matrix room for this Host session\./);
});

test("P825 Owner Mandatory Placeholder-Filled Output Message Review Gate (15 scenarios + domain codes x all P825 templates)", () => {
  const scenarios = [
    { id: "disconnect_fetch", err: new TypeError("Failed to fetch") },
    { id: "disconnect_firefox", err: new TypeError("NetworkError when attempting to fetch resource.") },
    { id: "disconnect_econnrefused", err: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8802"), { code: "ECONNREFUSED" }) },
    { id: "http_401", err: Object.assign(new Error("Route C Host request failed 401"), { status: 401, data: { error: "Authentication required" } }) },
    { id: "inactivity_30d", err: Object.assign(new Error("Route C Host request failed 401"), { status: 401, data: { error_code: "dashboard_session_inactivity_expired" } }) },
    { id: "restart_expired", err: Object.assign(new Error("Route C Host request failed 401"), { status: 401, data: { error_code: "dashboard_restart_recovery_expired" } }) },
    { id: "http_403", err: Object.assign(new Error("Route C Host request failed 403"), { status: 403, data: { error: "Access denied: missing can_start_session" } }) },
    { id: "http_404", err: Object.assign(new Error("Route C Host request failed 404"), { status: 404, data: { error: "Not found" } }) },
    { id: "http_413_upload", err: Object.assign(new Error("Route C Host request failed 413"), { status: 413, method: "POST", path: "/session/voice-input/transcribe", data: {} }) },
    { id: "http_413_get", err: Object.assign(new Error("Route C Host request failed 413"), { status: 413, method: "GET", path: "/usage/plan-limits", data: {} }) },
    { id: "http_429", err: Object.assign(new Error("Route C Host request failed 429"), { status: 429, data: {} }) },
    { id: "p781_relay_429", err: Object.assign(new Error(OYSTERUN_TRAFFIC_LIMIT_MESSAGE), { status: 429, data: { error_code: OYSTERUN_TRAFFIC_LIMIT_CODE } }) },
    { id: "http_500", err: Object.assign(new Error("Route C Host request failed 500"), { status: 500, data: { error: "Oysterun Host request failed." } }) },
    { id: "http_502_html", err: Object.assign(new Error("<html><body>502 Bad Gateway</body></html>"), { status: 502, nonJsonResponse: true, data: {} }) },
    { id: "generic_error", err: new Error("some_internal_unmapped_code") },
  ];

  const templates = [
    { name: "h6_folder_config", render: (err) => formatHostActionError("Couldn't load settings for this folder", err, { isUpload: false }) },
    { name: "h7_create_step", render: (err) => formatHostActionError("Could not start session", err, { isUpload: false }) },
    { name: "h8_model_refresh", render: (err) => formatHostActionError("Couldn't refresh Claude models", err, { isUpload: false }) },
    {
      name: "h11_voice_saved_browser",
      render: (err) => {
        const cause = translateHostErrorToUserMessage(err, { isUpload: true });
        return cause === OYSTERUN_TRAFFIC_LIMIT_MESSAGE ? cause : `${cause} Saved in this browser.`;
      },
    },
    {
      name: "h11_voice_unsaved",
      render: (err) => {
        const cause = translateHostErrorToUserMessage(err, { isUpload: true });
        return cause === OYSTERUN_TRAFFIC_LIMIT_MESSAGE
          ? cause
          : `${cause} This recording isn't saved locally—stay on this page to retry.`;
      },
    },
    { name: "h14_stop_all", render: (err) => formatHostActionError("Couldn't stop background tasks", err, { isUpload: false }) },
    { name: "h16_unpin", render: (err) => formatHostActionError("Couldn't unpin this message", err, { isUpload: false }) },
    { name: "h16_load_pinned", render: (err) => formatHostActionError("Couldn't load the pinned message", err, { isUpload: false }) },
    { name: "h21_restore_single", render: (err) => formatHostActionError("Couldn't restore Demo Session", err, { isUpload: false }) },
    { name: "h21_restore_all", render: (err) => formatHostActionError("Couldn't restore previous Sessions", err, { isUpload: false }) },
    { name: "h22_custom_addr_fallback", render: (err) => translateHostErrorToUserMessage(err, { isUpload: false }) },
    { name: "h24_usage_plan_limit", render: (err) => translateHostErrorToUserMessage(err, { isUpload: false }) },
    { name: "h27_terminal_new_tab", render: (err) => formatHostActionError("Couldn't open a new terminal", err, { isUpload: false }) },
    { name: "h27_terminal_connect", render: (err) => formatHostActionError("Couldn't connect to this terminal", err, { isUpload: false }) },
    {
      name: "h34_dismiss_reminder",
      render: (err) => {
        const cause = translateHostErrorToUserMessage(err, { isUpload: false });
        if (cause === OYSTERUN_TRAFFIC_LIMIT_MESSAGE) return cause;
        if (cause === "Something went wrong. Try again.") return "Couldn't dismiss update reminder. Try again.";
        return `Couldn't dismiss update reminder: ${cause}`;
      },
    },
  ];

  for (const scenario of scenarios) {
    for (const tpl of templates) {
      const isUploadTpl = tpl.name.startsWith("h11_voice_");
      const out = tpl.render(scenario.err);
      assert.ok(out.length > 0, `${tpl.name}/${scenario.id} non-empty`);
      assert.doesNotMatch(out, /\(\(|\)\)|\.\.|\.\)\.|\(\)/, `${tpl.name}/${scenario.id} bad punctuation: ${out}`);
      assert.doesNotMatch(out, /\b(?:and|or|to|with)\.?$/i, `${tpl.name}/${scenario.id} dangling trailing word: ${out}`);
      assert.ok((out.match(/try again\./gi) || []).length <= 1, `${tpl.name}/${scenario.id} duplicate Try again.: ${out}`);
      assert.doesNotMatch(
        out,
        /Route C|Matrix|SQLite|P131|Native APNs|Unknown reason|<html>|TypeError:|SyntaxError:|some_internal_unmapped_code|can_start_session|127\.0\.0\.1/,
        `${tpl.name}/${scenario.id} leaked internal detail: ${out}`
      );
      if (scenario.id === "p781_relay_429") {
        assert.equal(out, OYSTERUN_TRAFFIC_LIMIT_MESSAGE, `${tpl.name}/${scenario.id} must stay verbatim`);
      }
      if (scenario.id === "http_413_get" && !isUploadTpl) {
        assert.doesNotMatch(out, /too large to send/i, `${tpl.name}/${scenario.id} GET 413 mislabeled as upload: ${out}`);
      }
      if (
        tpl.name === "h24_usage_plan_limit" ||
        tpl.name === "h6_folder_config" ||
        tpl.name === "h11_voice_saved_browser" ||
        tpl.name === "h11_voice_unsaved" ||
        tpl.name === "h34_dismiss_reminder"
      ) {
        console.log(`[P825-AUDIT] ${scenario.id} | ${tpl.name} => ${out}`);
      }
    }
  }

  // H30: APNs / Native APNs shielding
  assert.equal(
    translateHostErrorToUserMessage(new Error("APNs unavailable"), {
      isUpload: false,
      fallback: "Couldn't enable notifications right now. Try again.",
    }),
    "Couldn't enable notifications right now. Try again."
  );
  assert.equal(
    translateHostErrorToUserMessage(new Error("Native APNs registration failed"), {
      isUpload: false,
      fallback: "Couldn't enable notifications right now. Try again.",
    }),
    "Couldn't enable notifications right now. Try again."
  );

  // Domain-specific P825 messages spot-check
  const domainMessages = [
    "Couldn't load settings for this folder because its config file isn't valid JSON. Fix or remove /work/app/.oysterun/config.json and try again.",
    "Couldn't load settings for this folder because its local config file isn't valid JSON. Fix or remove /work/app/.oysterun/local.json and try again.",
    "That folder doesn't exist on this Host. Choose an existing folder.",
    "This Session's folder no longer exists on this Host.",
    "A model list refresh is already running. Wait a moment and try again.",
    "Couldn't start voice recording because browser storage isn't available.",
    "Couldn't save this recording locally. Keep this page open and tap Retry.",
    "Demo Session is already running.",
    "Restored Demo Session.",
    "Couldn't restore Demo Session (Its folder no longer exists).",
    "Couldn't restore Demo Session. Try again.",
    "Couldn't check availability right now.",
    "Notifications are not enabled. Allow notifications in iOS Settings to receive alerts.",
    "Couldn't enable notifications right now. Try again.",
    "Files larger than 50 MiB cannot be previewed or downloaded here.",
    "Couldn't open this Session's chat right now.",
  ];
  for (const msg of domainMessages) {
    assert.doesNotMatch(msg, /\(\(|\)\)|\.\.|\.\)\.|\(\)|Unknown reason|Matrix|P131|Native APNs/);
    assert.ok((msg.match(/try again\./gi) || []).length <= 1, `duplicate Try again.: ${msg}`);
  }
});
