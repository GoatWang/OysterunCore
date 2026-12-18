import { InlineMDRule } from './type';

const MIN_ANY = '(.+?)';
const URL_NEG_LB = '(?<!(https?|ftp|mailto|magnet):\\/\\/\\S*)';
const ESC_NEG_LB = '(?<!\\\\)';
const URL_SCHEME_IN_SEGMENT_REG = /(?:https?|ftp|mailto|magnet):\/\//;
const WHITESPACE_CHAR_REG = /\s/;

const findNonWhitespaceSegmentStart = (text: string, index: number): number => {
  let start = index;
  while (start > 0 && !WHITESPACE_CHAR_REG.test(text[start - 1])) {
    start -= 1;
  }
  return start;
};

const findNonWhitespaceSegmentEnd = (text: string, index: number): number => {
  let end = index;
  while (end < text.length && !WHITESPACE_CHAR_REG.test(text[end])) {
    end += 1;
  }
  return end;
};

const isInsideUrlPrefix = (text: string, index: number): boolean => {
  if (index <= 0) return false;
  const start = findNonWhitespaceSegmentStart(text, index);
  return URL_SCHEME_IN_SEGMENT_REG.test(text.slice(start, index));
};

// P837: match format tokens first and reject matches whose preceding non-whitespace
// segment contains a supported URL scheme, avoiding WebKit's O(N^2) variable-length
// lookbehind backtracking while preserving the exact match array shape ([full, undefined, g2]).
const matchWithUrlGuard = (text: string, regex: RegExp): RegExpMatchArray | null => {
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (!isInsideUrlPrefix(text, match.index)) {
      const result = [match[0], undefined, match[1]] as unknown as RegExpMatchArray;
      result.index = match.index;
      result.input = text;
      result.groups = undefined;
      return result;
    }
    const segEnd = findNonWhitespaceSegmentEnd(text, match.index);
    if (segEnd >= text.length) return null;
    regex.lastIndex = segEnd + 1;
  }
  return null;
};

const BOLD_MD_1 = '**';
const BOLD_PREFIX_1 = `${ESC_NEG_LB}\\*{2}`;
const BOLD_NEG_LA_1 = '(?!\\*)';
const BOLD_REG_1 = new RegExp(
  `${BOLD_PREFIX_1}${MIN_ANY}${BOLD_PREFIX_1}${BOLD_NEG_LA_1}`,
  'g'
);
export const BoldRule: InlineMDRule = {
  match: (text) => matchWithUrlGuard(text, BOLD_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return `<strong data-md="${BOLD_MD_1}">${parse(g2)}</strong>`;
  },
};

const ITALIC_MD_1 = '*';
const ITALIC_PREFIX_1 = `${ESC_NEG_LB}\\*`;
const ITALIC_NEG_LA_1 = '(?!\\*)';
const ITALIC_REG_1 = new RegExp(
  `${ITALIC_PREFIX_1}${MIN_ANY}${ITALIC_PREFIX_1}${ITALIC_NEG_LA_1}`,
  'g'
);
export const ItalicRule1: InlineMDRule = {
  match: (text) => matchWithUrlGuard(text, ITALIC_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return `<i data-md="${ITALIC_MD_1}">${parse(g2)}</i>`;
  },
};

// P497: `_` emphasis follows CommonMark's flanking rules, so an underscore inside a word stays literal
// (snake_case, SIGNED_IN_AGAIN, file_name.mjs) while `_word_` and `__word__` at word boundaries still match.
// `*` rules are unchanged. A `_` run opens when it is left-flanking and either not right-flanking or preceded by
// punctuation; it closes when it is right-flanking and either not left-flanking or followed by punctuation.
const UNDERSCORE_WHITESPACE = /\s/u;
// The code-span placeholders (U+E000 / U+E001, parser.ts) stand for the span's backticks: punctuation.
const UNDERSCORE_PUNCTUATION = /[\p{P}\p{S}\uE000\uE001]/u;
const URL_BEFORE_REG = /(?:https?|ftp|mailto|magnet):\/\/\S*$/;

type UnderscoreRun = { start: number; length: number; canOpen: boolean; canClose: boolean };

const underscoreRuns = (text: string): UnderscoreRun[] => {
  const runs: UnderscoreRun[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '_') {
      i += 1;
      continue;
    }
    const start = i;
    while (text[i] === '_') i += 1;
    const before = start > 0 ? text[start - 1] : '';
    const after = i < text.length ? text[i] : '';
    const beforeSpace = before === '' || UNDERSCORE_WHITESPACE.test(before);
    const afterSpace = after === '' || UNDERSCORE_WHITESPACE.test(after);
    const beforePunct = before !== '' && UNDERSCORE_PUNCTUATION.test(before);
    const afterPunct = after !== '' && UNDERSCORE_PUNCTUATION.test(after);
    const leftFlanking = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
    const rightFlanking = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
    // A backslash-escaped `_` is literal (EscapeRule) and neither opens nor closes.
    const escaped = before === '\\';
    runs.push({
      start,
      length: i - start,
      canOpen: !escaped && leftFlanking && (!rightFlanking || beforePunct),
      canClose: !escaped && rightFlanking && (!leftFlanking || afterPunct),
    });
  }
  return runs;
};

