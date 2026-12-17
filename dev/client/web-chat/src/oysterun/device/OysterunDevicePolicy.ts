export const OYSTERUN_PHONE_MAX_WIDTH = 599;
// P770: unfolded foldables and mid-width screens pin the Session sidebar beside Chat (>= 660px, height > 479px);
// between 660px and 924px the pinned sidebar narrows to 300px so the Chat column stays >= 360px wide.
export const OYSTERUN_PINNED_SIDEBAR_MIN_WIDTH = 660;
export const OYSTERUN_PINNED_SIDEBAR_COMPACT_WIDTH = 300;
export const OYSTERUN_PINNED_SIDEBAR_DESKTOP_WIDTH = 360;
export const OYSTERUN_DESKTOP_MIN_WIDTH = 925;
export const OYSTERUN_PHONE_MAX_HEIGHT = 479;

export type OysterunLayoutTier = 'phone' | 'tablet' | 'desktop';

export function getOysterunLayoutTier(width: number, height: number): OysterunLayoutTier {
  if (width <= OYSTERUN_PHONE_MAX_WIDTH || height <= OYSTERUN_PHONE_MAX_HEIGHT) return 'phone';
  if (width < OYSTERUN_DESKTOP_MIN_WIDTH) return 'tablet';
  return 'desktop';
}

export function isOysterunPinnedSidebarLayout(width: number, height: number): boolean {
  return width >= OYSTERUN_PINNED_SIDEBAR_MIN_WIDTH && height > OYSTERUN_PHONE_MAX_HEIGHT;
}

export function getOysterunPinnedSidebarWidth(width: number, height: number): number | null {
  if (!isOysterunPinnedSidebarLayout(width, height)) return null;
  return width < OYSTERUN_DESKTOP_MIN_WIDTH
    ? OYSTERUN_PINNED_SIDEBAR_COMPACT_WIDTH
    : OYSTERUN_PINNED_SIDEBAR_DESKTOP_WIDTH;
}

export function isOysterunTouchPlatformValue(value: {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  primaryPointerCoarse?: boolean;
}): boolean {
  return (
    /\b(iPhone|iPad|iPod)\b|Android/i.test(value.userAgent) ||
    (value.platform === 'MacIntel' && value.maxTouchPoints > 1) ||
    value.primaryPointerCoarse === true
  );
}

export function isMouseContextMenuEventValue(
  pointerType: string | undefined,
  lastPointerType?: string,
  keyboardTriggered = false
): boolean {
  return keyboardTriggered || pointerType === 'mouse' || lastPointerType === 'mouse';
}

