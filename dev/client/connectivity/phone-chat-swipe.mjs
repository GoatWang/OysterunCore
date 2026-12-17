export const PHONE_CHAT_SWIPE_DISTANCE = 80;
export const PHONE_CHAT_SWIPE_HORIZONTAL_DOMINANCE = 1.5;
export const PHONE_BROWSER_EDGE_PX = 24;

// P421 (Owner 2026-11-11, scope item 8): in the Route C shell a right swipe
// with the drawer open, or at desktop width, no longer goes back to the former
// Sessions page; it does nothing (`back: false`). Cinny's own pages keep back.
export function phoneChatSwipeAction({ deltaX, deltaY, sidebarOpen, wide, back = true }) {
  if (
    Math.abs(deltaX) <= PHONE_CHAT_SWIPE_DISTANCE ||
    Math.abs(deltaX) <= Math.abs(deltaY) * PHONE_CHAT_SWIPE_HORIZONTAL_DOMINANCE
  ) {
    return "none";
  }
  if (deltaX > 0) {
    if (!sidebarOpen && !wide) return "open";
    return back ? "back" : "none";
  }
  return sidebarOpen && !wide ? "close" : "none";
}

export function isPhoneBrowserEdgeSwipeStart(startX, nativeApp) {
  return nativeApp !== true && startX <= PHONE_BROWSER_EDGE_PX;
}
