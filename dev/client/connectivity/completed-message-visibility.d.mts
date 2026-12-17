export type VisibilityRect = {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
};

export function isCompletedMessageViewportVisible(input: {
  elementRect: VisibilityRect | DOMRect;
  viewportRect: VisibilityRect | DOMRect;
}): boolean;

export function evaluateCompletedMessageVisibilityAcknowledgement(input: {
  routeCChatShell: boolean;
  currentHostSessionId?: string;
  targetHostSessionId?: string;
  currentMatrixRoomId?: string;
  targetMatrixRoomId?: string;
  latestCompletedEventId?: string | null;
  latestTimelineLoaded?: boolean;
  hasUnreadCompletedMessage?: boolean;
  documentVisibilityState?: string;
  documentHasFocus?: boolean;
  visibleMessageConnected?: boolean;
  visibleMessageHidden?: boolean;
  visibleMessageRect?: VisibilityRect | DOMRect;
  viewportRect?: VisibilityRect | DOMRect;
}): { qualified: boolean; reason: string };
