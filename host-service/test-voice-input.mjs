// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VOICE_INPUT_COMPACT_V2_PROMPT,
  VOICE_INPUT_MODEL,
  VOICE_INPUT_PROMPT_SHA256,
  VOICE_INPUT_PROMPT_VERSION,
  VoiceInputSingleFlight,
  buildVoiceInputStatus,
  getVoiceInputPrivatePath,
  isVoiceInputTokenValidated,
  maskVoiceInputToken,
  readVoiceInputPrivateSettings,
  readVoiceInputSampleAudio,
  resolveVoiceInputPrivateSettingsUpdate,
  resolveVoiceInputFilename,
  saveValidatedVoiceInputToken,
  testAndSaveVoiceInputToken,
  transcribeVoiceInputAudio,
  updateVoiceInputPrivateSettings,
  validateVoiceInputMetadata,
} from "./voice-input-service.mjs";
import {
  VOICE_INPUT_PRICING_SNAPSHOT,
  calculateVoiceInputEstimatedCostNanoUsd,
  normalizeVoiceInputTokenUsage,
} from "./voice-input-usage-store.mjs";
import { VoiceInputReceiptStore, voiceInputFingerprint } from "./voice-input-receipt-store.mjs";
import { translateHostErrorToUserMessage } from "./user-error-translation.mjs";

