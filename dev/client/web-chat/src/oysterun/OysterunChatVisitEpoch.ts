import { createContext } from 'react';

// R1027-OW20 (P250 R3, A12): which Chat visit the mounted timeline belongs to.
// beta.32 kept the Chat client mounted only across the Session's own pages and
// the browser opened from that Chat; any other Host page (Sessions, Scheduler,
// Host Preferences, ...) was a new document and so ended the Chat visit. One
// document now keeps the Chat mounted, hidden, behind those pages
// (R1027-OW1/OW12); the epoch changes when the Chat is shown again after such a
// Host page, so returning to the Session is a reopening.
export const OysterunChatVisitEpochContext = createContext(0);
// P783: whether the retained Chat workspace is currently visible (not hidden behind another /app/* page).
export const OysterunChatVisibleContext = createContext(true);

let chatVisitEpoch = 0;
let chatLeftForHostPage = false;

// beta.32 isRetainedChatBrowser (Router.tsx): the browser opened from this Chat.
export function isOysterunRetainedChatBrowser(
  location: { pathname: string; search: string },
  sessionId: string
): boolean {
  if (!sessionId || location.pathname.replace(/\/$/, '') !== '/app/browser') return false;
  const params = new URLSearchParams(location.search);
  return (
    params.get('source') === 'chat' &&
    params.get('session_id') === sessionId &&
    params.get('return_path')?.split('?')[0].replace(/\/$/, '') ===
      `/app/sessions/${encodeURIComponent(sessionId)}/chat`
  );
}

/** Called while the retained Chat workspace renders a route; returns the current visit epoch. */
export function readOysterunChatVisitEpoch({
  sessionPage,
  chatVisible,
  retainedChatBrowser,
}: {
  // One of the Session's own pages (Chat, Explorer, Profile, Loop, file preview).
  sessionPage: boolean;
  chatVisible: boolean;
  retainedChatBrowser: boolean;
}): number {
  if (!sessionPage && !retainedChatBrowser) {
    chatLeftForHostPage = true;
  } else if (chatVisible && chatLeftForHostPage) {
    chatLeftForHostPage = false;
    chatVisitEpoch += 1;
  }
  return chatVisitEpoch;
}