// Returns a match shaped like the regex rules' ([full, url group, content]) for a run of exactly `size` underscores
// opening and the nearest later run of the same size closing.
const matchUnderscoreEmphasis = (text: string, size: number): RegExpMatchArray | null => {
  const runs = underscoreRuns(text);
  for (let o = 0; o < runs.length; o += 1) {
    const opener = runs[o];
    if (opener.length === size && opener.canOpen && !URL_BEFORE_REG.test(text.slice(0, opener.start))) {
      const contentStart = opener.start + size;
      const closer = runs.slice(o + 1).find((run) => run.length === size && run.canClose && run.start > contentStart);
      if (closer) {
        const full = text.slice(opener.start, closer.start + size);
        const match = [full, undefined, text.slice(contentStart, closer.start)] as unknown as RegExpMatchArray;
        match.index = opener.start;
        match.input = text;
        return match;
      }
    }
  }
  return null;
};

const ITALIC_MD_2 = '_';
export const ItalicRule2: InlineMDRule = {
  match: (text) => matchUnderscoreEmphasis(text, 1),
  html: (parse, match) => {
    const [, , g2] = match;
    return `<i data-md="${ITALIC_MD_2}">${parse(g2)}</i>`;
  },
};

const UNDERLINE_MD_1 = '__';
export const UnderlineRule: InlineMDRule = {
  match: (text) => matchUnderscoreEmphasis(text, 2),
  html: (parse, match) => {
    const [, , g2] = match;
    return `<u data-md="${UNDERLINE_MD_1}">${parse(g2)}</u>`;
  },
};

const STRIKE_MD_1 = '~~';
const STRIKE_PREFIX_1 = `${ESC_NEG_LB}~{2}`;
const STRIKE_NEG_LA_1 = '(?!~)';
const STRIKE_REG_1 = new RegExp(
  `${STRIKE_PREFIX_1}${MIN_ANY}${STRIKE_PREFIX_1}${STRIKE_NEG_LA_1}`,
  'g'
);
export const StrikeRule: InlineMDRule = {
  match: (text) => matchWithUrlGuard(text, STRIKE_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return `<s data-md="${STRIKE_MD_1}">${parse(g2)}</s>`;
  },
};

const CODE_MD_1 = '`';
const CODE_REG_1 = /(?<!\\)(?<!\x60)\x60(?!\x60)([^\x60\n]+?)(?<!\\)(?<!\x60)\x60(?!\x60)/g;
const URL_CODE_GUARD_REG = /(?:https?|ftp|mailto|magnet):\/\/\S*$/;
const matchCodeSpan = (text: string): RegExpExecArray | null => {
  CODE_REG_1.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CODE_REG_1.exec(text)) !== null) {
    const beforeMatch = text.slice(0, match.index);
    if (!URL_CODE_GUARD_REG.test(beforeMatch)) return match;
    if (match[0].length === 0) CODE_REG_1.lastIndex += 1;
  }
  return null;
};
export const CodeRule: InlineMDRule = {
  match: matchCodeSpan,
  html: (parse, match) => {
    const [, g1] = match;
    return `<code data-md="${CODE_MD_1}">${g1}</code>`;
  },
};

const SPOILER_MD_1 = '||';
const SPOILER_PREFIX_1 = `${ESC_NEG_LB}\\|{2}`;
const SPOILER_NEG_LA_1 = '(?!\\|)';
const SPOILER_REG_1 = new RegExp(
  `${SPOILER_PREFIX_1}${MIN_ANY}${SPOILER_PREFIX_1}${SPOILER_NEG_LA_1}`,
  'g'
);
export const SpoilerRule: InlineMDRule = {
  match: (text) => matchWithUrlGuard(text, SPOILER_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return `<span data-md="${SPOILER_MD_1}" data-mx-spoiler>${parse(g2)}</span>`;
  },
};

const LINK_ALT = `\\[${MIN_ANY}\\]`;
// TODO(P313): Keep this target allowlist in sync with RenderBody.tsx's
// markdown gate until Markdown link parsing uses one shared predicate.
const LINK_TARGET_PREFIX = `(?:https?:\\/\\/|\\/sites\\/|\\/app\\/|\\/dev\\/fs\\/)`;
const LINK_URL = `\\((${LINK_TARGET_PREFIX}.+?)\\)`;
const IMAGE_REG_1 = new RegExp(`!${LINK_ALT}${LINK_URL}`);
export const ImageRule: InlineMDRule = {
  match: (text) => text.match(IMAGE_REG_1),
  html: (_parse, match) => {
    const [, alt, src] = match;
    return `<img alt="${alt}" src="${src}">`;
  },
};

const LINK_REG_1 = new RegExp(`${LINK_ALT}${LINK_URL}`);
export const LinkRule: InlineMDRule = {
  match: (text) => text.match(LINK_REG_1),
  html: (parse, match) => {
    const [, g1, g2] = match;
    return `<a data-md href="${g2}">${parse(g1)}</a>`;
  },
};

export const INLINE_SEQUENCE_SET = '[*_~`|]';
export const CAP_INLINE_SEQ = `(?=${INLINE_SEQUENCE_SET})${URL_NEG_LB}${INLINE_SEQUENCE_SET}`;
const ESC_SEQ_1 = `\\\\(${INLINE_SEQUENCE_SET})`;
const ESC_REG_1 = new RegExp(`${ESC_SEQ_1}`, 'g');
export const EscapeRule: InlineMDRule = {
  match: (text) => matchWithUrlGuard(text, ESC_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return g2;
  },
};
