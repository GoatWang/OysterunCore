export type OysterunHostOwnerFocusGuardState = {
  focusedEventId: string;
  viewportEventId: undefined;
  focusUntilMs: number;
};

export type OysterunHostOwnerPrimaryAnchor = {
  kind: 'event';
  eventId: string;
  source: 'focus_event_id' | 'viewport_center';
};

export function beginOysterunHostOwnerFocusGuard({
  eventId,
  nowMs,
  guardMs,
}: {
  eventId: string;
  nowMs: number;
  guardMs: number;
}): OysterunHostOwnerFocusGuardState {
  return {
    focusedEventId: eventId,
    viewportEventId: undefined,
    focusUntilMs: nowMs + guardMs,
  };
}

export function shouldPreserveOysterunHostOwnerFocusOnScroll({
  nowMs,
  focusUntilMs,
}: {
  nowMs: number;
  focusUntilMs: number;
}): boolean {
  return nowMs <= focusUntilMs;
}

export function getOysterunHostOwnerPrimaryAnchor({
  focusedEventId,
  viewportEventId,
}: {
  focusedEventId: string | undefined;
  viewportEventId: string | undefined;
}): OysterunHostOwnerPrimaryAnchor | undefined {
  if (focusedEventId) {
    return {
      kind: 'event',
      eventId: focusedEventId,
      source: 'focus_event_id',
    };
  }
  if (viewportEventId) {
    return {
      kind: 'event',
      eventId: viewportEventId,
      source: 'viewport_center',
    };
  }
  return undefined;
}

export function getOysterunHostOwnerNeighborTargetEventId({
  response,
  direction,
}: {
  response: {
    previous: { event_id: string } | null;
    next: { event_id: string } | null;
  } | null;
  direction: 'previous' | 'next';
}): string | undefined {
  return (direction === 'previous' ? response?.previous : response?.next)?.event_id;
}
