import {
  BoldRule,
  CodeRule,
  EscapeRule,
  ImageRule,
  ItalicRule1,
  ItalicRule2,
  LinkRule,
  SpoilerRule,
  StrikeRule,
  UnderlineRule,
} from './rules';
import { runInlineRules } from './runner';
import { InlineMDParser } from './type';

const LeveledRules = [
  BoldRule,
  ItalicRule1,
  UnderlineRule,
  ItalicRule2,
  StrikeRule,
  SpoilerRule,
  ImageRule,
  LinkRule,
  EscapeRule,
];

// P355: code spans are replaced by placeholders before emphasis is matched, so `**move to `X`**` keeps both of
// its `**` markers in one piece, and `**` inside a code span is never emphasis. Placeholders inside an attribute
// value (an image alt or a link target) get the code span's source text back; elsewhere the <code> element.
const CODE_TOKEN_OPEN = '';
const CODE_TOKEN_CLOSE = '';
const CODE_TOKEN_REG = /(\d+)/g;
const ATTRIBUTE_VALUE_REG = /="[^"]*"/g;

const parseLeveledMD: InlineMDParser = (text) => {
  if (text === '') return text;
  return runInlineRules(text, LeveledRules, parseLeveledMD) ?? text;
};

/**
 * Parses inline markdown text into HTML using defined rules.
 *
 * @param text - The markdown text to be parsed.
 * @returns The parsed HTML or the original text if no markdown was found.
 */
export const parseInlineMD: InlineMDParser = (text) => {
  if (text === '') return text;
  // Text that already contains a placeholder character cannot be tokenized unambiguously; it keeps the
  // code-first order (code spans split the line before emphasis).
  if (text.includes(CODE_TOKEN_OPEN) || text.includes(CODE_TOKEN_CLOSE)) {
    const match = CodeRule.match(text);
    if (!match || typeof match.index !== 'number') return parseLeveledMD(text);
    return [
      parseInlineMD(text.slice(0, match.index)),
      CodeRule.html(parseInlineMD, match),
      parseInlineMD(text.slice(match.index + match[0].length)),
    ].join('');
  }

  const codes: { html: string; source: string }[] = [];
  let tokenized = text;
  let match = CodeRule.match(tokenized);
  while (match && typeof match.index === 'number') {
    codes.push({ html: CodeRule.html(parseInlineMD, match), source: match[0] });
    tokenized = `${tokenized.slice(0, match.index)}${CODE_TOKEN_OPEN}${codes.length - 1}${CODE_TOKEN_CLOSE}${tokenized.slice(
      match.index + match[0].length
    )}`;
    match = CodeRule.match(tokenized);
  }
  if (codes.length === 0) return parseLeveledMD(text);

  return parseLeveledMD(tokenized)
    .replace(ATTRIBUTE_VALUE_REG, (attribute) =>
      attribute.replace(CODE_TOKEN_REG, (_, index) => codes[Number(index)].source)
    )
    .replace(CODE_TOKEN_REG, (_, index) => codes[Number(index)].html);
};
