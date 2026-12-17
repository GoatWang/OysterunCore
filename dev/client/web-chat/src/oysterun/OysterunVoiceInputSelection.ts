import { Editor, Element, Node, Path, Point, Range, Text, Transforms } from 'slate';
import type { BaseRange } from 'slate';

const copyPoint = (point: Point): Point => ({ path: [...point.path], offset: point.offset });
const copyRange = (range: BaseRange): BaseRange => ({
  anchor: copyPoint(range.anchor),
  focus: copyPoint(range.focus),
});
const valid = (editor: Editor, range: BaseRange | null): range is BaseRange => {
  if (!range || !Range.isRange(range)) return false;
  return [range.anchor, range.focus].every((point) => {
    if (!Editor.hasPath(editor, point.path)) return false;
    const node = Node.get(editor, point.path);
    return Text.isText(node) && point.offset >= 0 && point.offset <= node.text.length;
  });
};

// This is a logical nearest text position, never a guessed end-of-draft append.
export function nearestVoiceInputPoint(editor: Editor, target: Point): Point {
  let previous: Point | undefined;
  for (const [node, path] of Node.texts(editor)) {
    const comparison = Path.compare(path, target.path);
    if (comparison === 0) return { path, offset: Math.min(target.offset, node.text.length) };
    if (comparison > 0) return { path, offset: 0 };
    previous = { path, offset: node.text.length };
  }
  return previous ?? Editor.start(editor, []);
}

export type VoiceInputSelectionOwner = ReturnType<typeof captureVoiceInputSelection>;

export function captureVoiceInputSelection(
  editor: Editor,
  selection: BaseRange | null,
  recoveredInitial = false
) {
  const initial = valid(editor, selection)
    ? copyRange(selection)
    : { anchor: Editor.start(editor, []), focus: Editor.start(editor, []) };
  const reference = Editor.rangeRef(editor, initial, { affinity: 'inward' });
  let fallback = copyPoint(Range.start(initial));
  let disposed = false;
  const apply = editor.apply;
  // Observe supported operations before an owning node disappears. RangeRef does
  // the actual edit tracking; the last position is used only if it becomes null.
  const observe: Editor['apply'] = (operation) => {
    if (!disposed && reference.current) fallback = copyPoint(Range.start(reference.current));
    const transformedFallback = !disposed
      ? Point.transform(fallback, operation, { affinity: 'forward' })
      : null;
    apply(operation);
    if (!disposed && reference.current) fallback = copyPoint(Range.start(reference.current));
    else if (transformedFallback) fallback = copyPoint(transformedFallback);
  };
  editor.apply = observe;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    reference.unref();
    if (editor.apply === observe) editor.apply = apply;
  };
  return {
    dispose,
    snapshot: () =>
      reference.current
        ? copyRange(reference.current)
        : { anchor: copyPoint(fallback), focus: copyPoint(fallback) },
    insert(transcript: string) {
      if (disposed) throw new Error('Voice Input selection is no longer owned.');
      const normalized = transcript.trim();
      if (!normalized) throw new Error('Voice Input transcription response is empty.');
      const current = reference.current;
      const recovered = recoveredInitial || !valid(editor, current);
      const point = !valid(editor, current) ? nearestVoiceInputPoint(editor, fallback) : undefined;
      const target = point ? { anchor: point, focus: point } : copyRange(current!);
      // Look only within the adjacent blocks. Existing paragraph boundaries are
      // already separators; do not add a newline or rewrite surrounding content.
      const [start, end] = Range.edges(target);
      const block = (at: Point) =>
        Editor.above(editor, {
          at,
          match: (node) => Element.isElement(node) && Editor.isBlock(editor, node),
        });
      const leftBlock = block(start);
      const rightBlock = block(end);
      const left = leftBlock
        ? Editor.string(editor, {
            anchor: Editor.start(editor, leftBlock[1]),
            focus: start,
          })
        : '';
      const right = rightBlock
        ? Editor.string(editor, {
            anchor: end,
            focus: Editor.end(editor, rightBlock[1]),
          })
        : '';
      // Word boundaries need a space; punctuation, whitespace and CJK do not.
      const word = /[\p{L}\p{N}]/u;
      const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
      const joins = (a: string, b: string) =>
        (word.test(a) || /[*_`]/u.test(a)) &&
        (word.test(b) || /[*_`]/u.test(b)) &&
        !cjk.test(a) &&
        !cjk.test(b);
      const lastCharacter = (text: string) => {
        const chars = [...text];
        return chars[chars.length - 1] ?? '';
      };
      const prefix = joins(lastCharacter(left), [...normalized][0] ?? '') ? ' ' : '';
      const suffix = joins(lastCharacter(normalized), [...right][0] ?? '') ? ' ' : '';
      dispose();
      Transforms.select(editor, target);
      // Keep the caret immediately after the transcript, before any suffix space.
      Transforms.insertText(editor, `${prefix}${normalized}`);
      const selectionAfterTranscript = editor.selection && copyRange(editor.selection);
      if (suffix) Transforms.insertText(editor, suffix);
      if (selectionAfterTranscript) Transforms.select(editor, selectionAfterTranscript);
      return { selection: selectionAfterTranscript, recovered };
    },
  };
}
