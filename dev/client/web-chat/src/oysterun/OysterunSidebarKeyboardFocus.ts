// P489: the Chat sidebar draws keyboard focus only from this marker. WebKit does
// not treat a scripted focus as keyboard focus, so :focus-visible left the All
// Sessions, tag and Stopped rows without a ring after Cmd+Shift+E; Chrome keeps
// :focus-visible on a keyboard-focused row after it is clicked.
export const OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE = 'data-oysterun-sidebar-keyboard-focus';
// P421: controls outside the list (the header ☰ and its menu, the "Keyboard
// shortcuts" link, the shortcut table's ✕) take the same marker, so a tap or a
// scripted focus after a tap never draws their ring (WebKit counts a scripted
// focus as :focus-visible).
export const OYSTERUN_KEYBOARD_RING_ATTRIBUTE = 'data-oysterun-keyboard-ring';

const takesKeyboardRing = (element: Element | null | undefined): boolean =>
  Boolean(
    element?.hasAttribute?.('data-oysterun-sidebar-item') ||
      element?.hasAttribute?.(OYSTERUN_KEYBOARD_RING_ATTRIBUTE)
  );

export type OysterunSidebarKeyboardFocus = {
  // A sidebar key was handled: the sidebar is in keyboard use until the next press.
  fromKey: (target?: HTMLElement | null) => void;
  // Moves focus, with the marker while the sidebar is in keyboard use.
  focus: (element: HTMLElement | null | undefined) => void;
  // P485: marks the sidebar's place without focusing it (after a Cmd+P switch
  // the focus is in the composer; Cmd+Shift+E then lands on the marked row).
  markPosition: (element: HTMLElement | null | undefined) => void;
  // R1109 walk fix (P485 D2): ends a ring the focus is not on, for a focus move
  // that fires no focusin (the composer already had the focus).
  release: () => void;
  // Marks an item Tab reaches; clears the marker when focus leaves an item or a
  // pointer or touch press starts.
  install: () => () => void;
};

export function createOysterunSidebarKeyboardFocus(
  doc: Document = document
): OysterunSidebarKeyboardFocus {
  let keyboard = false;
  // One ring at a time: a marked place left behind by Cmd+P has no focus to lose.
  const clearMarks = (keep?: Element) => {
    doc.querySelectorAll(`[${OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE}]`).forEach((marked) => {
      if (marked !== keep) marked.removeAttribute(OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE);
    });
  };
  const place = (element: HTMLElement) => {
    clearMarks(element);
    element.setAttribute(OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE, 'true');
  };
  const mark = (element: HTMLElement | null | undefined) => {
    if (keyboard && element && takesKeyboardRing(element)) place(element);
  };
  return {
    fromKey(target) {
      keyboard = true;
      mark(target);
    },
    focus(element) {
      mark(element);
      element?.focus();
    },
    markPosition(element) {
      if (element?.hasAttribute('data-oysterun-sidebar-item')) place(element);
    },
    release() {
      const active = doc.activeElement as HTMLElement | null;
      clearMarks(active?.hasAttribute?.('data-oysterun-sidebar-item') ? active : undefined);
    },
    install() {
      const keyDown = (event: KeyboardEvent) => {
        // P421: Esc (closing the ☰ menu or the shortcut table hands focus back)
        // and ⌘/ / Ctrl+/ (opening the table) are keyboard use too.
        const shortcutTable = (event.metaKey || event.ctrlKey) && event.key === '/';
        if (event.key === 'Tab' || event.key === 'Escape' || shortcutTable) keyboard = true;
      };
      const markOnFocus = (event: FocusEvent) => {
        const target = event.target as HTMLElement | null;
        // R1109 walk fix (P485 D2): focus outside the sidebar items, such as the
        // composer after a Cmd+P switch, ends the sidebar ring. The current row
        // keeps its highlight, and Cmd+Shift+E lands on it and rings it again.
        if (!takesKeyboardRing(target)) clearMarks();
        else mark(target);
      };
      const clearOnBlur = (event: FocusEvent) => {
        // Leaving the window keeps the element active, and focus comes back to it.
        if (event.target === doc.activeElement) return;
        (event.target as Element | null)?.removeAttribute?.(OYSTERUN_SIDEBAR_KEYBOARD_FOCUS_ATTRIBUTE);
      };
      const leaveKeyboardFocus = () => {
        keyboard = false;
        clearMarks();
      };
      doc.addEventListener('keydown', keyDown, true);
      doc.addEventListener('focusin', markOnFocus, true);
      doc.addEventListener('focusout', clearOnBlur, true);
      doc.addEventListener('pointerdown', leaveKeyboardFocus, true);
      return () => {
        doc.removeEventListener('keydown', keyDown, true);
        doc.removeEventListener('focusin', markOnFocus, true);
        doc.removeEventListener('focusout', clearOnBlur, true);
        doc.removeEventListener('pointerdown', leaveKeyboardFocus, true);
      };
    },
  };
}

