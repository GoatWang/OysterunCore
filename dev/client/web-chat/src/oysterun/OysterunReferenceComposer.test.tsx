import assert from 'node:assert/strict';
import test from 'node:test';
import { createEditor, Descendant, Editor, Node, Range, Text, Transforms } from 'slate';
import { withHistory } from 'slate-history';
import { toMatrixCustomHTML, toPlainText } from '../app/components/editor/output';
import {
  formatOysterunComposerInsertion,
  insertOysterunComposerText,
} from './OysterunComposerInsertion';
import { formatMessageReference } from './OysterunMessageReference';
import { insertMessageReference } from './OysterunReferenceComposer';

const editorWithText = (text: string) => {
  const editor = withHistory(createEditor());
  editor.children = [{ type: 'paragraph', children: [{ text }] } as unknown as Descendant];
  const end = Editor.end(editor, []);
  editor.selection = { anchor: end, focus: end };
  return editor;
};

const reference = (eventId: string) =>
  formatMessageReference(
    'https://host.example',
    'session one',
    eventId,
    'agent/.codex/skills/Oysterun'
  );

// P513: lines are blocks, so the composer text is the block strings joined by newlines.
const lines = (editor: Editor) => editor.children.map((block) => Node.string(block)).join('\n');
const assertNoEmbeddedNewline = (editor: Editor) => {
  for (const [leaf] of Editor.nodes(editor, { at: [], match: Text.isText }))
    assert.ok(!(leaf as Text).text.includes('\n'), JSON.stringify((leaf as Text).text));
};

const assertCaretAfter = (editor: Editor, prefix: string) => {
  assert.ok(editor.selection && Range.isCollapsed(editor.selection));
  const line = prefix.split('\n').length - 1;
  assert.deepEqual(editor.selection.anchor.path, [line, 0]);
  assert.equal(
    Node.string(editor.children[line]).slice(0, editor.selection.anchor.offset),
    prefix.split('\n')[line]
  );
};

test('P417 formatter ends an Oysterun insertion with exactly one newline', () => {
  assert.equal(formatOysterunComposerInsertion('prompt'), 'prompt\n');
  assert.equal(formatOysterunComposerInsertion('prompt\n\n'), 'prompt\n');
  const formatted = reference('$event-one');
  assert.ok(formatted.endsWith('User prompt:\n'));
  assert.ok(!formatted.endsWith('\n\n'));
});

test('P417 Refer Message inserts at the start of an empty composer and leaves the caret after it', () => {
  const editor = editorWithText('');
  const first = reference('$event-one');
  insertMessageReference(editor, first);
  assert.equal(lines(editor), first);
  assertNoEmbeddedNewline(editor);
  assertCaretAfter(editor, first);
});

test('P417 Refer Message ignores a middle selection and preserves all existing user text after it', () => {
  const editor = editorWithText('keep this draft');
  editor.selection = {
    anchor: { path: [0, 0], offset: 2 },
    focus: { path: [0, 0], offset: 9 },
  };
  const first = reference('$event-one');
  insertMessageReference(editor, first);
  assert.equal(lines(editor), `${first}keep this draft`);
  assertNoEmbeddedNewline(editor);
  assertCaretAfter(editor, first);
});

test('P417 repeated references stack newest first and leave the caret after the newest reference', () => {
  const editor = editorWithText('original user text');
  const first = reference('$event-one');
  const second = reference('$event-two');
  insertMessageReference(editor, first);
  editor.selection = { anchor: Editor.end(editor, []), focus: Editor.end(editor, []) };
  insertMessageReference(editor, second);
  assert.equal(lines(editor), `${second}${first}original user text`);
  assertNoEmbeddedNewline(editor);
  assertCaretAfter(editor, second);
});

test('P513 Refer Message keeps the blank line before User prompt: as an empty block', () => {
  const editor = editorWithText('');
  insertMessageReference(editor, reference('$event-one'));
  const blocks = editor.children.map((block) => Node.string(block));
  const prompt = blocks.indexOf('User prompt:');
  assert.ok(prompt > 0);
  assert.equal(blocks[prompt - 1], '');
  assert.deepEqual(blocks.slice(prompt + 1), ['']);
  for (const block of editor.children)
    assert.equal((block as unknown as { type: string }).type, 'paragraph');
});

