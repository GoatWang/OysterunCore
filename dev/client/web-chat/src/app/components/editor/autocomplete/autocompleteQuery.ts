import { BaseRange, Editor } from 'slate';
import { parseComposerAutocompleteText } from '../../../../../../session-data/composer-autocomplete-controller.mjs';

export enum AutocompletePrefix {
  SessionReference = '@@',
  RoomMention = '#',
  UserMention = '@',
  Emoticon = ':',
  Command = '/',
}
export const AUTOCOMPLETE_PREFIXES: readonly AutocompletePrefix[] = [
  AutocompletePrefix.SessionReference,
  AutocompletePrefix.RoomMention,
  AutocompletePrefix.UserMention,
  AutocompletePrefix.Emoticon,
  AutocompletePrefix.Command,
];

export type AutocompleteQuery<TPrefix extends string> = {
  range: BaseRange;
  prefix: TPrefix;
  text: string;
};

export const getAutocompletePrefix = <TPrefix extends string>(
  editor: Editor,
  queryRange: BaseRange,
  validPrefixes: readonly TPrefix[]
): TPrefix | undefined => {
  const world = Editor.string(editor, queryRange);
  return validPrefixes.find((p) => world.startsWith(p));
};

export const getAutocompleteQueryText = (
  editor: Editor,
  queryRange: BaseRange,
  prefix: string
): string => Editor.string(editor, queryRange).slice(prefix.length);

export const getAutocompleteQuery = <TPrefix extends string>(
  editor: Editor,
  queryRange: BaseRange,
  validPrefixes: readonly TPrefix[]
): AutocompleteQuery<TPrefix> | undefined => {
  const prefix = getAutocompletePrefix(editor, queryRange, validPrefixes);
  if (!prefix) return undefined;
  return {
    range: queryRange,
    prefix,
    text: getAutocompleteQueryText(editor, queryRange, prefix),
  };
};

export const getRouteCComposerAutocompleteQuery = (
  editor: Editor
): AutocompleteQuery<AutocompletePrefix> | undefined => {
  const { selection } = editor;
  if (!selection || selection.anchor.path.toString() !== selection.focus.path.toString()) {
    return undefined;
  }
  if (selection.anchor.offset !== selection.focus.offset || selection.anchor.path.length === 0) {
    return undefined;
  }
  const cursorPoint = selection.anchor;
  const blockPath = cursorPoint.path.slice(0, 1);
  const blockStart = Editor.start(editor, blockPath);
  const blockEnd = Editor.end(editor, blockPath);
  const text = Editor.string(editor, { anchor: blockStart, focus: blockEnd });
  const caret = Editor.string(editor, { anchor: blockStart, focus: cursorPoint }).length;
  const parsed = parseComposerAutocompleteText({ text, caret });
  if (parsed.mode === 'none') return undefined;
  const positions = Array.from(
    // The parser returns UTF-16 offsets; Slate's offset unit preserves their
    // correspondence even when preceding text contains emoji or combining marks.
    Editor.positions(editor, { at: { anchor: blockStart, focus: blockEnd }, unit: 'offset' })
  );
  const anchor = positions[parsed.triggerStart] ?? blockStart;
  const focus = positions[parsed.replaceEnd] ?? blockEnd;
  let prefix = AutocompletePrefix.UserMention;
  if (parsed.mode === 'session') prefix = AutocompletePrefix.SessionReference;
  if (parsed.mode === 'command') prefix = AutocompletePrefix.Command;
  return {
    range: { anchor, focus },
    prefix,
    text: parsed.query,
  };
};
