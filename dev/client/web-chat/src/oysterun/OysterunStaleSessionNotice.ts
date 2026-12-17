import { getLegacySessionAliasNotice } from '../../../session-data/legacy-session-aliases.mjs';

export const OYSTERUN_STALE_SESSION_NOTICE_PARAM = 'stale_clean_chat';
export const OYSTERUN_STALE_SESSION_NOTICE =
  'This session is no longer live. Use Resume from history to continue.';

const PENDING_STALE_SESSION_NOTICE_KEY = 'oysterun_pending_stale_session_notice';

export function queueOysterunStaleSessionNotice(): void {
  try {
    window.sessionStorage.setItem(PENDING_STALE_SESSION_NOTICE_KEY, '1');
  } catch {
    // The URL notice remains the fallback when sessionStorage is unavailable.
  }
}

export function consumeOysterunStaleSessionNotice(
  pathname: string,
  search: string
): string | undefined {
  if (pathname !== '/app/sessions' && pathname !== '/app/sessions/') return undefined;
  const noticeParam = new URLSearchParams(search).get('notice');
  const noticeFromUrl = noticeParam === OYSTERUN_STALE_SESSION_NOTICE_PARAM;
  const legacyAliasNotice = getLegacySessionAliasNotice(noticeParam);
  let noticeQueued = false;
  try {
    noticeQueued = window.sessionStorage.getItem(PENDING_STALE_SESSION_NOTICE_KEY) === '1';
    if (noticeQueued) window.sessionStorage.removeItem(PENDING_STALE_SESSION_NOTICE_KEY);
  } catch {
    // Keep the URL result when sessionStorage is unavailable.
  }
  if (noticeFromUrl || noticeQueued) return OYSTERUN_STALE_SESSION_NOTICE;
  return legacyAliasNotice || undefined;
}
