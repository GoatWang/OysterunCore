function finiteNumber(value, fallback = 0) {
  return Number.isFinite(value) ? Number(value) : fallback;
}

export function calculateSessionActionMenuPlacement({
  anchorRect,
  panelWidth,
  panelHeight,
  safeRect,
  gap = 6,
  pointer = false,
}) {
  const width = Math.max(0, finiteNumber(panelWidth));
  const height = Math.max(0, finiteNumber(panelHeight));
  const maxLeft = safeRect.right - width;
  const requestedLeft = pointer
    ? finiteNumber(anchorRect.left)
    : finiteNumber(anchorRect.right) - width - 5;
  const left = Math.max(safeRect.left, Math.min(requestedLeft, maxLeft));
  const belowTop = finiteNumber(anchorRect.bottom) + gap;
  const aboveTop = finiteNumber(anchorRect.top) - height - gap;
  if (belowTop + height <= safeRect.bottom) {
    return { left, top: belowTop, side: "below" };
  }
  if (aboveTop >= safeRect.top) {
    return { left, top: aboveTop, side: "above" };
  }
  const belowSpace = safeRect.bottom - belowTop;
  const aboveSpace = finiteNumber(anchorRect.top) - gap - safeRect.top;
  const preferredTop = belowSpace >= aboveSpace ? belowTop : aboveTop;
  return {
    left,
    top: Math.max(
      safeRect.top,
      Math.min(preferredTop, safeRect.bottom - height)
    ),
    side: "clamped",
  };
}

export function getSessionActionMenuNavigationIndex({
  key,
  currentIndex,
  itemCount,
}) {
  if (!Number.isSafeInteger(itemCount) || itemCount <= 0) return -1;
  const current =
    Number.isSafeInteger(currentIndex) && currentIndex >= 0 ? currentIndex : 0;
  if (key === "Home") return 0;
  if (key === "End") return itemCount - 1;
  if (key === "ArrowDown") return (current + 1) % itemCount;
  if (key === "ArrowUp") return (current - 1 + itemCount) % itemCount;
  return -1;
}

export function calculateSessionActionMenuSafeRect({
  viewport,
  innerWidth,
  innerHeight,
  safeAreaInsets = {},
  bottomObstructionTop,
  edgeInset = 12,
}) {
  const viewportLeft = finiteNumber(viewport?.offsetLeft);
  const viewportTop = finiteNumber(viewport?.offsetTop);
  const viewportWidth = finiteNumber(viewport?.width, finiteNumber(innerWidth));
  const viewportHeight = finiteNumber(
    viewport?.height,
    finiteNumber(innerHeight)
  );
  const left =
    viewportLeft + edgeInset + Math.max(0, finiteNumber(safeAreaInsets.left));
  const top =
    viewportTop + edgeInset + Math.max(0, finiteNumber(safeAreaInsets.top));
  const right =
    viewportLeft +
    viewportWidth -
    edgeInset -
    Math.max(0, finiteNumber(safeAreaInsets.right));
  let bottom =
    viewportTop +
    viewportHeight -
    edgeInset -
    Math.max(0, finiteNumber(safeAreaInsets.bottom));
  if (Number.isFinite(bottomObstructionTop)) {
    bottom = Math.min(bottom, Number(bottomObstructionTop) - edgeInset);
  }
  return {
    left,
    top,
    right: Math.max(left + 1, right),
    bottom: Math.max(top + 1, bottom),
    edgeInset,
  };
}

/**
 * @param {{
 *   windowTarget: EventTarget & { visualViewport?: EventTarget | null },
 *   documentTarget: EventTarget,
 *   visualViewportTarget?: EventTarget | null,
 *   isMenuOrTriggerTarget?: (target: EventTarget | null) => boolean,
 *   dismiss: (result: { reason: string, restoreFocus: boolean, event: Event }) => void,
 * }} options
 */
export function installSessionActionMenuDismissListeners({
  windowTarget,
  documentTarget,
  visualViewportTarget = windowTarget?.visualViewport,
  isMenuOrTriggerTarget = (_target) => false,
  // P657: a scroll that did not move the menu's anchor on screen (the browser's scroll anchoring when the list
  // above changes) keeps the menu; a scroll that moves it still closes the menu.
  ignoreScroll = (_event) => false,
  dismiss,
}) {
  let dismissed = false;
  const close = (reason, restoreFocus, event) => {
    if (dismissed) return;
    dismissed = true;
    dismiss({ reason, restoreFocus, event });
  };
  const environmentalDismiss = (event) => close(event.type, false, event);
  const scrollDismiss = (event) => {
    if (ignoreScroll(event)) return;
    close(event.type, false, event);
  };
  const pointerDismiss = (event) => {
    if (isMenuOrTriggerTarget(event.target)) return;
    close("outside-pointer", false, event);
  };
  const keyboardDismiss = (event) => {
    if (event.key === "Escape") {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      close("escape", true, event);
    } else if (event.key === "Tab") {
      close("tab", false, event);
    }
  };
  windowTarget?.addEventListener("resize", environmentalDismiss);
  windowTarget?.addEventListener("orientationchange", environmentalDismiss);
  windowTarget?.addEventListener("scroll", scrollDismiss, true);
  documentTarget?.addEventListener("scroll", scrollDismiss, true);
  visualViewportTarget?.addEventListener("resize", environmentalDismiss);
  visualViewportTarget?.addEventListener("scroll", scrollDismiss);
  documentTarget?.addEventListener("pointerdown", pointerDismiss, true);
  documentTarget?.addEventListener("keydown", keyboardDismiss, true);
  return () => {
    windowTarget?.removeEventListener("resize", environmentalDismiss);
    windowTarget?.removeEventListener(
      "orientationchange",
      environmentalDismiss
    );
    windowTarget?.removeEventListener("scroll", scrollDismiss, true);
    documentTarget?.removeEventListener("scroll", scrollDismiss, true);
    visualViewportTarget?.removeEventListener("resize", environmentalDismiss);
    visualViewportTarget?.removeEventListener("scroll", scrollDismiss);
    documentTarget?.removeEventListener("pointerdown", pointerDismiss, true);
    documentTarget?.removeEventListener("keydown", keyboardDismiss, true);
  };
}
