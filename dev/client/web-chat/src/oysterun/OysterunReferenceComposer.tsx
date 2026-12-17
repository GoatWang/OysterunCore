import React, { createContext, useContext, useMemo, useRef, useEffect } from 'react';
import { Editor, Range, Transforms } from 'slate';
import { ReactEditor } from 'slate-react';
import { HistoryEditor } from 'slate-history';
import type { Descendant, Node } from 'slate';
import { isOysterunAndroidApp } from './device/OysterunDevice';
import {
  focusOysterunComposerForTouchWeb,
  isOysterunTouchWebBrowser,
  syncOysterunComposerDOMSelection,
} from './OysterunComposerKeyboardHandoff';
import { revealOysterunComposerCaret } from './OysterunComposerReveal';
import { insertOysterunComposerText } from './OysterunComposerInsertion';

type ReferenceComposerInsertOptions = { beforeFocus?: () => void };
type ReferenceComposer = {
  capture: () => void;
  insert: (text: string, options?: ReferenceComposerInsertOptions) => void;
};
const Context = createContext<ReferenceComposer | undefined>(undefined);
export const useReferenceComposer = () => useContext(Context);
export function validReferenceSelection(
  editor: Editor,
  selection: Range | null | undefined
): selection is Range {
  try {
    return Boolean(
      selection &&
        Editor.hasPath(editor, selection.anchor.path) &&
        Editor.hasPath(editor, selection.focus.path) &&
        selection.anchor.offset >= 0 &&
        selection.focus.offset >= 0 &&
        selection.anchor.offset <= Editor.string(editor, selection.anchor.path).length &&
        selection.focus.offset <= Editor.string(editor, selection.focus.path).length
    );
  } catch {
    return false;
  }
}
/** Plain editable Markdown, no chip/JSON node and no send side effect. */
export function insertMessageReference(editor: Editor, text: string): void {
  const children = JSON.parse(JSON.stringify(editor.children)) as Descendant[];
  const selection = editor.selection && (JSON.parse(JSON.stringify(editor.selection)) as Range);
  const operations = [...editor.operations];
  const history = (editor as Editor & { history?: unknown }).history;
  const priorHistory = history && JSON.parse(JSON.stringify(history));
  try {
    const target = Editor.start(editor, []);
    const insert = () =>
      Editor.withoutNormalizing(editor, () => {
        Transforms.select(editor, target);
        insertOysterunComposerText(editor, text);
        const caret = editor.selection!;
        Transforms.select(editor, caret);
      });
    if (HistoryEditor.isHistoryEditor(editor)) {
      // P523: the reference is its own undo step. Without a new batch Slate merged it into the previous step (the
      // typed or restored draft), so one Undo also removed the draft. Undo returns the caret to where it was.
      HistoryEditor.withNewBatch(editor, insert);
      const batch = editor.history.undos.at(-1);
      if (batch) batch.selectionBefore = selection ?? null;
    } else insert();
  } catch (err) {
    editor.children = children;
    editor.selection = selection ?? null;
    editor.operations = operations;
    if (priorHistory) (editor as Editor & { history?: unknown }).history = priorHistory;
    editor.onChange();
    throw err;
  }
}
// Android WebView can focus a contenteditable after a menu tap without opening the IME.
function showReferenceKeyboard(node: HTMLElement) {
  const keyboard = (navigator as Navigator & { virtualKeyboard?: { show(): void } }).virtualKeyboard;
  if (typeof keyboard?.show !== 'function' || document.activeElement !== node) return;

  const policy = node.getAttribute('virtualkeyboardpolicy');
  const reveal = () => {
    if (document.activeElement === node) revealOysterunComposerCaret();
  };
  node.setAttribute('virtualkeyboardpolicy', 'manual');
  try {
    keyboard.show();
  } finally {
    requestAnimationFrame(() => {
      if (policy === null) node.removeAttribute('virtualkeyboardpolicy');
      else node.setAttribute('virtualkeyboardpolicy', policy);
      reveal();
    });
  }
  // Keep the insertion point visible as the IME resizes the viewport.
  const viewport = window.visualViewport;
  const resized = () => requestAnimationFrame(reveal);
  viewport?.addEventListener('resize', resized);
  window.setTimeout(() => viewport?.removeEventListener('resize', resized), 600);
}

export function ReferenceComposerProvider({
  editor,
  children,
}: {
  editor: Editor;
  children: React.ReactNode;
}) {
  const retained = useRef<Range | null>(null);
  const frame = useRef<number>();
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [editor]
  );
  const value = useMemo(
    () => ({
      capture() {
        if (validReferenceSelection(editor, editor.selection))
          retained.current = JSON.parse(JSON.stringify(editor.selection));
      },
      insert(text: string, options?: ReferenceComposerInsertOptions) {
        insertMessageReference(editor, text);
        retained.current = editor.selection;
        options?.beforeFocus?.();
        const touchWeb = isOysterunTouchWebBrowser();
        if (touchWeb) {
          focusOysterunComposerForTouchWeb(editor as ReactEditor, retained.current);
        } else {
          try {
            ReactEditor.focus(editor as ReactEditor);
          } catch {
            /* a detached composer still retains the draft */
          }
        }
        if (frame.current !== undefined) cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
          const node = ReactEditor.toDOMNode(editor as ReactEditor, editor as unknown as Node);
          if (!node.isConnected) return;
          if (touchWeb) {
            if (document.activeElement !== node) return;
            syncOysterunComposerDOMSelection(editor as ReactEditor, retained.current ?? editor.selection);
            revealOysterunComposerCaret();
            return;
          }
          ReactEditor.focus(editor as ReactEditor);
          if (!isOysterunAndroidApp()) return;
          if (document.activeElement === node) showReferenceKeyboard(node);
          else frame.current = requestAnimationFrame(() => showReferenceKeyboard(node));
        });
      },
    }),
    [editor]
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