// The phone overlay focuses its first button when it opens, a task later. A
// focus already placed inside the drawer, such as the Cmd+Shift+E entry row
// two frames after opening, stays: whichever runs last, the entry row wins.
export function focusOysterunDrawerOnOpen(drawer: HTMLElement | null | undefined): void {
  if (!drawer || drawer.contains(drawer.ownerDocument.activeElement)) return;
  drawer.querySelector<HTMLElement>('button')?.focus();
}

// P485: a Cmd+P switch waits for ClientRoot to commit the chosen Session. The
// current Session settles at once (P241, no reload); a commit of any other
// Session than the source drops the wait, so a failed switch never steals focus later.
export function createOysterunPaletteSwitch() {
  let pending: { from: string; to: string } | undefined;
  return {
    select(to: string, from: string): boolean {
      if (to === from) {
        pending = undefined;
        return true;
      }
      pending = { from, to };
      return false;
    },
    committed(sessionId: string): boolean {
      if (!pending) return false;
      if (sessionId === pending.to) {
        pending = undefined;
        return true;
      }
      if (sessionId !== pending.from) pending = undefined;
      return false;
    },
  };
}

// P485: the sidebar shows the new Session (marked and scrolled into view; a
// closed sidebar stays closed) and the composer takes the focus without
// scrolling the chat (P358). The Chat may mount a few frames later.
export function settleOysterunPaletteSwitch({
  doc = document,
  sidebarOpen,
  entryItem,
  keyboardFocus,
  focusComposer,
  frame = (callback: () => void) => window.requestAnimationFrame(callback),
  frames = 30,
}: {
  doc?: Document;
  sidebarOpen: boolean;
  entryItem: HTMLElement | null | undefined;
  keyboardFocus: OysterunSidebarKeyboardFocus;
  focusComposer: (composer: HTMLElement) => void;
  frame?: (callback: () => void) => void;
  frames?: number;
}): void {
  if (sidebarOpen && entryItem) {
    keyboardFocus.markPosition(entryItem);
    entryItem.scrollIntoView({ block: 'nearest' });
  }
  // The ring ends once the composer has the focus (R1109 walk fix, Owner D2 "A").
  settleOysterunComposerFocus({
    doc,
    focusComposer: (composer) => {
      focusComposer(composer);
      keyboardFocus.release();
    },
    frame,
    frames,
  });
}

// P485's retrying focus path is also used after a successful sidebar Reference:
// closing the phone drawer can move focus while the composer remains mounted.
export function settleOysterunComposerFocus({
  doc = document,
  focusComposer,
  frame = (callback: () => void) => window.requestAnimationFrame(callback),
  frames = 30,
}: {
  doc?: Document;
  focusComposer: (composer: HTMLElement) => void;
  frame?: (callback: () => void) => void;
  frames?: number;
}): void {
  let left = frames;
  const attempt = () => {
    const composer = doc.querySelector<HTMLElement>('[data-editable-name="RoomInput"]');
    if (composer) focusComposer(composer);
    else if ((left -= 1) > 0) frame(attempt);
  };
  attempt();
}
