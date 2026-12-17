import assert from 'node:assert/strict';
import { createEditor, Editor, Node, Transforms } from 'slate';
import { withReact } from 'slate-react';
import { withHistory } from 'slate-history';
import { uriListLines, withUriListPaste } from '../src/app/components/editor/uriListPaste';

// P626: a URL-only clipboard (iOS "Copy link" in the GitHub app) pastes its URL into the composer.

const URL_A = 'https://github.com/openai/codex/issues/55829';
const URL_B = 'https://example.com/b';

const clipboard = (data: Record<string, string>) =>
  ({ getData: (type: string) => data[type] ?? '' }) as unknown as DataTransfer;

const newEditor = () => {
  const editor = withUriListPaste(withReact(withHistory(createEditor())));
  editor.children = [{ type: 'paragraph', children: [{ text: '' }] } as Node];
  Transforms.select(editor, Editor.start(editor, []));
  return editor;
};
const paragraphs = (editor: Editor) => editor.children.map((node) => Node.string(node));

// The case the Owner saw: WebKit's paste event had text/uri-list only, text/plain empty.
{
  const editor = newEditor();
  editor.insertData(clipboard({ 'text/uri-list': URL_A }));
  assert.deepEqual(paragraphs(editor), [URL_A]);
}

// Plain text still wins, unchanged.
{
  const editor = newEditor();
  editor.insertData(clipboard({ 'text/plain': 'hello', 'text/uri-list': URL_A }));
  assert.deepEqual(paragraphs(editor), ['hello']);
}

// RFC 2483: comment lines are skipped; several URLs become separate lines like pasted text.
assert.deepEqual(uriListLines(`# comment\r\n${URL_A}\r\n${URL_B}\r\n`), [URL_A, URL_B]);
{
  const editor = newEditor();
  editor.insertData(clipboard({ 'text/uri-list': `# comment\r\n${URL_A}\r\n${URL_B}` }));
  assert.deepEqual(paragraphs(editor), [URL_A, URL_B]);
}

// Nothing textual on the clipboard: still nothing inserted.
{
  const editor = newEditor();
  assert.equal(editor.insertTextData(clipboard({})), false);
  assert.deepEqual(paragraphs(editor), ['']);
}

console.log('P626 uri-list paste: ok');
