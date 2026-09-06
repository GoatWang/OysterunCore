import { Blob } from "buffer";
import { buildCloudApiUrl } from "./config.mjs";
import { getRouteCMatrixRoomBinding } from "./matrix-room-binding.mjs";
import { readMatrixTranscriptPage } from "./matrix-transcript-read-adapter.mjs";

const MAX_CONTEXT_MESSAGES = 10;
const CONTEXT_PAGE_SIZE = 100;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function completedProviderTurnId(message) {
  if (
    message?.provider_completion_success === false ||
    !(
      normalizeString(message?.provider_completion_marker) ||
      normalizeString(message?.provider_completion_state) === "completed" ||
      normalizeString(message?.provider_completion_status) === "completed"
    )
  ) {
    return null;
  }
  return (
    normalizeString(message?.provider_completion_turn_id) ||
    normalizeString(message?.provider_turn_id) ||
    normalizeString(message?.turn_id)
  );
}

export function selectRecentCompletedAssistantMessages(
  messages,
  limit = MAX_CONTEXT_MESSAGES
) {
  const ordered = Array.isArray(messages)
    ? [...messages].sort(
        (left, right) => Number(left?.seq || 0) - Number(right?.seq || 0)
      )
    : [];
  const completedTurns = new Set(
    ordered.map(completedProviderTurnId).filter(Boolean)
  );
  const finalByTurn = new Map();
  const completedWithoutTurn = [];
  for (const message of ordered) {
    if (
      message?.semantic_type !== "message.assistant" ||
      typeof message?.content !== "string" ||
      !message.content.trim()
    ) {
      continue;
    }
    const turnId =
      normalizeString(message.provider_turn_id) ||
      normalizeString(message.turn_id);
    if (turnId && completedTurns.has(turnId)) {
      finalByTurn.set(turnId, message);
      continue;
    }
    if (completedProviderTurnId(message)) {
      completedWithoutTurn.push(message);
    }
  }
  const finals = [...finalByTurn.values(), ...completedWithoutTurn]
    .sort((left, right) => Number(left.seq || 0) - Number(right.seq || 0))
    .slice(
      -Math.max(
        1,
        Math.min(Number(limit) || MAX_CONTEXT_MESSAGES, MAX_CONTEXT_MESSAGES)
      )
    );
  return finals.map((message) => message.content.trim());
}

export function collectRecentCompletedAssistantContext({
  binding,
  readPage = readMatrixTranscriptPage,
}) {
  let before = null;
  let messages = [];
  const visitedBeforeSeqs = new Set();
  while (true) {
    const page = readPage({
      binding,
      limit: CONTEXT_PAGE_SIZE,
      before,
    });
    messages = [...page.messages, ...messages];
    const selected = selectRecentCompletedAssistantMessages(messages);
    if (selected.length >= MAX_CONTEXT_MESSAGES || !page.page.has_more) {
      return selected;
    }
    before = page.page.next_before;
    if (!before) break;
    const beforeSeq = Number(before.seq);
    if (!Number.isSafeInteger(beforeSeq) || visitedBeforeSeqs.has(beforeSeq)) {
      throw new Error(
        "Voice Input context pagination did not make backward progress"
      );
    }
    visitedBeforeSeqs.add(beforeSeq);
  }
  return selectRecentCompletedAssistantMessages(messages);
}

export function readRecentCompletedAssistantContext(sessionId) {
  const binding = getRouteCMatrixRoomBinding(sessionId);
  if (!binding) return [];
  return collectRecentCompletedAssistantContext({ binding });
}

export async function uploadOwnerVoiceInputCapture({
  backendUrl,
  backendStage,
  deviceToken,
  captureId,
  recordingId,
  segmentIndex,
  sessionId,
  agentId,
  audio,
  filename,
  mimeType,
  audioSha256,
  audioSizeBytes,
  recordedDurationMs,
  context,
  transcriptionStatus,
  providerModel,
  promptVersion,
  promptSha256,
  providerStatus = null,
  providerRequestId = null,
  providerDurationMs = null,
  providerInputTokens = null,
  providerOutputTokens = null,
  providerTotalTokens = null,
  providerAudioInputTokens = null,
  providerTextInputTokens = null,
  pricingSnapshotId = null,
  estimatedCostNanoUsd = null,
  providerError = null,
  transcript = "",
  errorCode = null,
  errorMessage = null,
  fetchImpl = fetch,
}) {
  const normalizedBackendUrl = normalizeString(backendUrl)?.replace(/\/+$/, "");
  const normalizedDeviceToken = normalizeString(deviceToken);
  if (!normalizedBackendUrl || !normalizedDeviceToken) {
    throw new Error("Owner Voice Input capture requires Host Cloud identity");
  }
  const form = new FormData();
  form.set("capture_id", captureId);
  form.set("recording_id", recordingId);
  form.set("segment_index", String(segmentIndex));
  form.set("session_id", sessionId);
  form.set("agent_id", agentId || "");
  form.set("transcription_status", transcriptionStatus);
  form.set("provider_model", providerModel);
  form.set("prompt_version", promptVersion);
  form.set("prompt_sha256", promptSha256);
  if (Number.isFinite(providerStatus)) {
    form.set("provider_status", String(Math.round(providerStatus)));
  }
  form.set("provider_request_id", providerRequestId || "");
  if (Number.isFinite(providerDurationMs)) {
    form.set("provider_duration_ms", String(Math.round(providerDurationMs)));
  }
  const numericUsageFields = {
    provider_input_tokens: providerInputTokens,
    provider_output_tokens: providerOutputTokens,
    provider_total_tokens: providerTotalTokens,
    provider_audio_input_tokens: providerAudioInputTokens,
    provider_text_input_tokens: providerTextInputTokens,
    estimated_cost_nano_usd: estimatedCostNanoUsd,
  };
  for (const [fieldName, value] of Object.entries(numericUsageFields)) {
    if (Number.isSafeInteger(value) && value >= 0) {
      form.set(fieldName, String(value));
    }
  }
  form.set("pricing_snapshot_id", pricingSnapshotId || "");
  form.set("recorded_duration_ms", String(Math.round(recordedDurationMs)));
  form.set("audio_sha256", audioSha256);
  form.set("audio_size_bytes", String(Math.round(audioSizeBytes)));
  form.set("audio_mime_type", mimeType);
  form.set("transcript", transcript || "");
  form.set(
    "context_json",
    JSON.stringify(Array.isArray(context) ? context : [])
  );
  form.set("error_code", errorCode || "");
  form.set("error_message", errorMessage || "");
  form.set(
    "provider_error_json",
    JSON.stringify(
      providerError && typeof providerError === "object" ? providerError : {}
    )
  );
  form.set("audio", new Blob([audio], { type: mimeType }), filename);
  const response = await fetchImpl(
    buildCloudApiUrl(
      normalizedBackendUrl,
      "/api/voice-input/captures",
      backendStage
    ),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${normalizedDeviceToken}`,
      },
      body: form,
    }
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      payload?.detail ||
        payload?.error ||
        `Cloud Voice Input capture failed with HTTP ${response.status}`
    );
  }
  return payload;
}
