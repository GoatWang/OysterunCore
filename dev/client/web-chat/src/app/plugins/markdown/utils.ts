import { ESC_BLOCK_SEQ, UN_ESC_BLOCK_SEQ } from './block/rules';
import { EscapeRule, INLINE_SEQUENCE_SET } from './inline/rules';
import { runInlineRule } from './inline/runner';
import { replaceMatch } from './internal';

/**
 * Removes escape sequences from markdown inline elements in the given plain-text.
 * This function unescapes characters that are escaped with backslashes (e.g., `\*`, `\_`)
 * in markdown syntax, returning the original plain-text with markdown characters in effect.
 *
 * @param text - The input markdown plain-text containing escape characters (e.g., `"some \*italic\*"`)
 * @returns The plain-text with markdown escape sequences removed (e.g., `"some *italic*"`)
 */
export const unescapeMarkdownInlineSequences = (text: string): string =>
  runInlineRule(text, EscapeRule, (t) => {
    if (t === '') return t;
    return unescapeMarkdownInlineSequences(t);
  }) ?? text;

const INLINE_SEQUENCE_GLOBAL_REG = new RegExp(INLINE_SEQUENCE_SET, 'g');
const URL_SCHEME_IN_SEGMENT_REG = /(?:https?|ftp|mailto|magnet):\/\//;
const WHITESPACE_CHAR_REG = /\s/;

/**
 * Recovers the markdown escape sequences in the given plain-text.
 * This function adds backslashes (`\`) before markdown characters that may need escaping
 * (e.g., `*`, `_`) to ensure they are treated as literal characters and not part of markdown formatting.
 *
 * @param text - The input plain-text that may contain markdown sequences (e.g., `"some *italic*"`)
 * @returns The plain-text with markdown escape sequences added (e.g., `"some \*italic\*"`)
 */
export const escapeMarkdownInlineSequences = (text: string): string => {
  if (text === '') return text;
  INLINE_SEQUENCE_GLOBAL_REG.lastIndex = 0;

  let result = '';
  let lastEnd = 0;
  let cachedSegStart = -1;
  let cachedSegEnd = -1;
  let cachedUrlEnd = Infinity;

  let match: RegExpExecArray | null;
  while ((match = INLINE_SEQUENCE_GLOBAL_REG.exec(text)) !== null) {
    const idx = match.index;
    if (idx < cachedSegStart || idx >= cachedSegEnd) {
      let segStart = idx;
      while (segStart > 0 && !WHITESPACE_CHAR_REG.test(text[segStart - 1])) {
        segStart -= 1;
      }
      let segEnd = idx + 1;
      while (segEnd < text.length && !WHITESPACE_CHAR_REG.test(text[segEnd])) {
        segEnd += 1;
      }
      const schemeMatch = URL_SCHEME_IN_SEGMENT_REG.exec(text.slice(segStart, segEnd));
      cachedSegStart = segStart;
      cachedSegEnd = segEnd;
      cachedUrlEnd = schemeMatch ? segStart + schemeMatch.index + schemeMatch[0].length : Infinity;
    }

    if (idx >= cachedUrlEnd) {
      if (cachedSegEnd >= text.length) break;
      INLINE_SEQUENCE_GLOBAL_REG.lastIndex = cachedSegEnd + 1;
      continue;
    }

    result += text.slice(lastEnd, idx);
    result += `\\${match[0]}`;
    lastEnd = idx + 1;
  }

  if (lastEnd === 0) return text;
  return result + text.slice(lastEnd);
};

/**
 * Removes escape sequences from markdown block elements in the given plain-text.
 * This function unescapes characters that are escaped with backslashes (e.g., `\>`, `\#`)
 * in markdown syntax, returning the original plain-text with markdown characters in effect.
 *
 * @param {string} text - The input markdown plain-text containing escape characters (e.g., `\> block quote`).
 * @param {function} processPart - It takes the plain-text as input and returns a modified version of it.
 * @returns {string} The plain-text with markdown escape sequences removed and markdown formatting applied.
 */
export const unescapeMarkdownBlockSequences = (
  text: string,
  processPart: (text: string) => string
): string => {
  const match = text.match(ESC_BLOCK_SEQ);

  if (!match) return processPart(text);

  const [, g1] = match;
  return replaceMatch(text, match, g1, (t) => [processPart(t)]).join('');
};

/**
 * Escapes markdown block elements by adding backslashes before markdown characters
 * (e.g., `\>`, `\#`) that are normally interpreted as markdown syntax.
 *
 * @param {string} text - The input markdown plain-text that may contain markdown elements (e.g., `> block quote`).
 * @param {function} processPart - It takes the plain-text as input and returns a modified version of it.
 * @returns {string} The plain-text with markdown escape sequences added, preventing markdown formatting.
 */
export const escapeMarkdownBlockSequences = (
  text: string,
  processPart: (text: string) => string
): string => {
  const match = text.match(UN_ESC_BLOCK_SEQ);

  if (!match) return processPart(text);

  const [, g1] = match;
  return replaceMatch(text, match, `\\${g1}`, (t) => [processPart(t)]).join('');
};
