function finite(value) {
  return Number.isFinite(value) ? Number(value) : 0;
}

export function isCompletedMessageViewportVisible({
  elementRect,
  viewportRect,
}) {
  if (!elementRect || !viewportRect) return false;
  const width = Math.max(
    0,
    Math.min(finite(elementRect.right), finite(viewportRect.right)) -
      Math.max(finite(elementRect.left), finite(viewportRect.left))
  );
  const height = Math.max(
    0,
    Math.min(finite(elementRect.bottom), finite(viewportRect.bottom)) -
      Math.max(finite(elementRect.top), finite(viewportRect.top))
  );
  return (
    width >= Math.min(16, Math.max(1, finite(elementRect.width))) &&
    height >= Math.min(16, Math.max(1, finite(elementRect.height)))
  );
}

export function evaluateCompletedMessageVisibilityAcknowledgement({
  routeCChatShell,
  currentHostSessionId,
  targetHostSessionId,
  currentMatrixRoomId,
  targetMatrixRoomId,
  latestCompletedEventId,
  latestTimelineLoaded,
  hasUnreadCompletedMessage,
  documentVisibilityState,
  documentHasFocus,
  visibleMessageConnected,
  visibleMessageHidden,
  visibleMessageRect,
  viewportRect,
}) {
  if (routeCChatShell !== true)
    return { qualified: false, reason: "not_current_chat" };
  if (!currentHostSessionId || currentHostSessionId !== targetHostSessionId) {
    return { qualified: false, reason: "other_session" };
  }
  if (!currentMatrixRoomId || currentMatrixRoomId !== targetMatrixRoomId) {
    return { qualified: false, reason: "other_room" };
  }
  if (hasUnreadCompletedMessage !== true)
    return { qualified: false, reason: "not_unread" };
  if (!latestCompletedEventId || latestTimelineLoaded !== true) {
    return { qualified: false, reason: "latest_timeline_not_ready" };
  }
  if (documentVisibilityState !== "visible") {
    return { qualified: false, reason: "hidden_document" };
  }
  if (documentHasFocus !== true)
    return { qualified: false, reason: "unfocused_document" };
  if (visibleMessageConnected !== true || visibleMessageHidden === true) {
    return { qualified: false, reason: "no_visible_materialized_message" };
  }
  if (!isCompletedMessageViewportVisible({
    elementRect: visibleMessageRect,
    viewportRect,
  })) {
    return { qualified: false, reason: "no_visible_materialized_message" };
  }
  return { qualified: true, reason: "visible_focused_latest_timeline" };
}
