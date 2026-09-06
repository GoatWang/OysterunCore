import { buildCloudApiUrl, resolveCloudBackendStage } from "./config.mjs";
import { getRouteCMatrixRoomBinding } from "./matrix-room-binding.mjs";
import { OYSTERUN_SEMANTIC_NAMESPACE } from "./matrix-event-writer.mjs";
import {
  COMPLETE_MESSAGE_PROVIDER_COMPLETION_COMPLETED_STATE,
  COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER,
  COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE,
  isSuccessfulProviderCompletionStatus,
} from "./provider-completion-notification-contract.mjs";
import { readRouteCMatrixEvent } from "./routec-matrix-storage-adapter.mjs";

export const OYSTERUN_VOICE_INPUT_CORRELATION_NAMESPACE =
  "org.oysterun.voice_input_recording.v1";

const MAX_PENDING_TURNS = 500;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

function eventContent(event) {
  return objectValue(event?.content);
}

function semanticPayload(event) {
  return objectValue(eventContent(event)?.[OYSTERUN_SEMANTIC_NAMESPACE]);
}

function providerTurnKey({ hostSessionId, providerTurnId }) {
  return `${hostSessionId}\u001f${providerTurnId}`;
}

export function normalizeVoiceInputRecordingCorrelation(content) {
  const correlation = objectValue(
    content?.[OYSTERUN_VOICE_INPUT_CORRELATION_NAMESPACE]
  );
  if (
    correlation?.schema_version !== 1 ||
    !ID_PATTERN.test(normalizeString(correlation.recording_id) || "") ||
    !Array.isArray(correlation.capture_ids) ||
    correlation.capture_ids.length < 1 ||
    correlation.capture_ids.length > 1000 ||
    correlation.capture_ids.some(
      (captureId) => !ID_PATTERN.test(normalizeString(captureId) || "")
    ) ||
    new Set(correlation.capture_ids).size !== correlation.capture_ids.length
  ) {
    return null;
  }
  return {
    recordingId: correlation.recording_id.trim(),
    captureIds: correlation.capture_ids.map((captureId) => captureId.trim()),
  };
}

function providerAssistantCandidate(event) {
  const content = eventContent(event);
  const semantic = semanticPayload(event);
  if (
    !content ||
    !semantic ||
    semantic.semantic_type !== "message.assistant" ||
    content.delta === true ||
    semantic.delta === true ||
    normalizeString(semantic.provider_completion_marker) !==
      COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER ||
    normalizeString(semantic.provider_completion_state) !==
      COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE
  ) {
    return null;
  }
  const providerTurnId = normalizeString(semantic.provider_turn_id);
  const sourceUserEventId = normalizeString(semantic.source_user_event_id);
  const assistantEventId = normalizeString(event.event_id);
  const assistantBody = normalizeString(content.body);
  const hostSessionId =
    normalizeString(semantic.host_session_id) ||
    normalizeString(event?.unsigned?.host_session_id);
  if (
    !providerTurnId ||
    !sourceUserEventId ||
    !assistantEventId ||
    !assistantBody ||
    !hostSessionId
  ) {
    return null;
  }
  return {
    providerTurnId,
    sourceUserEventId,
    assistantEventId,
    assistantMessage: content,
    hostSessionId,
  };
}

function providerCompletion(event) {
  const semantic = semanticPayload(event);
  if (
    !semantic ||
    normalizeString(semantic.provider_completion_marker) !==
      COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER
  ) {
    return null;
  }
  const state = normalizeString(semantic.provider_completion_state);
  if (
    !state ||
    state === COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE
  ) {
    return null;
  }
  const providerTurnId =
    normalizeString(semantic.provider_completion_turn_id) ||
    normalizeString(semantic.provider_turn_id);
  const hostSessionId =
    normalizeString(semantic.host_session_id) ||
    normalizeString(event?.unsigned?.host_session_id);
  if (!providerTurnId || !hostSessionId) return null;
  return {
    providerTurnId,
    hostSessionId,
    sourceUserEventId: normalizeString(semantic.source_user_event_id),
    status: normalizeString(semantic.provider_completion_status) || "failed",
    successful:
      state === COMPLETE_MESSAGE_PROVIDER_COMPLETION_COMPLETED_STATE &&
      semantic.provider_completion_success === true &&
      isSuccessfulProviderCompletionStatus(
        semantic.provider_completion_status
      ),
  };
}

export class VoiceInputRecordingCollector {
  constructor({
    getHostConfig,
    isOwnerCaptureEnabled,
    fetchImpl = fetch,
    logger = console,
    readSourceUserEvent = null,
  }) {
    this.getHostConfig = getHostConfig;
    this.isOwnerCaptureEnabled = isOwnerCaptureEnabled;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.readSourceUserEventOverride = readSourceUserEvent;
    this.pendingAssistantByProviderTurnId = new Map();
    this.pendingSentByRecordingId = new Map();
  }

  rememberAssistantCandidate(candidate) {
    this.pendingAssistantByProviderTurnId.set(
      providerTurnKey(candidate),
      candidate
    );
    while (this.pendingAssistantByProviderTurnId.size > MAX_PENDING_TURNS) {
      const oldest = this.pendingAssistantByProviderTurnId.keys().next().value;
      if (!oldest) break;
      this.pendingAssistantByProviderTurnId.delete(oldest);
    }
  }

  cloudIdentity() {
    const config = this.getHostConfig();
    const backendUrl = normalizeString(config?.backend_url)?.replace(/\/+$/, "");
    const deviceToken = normalizeString(config?.device_token);
    if (!backendUrl || !deviceToken) return null;
    return {
      backendUrl,
      backendStage: resolveCloudBackendStage(config),
      deviceToken,
    };
  }

