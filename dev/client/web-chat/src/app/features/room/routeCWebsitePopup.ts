import { oysterunHostActionErrorText } from '../../../oysterun/oysterunUserError';

export const isOysterunWebsiteHandoffUnauthorized = (cause: unknown): boolean => {
  const value = cause as {
    status?: unknown;
    message?: unknown;
  } | null;
  const status = Number(value?.status ?? 0);
  if (status === 401 || status === 403) return true;
  const message = typeof value?.message === 'string' ? value.message.trim() : '';
  return message === 'Authentication required' || message === 'Dashboard-only endpoint';
};

export const formatOysterunWebsiteHandoffError = (cause: unknown): string => {
  if (isOysterunWebsiteHandoffUnauthorized(cause)) {
    return 'Sign in to the Host dashboard to open this website.';
  }
  if (cause === null || cause === undefined || cause === '') {
    return "Couldn't open this website.";
  }
  const rawMessage = typeof (cause as { message?: unknown })?.message === 'string'
    ? String((cause as { message?: unknown }).message).trim()
    : typeof cause === 'string'
      ? cause.trim()
      : '';
  if (rawMessage === "This website isn't available in the built-in browser.") {
    return rawMessage;
  }
  const formatted = oysterunHostActionErrorText("Couldn't open this website", cause, {
    isUpload: false,
  });
  return formatted === "Couldn't open this website. Try again."
    ? "Couldn't open this website."
    : formatted;
};
