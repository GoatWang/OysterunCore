import { useEffect, useRef } from 'react';
import { isOysterunAndroidApp, isOysterunAndroidBrowser, isOysterunIOSApp, isOysterunTouchPlatform } from './device/OysterunDevice';
import {
  isPhoneBrowserEdgeSwipeStart,
  phoneChatSwipeAction,
} from '../../../connectivity/phone-chat-swipe.mjs';

const SELECTION_COLLAPSE_DEBOUNCE_MS = 350;
const SWIPE_CLICK_SUPPRESSION_MS = 500;

// P618: a surface that owns the current touch (Terminal after its long press) claims it, so the
// same finger does not also open the sidebar or go back. Cleared at the next touch.
let touchClaimed = false;
export function claimOysterunTouchGesture(): void {
  touchClaimed = true;
}

type SwipeState = {
  pointerId: number;
  startX: number;
  startY: number;
  startTarget: Element;
  fired: boolean;
};

type OysterunCapacitorSwipeBackOptions = {
  enabled: boolean;
  sidebarOpen: boolean;
  wide: boolean;
  onOpenSidebar: () => void;
  onCloseSidebar: () => void;
  onBack: () => void;
  // P421: false in the Route C shell, where a right swipe never goes back.
  back?: boolean;
};

function isOysterunCapacitorIOS(): boolean {
  return isOysterunIOSApp();
}

// P648: in the Android App, the WebView (Chromium) starts its own pan on a sideways drag and cancels the pointer
// events about 10 px in, so the right swipe never reached its distance and the drawer never opened (iPhone's WKWebView
// does not). The page pans only vertically and still pinch-zooms; a sideways scrollable area such as a code block keeps
// its own sideways scroll, and the system's left-edge back gesture is outside the page.
// P794 (Owner 2026-12-10 "both A"): Chrome on Android is the same Chromium and cancels the same way, so a browser on
// Android gets the same setting. P648 limited it to the App only because its finding came from the App. iPhone
// (WebKit, App and browsers) and desktop browsers keep the default.
export const OYSTERUN_ANDROID_PAGE_TOUCH_ACTION = 'pan-y pinch-zoom';
export function installOysterunAndroidSwipeTouchAction(): void {
  if (!isOysterunAndroidApp() && !isOysterunAndroidBrowser()) return;
  document.documentElement.style.touchAction = OYSTERUN_ANDROID_PAGE_TOUCH_ACTION;
  document.body.style.touchAction = OYSTERUN_ANDROID_PAGE_TOUCH_ACTION;
}

function isElementTarget(target: EventTarget | null): target is Element {
  return target instanceof Element;
}

function shouldIgnoreSwipeStart(target: EventTarget | null): boolean {
  if (!isElementTarget(target)) return true;
  for (let node: Element | null = target; node && node !== document.body; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (
      node.scrollWidth > node.clientWidth + 1 &&
      (style.overflowX === 'auto' || style.overflowX === 'scroll')
    ) {
      return true;
    }
  }
  return false;
}

function hasActiveWindowSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && selection.rangeCount > 0 && !selection.isCollapsed);
}

