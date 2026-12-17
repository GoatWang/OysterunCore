import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { createEditor, Editor, Node, Transforms } from 'slate';
import { Slate, Editable, withReact, ReactEditor } from 'slate-react';
import { withHistory } from 'slate-history';
import { captureVoiceInputSelection } from '../../src/oysterun/OysterunVoiceInputSelection';
import { useOysterunVoiceInputCommittedFocus } from '../../src/oysterun/useOysterunVoiceInputCommittedFocus';
import { insertMessageReference } from '../../src/oysterun/OysterunReferenceComposer';

export async function run() {
  const editor = withReact(withHistory(createEditor()));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let controls: any;
  const events: string[] = [];
  let passed = 0;
  function Composer() {
    const [phase, setPhase] = useState<'idle' | 'transcribing'>('idle');
    const focus = useOysterunVoiceInputCommittedFocus({
      phase,
      transaction: 1,
      commitFocus: (selection: any) => {
        assert.equal(
          container.querySelector('[contenteditable]')?.getAttribute('contenteditable'),
          'true'
        );
        Transforms.select(editor, selection);
        ReactEditor.focus(editor);
        events.push('focus');
      },
    });
    controls = { setPhase, focus };
    return (
      <Slate
        editor={editor}
        initialValue={[{ type: 'paragraph', children: [{ text: 'hello world' }] }] as any}
      >
        <Editable readOnly={phase !== 'idle'} />
      </Slate>
    );
  }
  try {
    await act(async () => root.render(<Composer />));
    await act(async () => Transforms.select(editor, { path: [0, 0], offset: 5 }));
    const owner = captureVoiceInputSelection(editor, editor.selection);
    await act(async () => controls.setPhase('transcribing'));
    let inserted: any;
    await act(async () => {
      inserted = owner.insert('dear');
      events.push('persist');
      controls.focus.requestFocus(1, inserted.selection);
    });
    assert.equal(events.includes('focus'), false);
    assert.equal(Node.string(editor), 'hello dear world');
    await act(async () => controls.setPhase('idle'));
    assert.deepEqual(events, ['persist', 'focus']);
    assert.equal(editor.selection?.anchor.offset, 10);
    assert.equal(document.activeElement, container.querySelector('[contenteditable]'));
    console.log('PASS actual SlateReact Stop focus after editable commit at inserted caret');
    passed++;
    const second = captureVoiceInputSelection(editor, editor.selection);
    await act(async () => Transforms.insertText(editor, '!', { at: { path: [0, 0], offset: 0 } }));
    await act(async () => second.insert('friend'));
    assert.equal(Node.string(editor), '!hello dear friend world');
    assert.equal(Editor.rangeRefs(editor).size, 0);
    console.log('PASS actual SlateReact tracked edits and independent second mic ownership');
    passed++;
    const draft = JSON.parse(JSON.stringify(editor.children));
    const third = captureVoiceInputSelection(editor, editor.selection);
    third.dispose();
    assert.deepEqual(editor.children, draft);
    assert.equal(Editor.rangeRefs(editor).size, 0);
    await act(async () => insertMessageReference(editor, 'Reference\nUser prompt: '));
    // P513: the reference lines are blocks, not a `\n` inside one text leaf.
    assert.equal(Node.string(editor.children[0]), 'Reference');
    assert(Node.string(editor.children[1]).startsWith('User prompt: '));
    console.log('PASS disposed Voice ownership coexists with P223 reference insertion');
    passed++;
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
  console.log(`P224 SlateReact component ${passed}/${passed} PASS`);
}
