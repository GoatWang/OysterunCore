import {
  BaseRange,
  Editor,
  Node as SlateNode,
  Range as SlateRange,
  Text as SlateText,
  Transforms,
} from 'slate';
import { IS_ANDROID } from 'slate-dom';
import { ReactEditor } from 'slate-react';

export const OYSTERUN_P020_COMPOSITION_DELETION_ZWS = '\u200b';

type NavigatorIdentity = Pick<Navigator, 'maxTouchPoints' | 'platform' | 'userAgent'>;

export type OysterunCompositionSelectionResult =
  | 'not-focused'
  | 'current'
  | 'dom'
  | 'current-reasserted'
  | 'last-valid'
  | 'editor-end'
  | 'unresolved';

const clonePoint = (point: BaseRange['anchor']): BaseRange['anchor'] => ({
  path: [...point.path],
  offset: point.offset,
});

export const cloneOysterunSlateRange = (range: BaseRange): BaseRange => ({
  anchor: clonePoint(range.anchor),
  focus: clonePoint(range.focus),
});

const isValidSlatePoint = (editor: Editor, point: BaseRange['anchor']): boolean => {
  if (!SlateNode.has(editor, point.path)) return false;
  const node = SlateNode.get(editor, point.path);
  return SlateText.isText(node) && point.offset >= 0 && point.offset <= node.text.length;
};

export const isOysterunSlateRangeValid = (
  editor: Editor,
  range: BaseRange | null | undefined
): range is BaseRange => {
  if (!range || !SlateRange.isRange(range)) return false;
  return isValidSlatePoint(editor, range.anchor) && isValidSlatePoint(editor, range.focus);
};

export const isOysterunAppleWebKitIME = (
  identity: NavigatorIdentity = window.navigator
): boolean => {
  const { maxTouchPoints, platform, userAgent } = identity;
  const appleMobile =
    /iPad|iPhone|iPod/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
  const desktopSafari =
    /Macintosh/i.test(userAgent) &&
    /Safari/i.test(userAgent) &&
    !/Chrome|Chromium|CriOS|Edg|FxiOS|OPR/i.test(userAgent);
  return appleMobile || desktopSafari;
};

const isDOMText = (node: globalThis.Node | null): node is globalThis.Text => node?.nodeType === 3;

export const protectOysterunCompositionDeletion = (
  event: InputEvent,
  selection: Selection | null = window.getSelection()
): globalThis.Text | null => {
  if (event.inputType !== 'deleteCompositionText' || !selection || selection.rangeCount === 0) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const { endContainer, endOffset, startContainer, startOffset } = range;
  if (
    !isDOMText(startContainer) ||
    startContainer !== endContainer ||
    startOffset !== 0 ||
    endOffset !== startContainer.length ||
    !startContainer.parentElement
  ) {
    return null;
  }

  const { target } = event;
  if (target instanceof HTMLElement && !target.contains(startContainer.parentElement)) {
    return null;
  }

  const protectionNode = startContainer.ownerDocument.createTextNode(
    OYSTERUN_P020_COMPOSITION_DELETION_ZWS
  );
  startContainer.parentElement.insertBefore(protectionNode, startContainer);
  return protectionNode;
};

export const cleanupOysterunCompositionDeletion = (
  protectionNode: globalThis.Text | null | undefined
): void => {
  if (protectionNode?.parentNode) protectionNode.remove();
};

const getFocusedEditorElement = (editor: Editor): HTMLElement | null => {
  try {
    const editorElement = ReactEditor.toDOMNode(editor, editor);
    const { activeElement } = editorElement.ownerDocument;
    if (activeElement !== editorElement && !editorElement.contains(activeElement)) return null;
    return editorElement;
  } catch {
    return null;
  }
};

const getOysterunDOMSlateRange = (editor: Editor): BaseRange | null => {
  const editorElement = getFocusedEditorElement(editor);
  if (!editorElement) return null;

  const selection = editorElement.ownerDocument.getSelection();
  if (
    !selection ||
    selection.rangeCount === 0 ||
    !selection.anchorNode ||
    !selection.focusNode ||
    !ReactEditor.hasDOMNode(editor, selection.anchorNode, { editable: true }) ||
    !ReactEditor.hasDOMNode(editor, selection.focusNode, { editable: true })
  ) {
    return null;
  }

  const slateRange = ReactEditor.toSlateRange(editor, selection, {
    exactMatch: false,
    suppressThrow: true,
  });
  return isOysterunSlateRangeValid(editor, slateRange) ? slateRange : null;
};

const applyOysterunSlateSelection = (editor: Editor, range: BaseRange): void => {
  if (editor.selection) Transforms.deselect(editor);
  Transforms.select(editor, range);
};

/**
 * P525: Slate deletes at its own stored selection (slate-react ignores the browser's target range for delete input
 * types) and updates that selection only from `selectionchange`. After an iOS space-bar trackpad caret move the last
 * `selectionchange` can be missing, so Backspace deleted at a position from during the drag. Before a delete, take the
 * browser's actual caret when it differs. Cuts and drags (deleteBy*) already use the target range; composition
 * deletes belong to the IME.
 */
export const resyncOysterunSelectionBeforeDelete = (
  editor: Editor,
  event: Pick<InputEvent, 'inputType'>,
  android: boolean = IS_ANDROID
): boolean => {
  // P598 Verifier F1: on Android Slate's input manager already reads the browser's caret and target range for every
  // input. Gboard replaces a word it corrects (an unknown word such as "oysterun" + space) by first deleting the whole
  // word; selecting here, inside that pending Android input, left the page with no caret, so Gboard's insert of the
  // corrected word was lost, the word vanished and the composer lost focus.
  if (android) return false;
  const type = event.inputType || '';
  if (!type.startsWith('delete') || type.startsWith('deleteBy') || type === 'deleteCompositionText') {
    return false;
  }
  if (ReactEditor.isComposing(editor)) return false;
  const domRange = getOysterunDOMSlateRange(editor);
  if (!domRange) return false;
  if (editor.selection && SlateRange.equals(editor.selection, domRange)) return false;
  Transforms.select(editor, domRange);
  return true;
};

export const reconcileOysterunCompositionSelection = (
  editor: Editor,
  lastValidSelection: BaseRange | null
): OysterunCompositionSelectionResult => {
  if (!getFocusedEditorElement(editor)) return 'not-focused';

  const currentSelection = isOysterunSlateRangeValid(editor, editor.selection)
    ? cloneOysterunSlateRange(editor.selection)
    : null;
  const domSelection = getOysterunDOMSlateRange(editor);

  if (currentSelection && domSelection && SlateRange.equals(currentSelection, domSelection)) {
    return 'current';
  }

  if (domSelection) {
    applyOysterunSlateSelection(editor, domSelection);
    return 'dom';
  }

  if (currentSelection) {
    applyOysterunSlateSelection(editor, currentSelection);
    return 'current-reasserted';
  }

  if (isOysterunSlateRangeValid(editor, lastValidSelection)) {
    applyOysterunSlateSelection(editor, lastValidSelection);
    return 'last-valid';
  }

  try {
    const end = Editor.end(editor, []);
    applyOysterunSlateSelection(editor, { anchor: end, focus: end });
    return 'editor-end';
  } catch {
    return 'unresolved';
  }
};
