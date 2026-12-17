import { Range, Transforms } from 'slate';
import type { Editor } from 'slate';

/** Whole-prompt Oysterun insertions leave the caret at a fresh prompt line. */
export const OYSTERUN_COMPOSER_INSERTION_NEWLINE = '\n';

export function formatOysterunComposerInsertion(text: string): string {
  return `${text.replace(/\n+$/, '')}${OYSTERUN_COMPOSER_INSERTION_NEWLINE}`;
}

/** P513: a programmatic insertion becomes one Slate block per line, as typed Shift+Enter lines are, never a `\n`
 * inside one text leaf: iOS WebKit's ArrowUp across such a newline collapses the caret to offset 0. The sent plain
 * text is unchanged because every paragraph serializes as its line plus `\n`. */
export function insertOysterunComposerText(editor: Editor, text: string): void {
  if (editor.selection && Range.isExpanded(editor.selection)) Transforms.delete(editor);
  text.split(OYSTERUN_COMPOSER_INSERTION_NEWLINE).forEach((line, index) => {
    if (index > 0) Transforms.splitNodes(editor, { always: true });
    if (line) Transforms.insertText(editor, line);
  });
}
