import type { Range } from 'slate';
import { ReactEditor } from 'slate-react';
import { isOysterunNativeApp, isOysterunTouchPlatform } from './device/OysterunDevice';
import { revealOysterunComposerCaret } from './OysterunComposerReveal';

// P767: mobile Safari opens the software keyboard and activates the visible caret only when focus
// runs synchronously inside a user tap, or transfers directly from an already-focused text control.
// Voice Stop awaits async recording stop and transcription while the composer is readOnly; holding
// keyboard activation with a stand-in textarea inside the Stop tap lets focus transfer into the
// composer once the transcript commits, without changing the native App path.
export const COMPOSER_KEYBOARD_STAND_IN_ATTRIBUTE = 'data-oysterun-composer-keyboard-stand-in';

export function isOysterunTouchWebBrowser(): boolean {
  return !isOysterunNativeApp() && isOysterunTouchPlatform();
}

type StandInOwner = { current: HTMLTextAreaElement | null };

export function releaseComposerKeyboardStandIn(owner: StandInOwner): void {
  owner.current?.remove();
  owner.current = null;
}

const COMPOSER_FRAME_SELECTOR = '[data-oysterun-editor-frame]';

export function holdKeyboardForComposer(owner: StandInOwner, anchor: HTMLElement | null): void {
  if (!anchor || !isOysterunTouchWebBrowser()) return;
  releaseComposerKeyboardStandIn(owner);
  // WF-WEB W4: the stand-in sits at the end of the composer frame, out of layout, so the focus that opens the
  // keyboard makes iOS Safari scroll the composer (showing Transcribing) above the keyboard, as the composer's own
  // focus does. Safari reveals a focused field only when it is not fully transparent and not a 1px box: a fixed
  // opacity:0 1px field on the body left the composer behind the keyboard until the transcript arrived. The field
  // is one 16px line with transparent text, background and caret instead.
  const frame = anchor.closest(COMPOSER_FRAME_SELECTOR);
  if (!frame) return;
  const doc = anchor.ownerDocument;
  const field = doc.createElement('textarea');
  field.setAttribute(COMPOSER_KEYBOARD_STAND_IN_ATTRIBUTE, 'true');
  field.setAttribute('aria-hidden', 'true');
  field.tabIndex = -1;
  // 16px font-size so iOS does not zoom into the stand-in field.
  field.style.cssText =
    'position:absolute;width:16px;height:24px;margin:0;border:0;padding:0;font-size:16px;color:transparent;' +
    'background:transparent;caret-color:transparent;appearance:none;outline:none;resize:none;overflow:hidden;pointer-events:none;';
  field.addEventListener('beforeinput', (event) => {
    event.preventDefault();
  });
  field.addEventListener('input', () => {
    field.value = '';
  });
  field.addEventListener('blur', () => field.remove());
  frame.appendChild(field);
  owner.current = field;
  field.focus();
  if (doc.activeElement !== field) field.remove();
}

export function syncOysterunComposerDOMSelection(
  editor: ReactEditor,
  selection: Range | null | undefined,
  doc: Document = document
): boolean {
  if (!selection) return false;
  try {
    const domSelection = doc.getSelection();
    if (!domSelection) return false;
    const domRange = ReactEditor.toDOMRange(editor, selection);
    domSelection.removeAllRanges();
    domSelection.addRange(domRange);
    return true;
  } catch {
    return false;
  }
}

export function focusOysterunComposerForTouchWeb(
  editor: ReactEditor,
  selection?: Range | null,
  doc: Document = document
): boolean {
  try {
    const node = ReactEditor.toDOMNode(editor, editor);
    if (!node || !node.isConnected) return false;
    node.focus();
    const targetSelection = selection ?? editor.selection;
    syncOysterunComposerDOMSelection(editor, targetSelection, doc);
    revealOysterunComposerCaret(doc);
    return doc.activeElement === node;
  } catch {
    return false;
  }
}