const tempDir = mkdtempSync(join(tmpdir(), "oysterun-voice-input-test-"));
try {
  const original = readVoiceInputPrivateSettings(tempDir);
  assert.equal(original.openai_api_token, null);
  assert.equal(
    Object.prototype.hasOwnProperty.call(original, "owner_capture_enabled"),
    false
  );

  const token = "sk-test-1234567890-abcdefghij";
  const staged = resolveVoiceInputPrivateSettingsUpdate(tempDir, {
    tokenAction: "set",
    openaiApiToken: token,
  });
  assert.equal(staged.openai_api_token, token);
  assert.equal(existsSync(join(tempDir, "voice_input.local.json")), false);

  updateVoiceInputPrivateSettings(tempDir, {
    tokenAction: "set",
    openaiApiToken: token,
  });
  const unvalidated = buildVoiceInputStatus({
    config: { voice_input: { enabled: true } },
    configDir: tempDir,
  });
  assert.equal(unvalidated.available, false);
  assert.equal(unvalidated.can_enable, false);
  assert.equal(unvalidated.token_configured, true);
  assert.equal(unvalidated.token_validated, false);

  saveValidatedVoiceInputToken(tempDir, {
    token,
    validatedAt: "2026-07-27T12:00:00.000Z",
    model: VOICE_INPUT_MODEL,
    sampleExact: true,
  });
  const configured = buildVoiceInputStatus({
    config: { voice_input: { enabled: true } },
    configDir: tempDir,
  });
  assert.equal(configured.available, true);
  assert.equal(configured.can_enable, true);
  assert.equal(configured.token_configured, true);
  assert.equal(configured.token_validated, true);
  assert.equal(configured.validated_sample_exact, true);
  assert.equal(configured.token_masked, maskVoiceInputToken(token));
  assert.equal(configured.token_masked.startsWith(token.slice(0, 5)), true);
  assert.equal(configured.token_masked.endsWith(token.slice(-5)), true);
  assert.equal(configured.model, VOICE_INPUT_MODEL);
  assert.equal(
    Object.prototype.hasOwnProperty.call(configured, "owner_capture_enabled"),
    false
  );
  // P834: legacy owner_capture_enabled in voice_input.local.json is tolerated and ignored.
  const privatePath = getVoiceInputPrivatePath(tempDir);
  const withLegacyOwnerCapture = {
    ...JSON.parse(readFileSync(privatePath, "utf8")),
    owner_capture_enabled: true,
  };
  writeFileSync(privatePath, JSON.stringify(withLegacyOwnerCapture), "utf8");
  const afterLegacyFlag = readVoiceInputPrivateSettings(tempDir);
  assert.equal(afterLegacyFlag.openai_api_token, token);
  assert.equal(
    Object.prototype.hasOwnProperty.call(afterLegacyFlag, "owner_capture_enabled"),
    false
  );
  updateVoiceInputPrivateSettings(tempDir, { tokenAction: "retain" });
  const persistedAfterRetain = JSON.parse(readFileSync(privatePath, "utf8"));
  assert.equal(
    Object.prototype.hasOwnProperty.call(persistedAfterRetain, "owner_capture_enabled"),
    false
  );

  const rejectedCandidate = "sk-test-rejected-candidate-abcdefgh";
  await assert.rejects(
    testAndSaveVoiceInputToken({
      configDir: tempDir,
      token: rejectedCandidate,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              type: "invalid_request_error",
              message: "Invalid token",
            },
          }),
          {
            status: 401,
            headers: { "content-type": "application/json" },
          }
        ),
    }),
    (err) =>
      err?.code === "voice_input_provider_error" && err?.providerStatus === 401
  );
  const afterRejectedCandidate = readVoiceInputPrivateSettings(tempDir);
  assert.equal(afterRejectedCandidate.openai_api_token, token);
  assert.equal(isVoiceInputTokenValidated(afterRejectedCandidate), true);

  const replacementToken = "sk-test-replacement-1234567890-abcdef";
  const replacementResult = await testAndSaveVoiceInputToken({
    configDir: tempDir,
    token: replacementToken,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          text: "How much money can I withdraw per day from the ATM?",
          usage: {
            type: "tokens",
            input_tokens: 51,
            output_tokens: 15,
            total_tokens: 66,
            input_token_details: {
              audio_tokens: 51,
              text_tokens: 0,
            },
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-request-id": "req-voice-validation",
          },
        }
      ),
  });
  assert.equal(replacementResult.sample_exact, true);
  const afterReplacement = readVoiceInputPrivateSettings(tempDir);
  assert.equal(afterReplacement.openai_api_token, replacementToken);
  assert.equal(isVoiceInputTokenValidated(afterReplacement), true);

  updateVoiceInputPrivateSettings(tempDir, {
    tokenAction: "set",
    openaiApiToken: "sk-test-unvalidated-replacement-123456",
  });
  assert.equal(
    isVoiceInputTokenValidated(readVoiceInputPrivateSettings(tempDir)),
    false
  );
  assert.ok(readVoiceInputSampleAudio().length > 0);

  updateVoiceInputPrivateSettings(tempDir, { tokenAction: "clear" });
  assert.equal(readVoiceInputPrivateSettings(tempDir).openai_api_token, null);

  const filename = resolveVoiceInputFilename({
    filename: "capture.webm",
    mimeType: "audio/webm;codecs=opus",
    captureId: "capture-test-001",
  });
  assert.equal(filename.filename, "voice-capture-test-001.webm");
  assert.equal(filename.mimeType, "audio/webm");

  let providerForm;
  const recordedUsageEvents = [];
  const transcription = await transcribeVoiceInputAudio({
    audio: Buffer.from("voice-audio"),
    filename: "voice.wav",
    mimeType: "audio/wav",
    token,
    fetchImpl: async (_url, init) => {
      providerForm = init.body;
      return new Response(
        JSON.stringify({
          text: "Clean transcript.",
          usage: {
            type: "tokens",
            input_tokens: 51,
            output_tokens: 15,
            total_tokens: 66,
            input_token_details: {
              audio_tokens: 51,
              text_tokens: 0,
            },
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-request-id": "req-voice-1",
          },
        }
      );
    },
    requestKind: "composer_transcription",
    recordedDurationMs: 2_500,
    usageRecorder: (event) => recordedUsageEvents.push(event),
  });
  assert.equal(providerForm.get("model"), "gpt-4o-transcribe");
  assert.equal(providerForm.get("prompt"), VOICE_INPUT_COMPACT_V2_PROMPT);
  assert.equal(transcription.transcript, "Clean transcript.");
  assert.equal(transcription.provider_request_id, "req-voice-1");
  assert.equal(transcription.provider_status, 200);
  assert.equal(transcription.prompt_version, VOICE_INPUT_PROMPT_VERSION);
  assert.equal(transcription.prompt_sha256, VOICE_INPUT_PROMPT_SHA256);
  assert.deepEqual(transcription.usage, {
    input_tokens: 51,
    output_tokens: 15,
    total_tokens: 66,
    audio_input_tokens: 51,
    text_input_tokens: 0,
  });
  assert.equal(
    transcription.pricing_snapshot_id,
    VOICE_INPUT_PRICING_SNAPSHOT.id
  );
  assert.equal(transcription.estimated_cost_nano_usd, 277_500);
  assert.equal(recordedUsageEvents.length, 1);
  assert.equal(recordedUsageEvents[0].requestKind, "composer_transcription");
  assert.equal(recordedUsageEvents[0].outcome, "success");
  assert.equal(recordedUsageEvents[0].recordedDurationMs, 2_500);
  assert.equal(recordedUsageEvents[0].estimatedCostNanoUsd, 277_500);
  assert.equal(
    calculateVoiceInputEstimatedCostNanoUsd(
      normalizeVoiceInputTokenUsage({
        type: "tokens",
        input_tokens: 51,
        output_tokens: 15,
        total_tokens: 66,
        input_token_details: { audio_tokens: 51, text_tokens: 0 },
      })
    ),
    277_500
  );
  let failedProviderCalls = 0;
  const failedUsageEvents = [];
  await assert.rejects(
    transcribeVoiceInputAudio({
      audio: Buffer.from("voice-audio"),
      filename: "voice.wav",
      mimeType: "audio/wav",
      token,
      fetchImpl: async () => {
        failedProviderCalls += 1;
        return new Response(
          JSON.stringify({
            error: {
              type: "rate_limit",
              code: "rate_limit_exceeded",
              message: "bounded sk-secret-value-1234567890",
            },
          }),
          {
            status: 429,
            headers: { "content-type": "application/json" },
          }
        );
      },
      requestKind: "composer_transcription",
      recordedDurationMs: 1_500,
      usageRecorder: (event) => failedUsageEvents.push(event),
    }),
    (err) =>
      err?.code === "voice_input_provider_error" &&
      err?.providerStatus === 429 &&
      err?.providerError?.message === "bounded sk-***"
  );
  assert.equal(failedProviderCalls, 1);
  assert.equal(failedUsageEvents.length, 1);
  assert.equal(failedUsageEvents[0].outcome, "provider_error");
  assert.equal(failedUsageEvents[0].providerStatus, 429);
  assert.equal(failedUsageEvents[0].usage, null);
  assert.equal(failedUsageEvents[0].estimatedCostNanoUsd, null);
  await assert.rejects(
    transcribeVoiceInputAudio({
      audio: Buffer.from("voice-audio"),
      filename: "voice.wav",
      mimeType: "audio/wav",
      token,
      fetchImpl: async () =>
        new Response(JSON.stringify({ text: "  " }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    }),
    (err) => err?.code === "voice_input_empty_transcript"
  );
  assert.throws(
    () =>
      resolveVoiceInputFilename({
        filename: "capture.exe",
        mimeType: "application/octet-stream",
        captureId: "capture-test-001",
      }),
    /Unsupported Voice Input file extension/
  );

  assert.deepEqual(
    validateVoiceInputMetadata({
      captureId: "capture-test-001",
      recordingId: "recording-test-001",
      segmentIndex: "2",
      durationMs: "1000",
      audioSha256: "a".repeat(64),
    }),
    {
      captureId: "capture-test-001",
      recordingId: "recording-test-001",
      segmentIndex: 2,
      durationMs: 1000,
      audioSha256: "a".repeat(64),
    }
  );

  const singleFlight = new VoiceInputSingleFlight();
  assert.equal(singleFlight.begin("session-1"), true);
  assert.equal(singleFlight.begin("session-1"), false);
  singleFlight.end("session-1");
  assert.equal(singleFlight.begin("session-1"), true);

  const serverSource = readFileSync(
    new URL("./server.mjs", import.meta.url),
    "utf8"
  );
  const preferencesSource = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx",
      import.meta.url
    ),
    "utf8"
  ) + readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/surfaces/settings/VoiceInputUsageSurface.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const composerSource = readFileSync(
    new URL(
      "../dev/client/web-chat/src/app/features/room/RoomInput.tsx",
      import.meta.url
    ),
    "utf8"
  );
  const hostClientSource = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunHostClient.ts",
      import.meta.url
    ),
    "utf8"
  );
  const composerDraftSource = readFileSync(
    new URL(
      "../dev/client/web-chat/src/app/state/room/roomInputDrafts.ts",
      import.meta.url
    ),
    "utf8"
  );
  const sendAdapterSource = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunSendAdapter.ts",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(
    serverSource,
    /POST" &&\s+path === "\/session\/voice-input\/transcribe"/
  );
  assert.match(
    serverSource,
    /path === "\/dev\/preferences\/voice-input\/usage"/
  );
  assert.match(serverSource, /new VoiceInputUsageStore/);
  assert.doesNotMatch(serverSource, /voice-input-owner-capture/);
  assert.doesNotMatch(serverSource, /voice-input-recording-collector/);
  assert.doesNotMatch(serverSource, /uploadOwnerVoiceInputCapture/);
  assert.doesNotMatch(serverSource, /VoiceInputRecordingCollector/);
  assert.doesNotMatch(serverSource, /owner_capture_enabled/);
  assert.doesNotMatch(serverSource, /\/api\/voice-input\//);
  assert.match(serverSource, /voiceInputPrivateApplied = true/);
  assert.match(serverSource, /pendingVoiceInputPrivateUpdate\.rollback/);
  assert.match(preferencesSource, /Voice Input/);
  assert.match(preferencesSource, /\/dev\/preferences\/voice-input\/test/);
  assert.match(preferencesSource, /\/dev\/preferences\/voice-input\/sample/);
  assert.match(preferencesSource, /\/dev\/preferences\/voice-input\/usage/);
  assert.match(preferencesSource, /\/app\/host-preferences\/voice-input-usage/);
  assert.match(preferencesSource, /View Usage Stats Detail/);
  assert.match(preferencesSource, /24 hours/);
  assert.match(preferencesSource, /Test &amp; Save Token/);
  assert.match(preferencesSource, /role="switch"/);
  assert.match(preferencesSource, /id="host-voice-input-token" type="text"/);
  assert.match(preferencesSource, /setVoiceToken\(''\)/);
  assert.match(preferencesSource, /Remove the saved OpenAI API token and disable Voice Input\?/);
  assert.doesNotMatch(preferencesSource, /function renderHostVoiceInput|hostVoiceInputUsageLoadPromise/);
  assert.match(serverSource, /requires a successfully tested OpenAI API token/);
  assert.match(serverSource, /testAndSaveVoiceInputToken/);
  assert.match(composerSource, /oysterun-voice-input-recording-capsule/);
  assert.doesNotMatch(composerSource, /Failed to send recording\./);
  assert.match(composerSource, /getOysterunVoiceInputErrorNotice/);
  assert.match(composerSource, /getOysterunVoiceInputErrorDiagnostic/);
  assert.match(composerSource, /Failed to send message\./);
  assert.match(
    composerSource,
    /voiceInputFinalizeRef\.current\?\.\('append', 'user'\)/
  );
  assert.match(
    composerSource,
    /voiceInputFinalizeRef\.current\?\.\('send', 'user'\)/
  );
  assert.match(
    composerSource,
    /voiceInputFinalizeRef\.current\?\.\('append', 'size_limit'\)/
  );
  assert.match(
    composerSource,
    /voiceInputFinalizeRef\.current\?\.\('append', 'duration_limit'\)/
  );
  assert.match(composerSource, /awaitMessageSend: true/);
  assert.match(composerSource, /ensureVoiceInputDraft/);
  assert.match(composerSource, /writeRouteCVoiceInputDraft\(\s*routeCComposerDraftScope,\s*textCommit\.voice,\s*editor\.children,\s*true\s*\)/);
  assert.match(composerSource, /voiceInputCorrelationFromDraft/);
  assert.match(
    composerSource,
    /options\?\.awaitMessageSend \|\| voiceInputCorrelation/
  );
  assert.match(composerDraftSource, /export type RouteCVoiceInputDraft/);
  assert.match(composerDraftSource, /writeRouteCVoiceInputDraft/);
  assert.match(composerDraftSource, /deleteRouteCVoiceInputDraft/);
  assert.match(sendAdapterSource, /org\.oysterun\.voice_input_recording\.v1/);
  assert.match(composerSource, /oysterun-voice-input-transcribing-spinner/);
  assert.match(composerSource, /Transcribe and send recording/);
  assert.match(
    composerSource,
    /data-oysterun-voice-input-action="cancel_discard"/
  );
  assert.match(
    composerSource,
    /data-oysterun-voice-input-action="transcribe_append"/
  );
  assert.match(
    composerSource,
    /voiceInputPrimaryActionProof = 'transcribe_append_send'/
  );
  assert.match(
    composerSource,
    /voiceInputVisualFixtureValue === 'transcribing'/
  );
  assert.match(
    composerSource,
    /10-minute recording limit reached\. Transcribing now…/
  );
  assert.match(
    composerSource,
    /Recording size limit reached\. Transcribing now…/
  );
  const voiceRecorderSource = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/OysterunVoiceInput.ts",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(
    voiceRecorderSource,
    /recordedBytes \+ event\.data\.size > OYSTERUN_VOICE_INPUT_MAX_BYTES/
  );
  assert.match(
    voiceRecorderSource,
    /sizeLimitReported = true;\s+queueMicrotask\(\(\) => onSizeLimit\?\.\(\)\);\s+return;/
  );
  assert.match(
    voiceRecorderSource,
    /registerPlugin<OysterunNativeVoiceRecorderPlugin>/
  );
  assert.match(
    voiceRecorderSource,
    /Capacitor\.isPluginAvailable\(OYSTERUN_NATIVE_VOICE_RECORDER\)/
  );
  assert.doesNotMatch(voiceRecorderSource, /Capacitor\.convertFileSrc/);
  assert.match(voiceRecorderSource, /OysterunNativeVoiceRecorder\.readChunk/);
  assert.match(
    voiceRecorderSource,
    /OYSTERUN_NATIVE_VOICE_READ_CHUNK_BYTES = 256 \* 1024/
  );
  assert.doesNotMatch(voiceRecorderSource, /finally\s*\{\s*await OysterunNativeVoiceRecorder\.remove/);
  assert.match(voiceRecorderSource, /nativeFileUrl: result\.fileUrl/);
  assert.match(voiceRecorderSource, /audioSha256: result\.audioSha256/);
  assert.match(voiceRecorderSource, /native_file_hash_invalid/);
  const nativeRecorderSource = readFileSync(
    new URL(
      "../dev/client/web-chat/ios/App/App/OysterunVoiceRecorderPlugin.swift",
      import.meta.url
    ),
    "utf8"
  );
  const nativeMainSource = readFileSync(
    new URL(
      "../dev/client/web-chat/ios/App/App/MainViewController.swift",
      import.meta.url
    ),
    "utf8"
  );
  const nativeProjectSource = readFileSync(
    new URL(
      "../dev/client/web-chat/ios/App/App.xcodeproj/project.pbxproj",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(
    nativeRecorderSource,
    /public let jsName = "OysterunVoiceRecorder"/
  );
  assert.match(nativeRecorderSource, /AVAudioRecorder/);
  assert.match(
    nativeRecorderSource,
    /UIApplication\.didEnterBackgroundNotification/
  );
  assert.match(
    nativeRecorderSource,
    /FileManager\.default\.temporaryDirectory/
  );
  assert.match(nativeRecorderSource, /maximumReadChunkBytes = 256 \* 1024/);
  assert.match(nativeRecorderSource, /import CryptoKit/);
  assert.match(
    nativeRecorderSource,
    /let audioSha256 = try sha256Hex\(of: saved\)/
  );
  assert.match(
    nativeRecorderSource,
    /private func sha256Hex\(of url: URL\) throws -> String/
  );
  assert.match(nativeRecorderSource, /func readChunk\(_ call: CAPPluginCall\)/);
  assert.match(nativeRecorderSource, /pendingRecordingURLs/);
  assert.match(nativeRecorderSource, /pendingOwnedRecordingURL/);
  assert.match(nativeRecorderSource, /func cancel\(_ call: CAPPluginCall\)/);
  assert.match(nativeRecorderSource, /func remove\(_ call: CAPPluginCall\)/);
  // P303: one canonical draft-folder rule (controlled name, not a symlink, direct child); never
  // compare an entry with its own resolved form, which rejected every /private/var enumeration.
  const nativeDraftFolderSource = readFileSync(
    new URL("../dev/client/web-chat/ios/App/App/OysterunVoiceDraftFolder.swift", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(nativeRecorderSource, /resolvingSymlinksInPath\(\) == (file|destination|url)\b/);
  assert.match(nativeRecorderSource, /draftFolder\(\)\.listManifests\(\)/);
  // R1: each refused entry is returned explicitly while valid drafts are still listed.
  assert.match(nativeRecorderSource, /call\.resolve\(\["drafts": drafts, "rejected": rejected\]\)/);
  assert.match(nativeDraftFolderSource, /listing\.rejected\.append/);
  assert.match(nativeRecorderSource, /draftFolder\(\)\.removeManifest\(capture: capture\)/);
  assert.match(nativeRecorderSource, /folder\.otherBytes\(excluding: destination\.lastPathComponent\)/);
  assert.match(nativeDraftFolderSource, /isSymbolicLinkKey/);
  assert.match(nativeDraftFolderSource, /canonical\(candidate\.deletingLastPathComponent\(\)\) == root/);
  assert.match(nativeDraftFolderSource, /root\.appendingPathComponent\(name, isDirectory: false\)/);
  assert.match(
    nativeMainSource,
    /registerPluginInstance\(OysterunVoiceRecorderPlugin\(\)\)/
  );
  assert.doesNotMatch(nativeMainSource, /OysterunKeyboardFrameCoordinator/);
  assert.doesNotMatch(nativeMainSource, /viewDidLayoutSubviews/);
  assert.doesNotMatch(nativeProjectSource, /OysterunKeyboardGeometry\.swift/);
  assert.doesNotMatch(
    nativeProjectSource,
    /OysterunKeyboardFrameCoordinator\.swift/
  );
  assert.match(
    nativeProjectSource,
    /OysterunVoiceRecorderPlugin\.swift in Sources/
  );
  assert.match(nativeProjectSource, /OysterunVoiceDraftFolder\.swift in Sources/);
  // Every build configuration carries the same App version; the release bump sets the number.
  const marketingVersions = nativeProjectSource.match(/MARKETING_VERSION = [0-9.]+;/g) || [];
  assert.equal(marketingVersions.length, 4);
  assert.equal(new Set(marketingVersions).size, 1);
  assert.match(nativeRecorderSource, /applicationSupportDirectory/);
  assert.match(nativeRecorderSource, /isExcludedFromBackup = true/);
  assert.match(nativeRecorderSource, /FileProtectionType\.complete/);
  assert.match(
    hostClientSource,
    /normalizedAudioSha256 \|\| \(await sha256OysterunBlob\(audio\)\)/
  );
  // P791: sha256OysterunBlob delegates to sha256Hex (crypto.subtle with pure-JS fallback on HTTP).
  assert.match(
    hostClientSource,
    /export async function sha256OysterunBlob\(blob: Blob\): Promise<string> \{\s*return sha256Hex\(await blob\.arrayBuffer\(\)\);/
  );
  const keyboardSourceUrl = new URL(
    "../dev/client/web-chat/src/oysterun/OysterunNativeKeyboard.ts",
    import.meta.url
  );
  const capacitorConfigSource = readFileSync(
    new URL(
      "../dev/client/web-chat/scripts/write-routec-capacitor-config.mjs",
      import.meta.url
    ),
    "utf8"
  );
  const committedFocusSource = readFileSync(
    new URL(
      "../dev/client/web-chat/src/oysterun/useOysterunVoiceInputCommittedFocus.ts",
      import.meta.url
    ),
    "utf8"
  );
  const webPackage = JSON.parse(
    readFileSync(
      new URL("../dev/client/web-chat/package.json", import.meta.url),
      "utf8"
    )
  );
  assert.equal(webPackage.dependencies["@capacitor/keyboard"], undefined);
  assert.equal(existsSync(keyboardSourceUrl), false);
  assert.doesNotMatch(capacitorConfigSource, /\bKeyboard:\s*\{/);
  assert.doesNotMatch(
    composerSource,
    /OysterunNativeKeyboard|prepareOysterunNativeKeyboard|hideOysterunNativeKeyboard/
  );
  assert.match(composerSource, /releaseCurrentComposerFocus\(\{/);
  assert.match(composerSource, /blur: ReactEditor\.blur/);
  assert.match(composerSource, /requestVoiceInputFocusAfterCommit/);
  assert.match(composerSource, /clearVoiceInputFocusRequest/);
  assert.doesNotMatch(composerSource, /shouldFocusAfterCompletion/);
  assert.match(committedFocusSource, /useLayoutEffect/);
  assert.match(committedFocusSource, /phase !== 'idle'/);
  assert.match(committedFocusSource, /request\.transaction !== transaction/);
  assert.doesNotMatch(committedFocusSource, /requestAnimationFrame|setTimeout/);
  assert.match(composerSource, /isCurrentComposerDOMLifecycle/);
  assert.equal(
    existsSync(new URL("./voice-input-owner-capture.mjs", import.meta.url)),
    false
  );
  assert.equal(
    existsSync(
      new URL("./voice-input-recording-collector.mjs", import.meta.url)
    ),
    false
  );
  assert.match(
    composerSource,
    /isOysterunLocalDebugOrigin\(\) &&\s+new URLSearchParams/
  );
  assert.match(
    hostClientSource,
    /export function isOysterunLocalDebugOrigin\(\): boolean/
  );

  // P821 H37: route-level 429/5xx upstream status classification, receipt provider_status persistence,
  // and 409 same-generation replay preserving provider_status.
  await assert.rejects(
    transcribeVoiceInputAudio({
      audio: Buffer.from("fake-audio-429"),
      filename: "clip.webm",
      mimeType: "audio/webm",
      token,
      requestKind: "composer_transcription",
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: "Rate limit reached" } }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        }),
    }),
    (err) => err.providerStatus === 429
  );
  await assert.rejects(
    transcribeVoiceInputAudio({
      audio: Buffer.from("fake-audio-503"),
      filename: "clip.webm",
      mimeType: "audio/webm",
      token,
      requestKind: "composer_transcription",
      fetchImpl: async () =>
        new Response("Service Unavailable", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        }),
    }),
    (err) => err.providerStatus === 503
  );
  const receiptDbPath = join(tempDir, "voice-receipts-h37.sqlite");
  const receiptStore = new VoiceInputReceiptStore({ dbPath: receiptDbPath });
  const fp = voiceInputFingerprint({
    captureId: "cap-h37-503",
    recordingId: "rec-h37-503",
    segmentIndex: 0,
    durationMs: 1200,
    mimeType: "audio/webm",
    size: 16,
    audioSha256: "a".repeat(64),
  });
  receiptStore.begin("sess-h37", "cap-h37-503", fp, 1, false, {
    recording_id: "rec-h37-503",
    segment_index: 0,
    duration_ms: 1200,
    normalized_mime: "audio/webm",
    size_bytes: 16,
    audio_sha256: "a".repeat(64),
  });
  receiptStore.start("sess-h37", "cap-h37-503", 1);
  receiptStore.complete("sess-h37", "cap-h37-503", 1, "failed_retryable", {
    error: "Voice transcription service returned a server error (HTTP 503). Try again.",
    code: "voice_input_upstream_error",
    provider_status: 503,
  });
  // Same-generation replay returns failed_retryable receipt with persisted provider_status
  const replayed = receiptStore.begin("sess-h37", "cap-h37-503", fp, 1, false, {
    recording_id: "rec-h37-503",
    segment_index: 0,
    duration_ms: 1200,
    normalized_mime: "audio/webm",
    size_bytes: 16,
    audio_sha256: "a".repeat(64),
  });
  assert.equal(replayed.state, "failed_retryable");
  assert.equal(replayed.result?.provider_status, 503);
  assert.equal(
    translateHostErrorToUserMessage({ status: 409, data: { result: replayed.result } }),
    "Voice transcription service returned a server error (HTTP 503). Try again."
  );
  receiptStore.close();

  const h37ServerSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(h37ServerSource, /isUpstreamRateLimit\s*\?\s*429\s*:\s*isUpstream5xx\s*\?\s*502/);
  assert.match(h37ServerSource, /provider_status:\s*receipt\.result\?\.provider_status \?\? null/);

  console.log("P042/P834/P821 Voice Input focused tests passed");
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
