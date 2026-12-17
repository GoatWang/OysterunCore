import { isOysterunIOSApp, revealOysterunComposer } from './device/OysterunDevice';

// P677 (Owner 2026-11-26): in the iPhone App the keyboard, or the ∧∨✓ bar alone with a Bluetooth keyboard, covers the
// chat composer when the page focused it by itself rather than a finger tap (voice stop, Refer Message, reply, Explorer
// insert path, shortcuts, Session switch). The App's keyboard plugin moves it above the keyboard; the page only says
// where the composer ends and, for a focus while the keyboard is already shown, asks once. The page also brings the
// caret into the composer's own scroll area (walk C23: after Refer Message the draft stayed below it).

const COMPOSER_SELECTOR = '[data-editable-name="RoomInput"]';
const FRAME_SELECTOR = '[data-oysterun-editor-frame]';
const SCROLL_SELECTOR = '[data-oysterun-editor-scroll]';
const FLOATING_LAYER_SELECTOR = '[data-testid="oysterun-routec-floating-composer"]';
const FLOATING_GAP_SELECTOR = '[data-testid="oysterun-routec-floating-composer-gap"]';
const ROOM_ROOT_SELECTOR = '[data-oysterun-room-id]';
const KEYBOARD_LIFT_CSS_VAR = '--oysterun-composer-keyboard-lift';
// Matches FloatingComposerGap's focused base height in RoomViewFloatingComposer.css.ts.
const FOCUSED_BASE_GAP_PX = 10;
const MAX_KEYBOARD_LIFT_PX = 600;
// A focus this soon after a touch on the page comes from that touch; iOS moves the composer itself then.
export const OYSTERUN_COMPOSER_TOUCH_FOCUS_MS = 800;
// Mid-transition and final settle checks: FloatingComposerGap transitions over 250 ms and iOS 26's floating
// hardware-keyboard accessory pill settles around 350–400 ms on physical iPhone.
export const OYSTERUN_COMPOSER_KEYBOARD_MID_SETTLE_MS = 200;
export const OYSTERUN_COMPOSER_KEYBOARD_SETTLE_MS = 500;

export type OysterunComposerRevealMetrics = {
  bottom: number;
  left: number;
  right: number;
  lift: number;
  gen: number;
};

type RevealWindow = Window & {
  __oysterunComposerRevealBottom?: () => number | null;
  __oysterunComposerRevealMetrics?: () => OysterunComposerRevealMetrics | null;
  __oysterunSetComposerKeyboardLift?: (px: number, expectedGen?: number) => boolean;
};

