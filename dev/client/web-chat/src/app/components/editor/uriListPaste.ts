import { Editor, Transforms } from 'slate';

// P626: an app's "Copy link" (the GitHub app, for one) can leave only a URL on the iOS clipboard.
// WebKit then gives the paste an empty text/plain and the URL as text/uri-list, and Slate's
// default paste inserted nothing. Paste the listed URLs instead.
export const uriListLines = (uriList: string): string[] =>
  uriList.split(/\r\n|\r|\n/).filter((line) => line !== '' && !line.startsWith('#'));

export const withUriListPaste = (editor: Editor): Editor => {
  const { insertTextData } = editor;

  editor.insertTextData = (data) => {
    if (insertTextData(data)) return true;
    const uris = uriListLines(data.getData('text/uri-list'));
    if (uris.length === 0) return false;
    uris.forEach((uri, index) => {
      if (index > 0) Transforms.splitNodes(editor, { always: true });
      editor.insertText(uri);
    });
    return true;
  };

  return editor;
};
