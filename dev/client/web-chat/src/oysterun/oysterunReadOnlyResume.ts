// P398 (Owner N2 B): only Resume Chat from the read-only Chat returns to the
// message being read: the message the Chat was opened at (a search result) if
// it is still in view, otherwise the message at the top of the view. Resume
// Chat from the Sessions page "..." menu stays at the newest message.

let openedFocus: { sessionId: string; eventId: string } | null = null;

/** The Chat consumed focus_event_id for this Session (search Open). */
export function rememberOysterunChatOpenedFocus(sessionId: string, eventId: string): void {
  openedFocus = sessionId && eventId ? { sessionId, eventId } : null;
}

type MessageRect = { id: string; top: number; bottom: number };

/** Pure choice used by captureOysterunResumeAnchor; exported for tests. */
export function chooseResumeAnchor({
  messages,
  viewTop,
  viewBottom,
  openedEventId,
}: {
  messages: MessageRect[];
  viewTop: number;
  viewBottom: number;
  openedEventId: string | null;
}): string | null {
  const visible = messages.filter(
    (message) => message.bottom > viewTop && message.top < viewBottom
  );
  if (openedEventId && visible.some((message) => message.id === openedEventId))
    return openedEventId;
  return visible[0]?.id ?? null;
}

export function captureOysterunResumeAnchor(sessionId: string): string | null {
  const elements = Array.from(
    document.querySelectorAll<HTMLElement>('[data-message-item][data-message-id]')
  );
  const scroller =
    elements[0]?.closest<HTMLElement>('[data-testid="oysterun-routec-timeline-scroll"]') ?? null;
  const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
  return chooseResumeAnchor({
    messages: elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { id: element.dataset.messageId as string, top: rect.top, bottom: rect.bottom };
    }),
    viewTop: view.top,
    viewBottom: view.bottom,
    openedEventId: openedFocus?.sessionId === sessionId ? openedFocus.eventId : null,
  });
}

export function buildOysterunResumeSetupPath(
  sessionId: string,
  focusEventId: string | null
): string {
  const params = new URLSearchParams({ source_session_id: sessionId, resume: '1' });
  if (focusEventId) params.set('focus_event_id', focusEventId);
  return `/app/session-setup?${params.toString()}`;
}