export function getOysterunComposerKeyboardLift(doc: Document = document): number {
  const raw = doc.documentElement?.style?.getPropertyValue?.(KEYBOARD_LIFT_CSS_VAR) ?? '';
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function setOysterunComposerKeyboardLift(px: number, doc: Document = document): void {
  const style = doc.documentElement?.style;
  if (!style) return;
  const clamped = Number.isFinite(px) ? Math.min(MAX_KEYBOARD_LIFT_PX, Math.max(0, Math.round(px))) : 0;
  if (clamped <= 0) {
    style.removeProperty(KEYBOARD_LIFT_CSS_VAR);
  } else {
    style.setProperty(KEYBOARD_LIFT_CSS_VAR, `${clamped}px`);
  }
}

function getComposerRoomKey(composer: Element, doc: Document): string {
  const roomId = composer.closest(ROOM_ROOT_SELECTOR)?.getAttribute('data-oysterun-room-id') ?? '';
  const path = doc.defaultView?.location?.pathname ?? '';
  return `${roomId}|${path}`;
}

/**
 * Settled bottom edge of the chat composer's frame in document points while the composer has the focus, else null.
 * The App compares it with the web view's own scroll position: once the App has scrolled the page, the frame's
 * viewport edge moves with it, its document edge does not. When FloatingComposerGap is mid-transition (250 ms from
 * safe-area + 10 px to 10 px + lift), project the frame bottom to the gap's target height so native computes the exact
 * final overlap in one step without dipping or overshooting.
 */
export function oysterunComposerRevealBottom(doc: Document = document): number | null {
  const active = doc.activeElement;
  if (!active || !active.matches(COMPOSER_SELECTOR)) return null;
  const frame = active.closest(FRAME_SELECTOR) ?? active;
  const docBottom = frame.getBoundingClientRect().bottom + (doc.defaultView?.scrollY ?? 0);
  const gap = active.closest(FLOATING_LAYER_SELECTOR)?.querySelector(FLOATING_GAP_SELECTOR);
  if (gap) {
    const gapHeight = gap.getBoundingClientRect().height;
    if (Number.isFinite(gapHeight) && gapHeight > 0) {
      const targetGap = FOCUSED_BASE_GAP_PX + getOysterunComposerKeyboardLift(doc);
      return docBottom + (gapHeight - targetGap);
    }
  }
  return docBottom;
}

export function oysterunComposerRevealMetrics(
  doc: Document = document,
  gen = 0
): OysterunComposerRevealMetrics | null {
  const active = doc.activeElement;
  if (!active || !active.matches(COMPOSER_SELECTOR)) return null;
  const bottom = oysterunComposerRevealBottom(doc);
  if (bottom === null) return null;
  const frame = active.closest(FRAME_SELECTOR) ?? active;
  const rect = frame.getBoundingClientRect();
  const width = doc.defaultView?.innerWidth ?? 0;
  const left = Number.isFinite(rect.left) ? rect.left : 0;
  const right = Number.isFinite(rect.right) && rect.right > left ? rect.right : width;
  return { bottom, left, right, lift: getOysterunComposerKeyboardLift(doc), gen };
}

/**
 * The composer's text scrolls inside its own area (at most half the screen). A focus the page gives by itself does not
 * bring the caret into that area: after Refer Message puts a long reference above the draft, the caret and the draft
 * stay below the area's visible bottom. Scroll the area, never the page, so the caret is visible together with the
 * text after it when that fits, else with the caret on the area's last line: the frame's bottom is the part kept above
 * the keyboard. Returns whether it scrolled.
 */
export function revealOysterunComposerCaret(doc: Document = document): boolean {
  const active = doc.activeElement;
  if (!active || !active.matches(COMPOSER_SELECTOR)) return false;
  const area = active.closest(SCROLL_SELECTOR);
  const selection = doc.getSelection();
  const node = selection?.focusNode;
  if (!area || !selection || !node || !active.contains(node)) return false;
  const range = doc.createRange();
  range.setStart(node, selection.focusOffset);
  let caret = range.getBoundingClientRect();
  // An empty line has no caret box; its line element has.
  const line = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!caret.height && line) caret = line.getBoundingClientRect();
  const view = area.getBoundingClientRect();
  if (caret.top >= view.top && caret.bottom <= view.bottom) return false;
  const caretTop = caret.top - view.top + area.scrollTop;
  const caretBottom = caret.bottom - view.top + area.scrollTop;
  area.scrollTop =
    area.scrollHeight - caretTop <= area.clientHeight
      ? area.scrollHeight - area.clientHeight
      : caretBottom - area.clientHeight;
  return true;
}

