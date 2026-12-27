/**
 * P869: Composer-local classification and session-scoped dismissal state for the
 * limited P449 exception when a retained voice recording fails transcription because
 * Host voice input is unavailable / not enabled.
 */

export const VOICE_INPUT_UNAVAILABLE_CODE = 'voice_input_unavailable';
export const VOICE_INPUT_UNAVAILABLE_FALLBACK_TEXT = "Voice input isn't enabled on this Host.";

export function extractOysterunVoiceErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const data = (error as { data?: unknown }).data;
  if (data && typeof data === 'object') {
    const dataCode = (data as { code?: unknown }).code;
    if (typeof dataCode === 'string' && dataCode.trim()) {
      return dataCode.trim();
    }
  }
  const directCode = (error as { code?: unknown }).code;
  if (typeof directCode === 'string' && directCode.trim()) {
    return directCode.trim();
  }
  return undefined;
}

export function isRetainedVoiceDisabledError(params: {
  error: unknown;
  cause: string;
  hasRetainedDraft: boolean;
  captureId?: string;
  activeCaptureId?: string;
  removedCaptures?: ReadonlySet<string>;
  fromVoiceRecovery: boolean;
}): boolean {
  if (!params.fromVoiceRecovery) return false;
  if (!params.hasRetainedDraft) return false;
  if (!params.captureId || !params.activeCaptureId) return false;
  if (params.captureId !== params.activeCaptureId) return false;
  if (params.removedCaptures?.has(params.captureId)) return false;

  const code = extractOysterunVoiceErrorCode(params.error);
  if (code !== undefined) {
    return code === VOICE_INPUT_UNAVAILABLE_CODE;
  }
  return params.cause === VOICE_INPUT_UNAVAILABLE_FALLBACK_TEXT;
}

export function buildVoiceDisabledDismissKey(
  scopeKey: string | undefined,
  captureId: string | undefined,
  reasonKey: string = VOICE_INPUT_UNAVAILABLE_CODE
): string | undefined {
  if (!scopeKey || !captureId || !reasonKey) return undefined;
  return `${scopeKey}::${captureId}::${reasonKey}`;
}

// Session-scoped in-memory dismissal registry (never persisted to IndexedDB/localStorage).
const dismissedVoiceDisabledKeys = new Set<string>();

export function isVoiceDisabledNoticeDismissed(
  scopeKey: string | undefined,
  captureId: string | undefined,
  reasonKey: string = VOICE_INPUT_UNAVAILABLE_CODE
): boolean {
  const key = buildVoiceDisabledDismissKey(scopeKey, captureId, reasonKey);
  return key ? dismissedVoiceDisabledKeys.has(key) : false;
}

export function dismissVoiceDisabledNotice(
  scopeKey: string | undefined,
  captureId: string | undefined,
  reasonKey: string = VOICE_INPUT_UNAVAILABLE_CODE
): void {
  const key = buildVoiceDisabledDismissKey(scopeKey, captureId, reasonKey);
  if (key) dismissedVoiceDisabledKeys.add(key);
}

export function clearVoiceDisabledNoticeDismissal(
  scopeKey: string | undefined,
  captureId: string | undefined,
  reasonKey: string = VOICE_INPUT_UNAVAILABLE_CODE
): void {
  const key = buildVoiceDisabledDismissKey(scopeKey, captureId, reasonKey);
  if (key) dismissedVoiceDisabledKeys.delete(key);
}

export function clearAllVoiceDisabledNoticeDismissalsForTests(): void {
  dismissedVoiceDisabledKeys.clear();
}

export type VoiceRecoveryNoticeDecision =
  | {
      placement: 'composer_disabled';
      captureId: string;
      message: string;
      visible: boolean;
      announce: boolean;
      callShellNotice: false;
    }
  | {
      placement: 'shell';
      message: string;
      callShellNotice: boolean;
    };

export function resolveVoiceRecoveryNoticeAction(params: {
  scopeKey: string | undefined;
  captureId: string | undefined;
  activeCaptureId: string | undefined;
  hasRetainedDraft: boolean;
  removedCaptures?: ReadonlySet<string>;
  error: unknown;
  cause: string;
  message: string;
  explicit: boolean;
  restored: boolean;
  fromVoiceRecovery: boolean;
}): VoiceRecoveryNoticeDecision {
  const matched = isRetainedVoiceDisabledError({
    error: params.error,
    cause: params.cause,
    hasRetainedDraft: params.hasRetainedDraft,
    captureId: params.captureId,
    activeCaptureId: params.activeCaptureId,
    removedCaptures: params.removedCaptures,
    fromVoiceRecovery: params.fromVoiceRecovery,
  });
  const shouldNotify = params.explicit || !params.restored;
  if (!matched || !params.captureId) {
    return {
      placement: 'shell',
      message: params.message,
      callShellNotice: Boolean(params.message) && shouldNotify,
    };
  }
  if (params.explicit || !params.restored) {
    clearVoiceDisabledNoticeDismissal(params.scopeKey, params.captureId);
    return {
      placement: 'composer_disabled',
      captureId: params.captureId,
      message: params.message,
      visible: true,
      announce: true,
      callShellNotice: false,
    };
  }
  const dismissed = isVoiceDisabledNoticeDismissed(params.scopeKey, params.captureId);
  return {
    placement: 'composer_disabled',
    captureId: params.captureId,
    message: params.message,
    visible: !dismissed,
    announce: false,
    callShellNotice: false,
  };
}
