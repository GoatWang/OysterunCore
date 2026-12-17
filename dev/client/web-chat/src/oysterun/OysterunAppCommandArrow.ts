// P522: in the iOS App a hardware Cmd+Arrow is not passed to UIKit (MainViewController), because iOS 26 UIKit answers
// it with WebKit's legacy cursor-move call and WebKit stops the App. That UIKit command was what moved the caret, and
// the page never receives the Cmd+Arrow keydown (measured in the App), so MainViewController asks the page to move
// the caret instead: Cmd+Left/Right to the line start/end, Cmd+Up/Down to the text start/end, Shift extends, as on a
// Mac. Only in the App, only in the focused text field.
// W6D (ROUND_20261117 Owner walk): outside a text field, Cmd+Left goes back one page, as Cmd+Left does in a desktop
// browser. The App's web view has no browser back shortcut. Only within the App's own pages: on the first page
// nothing happens.
import { isOysterunIOSApp } from './device/OysterunDevice';
import { isOysterunTextField } from './OysterunKeyboardCloseScrollReset';

type Move = { direction: 'backward' | 'forward'; granularity: 'lineboundary' | 'documentboundary' };
const MOVES: Record<string, Move> = {
  ArrowLeft: { direction: 'backward', granularity: 'lineboundary' },
  ArrowRight: { direction: 'forward', granularity: 'lineboundary' },
  ArrowUp: { direction: 'backward', granularity: 'documentboundary' },
  ArrowDown: { direction: 'forward', granularity: 'documentboundary' },
};
export const OYSTERUN_APP_COMMAND_ARROW_GLOBAL = '__oysterunAppCommandArrow';

function moveInTextControl(field: HTMLInputElement | HTMLTextAreaElement, move: Move, extend: boolean): void {
  const value = field.value;
  const start = field.selectionStart ?? 0;
  const end = field.selectionEnd ?? start;
  const backward = move.direction === 'backward';
  const from = backward ? start : end;
  let to: number;
  if (move.granularity === 'documentboundary') to = backward ? 0 : value.length;
  else if (backward) to = value.lastIndexOf('\n', from - 1) + 1;
  else {
    const next = value.indexOf('\n', from);
    to = next === -1 ? value.length : next;
  }
  if (!extend) field.setSelectionRange(to, to);
  else if (backward) field.setSelectionRange(to, end, 'backward');
  else field.setSelectionRange(start, to, 'forward');
}

/** Move the caret of the focused text field for Cmd+<key>; false when there is nothing to move. */
export function moveOysterunCaretForCommandArrow(key: string, extend: boolean, win: Window = window): boolean {
  const move = MOVES[key];
  const target = win.document.activeElement;
  if (!move || !isOysterunTextField(target)) return false;
  if (/^(INPUT|TEXTAREA)$/.test(target!.tagName)) {
    moveInTextControl(target as HTMLInputElement | HTMLTextAreaElement, move, extend);
    return true;
  }
  const selection = win.getSelection() as (Selection & { modify?: (a: string, d: string, g: string) => void }) | null;
  if (!selection?.modify) return false;
  selection.modify(extend ? 'extend' : 'move', move.direction, move.granularity);
  return true;
}

/** Cmd+Left outside a text field: back one in-app page; false when there is no earlier in-app page. */
export function goBackForOysterunCommandArrow(key: string, extend: boolean, win: Window = window): boolean {
  if (key !== 'ArrowLeft' || extend || isOysterunTextField(win.document.activeElement)) return false;
  // React Router stores the position of the current entry in this document's history (0 = first page).
  const index = (win.history.state as { idx?: unknown } | null)?.idx;
  if (typeof index !== 'number' || index < 1) return false;
  win.history.back();
  return true;
}

export function installOysterunAppCommandArrow(win: Window = window, isApp = isOysterunIOSApp): () => void {
  if (!isApp()) return () => undefined;
  const target = win as unknown as Record<string, unknown>;
  target[OYSTERUN_APP_COMMAND_ARROW_GLOBAL] = (key: string, extend: boolean) =>
    isOysterunTextField(win.document.activeElement)
      ? moveOysterunCaretForCommandArrow(key, extend, win)
      : goBackForOysterunCommandArrow(key, extend, win);
  return () => {
    delete target[OYSTERUN_APP_COMMAND_ARROW_GLOBAL];
  };
}
