// P398: Message Search lives at /home/search/ inside the Chat client and also
// opens directly (the Host serves the Chat document there).
// - scope=session&session_id=<id>: the Session's Chat menu Search; the scope
//   options are that Session and All Sessions.
// - scope=all&entry=all: the magnifier of the Sessions page or the Switch
//   Session panel; only All Sessions (Owner Q11 A). session_id is the Chat
//   currently loaded in this page, if any, so the Chat client keeps it.
export const OYSTERUN_MESSAGE_SEARCH_PATH = '/home/search/';

export type OysterunMessageSearchScope = 'all' | 'session';

export function isOysterunMessageSearchPath(pathname: string): boolean {
  return pathname === '/home/search' || pathname === OYSTERUN_MESSAGE_SEARCH_PATH;
}

export function buildOysterunMessageSearchPath({
  scope,
  sessionId,
}: {
  scope: OysterunMessageSearchScope;
  sessionId?: string | null;
}): string {
  const params = new URLSearchParams();
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (scope === 'session' && !id) {
    throw new Error('Searching one Session needs its Session id');
  }
  if (id) params.set('session_id', id);
  params.set('scope', scope);
  if (scope === 'all') params.set('entry', 'all');
  return `${OYSTERUN_MESSAGE_SEARCH_PATH}?${params.toString()}`;
}
