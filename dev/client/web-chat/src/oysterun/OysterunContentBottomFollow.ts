import { scrollToBottom } from '../app/utils/dom';

// R1025-F13: a reader at the bottom stays there when the messages themselves get taller (a row that grows after it
// is drawn, such as the own message's Cancel control, or a reply whose one-frame bottom follow did not run), as the
// composer layer and Chat area observers in RoomTimeline already do for their sizes (P330 / P409 / P410 1A).
// A reader away from the bottom is never moved (P330 R2-3, P358, P410 160 px rule); neither is one whose finger is on
// the screen (P330 R2-5 touch gate) or who just opened a message (host-owner focus guard).
export type OysterunContentBottomFollowState = {
  atBottom: boolean;
  touchIdle: boolean;
  focusGuardActive: boolean;
  afterResize?: () => void;
};

export function oysterunContentGrowthFollows({
  atBottom,
  touchIdle,
  focusGuardActive,
}: OysterunContentBottomFollowState): boolean {
  return atBottom && touchIdle && !focusGuardActive;
}

// P398: a Chat opened at a message (a focus link, search Open, Resume) is not at the bottom, so bottom-following
// starts off, as after a scroll up; rows that grow or load after the jump cannot pull the reader to the latest
// message. RoomTimeline's reconcileAtBottom turns it back on when the target is at the live end.
export function oysterunTimelineStartsAtBottom({
  focusEventId,
  readingPositionRestored,
}: {
  focusEventId: string | undefined;
  readingPositionRestored: boolean;
}): boolean {
  return !focusEventId && !readingPositionRestored;
}

export function observeOysterunContentBottomFollow(
  content: Element,
  getScrollElement: () => HTMLElement | null,
  getState: () => OysterunContentBottomFollowState
): () => void {
  let initial = true;
  const observer = new ResizeObserver(() => {
    // The first notification reports the size at observe time, not a change.
    if (initial) {
      initial = false;
      return;
    }
    const scrollElement = getScrollElement();
    const state = getState();
    if (scrollElement && oysterunContentGrowthFollows(state)) scrollToBottom(scrollElement);
    state.afterResize?.();
  });
  observer.observe(content);
  return () => observer.disconnect();
}