export function installOysterunComposerReveal(
  win: Window = window,
  reveal: () => Promise<void> = revealOysterunComposer,
  now: () => number = Date.now
): void {
  const revealWindow: RevealWindow = win;
  let cancelPendingReveal = () => {};
  let lastTouch = Number.NEGATIVE_INFINITY;
  let lastTouchInComposer = false;
  let focusGeneration = 0;
  let focusedComposer: Element | null = null;
  let focusedRoomKey = '';
  let lifecycleObserver: MutationObserver | null = null;

  const stopLifecycleObserver = () => {
    lifecycleObserver?.disconnect();
    lifecycleObserver = null;
  };

  const invalidateFocusAndClearLift = () => {
    cancelPendingReveal();
    stopLifecycleObserver();
    focusedComposer = null;
    focusedRoomKey = '';
    focusGeneration += 1;
    setOysterunComposerKeyboardLift(0, win.document);
  };

  const isTrackedFocusStillCurrent = (): boolean => {
    if (!focusedComposer || !focusedComposer.isConnected) return false;
    if (win.document.activeElement !== focusedComposer) return false;
    if (getComposerRoomKey(focusedComposer, win.document) !== focusedRoomKey) return false;
    return true;
  };

  const trackFocusedComposer = (composer: Element) => {
    stopLifecycleObserver();
    focusedComposer = composer;
    focusedRoomKey = getComposerRoomKey(composer, win.document);
    focusGeneration += 1;
    const ObserverCtor = win.MutationObserver;
    const observeTarget = win.document.body ?? win.document.documentElement;
    if (typeof ObserverCtor === 'function' && observeTarget) {
      lifecycleObserver = new ObserverCtor(() => {
        if (!isTrackedFocusStillCurrent()) {
          invalidateFocusAndClearLift();
        }
      });
      lifecycleObserver.observe(observeTarget, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-oysterun-room-id'],
      });
    }
  };

  revealWindow.__oysterunComposerRevealBottom = () => oysterunComposerRevealBottom(win.document);
  revealWindow.__oysterunComposerRevealMetrics = () => {
    const active = win.document.activeElement;
    if (!active || !active.matches(COMPOSER_SELECTOR)) {
      if (focusedComposer !== null || getOysterunComposerKeyboardLift(win.document) > 0) {
        invalidateFocusAndClearLift();
      }
      return null;
    }
    if (
      focusedComposer !== active ||
      getComposerRoomKey(active, win.document) !== focusedRoomKey
    ) {
      setOysterunComposerKeyboardLift(0, win.document);
      trackFocusedComposer(active);
    }
    return oysterunComposerRevealMetrics(win.document, focusGeneration);
  };
  revealWindow.__oysterunSetComposerKeyboardLift = (px: number, expectedGen?: number) => {
    const clear = !Number.isFinite(px) || px <= 0;
    if (clear) {
      // While a focus is active, only clear when expectedGen matches that exact focus generation;
      // a stale zero from an earlier focus/Session or an untagged clear must not erase a newer lift.
      if (isTrackedFocusStillCurrent()) {
        if (typeof expectedGen !== 'number' || expectedGen !== focusGeneration) {
          return false;
        }
        setOysterunComposerKeyboardLift(0, win.document);
        return true;
      }
      // Genuinely unfocused, detached, or switched Session: always allow clearing any residual lift.
      if (focusedComposer !== null || getOysterunComposerKeyboardLift(win.document) > 0) {
        invalidateFocusAndClearLift();
      } else {
        setOysterunComposerKeyboardLift(0, win.document);
      }
      return true;
    }
    // Reject delayed or untagged native writes unless they still match the exact focused composer,
    // Session/room, and focus generation that supplied the metrics.
    if (typeof expectedGen !== 'number' || expectedGen !== focusGeneration || !isTrackedFocusStillCurrent()) {
      if (!isTrackedFocusStillCurrent()) {
        invalidateFocusAndClearLift();
      }
      return false;
    }
    setOysterunComposerKeyboardLift(px, win.document);
    return true;
  };

  const touched = (event: Event) => {
    cancelPendingReveal();
    lastTouch = now();
    lastTouchInComposer = Boolean((event.target as Element | null)?.closest?.(FRAME_SELECTOR));
    if (lastTouchInComposer && !win.document.activeElement?.matches?.(COMPOSER_SELECTOR)) {
      invalidateFocusAndClearLift();
    }
  };
  win.document.addEventListener('touchstart', touched, true);
  win.document.addEventListener('pointerdown', touched, true);
  win.addEventListener('popstate', () => {
    if (focusedComposer && !isTrackedFocusStillCurrent()) {
      invalidateFocusAndClearLift();
    }
  });
  win.document.addEventListener(
    'focusout',
    (event) => {
      if (!(event.target as Element | null)?.matches?.(COMPOSER_SELECTOR)) return;
      if ((event as FocusEvent).relatedTarget === event.target) return;
      invalidateFocusAndClearLift();
    },
    true
  );
  win.document.addEventListener(
    'focusin',
    (event) => {
      invalidateFocusAndClearLift();
      const target = event.target as Element | null;
      if (!target?.matches?.(COMPOSER_SELECTOR)) return;
      trackFocusedComposer(target);
      const touch = now() - lastTouch < OYSTERUN_COMPOSER_TOUCH_FOCUS_MS;
      // A finger on the composer placed the caret where it touched; nothing to do.
      if (touch && lastTouchInComposer) return;
      const composer = target;
      const gen = focusGeneration;
      const measure = () => {
        if (gen !== focusGeneration || win.document.activeElement !== composer) return;
        revealOysterunComposerCaret(win.document);
        reveal().catch(() => undefined);
      };
      win.requestAnimationFrame(measure);
      // Accessory-only focus can finish laying out without a viewport resize, and on a real iPhone the floating ∧∨✓
      // pill finishes sliding in at ~350–400 ms while FloatingComposerGap transitions over 250 ms.
      const viewport = win.visualViewport;
      const resized = () => win.requestAnimationFrame(measure);
      viewport?.addEventListener('resize', resized, { once: true });
      const midTimer = win.setTimeout(measure, OYSTERUN_COMPOSER_KEYBOARD_MID_SETTLE_MS);
      const timer = win.setTimeout(() => {
        viewport?.removeEventListener('resize', resized);
        measure();
      }, OYSTERUN_COMPOSER_KEYBOARD_SETTLE_MS);
      cancelPendingReveal = () => {
        viewport?.removeEventListener('resize', resized);
        win.clearTimeout(midTimer);
        win.clearTimeout(timer);
      };
    },
    true
  );
}

export function installOysterunComposerRevealInApp(): void {
  if (isOysterunIOSApp()) installOysterunComposerReveal();
}
