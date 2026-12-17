import type { Editor } from 'slate';

export type ComposerDOMLifecycle = {
  revision: number;
  roomId: string;
  editor: Editor;
  editable: HTMLDivElement | null;
  active: boolean;
};

const getEditableActiveElement = (editable: HTMLDivElement): Element | null => {
  const root = editable.getRootNode();
  if ('activeElement' in root) return root.activeElement as Element | null;
  return editable.ownerDocument.activeElement;
};

export const isComposerEditableConnected = (editable: HTMLDivElement | null): boolean => {
  if (!editable?.isConnected) return false;
  const root = editable.getRootNode();
  if (root === editable.ownerDocument) return true;
  return 'host' in root && root.host instanceof Element && root.host.isConnected;
};

export const isCurrentComposerDOMLifecycle = (
  current: ComposerDOMLifecycle,
  expected: ComposerDOMLifecycle
): boolean =>
  current === expected &&
  current.active &&
  current.editor === expected.editor &&
  current.roomId === expected.roomId &&
  isComposerEditableConnected(current.editable);

export type ReleaseComposerFocusOptions = {
  current: ComposerDOMLifecycle;
  expected: ComposerDOMLifecycle;
  isFocused: (editor: Editor) => boolean;
  blur: (editor: Editor) => void;
};

export const releaseCurrentComposerFocus = ({
  current,
  expected,
  isFocused,
  blur,
}: ReleaseComposerFocusOptions): boolean => {
  if (!isCurrentComposerDOMLifecycle(current, expected)) return false;
  const { editable, editor } = expected;
  if (!editable || getEditableActiveElement(editable) !== editable || !isFocused(editor)) {
    return false;
  }
  blur(editor);
  return true;
};
