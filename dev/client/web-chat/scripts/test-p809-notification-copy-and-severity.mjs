import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('P809 #1-#14: RoomInput severity bug fixed, silent #1/#6, plain English copy', () => {
  const roomInput = read('src/app/features/room/RoomInput.tsx');
  const voiceDraftStore = read('src/oysterun/OysterunVoiceDraftStore.ts');
  const voiceInput = read('src/oysterun/OysterunVoiceInput.ts');
  const hostClient = read('src/oysterun/OysterunHostClient.ts');

  // #1: no "Send already pending for staged media." notice; duplicate send silently ignored; send button disabled while pending.
  assert.doesNotMatch(roomInput, /Send already pending for staged media\./);
  assert.match(roomInput, /routeCSendPending \|\| routeCMediaAwaitingUpload/);

  // P821 H10: direct notice helpers preserve severity (informational = false, errors = true) without useEffect double-toast.
  assert.match(
    roomInput,
    /showOysterunShellNotice\(message, \{ error: !informational \}\);/
  );
  assert.match(
    roomInput,
    /showOysterunShellNotice\(message, \{ error: isError \}\);/
  );

  // #2 & #3: plain uploading & P821 H10 action-prefixed media send failure copy.
  assert.match(roomInput, /Uploading your file…/);
  assert.match(roomInput, /Uploading \$\{orderedFiles\.length\} files…/);
  assert.match(roomInput, /oysterunHostActionErrorText\(\s*"Couldn't send the attachment"/);
  assert.doesNotMatch(roomInput, /Uploading staged media for Send/);

  // #4 & #5: duration and size limit notices mark informational = true (beige 4s).
  assert.match(
    roomInput,
    /publishVoiceInputNotice\('10-minute recording limit reached\. Transcribing now…', true\);/
  );
  assert.match(
    roomInput,
    /publishVoiceInputNotice\('Recording size limit reached\. Transcribing now…', true\);/
  );

  // #6: cursor recovery during recording is silent.
  assert.doesNotMatch(roomInput, /Cursor moved to the nearest valid position/);

  // #7 & #8: transcript inserted (beige) and draft backup failure (pink).
  assert.match(roomInput, /publishVoiceInputNotice\('Voice text added to your draft\.', true\);/);
  assert.match(
    roomInput,
    /Your draft couldn't be backed up\. Keep the app open so you don't lose your text\./
  );

  // #9 & #11 (P825 H11/H13 Q2=A): VoiceDraftStore splits pre-record vs post-record notices & keeps silent persistent storage denial.
  assert.match(
    voiceDraftStore,
    /Couldn't start voice recording because browser storage isn't available\./
  );
  assert.match(
    voiceDraftStore,
    /Couldn't save this recording locally\. Keep this page open and tap Retry\./
  );
  assert.doesNotMatch(voiceDraftStore, /Persistent storage was denied/);
  assert.doesNotMatch(voiceDraftStore, /Persistent storage is unavailable/);

  // #12: VoiceInput secure context copy.
  assert.match(
    voiceInput,
    /Voice input requires a secure \(HTTPS\) connection or the Oysterun app\./
  );

  // #13 (P821 H9): /stoploop demoted copy points to chat ⋯ menu + beige info severity.
  assert.match(
    hostClient,
    /\/stoploop has moved\. Open Loop from the chat ⋯ menu to pause or delete a loop\./
  );
  assert.match(roomInput, /state: 'info',\s*message: OYSTERUN_LEGACY_STOPLOOP_DEMOTED_MESSAGE/);

  // #14 (P821 H10 Tweak 6b = A): terminal command failure omits unsubstantiated "Your Session wasn't affected."
  assert.match(roomInput, /Couldn't run "\$\{terminalCommand\}"/);
  assert.doesNotMatch(roomInput, /Your Session wasn't affected\./);
});

test('P809 #15-#17, #23-#25: Chat, Loop, Switcher, and Telegram conflict <id_ending> copy', () => {
  const pinMenu = read('src/app/features/room/room-pin-menu/RoomPinMenu.tsx');
  const message = read('src/app/features/room/message/Message.tsx');
  const timeline = read('src/app/features/room/RoomTimeline.tsx');
  const search = read('src/oysterun/surfaces/search/OysterunMessageSearch.tsx');
  const semantic = read('src/oysterun/OysterunSemanticRenderer.tsx');
  const loop = read('src/oysterun/surfaces/loop/LoopSurface.tsx');
  const switcher = read('src/oysterun/OysterunSessionSwitcher.tsx');
  const telegram = read('src/oysterun/OysterunTelegramListenerReminder.tsx');

  assert.match(pinMenu, /oysterunHostActionErrorText\("Couldn't load the pinned message"/);
  assert.match(pinMenu, /oysterunHostActionErrorText\("Couldn't unpin this message"/);
  assert.match(message, /Couldn't delete this message\. Try again\./);
  assert.match(message, /Couldn't report this message\. Try again\./);
  assert.match(search, /oysterunHostActionErrorText\("Couldn't search messages right now"/);
  assert.match(semantic, /Couldn't load tool details\. Try again\./);
  assert.match(timeline, /Couldn't cancel that message\. It may have already finished\./);
  assert.match(loop, /Loops refreshed\./);
  assert.match(switcher, /oysterunHostActionErrorText\("Couldn't update Session status"/);
  assert.doesNotMatch(switcher, /Retrying automatically\./);

  // #25 + Owner spec #7: Telegram conflict copy includes agent prompt with numeric-only <id_ending>.
  assert.match(
    telegram,
    /Telegram isn't receiving messages because another app or device is already using this bot\. Check Session Profile → Telegram\./
  );
  assert.match(
    telegram,
    /@\.agents\/skills\/Oysterun\/modules\/oysterun-sessions\/SKILL\.md, Find which session is connecting to the telegram bot with id ending with \$\{idEnding\}/
  );
  assert.match(telegram, /\/\^\\d\+\$\/\.test\(rawEnding\)/);
  assert.doesNotMatch(telegram, /another Oysterun host, session, or stack/);
});

test('P809 #18-#22, #26-#36: Profile, SessionSetup, HostPreferences, Account, Browser, Preview, Explorer, Terminal', () => {
  const profile = read('src/oysterun/surfaces/profile/ProfileSurface.tsx');
  const setup = read('src/oysterun/surfaces/sessions/SessionSetupSurface.tsx');
  const prefs = read('src/oysterun/surfaces/settings/HostPreferencesSurface.tsx');
  const account = read('src/oysterun/surfaces/settings/HostAccountSection.tsx');
  const browser = read('src/oysterun/surfaces/standalone/BrowserSurface.tsx');
  const preview = read('src/oysterun/preview/PreviewSurface.tsx');
  const explorer = read('src/oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx');
  const terminal = read('src/oysterun/surfaces/terminal/TerminalSurface.tsx');

  // Owner spec #4: dynamic path for Website settings saved.
  assert.match(profile, /Saved Website settings to \$\{configPath\}\./);
  assert.match(profile, /\.oysterun\/config\.json/);

  // P825 H6: dynamic path printed once for invalid .oysterun/config.json & .oysterun/local.json.
  assert.match(
    setup,
    /Couldn't load settings for this folder because its config file isn't valid JSON\. Fix or remove \$\{folderBase\}\/\.oysterun\/config\.json and try again\./
  );
  assert.match(
    setup,
    /Couldn't load settings for this folder because its local config file isn't valid JSON\. Fix or remove \$\{folderBase\}\/\.oysterun\/local\.json and try again\./
  );
  // #20: beige still-loading notice.
  assert.match(setup, /Still loading folder settings — try again in a moment\./);
  assert.match(setup, /showOysterunShellNotice\(folderNotice\.message, \{ error: folderNotice\.error/);
  // #21: Telegram test send dot.
  assert.match(setup, /Enter a Telegram user or chat ID to send a test message\./);
  // Owner spec #6: dynamic ${label} for unavailable provider model refresh.
  assert.match(setup, /Couldn't refresh \$\{label\} models because \$\{label\} isn't available right now\./);

  // #26-#29: Host Preferences.
  assert.match(prefs, /Connection diagnostics aren't ready yet\. Refresh the page and try again\./);
  assert.match(prefs, /Test notification sent to your iPhone\./);
  assert.match(prefs, /showOysterunShellNotice\('Test notification sent\.'\)/);
  assert.match(prefs, /Enter a default folder path before saving\./);

  // #30, #31 (Q4=A): Host Account.
  assert.match(account, /Couldn't open the sign-in page\. Try again in a moment\./);
  assert.match(
    account,
    /Account disconnected\. Remote access stopped immediately \(Local only\)\. Your local files, chats, and Host password are unchanged\./
  );

  // #32, #33 (P821 H26): BrowserSurface.
  assert.match(browser, /This website isn't available in the built-in browser\./);
  assert.match(browser, /Website link copied\./);
  assert.match(browser, /Couldn't copy the website link\./);

  // #34: PreviewSurface iPhone non-HTTPS download blocked uses error: true.
  assert.match(
    preview,
    /message: 'To download files on iPhone, open Oysterun using its secure \(HTTPS\) address\.',\s*error: true/
  );

  // #35 (P821 H1): Explorer uses shared action-prefixed formatter.
  assert.match(explorer, /oysterunHostActionErrorText\("Couldn't open this folder's Session"/);

  // #36: Terminal paste failure.
  assert.match(
    terminal,
    /Couldn't paste from your clipboard\. Allow clipboard access or paste with the keyboard\./
  );
});

test('P809 #37-#40, #42: Scheduler second-arg fix, test-run error severity, Usage copy', () => {
  const scheduler = read('src/oysterun/surfaces/scheduler/SchedulerSurface.tsx');
  const usage = read('src/oysterun/surfaces/usage/UsageSurface.tsx');

  // #37 (Q5=A): fixed second argument from boolean false to { error: false }.
  assert.doesNotMatch(scheduler, /showOysterunShellNotice\([^)]+,\s*false\s*\)/);
  assert.match(
    scheduler,
    /showOysterunShellNotice\('Select at least one day of the week\.', \{ error: false \}\)/
  );

  // #38, #39: refresh & duplicate copy.
  assert.match(scheduler, /Schedules refreshed \(\$\{count\} project\$\{plural\}\)\./);
  assert.match(
    scheduler,
    /This schedule can't be duplicated because its original setup details are missing\./
  );

  // #40: test-run failure routes to setError (pink persistent error) instead of setStatus (beige).
  assert.match(scheduler, /setError\('Test run failed\. Open Runs to see details\.'\);/);

  // #42 (P825 H24): Usage translates request-layer errors via shared translator.
  assert.match(usage, /oysterunTranslateUserError\(reason, \{ isUpload: false \}\)/);
});
