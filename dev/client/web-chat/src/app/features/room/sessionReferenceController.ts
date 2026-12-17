import { BaseRange, Editor, Node, Point, Range, Transforms } from 'slate';
import { HistoryEditor } from 'slate-history';
import {
  AutocompletePrefix,
  AutocompleteQuery,
  getRouteCComposerAutocompleteQuery,
} from '../../components/editor/autocomplete/autocompleteQuery';
import { messageReferenceSkill } from '../../../oysterun/OysterunMessageReference';
import { BlockType } from '../../components/editor/types';

const explanation =
  'Each @@name is an Oysterun Session name. Use this skill with --session-ref <name> to read or send messages to that Session.';

type Boundary = { range: BaseRange; text: string };

// P292 boundaries are ephemeral editor state, not identities or serialized
// mentions. Inward affinity excludes prose appended at the committed end;
// exact text validation invalidates an edit inside without touching the draft.
export function createSessionReferenceController(editor: Editor) {
  let boundaries: Boundary[] = [];
  let replaying = false;
  let edited = false;
  let activeQuery: AutocompleteQuery<AutocompletePrefix> | undefined;
  const snapshots = new WeakMap<object, { before: Boundary[]; after: Boundary[] }>();
  const clone = (items: Boundary[]) =>
    items.map((x) => ({
      text: x.text,
      range: {
        anchor: { ...x.range.anchor, path: [...x.range.anchor.path] },
        focus: { ...x.range.focus, path: [...x.range.focus.path] },
      },
    }));
  const history = HistoryEditor.isHistoryEditor(editor) ? editor : undefined;
  const currentBatch = () => history?.history.undos.at(-1);
  const remember = () => {
    const batch = currentBatch();
    const snapshot = batch && snapshots.get(batch);
    if (snapshot) snapshot.after = clone(boundaries);
  };
  const apply = editor.apply;
  editor.apply = (operation) => {
    const before = clone(boundaries);
    if (!replaying && operation.type !== 'set_selection') {
      edited = true;
      boundaries = boundaries.flatMap((boundary) => {
        const range = Range.transform(boundary.range, operation, { affinity: 'inward' });
        return range ? [{ ...boundary, range }] : [];
      });
    }
    apply(operation);
    if (replaying || operation.type === 'set_selection') return;
    boundaries = boundaries.filter((boundary) => {
      try {
        return Editor.string(editor, boundary.range) === boundary.text;
      } catch {
        return false;
      }
    });
    const batch = currentBatch();
    if (batch) {
      const existing = snapshots.get(batch);
      snapshots.set(batch, { before: existing?.before ?? before, after: clone(boundaries) });
    }
  };
  if (history) {
    for (const action of ['undo', 'redo'] as const) {
      const run = history[action];
      history[action] = () => {
        const batch = (action === 'undo' ? history.history.undos : history.history.redos).at(-1);
        const snapshot = batch && snapshots.get(batch);
        replaying = true;
        try {
          run();
        } finally {
          replaying = false;
        }
        boundaries = snapshot ? clone(snapshot[action === 'undo' ? 'before' : 'after']) : [];
      };
    }
  }
  const mark = (range: BaseRange) => {
    const text = Editor.string(editor, range);
    if (!text.startsWith('@@')) return;
    boundaries = boundaries.filter((x) => !Point.equals(x.range.anchor, range.anchor));
    boundaries.push({ range, text });
    remember();
  };
  return {
    query() {
      const query = getRouteCComposerAutocompleteQuery(editor);
      // A selection-only departure dismisses the old trigger. Content edits
      // invalidate through the operation owner instead of being a dismissal.
      if (
        !edited &&
        activeQuery?.prefix === '@@' &&
        (query?.prefix !== '@@' || !Point.equals(activeQuery.range.anchor, query.range.anchor))
      ) {
        try {
          mark(activeQuery.range);
        } catch {
          /* Removed query. */
        }
      }
      edited = false;
      if (
        query?.prefix === AutocompletePrefix.SessionReference &&
        boundaries.some(
          (x) =>
            Point.compare(query.range.anchor, x.range.anchor) >= 0 &&
            Point.compare(query.range.anchor, x.range.focus) < 0
        )
      ) {
        activeQuery = undefined;
        return undefined;
      }
      activeQuery = query;
      return query;
    },
    dismiss(query: AutocompleteQuery<string>) {
      // Stop only the query actually visible at this caret, never a stale popup.
      const current = getRouteCComposerAutocompleteQuery(editor);
      if (
        current?.prefix !== '@@' ||
        current.text !== query.text ||
        !Range.equals(current.range, query.range) ||
        !editor.selection
      )
        return;
      mark({ anchor: query.range.anchor, focus: editor.selection.anchor });
    },
    insert(text: string, replacement?: BaseRange, productSkillRoot?: string) {
      const skill = productSkillRoot && messageReferenceSkill(productSkillRoot);
      const selectionBefore =
        editor.selection && clone([{ range: editor.selection, text: '' }])[0].range;
      const insert = () => {
        if (replacement) Transforms.select(editor, replacement);
        if (skill) {
          const hasSkill = Node.string(editor.children[0]) === skill;
          const hasExplanation =
            hasSkill && editor.children[1] && Node.string(editor.children[1]) === explanation;
          if (!hasExplanation) {
            const lines = hasSkill ? [explanation] : [skill, explanation];
            Transforms.insertNodes(
              editor,
              lines.map((line) => ({ type: BlockType.Paragraph as const, children: [{ text: line }] })),
              { at: [hasSkill ? 1 : 0], select: false }
            );
          }
        }
        Transforms.insertText(editor, text);
        Transforms.collapse(editor, { edge: 'end' });
        if (!editor.selection) return;
        // Parser and Slate Text offsets are UTF-16. 'character' counts graphemes
        // and cannot be indexed by string.length for emoji/ZWJ/combining names.
        const end = editor.selection.anchor;
        const start = Editor.before(editor, end, { distance: text.length, unit: 'offset' });
        if (start) mark({ anchor: start, focus: end });
      };
      if (history) {
        // Selection and insertion are one user choice. Undo restores the
        // pre-choice caret, rather than the temporary replacement selection.
        HistoryEditor.withNewBatch(history, insert);
        const batch = currentBatch();
        if (batch) batch.selectionBefore = selectionBefore ?? null;
      } else insert();
    },
  };
}

const controllers = new WeakMap<Editor, ReturnType<typeof createSessionReferenceController>>();
export function getSessionReferenceController(editor: Editor) {
  let controller = controllers.get(editor);
  if (!controller) {
    controller = createSessionReferenceController(editor);
    controllers.set(editor, controller);
  }
  return controller;
}
