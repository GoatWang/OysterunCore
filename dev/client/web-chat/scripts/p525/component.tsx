import assert from 'node:assert/strict';
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { createEditor, Editor, Node, Transforms } from 'slate';
import { Slate, Editable, withReact, ReactEditor } from 'slate-react';
import { withHistory } from 'slate-history';
import { resyncOysterunSelectionBeforeDelete } from '../../src/app/components/editor/ime';

// The real composer passes RoomInput's handler as onDOMBeforeInput; this is that handler's P525 line.
export async function run() {
  const withFix = process.env.P525_WITHOUT_FIX !== '1';
  let passed = 0;
  const check = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  };
  const mount = async (lines: string[]) => {
    const editor = withReact(withHistory(createEditor()));
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <Slate editor={editor} initialValue={lines.map((text) => ({ type: 'paragraph', children: [{ text }] })) as any}>
          <Editable onDOMBeforeInput={(event: InputEvent) => { if (withFix) resyncOysterunSelectionBeforeDelete(editor, event); }} />
        </Slate>
      );
    });
    const editable = container.querySelector('[contenteditable]') as HTMLElement;
    editable.focus();
    return { editor, editable, root, container };
  };
  // Move only the browser's caret (no selectionchange reaches Slate), as after the iOS trackpad gesture.
  const setDomCaret = (editor: Editor, path: number[], offset: number) => {
    const [node, domOffset] = ReactEditor.toDOMPoint(editor as ReactEditor, { path, offset });
    window.getSelection()!.collapse(node, domOffset);
  };
  const fire = async (editable: HTMLElement, inputType: string) => {
    await act(async () => {
      editable.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }));
    });
  };
  const lines = (editor: Editor) => editor.children.map((b) => Node.string(b));

  await check('Backspace after a caret move Slate missed deletes before the visible caret (the Owner case)', async () => {
    const m = await mount(['I dont understand what you mean', '1. My oysterun Beta']);
    // Slate still has the caret from during the drag: "Bet|a".
    await act(async () => Transforms.select(m.editor, { path: [1, 0], offset: 18 }));
    // The visible caret ended at "|Beta".
    setDomCaret(m.editor, [1, 0], 15);
    await fire(m.editable, 'deleteContentBackward');
    assert.deepEqual(lines(m.editor), ['I dont understand what you mean', '1. My oysterunBeta']);
    assert.deepEqual(m.editor.selection?.anchor, { path: [1, 0], offset: 14 });
    await act(async () => m.root.unmount());
  });

  await check('Delete (forward) also uses the visible caret', async () => {
    const m = await mount(['alpha beta']);
    await act(async () => Transforms.select(m.editor, { path: [0, 0], offset: 2 }));
    setDomCaret(m.editor, [0, 0], 5);
    await fire(m.editable, 'deleteContentForward');
    assert.deepEqual(lines(m.editor), ['alphabeta']);
    await act(async () => m.root.unmount());
  });

  if (!withFix) return void console.log(`P525 without fix: ${passed} cases ran`);

  await check('in step: nothing changes when Slate and the browser agree', async () => {
    const m = await mount(['alpha beta']);
    await act(async () => Transforms.select(m.editor, { path: [0, 0], offset: 5 }));
    setDomCaret(m.editor, [0, 0], 5);
    assert.equal(resyncOysterunSelectionBeforeDelete(m.editor, { inputType: 'deleteContentBackward' }), false);
    await act(async () => m.root.unmount());
  });

  await check('typing, cuts and IME composition deletes are left to Slate/the IME', async () => {
    const m = await mount(['alpha beta']);
    await act(async () => Transforms.select(m.editor, { path: [0, 0], offset: 2 }));
    setDomCaret(m.editor, [0, 0], 5);
    for (const inputType of ['insertText', 'deleteByCut', 'deleteByDrag', 'deleteCompositionText']) {
      assert.equal(resyncOysterunSelectionBeforeDelete(m.editor, { inputType }), false, inputType);
    }
    assert.deepEqual(m.editor.selection?.anchor, { path: [0, 0], offset: 2 });
    await act(async () => m.root.unmount());
  });

  await check('P598 F1: on Android the delete is left to Slate\'s Android input manager', async () => {
    const m = await mount(['alpha beta']);
    await act(async () => Transforms.select(m.editor, { path: [0, 0], offset: 10 }));
    setDomCaret(m.editor, [0, 0], 6);
    assert.equal(resyncOysterunSelectionBeforeDelete(m.editor, { inputType: 'deleteContentBackward' }, true), false);
    assert.deepEqual(m.editor.selection?.anchor, { path: [0, 0], offset: 10 });
    // The same stale caret is still corrected elsewhere (iOS, desktop).
    assert.equal(resyncOysterunSelectionBeforeDelete(m.editor, { inputType: 'deleteContentBackward' }, false), true);
    await act(async () => m.root.unmount());
  });

  await check('an unfocused composer is left alone', async () => {
    const m = await mount(['alpha beta']);
    await act(async () => Transforms.select(m.editor, { path: [0, 0], offset: 2 }));
    (document.activeElement as HTMLElement | null)?.blur();
    assert.equal(resyncOysterunSelectionBeforeDelete(m.editor, { inputType: 'deleteContentBackward' }), false);
    await act(async () => m.root.unmount());
  });

  console.log(`P525 mounted slate-react ${passed}/${passed} PASS`);
}