export function useOysterunCapacitorSwipeBack({
  enabled,
  sidebarOpen,
  wide,
  onOpenSidebar,
  onCloseSidebar,
  onBack,
  back = true,
}: OysterunCapacitorSwipeBackOptions): void {
  const onBackRef = useRef(onBack);
  const gestureRef = useRef({ sidebarOpen, wide, onOpenSidebar, onCloseSidebar, back });

  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);
  useEffect(() => {
    gestureRef.current = { sidebarOpen, wide, onOpenSidebar, onCloseSidebar, back };
  }, [sidebarOpen, wide, onOpenSidebar, onCloseSidebar, back]);

  useEffect(() => {
    if (!enabled || (!isOysterunCapacitorIOS() && !isOysterunTouchPlatform())) return undefined;

    let swipeState: SwipeState | undefined;
    let selectionWasActive = false;
    let selectionSuppressedUntilMs = 0;
    let suppressedClickTarget: Element | undefined;
    let suppressClicksUntilMs = 0;

    const resetSwipe = () => {
      swipeState = undefined;
    };

    const shouldSuppressForSelection = () => {
      if (hasActiveWindowSelection()) {
        selectionWasActive = true;
        return true;
      }
      return Date.now() < selectionSuppressedUntilMs;
    };

    const handleSelectionChange = () => {
      if (hasActiveWindowSelection()) {
        selectionWasActive = true;
        resetSwipe();
        return;
      }

      if (selectionWasActive) {
        selectionWasActive = false;
        selectionSuppressedUntilMs = Date.now() + SELECTION_COLLAPSE_DEBOUNCE_MS;
        resetSwipe();
      }
    };

    const handlePointerDown = (evt: PointerEvent) => {
      touchClaimed = false;
      if (
        !evt.isPrimary ||
        evt.pointerType !== 'touch' ||
        isPhoneBrowserEdgeSwipeStart(evt.clientX, isOysterunCapacitorIOS()) ||
        shouldIgnoreSwipeStart(evt.target) ||
        shouldSuppressForSelection()
      ) {
        resetSwipe();
        return;
      }
      swipeState = {
        pointerId: evt.pointerId,
        startX: evt.clientX,
        startY: evt.clientY,
        startTarget: evt.target as Element,
        fired: false,
      };
    };

    const handlePointerMove = (evt: PointerEvent) => {
      if (!swipeState || swipeState.pointerId !== evt.pointerId || swipeState.fired) return;
      if (touchClaimed || shouldSuppressForSelection()) {
        resetSwipe();
        return;
      }

      const deltaX = evt.clientX - swipeState.startX;
      const deltaY = evt.clientY - swipeState.startY;
      const controls = gestureRef.current;
      const action = phoneChatSwipeAction({
        deltaX,
        deltaY,
        sidebarOpen: controls.sidebarOpen,
        wide: controls.wide,
        back: controls.back,
      });
      if (action !== 'none') {
        swipeState.fired = true;
        suppressedClickTarget = swipeState.startTarget;
        suppressClicksUntilMs = Date.now() + SWIPE_CLICK_SUPPRESSION_MS;
        if (action === 'open') controls.onOpenSidebar();
        else if (action === 'close') controls.onCloseSidebar();
        else onBackRef.current();
      }
    };

    const handleClick = (evt: MouseEvent) => {
      const clickTarget = isElementTarget(evt.target) ? evt.target : undefined;
      const suppressedTarget = suppressedClickTarget;
      if (Date.now() >= suppressClicksUntilMs) {
        suppressedClickTarget = undefined;
        return;
      }
      if (
        !clickTarget ||
        !suppressedTarget ||
        (!clickTarget.contains(suppressedTarget) && !suppressedTarget.contains(clickTarget))
      ) {
        return;
      }
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      suppressedClickTarget = undefined;
      suppressClicksUntilMs = 0;
    };

    const listenerOptions: AddEventListenerOptions = {
      capture: true,
      passive: true,
    };

    window.addEventListener('pointerdown', handlePointerDown, listenerOptions);
    window.addEventListener('pointermove', handlePointerMove, listenerOptions);
    window.addEventListener('pointerup', resetSwipe, listenerOptions);
    window.addEventListener('pointercancel', resetSwipe, listenerOptions);
    window.addEventListener('click', handleClick, { capture: true });
    document.addEventListener('selectionchange', handleSelectionChange);

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, listenerOptions);
      window.removeEventListener('pointermove', handlePointerMove, listenerOptions);
      window.removeEventListener('pointerup', resetSwipe, listenerOptions);
      window.removeEventListener('pointercancel', resetSwipe, listenerOptions);
      window.removeEventListener('click', handleClick, { capture: true });
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [enabled]);
}