  async postRecording(path, body) {
    const cloud = this.cloudIdentity();
    if (!cloud) {
      throw new Error("Owner Voice Input recording requires Host Cloud identity");
    }
    const response = await this.fetchImpl(
      buildCloudApiUrl(cloud.backendUrl, path, cloud.backendStage),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cloud.deviceToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }
    );
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(
        payload?.detail ||
          payload?.error ||
          `Cloud Voice Input recording failed with HTTP ${response.status}`
      );
    }
    return payload;
  }

  readSourceUserEvent({ hostSessionId, sourceUserEventId }) {
    if (typeof this.readSourceUserEventOverride === "function") {
      return this.readSourceUserEventOverride({
        hostSessionId,
        sourceUserEventId,
      });
    }
    const binding = getRouteCMatrixRoomBinding(hostSessionId);
    if (!binding) return null;
    return readRouteCMatrixEvent({
      binding,
      eventId: sourceUserEventId,
    });
  }

  recordingRequestFromSourceEvent({
    hostSessionId,
    sourceUserEventId,
  }) {
    const sourceEvent = this.readSourceUserEvent({
      hostSessionId,
      sourceUserEventId,
    });
    const content = eventContent(sourceEvent);
    const correlation = normalizeVoiceInputRecordingCorrelation(content);
    if (!sourceEvent || !content || !correlation) return null;
    return {
      recordingId: correlation.recordingId,
      body: {
        session_id: hostSessionId,
        source_user_event_id: sourceUserEventId,
        capture_ids: correlation.captureIds,
        user_message: content,
      },
    };
  }

  async dispatchSent(sourceEvent) {
    const content = eventContent(sourceEvent);
    const correlation = normalizeVoiceInputRecordingCorrelation(content);
    const sourceUserEventId = normalizeString(sourceEvent?.event_id);
    const hostSessionId = normalizeString(
      content?.["org.oysterun.host_correlation.v1"]?.host_session_id
    );
    if (!correlation || !sourceUserEventId || !hostSessionId) return;
    await this.postRecording(
      `/api/voice-input/recordings/${encodeURIComponent(
        correlation.recordingId
      )}/sent`,
      {
        session_id: hostSessionId,
        source_user_event_id: sourceUserEventId,
        capture_ids: correlation.captureIds,
        user_message: content,
      }
    );
  }

  async dispatchCompletion(completion) {
    const pendingKey = providerTurnKey(completion);
    const candidate = this.pendingAssistantByProviderTurnId.get(pendingKey);
    this.pendingAssistantByProviderTurnId.delete(pendingKey);
    const candidateMatchesSource = Boolean(
      candidate &&
      (!completion.sourceUserEventId ||
        candidate.sourceUserEventId === completion.sourceUserEventId)
    );
    const sourceUserEventId =
      (candidateMatchesSource ? candidate.sourceUserEventId : null) ||
      completion.sourceUserEventId;
    if (!sourceUserEventId) return;
    const request = this.recordingRequestFromSourceEvent({
      hostSessionId: completion.hostSessionId,
      sourceUserEventId,
    });
    if (!request) return;
    const pendingSent = this.pendingSentByRecordingId.get(request.recordingId);
    if (pendingSent) {
      await pendingSent.catch(() => null);
    }
    if (!completion.successful || !candidateMatchesSource) {
      await this.postRecording(
        `/api/voice-input/recordings/${encodeURIComponent(
          request.recordingId
        )}/terminal`,
        {
          ...request.body,
          provider_turn_id: completion.providerTurnId,
          completion_status: completion.successful
            ? "completed_without_assistant"
            : completion.status,
        }
      );
      return;
    }
    await this.postRecording(
      `/api/voice-input/recordings/${encodeURIComponent(
        request.recordingId
      )}/completed`,
      {
        ...request.body,
        assistant_event_id: candidate.assistantEventId,
        provider_turn_id: candidate.providerTurnId,
        assistant_message: candidate.assistantMessage,
      }
    );
  }

  observeCommittedMatrixEvent(event) {
    if (this.isOwnerCaptureEnabled() !== true) {
      return { observed: false, reason: "owner_capture_disabled" };
    }
    const correlation = normalizeVoiceInputRecordingCorrelation(
      eventContent(event)
    );
    if (correlation) {
      const pendingSent = this.dispatchSent(event)
        .catch((err) => {
          this.logger.warn?.(
            "[oysterun-voice-input] recording sent capture failed",
            {
              recording_id: correlation.recordingId,
              error: err?.message || String(err),
            }
          );
        })
        .finally(() => {
          if (
            this.pendingSentByRecordingId.get(correlation.recordingId) ===
            pendingSent
          ) {
            this.pendingSentByRecordingId.delete(correlation.recordingId);
          }
        });
      this.pendingSentByRecordingId.set(
        correlation.recordingId,
        pendingSent
      );
      return { observed: true, kind: "sent" };
    }
    const candidate = providerAssistantCandidate(event);
    if (candidate) {
      this.rememberAssistantCandidate(candidate);
      return { observed: true, kind: "assistant_candidate" };
    }
    const completion = providerCompletion(event);
    if (completion) {
      void this.dispatchCompletion(completion).catch((err) => {
        this.logger.warn?.(
          "[oysterun-voice-input] recording completion capture failed",
          {
            provider_turn_id: completion.providerTurnId,
            error: err?.message || String(err),
          }
        );
      });
      return { observed: true, kind: "completion" };
    }
    return { observed: false, reason: "not_voice_recording_event" };
  }
}
