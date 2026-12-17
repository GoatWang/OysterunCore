import {
  translateHostErrorToUserMessage,
  formatHostActionError,
  classifyHostErrorForUser,
} from '../../../../../host-service/user-error-translation.mjs';

export type OysterunUserErrorOptions = {
  isUpload?: boolean;
  retryable?: boolean;
  fallback?: string;
};

function logUserErrorDiagnostic(info: unknown): void {
  console.warn('[oysterun-user-error] raw host error', info);
}

/**
 * Standalone plain-English translation for Host API errors, error codes, and exceptions.
 */
export function oysterunTranslateUserError(
  reason: unknown,
  options?: OysterunUserErrorOptions
): string {
  return translateHostErrorToUserMessage(reason, {
    ...(options?.fallback !== undefined ? { fallback: options.fallback } : {}),
    ...(options?.isUpload !== undefined ? { isUpload: options.isUpload } : {}),
    logDiagnostic: logUserErrorDiagnostic,
  });
}

/**
 * P821 H1 dual-output action-prefixed formatter:
 * Combines an outer action clause (e.g. "Couldn't send the attachment") with the classified
 * error cleanly — zero ((...)), .., .)., (), duplicate "Try again.", GET 413 mislabeling,
 * or P781 Relay 429 corruption.
 */
export function oysterunHostActionErrorText(
  actionPrefix: string,
  reason: unknown,
  options?: Pick<OysterunUserErrorOptions, 'isUpload' | 'retryable'>
): string {
  return formatHostActionError(actionPrefix, reason, {
    ...(options?.isUpload !== undefined ? { isUpload: options.isUpload } : {}),
    ...(options?.retryable !== undefined ? { retryable: options.retryable } : {}),
    logDiagnostic: logUserErrorDiagnostic,
  });
}

export { classifyHostErrorForUser };
