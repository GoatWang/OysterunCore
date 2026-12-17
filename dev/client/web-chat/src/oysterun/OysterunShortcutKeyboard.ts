type OysterunShortcutEventLike = {
  readonly altKey: boolean;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly defaultPrevented: boolean;
  readonly isComposing: boolean;
  readonly key: string;
  readonly keyCode: number;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly shiftKey: boolean;
  readonly target: EventTarget | null;
};

type OysterunCompositionKeyEventLike = {
  readonly key: string;
  readonly keyCode?: number;
  readonly timeStamp: number;
};

type TextControlTarget = EventTarget & {
  blur: () => void;
  matches: (selector: string) => boolean;
  ownerDocument: Document;
};

const TEXT_CONTROL_SELECTOR =
  'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"], [role="textbox"]';
const ESCAPE_BLUR_TARGET_SELECTOR = `${TEXT_CONTROL_SELECTOR}, [data-oysterun-message-focusable="true"]`;

const isTextControlTarget = (target: EventTarget | null): target is TextControlTarget =>
  !!target &&
  typeof (target as TextControlTarget).matches === 'function' &&
  typeof (target as TextControlTarget).blur === 'function' &&
  (target as TextControlTarget).matches(ESCAPE_BLUR_TARGET_SELECTOR);

// P623 (Owner 2026-11-21): an Escape the input method owns closes its candidate window or ends the composition and
// leaves the text control focused. Real macOS Zhuyin, Chrome and Safari: Escape with the candidate window open arrives
// with isComposing and keyCode 229; an Escape that ends the composition is dispatched again after compositionend as an
// ordinary keydown (keyCode 27) that keeps the time the key was pressed, before compositionend: a few milliseconds
// earlier on an idle Mac, 273 ms earlier in Safari under load (P623 Engineer check, 2026-11-22). A keydown pressed
// before compositionend reaches the page after it only as that re-dispatch, so the window is open-ended backwards.
// P672: the Enter after a composition uses the same window (createOysterunPostCompositionEnterGuard).
const OYSTERUN_POST_COMPOSITION_KEY_MS = 100;

export const isOysterunInputMethodEscape = (
  event: Pick<OysterunShortcutEventLike, 'isComposing' | 'keyCode'> & { readonly timeStamp: number },
  compositionEndedAt: number | undefined
): boolean =>
  event.isComposing ||
  event.keyCode === 229 ||
  (compositionEndedAt !== undefined &&
    event.timeStamp - compositionEndedAt < OYSTERUN_POST_COMPOSITION_KEY_MS);

export const blurOysterunFocusedTextControlOnEscape = (
  event: Pick<
    OysterunShortcutEventLike,
    'altKey' | 'ctrlKey' | 'defaultPrevented' | 'key' | 'metaKey' | 'shiftKey' | 'target'
  >
): boolean => {
  if (
    event.key !== 'Escape' ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !isTextControlTarget(event.target) ||
    event.target.ownerDocument.activeElement !== event.target
  ) {
    return false;
  }
  event.target.blur();
  return true;
};

export const shouldIgnoreOysterunShortcutEvent = (
  event: Pick<
    OysterunShortcutEventLike,
    'ctrlKey' | 'isComposing' | 'keyCode' | 'metaKey' | 'repeat'
  >
): boolean =>
  event.repeat || event.isComposing || (event.keyCode === 229 && !event.metaKey && !event.ctrlKey);

export const getOysterunShortcutKey = (
  event: Pick<OysterunShortcutEventLike, 'code' | 'key' | 'keyCode'>
): string => {
  const key = event.key.toLocaleLowerCase();
  const safariProcessKey = event.keyCode === 229 || key === 'process' || key === 'unidentified';
  if (safariProcessKey && /^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase();
  if ((safariProcessKey || key === 'dead') && event.code === 'Backquote') return '`';
  return key;
};

export const isOysterunComposerFocusShortcut = (
  event: Pick<OysterunShortcutEventLike, 'altKey' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
): boolean =>
  event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.code === 'Backquote';

// Empty: no text, only Slate's placeholder.
const isOysterunComposerEmpty = (composer: HTMLElement): boolean =>
  !(composer.textContent ?? '').replace(/\uFEFF/g, '').trim() ||
  composer.querySelector('[data-slate-placeholder="true"]') !== null;

export const focusOysterunComposerElement = (composer: HTMLElement): boolean => {
  const { ownerDocument } = composer;
  // P510 (Owner 2026-11-12): on a phone (coarse pointer) the keyboard focus (Ctrl+`, Cmd+P) puts the caret at the end
  // of a composer that holds text; an empty composer (placeholder) keeps the rule below. The page is not moved. The
  // caret is placed before the focus: moved inside the focused field, iOS reveals it at once (a jump).
  const phone = ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)').matches ?? false;
  // P549 (Release HP B21): elsewhere a caret the user left in the composer stays; without one (a draft restored after a
  // reload) focusing would put it at the start, so it goes to the end, after a Refer reference (P417 order).
  const current = ownerDocument.getSelection();
  const caretInComposer = Boolean(current?.anchorNode && composer.contains(current.anchorNode));
  const caretToEnd = (phone || !caretInComposer) && !isOysterunComposerEmpty(composer);
  if (caretToEnd) {
    const before = ownerDocument.getSelection();
    if (before) {
      const end = ownerDocument.createRange();
      end.selectNodeContents(composer);
      end.collapse(false);
      before.removeAllRanges();
      before.addRange(end);
    }
  }
  composer.focus({ preventScroll: true });
  if (ownerDocument.activeElement !== composer) return false;

  const selection = ownerDocument.getSelection();
  if (!selection || (selection.anchorNode && composer.contains(selection.anchorNode))) return true;

  const range = ownerDocument.createRange();
  range.selectNodeContents(composer);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
};

export type OysterunPostCompositionEnterGuard = {
  consume: (event: OysterunCompositionKeyEventLike) => boolean;
  markComposingKeyDown: (event: Pick<OysterunCompositionKeyEventLike, 'key'>) => void;
  record: (timeStamp: number) => void;
  reset: () => void;
};

export const createOysterunPostCompositionEnterGuard = (
  thresholdMs = OYSTERUN_POST_COMPOSITION_KEY_MS
): OysterunPostCompositionEnterGuard => {
  let compositionEndedAt: number | undefined;

  return {
    reset: () => {
      compositionEndedAt = undefined;
    },
    // Real Safari with Zhuyin can emit another keydown for the same physical Enter after
    // compositionend. Seeing Enter while composition is active therefore does not prove that
    // the candidate-confirming key was already handled safely.
    markComposingKeyDown: () => undefined,
    record: (timeStamp) => {
      compositionEndedAt = timeStamp;
    },
    consume: (event) => {
      if (compositionEndedAt === undefined) return false;
      const endedAt = compositionEndedAt;
      compositionEndedAt = undefined;
      if (event.key !== 'Enter') return false;
      // Shipping WebKit can dispatch the Zhuyin candidate-confirming keydown after compositionend while retaining
      // the earlier time the key was pressed, so the window is open-ended backwards (as for Escape, P623).
      // P672 (Owner 2026-11-24): a tap on the iPhone candidate bar ends the composition with no key at all, and the
      // Return the user presses next is a new key: on the real iPhone it arrived 0.35 s later and was swallowed by the
      // former 500 ms / keyCode 229 window. Only a key pressed before compositionend, or within thresholdMs after
      // it, belongs to the composition.
      return event.timeStamp - endedAt < thresholdMs;
    },
  };
};
