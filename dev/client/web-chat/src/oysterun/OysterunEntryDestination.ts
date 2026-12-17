// P421 (Owner 2026-11-11 Q2 "A", Q3 "A"): /app, /app/sessions and sign-in
// open the last Chat viewed in this browser while it still runs, else the
// first running Session in sidebar order, else the "No sessions yet" screen.
export const OYSTERUN_SESSIONS_ENTRY_PATH = '/app/sessions';

// Router state of a P400 jump: the Session just stopped is not chosen again
// while the Session list may still show it running.
export const OYSTERUN_POST_STOP_STATE = 'oysterunPostStopSessionId';

const LAST_CHAT_STORAGE_KEY = 'oysterun.last_chat_session.v1';

export function rememberOysterunLastChat(sessionId: string): void {
  try {
    window.localStorage.setItem(LAST_CHAT_STORAGE_KEY, sessionId);
  } catch {
    // Without storage the entry opens the first running Session.
  }
}

export function readOysterunLastChat(): string {
  try {
    return window.localStorage.getItem(LAST_CHAT_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}
