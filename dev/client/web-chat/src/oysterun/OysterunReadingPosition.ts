import type { OysterunTimelineAnchor } from './OysterunTimelinePagination';

// P358: the message a reader was looking at when the Chat of a Session was left while not at the bottom, one
// per Session room. It lives only in this page's memory: a reload, a new tab or another device starts at the
// latest message (P330 R1), and so does a Session left at the bottom (no entry).
const readingPositions = new Map<string, OysterunTimelineAnchor>();

// Leaving a Chat: at the bottom forgets the position (the next open shows the latest); away from the bottom remembers
// the captured message. Nothing captured (no rows yet, for example a Chat that reopened at a remembered position and is
// remounted again while that position is still loading) keeps what is remembered instead of forgetting it.
export function rememberOysterunReadingPositionOnLeave(
  roomId: string,
  { atBottom, anchor }: { atBottom: boolean; anchor: OysterunTimelineAnchor | undefined },
): void {
  if (atBottom) readingPositions.delete(roomId);
  else if (anchor) readingPositions.set(roomId, { ...anchor });
}

export function readOysterunReadingPosition(roomId: string): OysterunTimelineAnchor | undefined {
  const anchor = readingPositions.get(roomId);
  return anchor ? { ...anchor } : undefined;
}

// P358 (replaces the "always latest" part of P330 R1-1): returning to the foreground (another browser tab, the
// App in the background, a bfcache restore) shows the latest page only to a reader who was at the bottom when
// the page was left; a reader who was reading earlier messages stays on them.
export type OysterunForegroundReturn = {
  leave: () => void;
  back: () => void;
};

export function createOysterunForegroundReturn({
  readerAtBottom,
  showLatest,
  leftAwayFromBottom = false,
}: {
  readerAtBottom: () => boolean;
  showLatest: () => void;
  // A Chat that opened at a remembered position counts as left away from the bottom until it is left again.
  leftAwayFromBottom?: boolean;
}): OysterunForegroundReturn {
  let leftAtBottom = !leftAwayFromBottom;
  return {
    leave: () => {
      leftAtBottom = readerAtBottom();
    },
    back: () => {
      if (leftAtBottom) showLatest();
    },
  };
}

// P783: same P358 reading-position rule when another /app/* page hides this mounted Chat (display: none)
// and shows it again. Hiding captures { atBottom, anchor } from the visible layout before display: none;
// showing restores either latest (if left at bottom) or the single anchor (if away from bottom); unmounting
// while hidden passes the pre-hide snapshot to rememberOysterunReadingPositionOnLeave instead of 0 geometry.
export type OysterunReadingSnapshot = {
  atBottom: boolean;
  anchor: OysterunTimelineAnchor | undefined;
};

export type OysterunChatVisibilityPosition = {
  hide: () => OysterunReadingSnapshot;
  show: (options?: { explicitJump?: boolean }) => void;
  getHiddenSnapshot: () => OysterunReadingSnapshot | undefined;
};

export function createOysterunChatVisibilityPosition({
  readerAtBottom,
  captureAnchor,
  showLatest,
  restoreAnchor,
}: {
  readerAtBottom: () => boolean;
  captureAnchor: () => OysterunTimelineAnchor | undefined;
  showLatest: () => void;
  restoreAnchor: (anchor: OysterunTimelineAnchor) => void;
}): OysterunChatVisibilityPosition {
  let hiddenSnapshot: OysterunReadingSnapshot | undefined;
  return {
    hide: () => {
      const atBottom = readerAtBottom();
      const anchor = atBottom ? undefined : captureAnchor();
      hiddenSnapshot = {
        atBottom,
        anchor: anchor ? { ...anchor } : undefined,
      };
      return {
        atBottom: hiddenSnapshot.atBottom,
        anchor: hiddenSnapshot.anchor ? { ...hiddenSnapshot.anchor } : undefined,
      };
    },
    show: ({ explicitJump = false } = {}) => {
      const saved = hiddenSnapshot;
      hiddenSnapshot = undefined;
      if (!saved || explicitJump) return;
      if (saved.atBottom) {
        showLatest();
      } else if (saved.anchor) {
        restoreAnchor({ ...saved.anchor });
      }
    },
    getHiddenSnapshot: () =>
      hiddenSnapshot
        ? {
            atBottom: hiddenSnapshot.atBottom,
            anchor: hiddenSnapshot.anchor ? { ...hiddenSnapshot.anchor } : undefined,
          }
        : undefined,
  };
}
