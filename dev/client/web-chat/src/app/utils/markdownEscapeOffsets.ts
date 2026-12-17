// P499: the composer removes Markdown escape backslashes from the plain-text
// `body` (`\_x\_` is sent as `_x_`). It records where each one was removed so
// the timeline can show the user's markers literally even where it parses the
// body as Markdown (Host link annotations). Events without the record keep the
// unchanged rendering path.
import {
  unescapeMarkdownBlockSequences,
  unescapeMarkdownInlineSequences,
} from '../plugins/markdown/utils';

export const OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY = 'org.oysterun.markdown_escape_offsets_utf16';

// `source` is the composer text with escapes, `body` the sent text without them.
// Returns the UTF-16 offsets in `body` before which a backslash was removed, or
// undefined when `body` is not `source` minus backslashes (nothing to record).
export const findMarkdownEscapeOffsets = (source: string, body: string): number[] | undefined => {
  const offsets: number[] = [];
  let j = 0;
  for (let i = 0; i < source.length; i += 1) {
    if (j < body.length && source[i] === body[j]) {
      j += 1;
    } else if (source[i] === '\\') {
      offsets.push(j);
    } else {
      return undefined;
    }
  }
  return j === body.length && offsets.length > 0 ? offsets : undefined;
};

// Characters the composer's inline escape rule unescapes anywhere (inline/rules
// INLINE_SEQUENCE_SET); block escapes (`\#`, `\>`, `\-`, `\1.` …) only start a line.
const INLINE_ESCAPED_CHARACTERS = new Set(['*', '_', '~', '`', '|']);

// The composer unescapes each paragraph (text node) separately; body joins them with \n.
const unescapeAsComposer = (text: string): string =>
  text
    .split('\n')
    .map((line) => unescapeMarkdownBlockSequences(line, unescapeMarkdownInlineSequences))
    .join('\n');

// Accepts a stored record only when it belongs to this body: integers, ascending,
// each before a character the composer escapes, and putting the backslashes back
// then unescaping as the composer does gives exactly `body`. Anything else (forged,
// stale after an edit, from another message) is ignored, so the event renders as before.
export const readMarkdownEscapeOffsets = (body: string, value: unknown): number[] | undefined => {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  let previous = 0;
  for (const offset of value) {
    if (!Number.isInteger(offset) || offset < previous || offset >= body.length) return undefined;
    const lineStart = offset === 0 || body[offset - 1] === '\n';
    if (!INLINE_ESCAPED_CHARACTERS.has(body[offset]) && !lineStart) return undefined;
    previous = offset;
  }
  const offsets = value as number[];
  if (unescapeAsComposer(restoreMarkdownEscapes(body, offsets)) !== body) return undefined;
  return offsets;
};

// The composer text: `body` with the removed backslashes put back.
export const restoreMarkdownEscapes = (body: string, offsets: number[]): string => {
  let result = '';
  let cursor = 0;
  offsets.forEach((offset) => {
    result += `${body.slice(cursor, offset)}\\`;
    cursor = offset;
  });
  return result + body.slice(cursor);
};

// A `body` range [start, end) in the restored text: every backslash put back
// before it moves it right; one put back inside it widens it.
export const shiftRangeForMarkdownEscapes = (
  offsets: number[],
  start: number,
  end: number
): { start: number; end: number } => ({
  start: start + offsets.filter((offset) => offset <= start).length,
  end: end + offsets.filter((offset) => offset < end).length,
});

// P499: the composer's escape record belongs to the text it was sent with. An edit
// event's own content uses only the record inside its m.new_content; a top-level
// record kept through an edit is ignored (RenderBody also checks it against the body).
export const readOysterunMarkdownEscapeRecord = (content: Record<string, unknown>): unknown => {
  const relation = content['m.relates_to'] as { rel_type?: unknown } | undefined;
  if (relation?.rel_type === 'm.replace') {
    const newContent = content['m.new_content'];
    return newContent && typeof newContent === 'object'
      ? (newContent as Record<string, unknown>)[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY]
      : undefined;
  }
  return content[OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY];
};