test('P513 one Undo removes the whole reference and restores the prior draft', () => {
  const editor = editorWithText('keep this draft');
  const before = JSON.stringify(editor.children);
  insertMessageReference(editor, reference('$event-one'));
  editor.undo();
  assert.equal(JSON.stringify(editor.children), before);
});

test('P513 the sent body is the same as the earlier single-leaf form', () => {
  const typed = 'I found we have another problem';
  const block = (text: string) => ({ type: 'paragraph', children: [{ text }] }) as unknown as Descendant;
  for (const draft of ['', 'earlier draft']) {
    const ref = reference('$event-one');
    const legacy = [block(`${ref}${typed}${draft}`)];
    const editor = editorWithText(draft);
    insertMessageReference(editor, ref);
    Transforms.insertText(editor, typed);
    for (const markdown of [true, false])
      assert.equal(
        toPlainText(editor.children, markdown).trim(),
        toPlainText(legacy, markdown).trim()
      );
    const html = (value: Descendant[]) =>
      toMatrixCustomHTML(value, {
        allowTextFormatting: true,
        allowBlockMarkdown: true,
        allowInlineMarkdown: true,
      });
    assert.equal(html(editor.children), html(legacy));
  }
});

test('P513 the shared insertion splits lines at a middle caret and replaces a selection', () => {
  const editor = editorWithText('headtail');
  editor.selection = {
    anchor: { path: [0, 0], offset: 4 },
    focus: { path: [0, 0], offset: 4 },
  };
  insertOysterunComposerText(editor, '/path\n');
  assert.equal(lines(editor), 'head/path\ntail');
  assertNoEmbeddedNewline(editor);
  assert.deepEqual(editor.selection?.anchor, { path: [1, 0], offset: 0 });
  editor.selection = {
    anchor: { path: [0, 0], offset: 0 },
    focus: { path: [0, 0], offset: 4 },
  };
  insertOysterunComposerText(editor, '@@Alpha\n');
  assert.equal(lines(editor), '@@Alpha\n/path\ntail');
});

// P523: Refer Message is its own undo step. Each user action ends with Slate's change flush (a microtask).
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const typeAtEnd = async (editor: Editor, text: string) => {
  const end = Editor.end(editor, []);
  editor.selection = { anchor: end, focus: end };
  Transforms.insertText(editor, text);
  await flush();
};

test('P523 one Undo after Refer Message removes only the reference; the typed draft stays', async () => {
  const editor = editorWithText('');
  await flush();
  await typeAtEnd(editor, 'draft');
  await typeAtEnd(editor, ' before');
  insertMessageReference(editor, reference('$event-one'));
  await flush();
  editor.undo();
  await flush();
  assert.equal(lines(editor), 'draft before');
  editor.undo();
  await flush();
  assert.equal(lines(editor), '', 'the second Undo undoes the typing as before');
  editor.redo();
  editor.redo();
  await flush();
  assert.equal(lines(editor), `${reference('$event-one')}draft before`, 'Redo brings both back');
});

test('P523 a draft restored after reload (insertFragment) survives one Undo after Refer Message', async () => {
  const editor = editorWithText('');
  await flush();
  const restored = [{ type: 'paragraph', children: [{ text: 'restored draft' }] }] as unknown as Descendant[];
  Transforms.insertFragment(editor, restored);
  await flush();
  insertMessageReference(editor, reference('$event-one'));
  await flush();
  editor.undo();
  await flush();
  assert.equal(lines(editor), 'restored draft');
});

test('P523 two stacked references undo one at a time, newest first', async () => {
  const editor = editorWithText('');
  await flush();
  await typeAtEnd(editor, 'draft');
  const first = reference('$event-one');
  const second = reference('$event-two');
  insertMessageReference(editor, first);
  await flush();
  insertMessageReference(editor, second);
  await flush();
  editor.undo();
  await flush();
  assert.equal(lines(editor), `${first}draft`);
  editor.undo();
  await flush();
  assert.equal(lines(editor), 'draft');
});

test('P523 Undo puts the caret back where it was before Refer Message', async () => {
  const editor = editorWithText('');
  await flush();
  await typeAtEnd(editor, 'draft text');
  editor.selection = { anchor: { path: [0, 0], offset: 5 }, focus: { path: [0, 0], offset: 5 } };
  await flush();
  insertMessageReference(editor, reference('$event-one'));
  await flush();
  editor.undo();
  await flush();
  assert.deepEqual(editor.selection, {
    anchor: { path: [0, 0], offset: 5 },
    focus: { path: [0, 0], offset: 5 },
  });
});
