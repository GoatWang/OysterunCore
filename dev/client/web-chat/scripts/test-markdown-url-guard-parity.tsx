import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

// P837 Group A (A-00..A-12) and Group B (B-01..B-18):
// Differential semantic parity and adversarial boundary suite for the 6 URL_NEG_LB
// inline markdown rules/exports in `src/app/plugins/markdown/inline/rules.ts` and
// `src/app/plugins/markdown/utils.ts`.

const ORIGIN = 'https://h-optiona.test';
const SESSION_CHAT_URL = `${ORIGIN}/app/sessions/perf-session/chat`;

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: SESSION_CHAT_URL });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: dom.window.navigator.userAgent },
});
(dom.window as unknown as { fetch: unknown }).fetch = () =>
  Promise.reject(new Error('no network in parity test'));
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) {
    globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
  }
}
globals.location = dom.window.location;

const React = (await import('react')).default;
const { renderToStaticMarkup } = await import('react-dom/server');
const TestRenderer = (await import('react-test-renderer')).default;

const {
  BoldRule,
  ItalicRule1,
  UnderlineRule,
  ItalicRule2,
  StrikeRule,
  CodeRule,
  SpoilerRule,
  ImageRule,
  LinkRule,
  EscapeRule,
  CAP_INLINE_SEQ,
} = await import('../src/app/plugins/markdown/inline/rules');
const { runInlineRule, runInlineRules } = await import('../src/app/plugins/markdown/inline/runner');
const { parseInlineMD } = await import('../src/app/plugins/markdown/inline/parser');
const { parseBlockMD } = await import('../src/app/plugins/markdown/block/parser');
const {
  escapeMarkdownInlineSequences,
  unescapeMarkdownInlineSequences,
} = await import('../src/app/plugins/markdown/utils');
const { findAndReplace } = await import('../src/app/utils/findAndReplace');
const { sanitizeCustomHtml, sanitizeText } = await import('../src/app/utils/sanitize');
const { RenderBody } = await import('../src/app/components/message/RenderBody');
const { getReactCustomHtmlParser, LINKIFY_OPTS } = await import(
  '../src/app/plugins/react-custom-html-parser'
);
const {
  OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY,
  findMarkdownEscapeOffsets,
  readMarkdownEscapeOffsets,
  readOysterunMarkdownEscapeRecord,
  restoreMarkdownEscapes,
} = await import('../src/app/utils/markdownEscapeOffsets');
const { buildLinkAnnotations } = await import('../../../host-service/link-annotations.mjs');

import type { InlineMDParser, InlineMDRule } from '../src/app/plugins/markdown/inline/type';

// ============================================================================
// A-00: Independent immutable pre-fix baseline (NEVER imports candidate regexes)
// ============================================================================
const BASELINE_MIN_ANY = '(.+?)';
const BASELINE_URL_NEG_LB = '(?<!(https?|ftp|mailto|magnet):\\/\\/\\S*)';
const BASELINE_ESC_NEG_LB = '(?<!\\\\)';
const BASELINE_INLINE_SEQUENCE_SET = '[*_~`|]';

const BASELINE_BOLD_REG_1 = new RegExp(
  `${BASELINE_URL_NEG_LB}${BASELINE_ESC_NEG_LB}\\*{2}${BASELINE_MIN_ANY}${BASELINE_ESC_NEG_LB}\\*{2}(?!\\*)`
);
const BASELINE_ITALIC_REG_1 = new RegExp(
  `${BASELINE_URL_NEG_LB}${BASELINE_ESC_NEG_LB}\\*${BASELINE_MIN_ANY}${BASELINE_ESC_NEG_LB}\\*(?!\\*)`
);
const BASELINE_STRIKE_REG_1 = new RegExp(
  `${BASELINE_URL_NEG_LB}${BASELINE_ESC_NEG_LB}~{2}${BASELINE_MIN_ANY}${BASELINE_ESC_NEG_LB}~{2}(?!~)`
);
const BASELINE_SPOILER_REG_1 = new RegExp(
  `${BASELINE_URL_NEG_LB}${BASELINE_ESC_NEG_LB}\\|{2}${BASELINE_MIN_ANY}${BASELINE_ESC_NEG_LB}\\|{2}(?!\\|)`
);
const BASELINE_ESC_REG_1 = new RegExp(
  `${BASELINE_URL_NEG_LB}\\\\(${BASELINE_INLINE_SEQUENCE_SET})`
);
const BASELINE_CAP_INLINE_SEQ = `${BASELINE_URL_NEG_LB}${BASELINE_INLINE_SEQUENCE_SET}`;

const BaselineBoldRule: InlineMDRule = {
  match: (text) => text.match(BASELINE_BOLD_REG_1),
  html: (parse, match) => `<strong data-md="**">${parse(match[2])}</strong>`,
};
const BaselineItalicRule1: InlineMDRule = {
  match: (text) => text.match(BASELINE_ITALIC_REG_1),
  html: (parse, match) => `<i data-md="*">${parse(match[2])}</i>`,
};
const BaselineStrikeRule: InlineMDRule = {
  match: (text) => text.match(BASELINE_STRIKE_REG_1),
  html: (parse, match) => `<s data-md="~~">${parse(match[2])}</s>`,
};
const BaselineSpoilerRule: InlineMDRule = {
  match: (text) => text.match(BASELINE_SPOILER_REG_1),
  html: (parse, match) => `<span data-md="||" data-mx-spoiler>${parse(match[2])}</span>`,
};
const BaselineEscapeRule: InlineMDRule = {
  match: (text) => text.match(BASELINE_ESC_REG_1),
  html: (_parse, match) => match[2],
};

const BaselineLeveledRules: InlineMDRule[] = [
  BaselineBoldRule,
  BaselineItalicRule1,
  UnderlineRule,
  ItalicRule2,
  BaselineStrikeRule,
  BaselineSpoilerRule,
  ImageRule,
  LinkRule,
  BaselineEscapeRule,
];

const CODE_TOKEN_OPEN = '\uE000';
const CODE_TOKEN_CLOSE = '\uE001';
const CODE_TOKEN_REG = /\uE000(\d+)\uE001/g;
const ATTRIBUTE_VALUE_REG = /="[^"]*"/g;

const baselineParseLeveledMD: InlineMDParser = (text) => {
  if (text === '') return text;
  return runInlineRules(text, BaselineLeveledRules, baselineParseLeveledMD) ?? text;
};

const baselineParseInlineMD: InlineMDParser = (text) => {
  if (text === '') return text;
  if (text.includes(CODE_TOKEN_OPEN) || text.includes(CODE_TOKEN_CLOSE)) {
    const match = CodeRule.match(text);
    if (!match || typeof match.index !== 'number') return baselineParseLeveledMD(text);
    return [
      baselineParseInlineMD(text.slice(0, match.index)),
      CodeRule.html(baselineParseInlineMD, match),
      baselineParseInlineMD(text.slice(match.index + match[0].length)),
    ].join('');
  }

  const codes: { html: string; source: string }[] = [];
  let tokenized = text;
  let match = CodeRule.match(tokenized);
  while (match && typeof match.index === 'number') {
    codes.push({ html: CodeRule.html(baselineParseInlineMD, match), source: match[0] });
    tokenized = `${tokenized.slice(0, match.index)}${CODE_TOKEN_OPEN}${codes.length - 1}${CODE_TOKEN_CLOSE}${tokenized.slice(
      match.index + match[0].length
    )}`;
    match = CodeRule.match(tokenized);
  }
  if (codes.length === 0) return baselineParseLeveledMD(text);

  return baselineParseLeveledMD(tokenized)
    .replace(ATTRIBUTE_VALUE_REG, (attribute) =>
      attribute.replace(CODE_TOKEN_REG, (_, index) => codes[Number(index)].source)
    )
    .replace(CODE_TOKEN_REG, (_, index) => codes[Number(index)].html);
};

const baselineParseBlockMD = (text: string, withInline = true): string =>
  withInline ? parseBlockMD(text, baselineParseInlineMD) : parseBlockMD(text);

const baselineEscapeMarkdownInlineSequences = (text: string): string => {
  const regex = new RegExp(`(${BASELINE_CAP_INLINE_SEQ})`, 'g');
  const parts = findAndReplace(
    text,
    regex,
    (match) => `\\${match[1]}`,
    (t) => t
  );
  return parts.join('');
};

const baselineUnescapeMarkdownInlineSequences = (text: string): string =>
  runInlineRule(text, BaselineEscapeRule, (t) => {
    if (t === '') return t;
    return baselineUnescapeMarkdownInlineSequences(t);
  }) ?? text;

const assertMatchParity = (
  candidate: RegExpMatchArray | RegExpExecArray | null,
  baseline: RegExpMatchArray | RegExpExecArray | null,
  label: string
) => {
  if (baseline === null) {
    assert.equal(candidate, null, `${label}: expected null match, got ${candidate?.[0]}`);
    return;
  }
  assert.notEqual(candidate, null, `${label}: expected match ${JSON.stringify(baseline[0])}, got null`);
  assert.equal(candidate!.length, baseline.length, `${label}: match.length mismatch`);
  for (let i = 0; i < baseline.length; i += 1) {
    assert.strictEqual(
      candidate![i],
      baseline[i],
      `${label}: match[${i}] mismatch (got ${String(candidate![i])}, expected ${String(baseline[i])})`
    );
  }
  assert.strictEqual(candidate!.index, baseline.index, `${label}: match.index mismatch`);
  assert.strictEqual(candidate!.input, baseline.input, `${label}: match.input mismatch`);
};

const assertAllGlobalMatchesParity = (
  candidateReg: RegExp,
  baselineReg: RegExp,
  text: string,
  label: string
) => {
  candidateReg.lastIndex = 0;
  baselineReg.lastIndex = 0;
  let step = 0;
  while (true) {
    const c = candidateReg.exec(text);
    const b = baselineReg.exec(text);
    assertMatchParity(c, b, `${label} [global #${step}]`);
    if (b === null) break;
    step += 1;
  }
};

const RULE_PAIRS: ReadonlyArray<{
  name: string;
  candidate: InlineMDRule;
  baseline: InlineMDRule;
}> = [
  { name: 'BoldRule', candidate: BoldRule, baseline: BaselineBoldRule },
  { name: 'ItalicRule1', candidate: ItalicRule1, baseline: BaselineItalicRule1 },
  { name: 'StrikeRule', candidate: StrikeRule, baseline: BaselineStrikeRule },
  { name: 'SpoilerRule', candidate: SpoilerRule, baseline: BaselineSpoilerRule },
  { name: 'EscapeRule', candidate: EscapeRule, baseline: BaselineEscapeRule },
];

const assertFullParity = (text: string, label: string, options?: { checkSanitized?: boolean }) => {
  for (const { name, candidate, baseline } of RULE_PAIRS) {
    const cMatch = candidate.match(text);
    const bMatch = baseline.match(text);
    assertMatchParity(cMatch, bMatch, `${label} / ${name}`);
    if (cMatch && bMatch) {
      assert.strictEqual(
        candidate.html((s) => s, cMatch),
        baseline.html((s) => s, bMatch),
        `${label} / ${name}.html`
      );
    }
  }

  // Raw and wrapped CAP_INLINE_SEQ direct contract check
  const rawCand = text.match(new RegExp(CAP_INLINE_SEQ));
  const rawBase = text.match(new RegExp(BASELINE_CAP_INLINE_SEQ));
  assertMatchParity(rawCand, rawBase, `${label} / CAP_INLINE_SEQ raw`);
  assertAllGlobalMatchesParity(
    new RegExp(`(${CAP_INLINE_SEQ})`, 'g'),
    new RegExp(`(${BASELINE_CAP_INLINE_SEQ})`, 'g'),
    text,
    `${label} / CAP_INLINE_SEQ wrapped`
  );

  // Utilities
  assert.strictEqual(
    escapeMarkdownInlineSequences(text),
    baselineEscapeMarkdownInlineSequences(text),
    `${label} / escapeMarkdownInlineSequences`
  );
  assert.strictEqual(
    unescapeMarkdownInlineSequences(text),
    baselineUnescapeMarkdownInlineSequences(text),
    `${label} / unescapeMarkdownInlineSequences`
  );

  // Parsers
  assert.strictEqual(
    parseInlineMD(text),
    baselineParseInlineMD(text),
    `${label} / parseInlineMD`
  );
  assert.strictEqual(
    parseBlockMD(text, parseInlineMD),
    baselineParseBlockMD(text, true),
    `${label} / parseBlockMD`
  );

  if (options?.checkSanitized) {
    const candSanitized = sanitizeCustomHtml(parseBlockMD(sanitizeText(text), parseInlineMD));
    const baseSanitized = sanitizeCustomHtml(baselineParseBlockMD(sanitizeText(text), true));
    assert.strictEqual(candSanitized, baseSanitized, `${label} / sanitized HTML`);
  }
};

const mx = { getRoom: () => undefined, getUserId: () => '@owner:h-optiona.test' } as never;

const renderBodyDom = (props: {
  body: string;
  customBody?: string;
  oysterunLinkAnnotations?: unknown[];
  oysterunSourceEventId?: string;
  oysterunMarkdownEscapeOffsets?: unknown;
}) => {
  const html = renderToStaticMarkup(
    React.createElement(RenderBody, {
      body: props.body,
      customBody: props.customBody,
      oysterunLinkAnnotations: props.oysterunLinkAnnotations as never,
      oysterunSourceEventId: props.oysterunSourceEventId,
      oysterunMarkdownEscapeOffsets: props.oysterunMarkdownEscapeOffsets,
      htmlReactParserOptions: getReactCustomHtmlParser(mx, '!room:h-optiona.test', {
        linkifyOpts: LINKIFY_OPTS,
      }),
      linkifyOpts: LINKIFY_OPTS,
    })
  );
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return { html, holder };
};

let passed = 0;
const failures: string[] = [];
const check = (id: string, fn: () => void) => {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${id}`);
  } catch (err) {
    failures.push(`${id}: ${(err as Error).message}`);
    console.error(`FAIL ${id}: ${(err as Error).message}`);
  }
};

// ============================================================================
// Group A: Differential semantic parity and capture group contracts
// ============================================================================
check('A-00: independent immutable baseline differs from candidate CAP_INLINE_SEQ and matches strictly', () => {
  assert.notStrictEqual(
    CAP_INLINE_SEQ,
    BASELINE_CAP_INLINE_SEQ,
    'candidate CAP_INLINE_SEQ must be optimized relative to immutable pre-fix baseline'
  );
  assert.ok(CAP_INLINE_SEQ.startsWith('(?=[*_~`|])'), 'CAP_INLINE_SEQ starts with non-capturing lookahead');
  const m = BoldRule.match('a **b** c');
  assert.ok(m !== null);
  assert.strictEqual(m.length, 3);
  assert.strictEqual(m[0], '**b**');
  assert.strictEqual(m[1], undefined);
  assert.strictEqual(m[2], 'b');
  assert.strictEqual(m.index, 2);
  assert.strictEqual(m.input, 'a **b** c');
});

check('A-01..A-04: BoldRule, ItalicRule1, StrikeRule, SpoilerRule direct match contracts', () => {
  const cases = [
    '**bold**',
    'x **bold** y',
    '*italic*',
    'x *italic* y',
    '~~strike~~',
    'x ~~strike~~ y',
    '||spoiler||',
    'x ||spoiler|| y',
    'https://example.com/**no** **yes**',
    'https://example.com/*no* *yes*',
    'https://example.com/~~no~~ ~~yes~~',
    'https://example.com/||no|| ||yes||',
    'https://example.com/**a **b**',
    'https://example.com/*a *b*',
    'https://example.com/~~a ~~b~~',
    'https://example.com/||a ||b||',
  ];
  for (const input of cases) {
    assertFullParity(input, `A-01..A-04 (${input})`, { checkSanitized: true });
  }
});

check('A-05: EscapeRule direct contract across [*_~`|] and non-matching escapes', () => {
  for (const ch of ['*', '_', '~', '`', '|']) {
    const sample = `pre \\${ch} post`;
    const c = EscapeRule.match(sample);
    const b = BaselineEscapeRule.match(sample);
    assertMatchParity(c, b, `A-05 EscapeRule \\${ch}`);
    assert.ok(c !== null);
    assert.strictEqual(c[0], `\\${ch}`);
    assert.strictEqual(c[1], undefined);
    assert.strictEqual(c[2], ch);
    assert.strictEqual(c.index, 4);
    assert.strictEqual(c.input, sample);
    assert.strictEqual(EscapeRule.html((s) => s, c), ch);
  }
  for (const nonMatch of ['\\a', '\\.', '\\[', '\\]', '\\\\', 'trailing \\', '\\']) {
    const c = EscapeRule.match(nonMatch);
    const b = BaselineEscapeRule.match(nonMatch);
    assert.strictEqual(c, null, `EscapeRule should not match ${JSON.stringify(nonMatch)}`);
    assert.strictEqual(b, null);
  }
});

check('A-06: CAP_INLINE_SEQ raw [c, undefined] & wrapped [c, c, undefined] without ESC_NEG_LB', () => {
  const rawReg = new RegExp(CAP_INLINE_SEQ);
  const rawBaseReg = new RegExp(BASELINE_CAP_INLINE_SEQ);
  for (const ch of ['*', '_', '~', '`', '|']) {
    const text = `abc ${ch} def`;
    const c = text.match(rawReg);
    const b = text.match(rawBaseReg);
    assertMatchParity(c, b, `A-06 raw ${ch}`);
    assert.ok(c !== null);
    assert.strictEqual(c.length, 2);
    assert.strictEqual(c[0], ch);
    assert.strictEqual(c[1], undefined);
    assert.strictEqual(c.index, 4);
    assert.strictEqual(c.input, text);

    const wrappedCand = new RegExp(`(${CAP_INLINE_SEQ})`, 'g').exec(text);
    const wrappedBase = new RegExp(`(${BASELINE_CAP_INLINE_SEQ})`, 'g').exec(text);
    assertMatchParity(wrappedCand, wrappedBase, `A-06 wrapped ${ch}`);
    assert.ok(wrappedCand !== null);
    assert.strictEqual(wrappedCand.length, 3);
    assert.strictEqual(wrappedCand[0], ch);
    assert.strictEqual(wrappedCand[1], ch);
    assert.strictEqual(wrappedCand[2], undefined);
  }
  // Must NOT apply ESC_NEG_LB: `a\*b` still matches `*` and escapes to `a\\*b`
  const escSample = 'a\\*b';
  const escMatch = escSample.match(rawReg);
  assert.ok(escMatch !== null);
  assert.strictEqual(escMatch[0], '*');
  assert.strictEqual(escMatch[1], undefined);
  assert.strictEqual(escMatch.index, 2);
  assert.strictEqual(escapeMarkdownInlineSequences(escSample), 'a\\\\*b');
  assert.strictEqual(
    escapeMarkdownInlineSequences(escSample),
    baselineEscapeMarkdownInlineSequences(escSample)
  );
});

check('A-07: Empty, plain text, Emoji+CJK UTF-16 indices, pure URL input', () => {
  const inputs = [
    '',
    'plain text without markdown',
    '😀中文 **bold**',
    '😀中文 *italic* ~~s~~ ||p|| \\*',
    'https://example.com/a**b**c',
    '😀 https://example.com/a**b**c **real**',
  ];
  for (const input of inputs) {
    assertFullParity(input, `A-07 (${input})`, { checkSanitized: true });
  }
  const emojiBold = BoldRule.match('😀中文 **bold**');
  assert.ok(emojiBold !== null);
  assert.strictEqual(emojiBold.index, 5, 'UTF-16 index: surrogate pair (2) + 2 CJK + 1 space = 5');
  assert.strictEqual(emojiBold.input, '😀中文 **bold**');
});

check('A-08: Earliest match and same-index precedence', () => {
  const cases: Array<[string, string | null]> = [
    ['before *one* then **two**', null],
    ['***bold-italic***', '<strong data-md="**"><i data-md="*">bold-italic</i></strong>'],
    ['~~a~~ **b** ||c||', null],
    ['\\*literal\\* then *real*', null],
  ];
  for (const [input, expectedHtml] of cases) {
    assertFullParity(input, `A-08 (${input})`, { checkSanitized: true });
    if (expectedHtml !== null) {
      assert.strictEqual(parseInlineMD(input), expectedHtml);
    }
  }
});

check('A-09: Block parsing integration (headings, quotes, lists, tables, fences, no-inline mode)', () => {
  const blocks = [
    '# Heading **bold** and https://example.com/a*b*c',
    '> Quote *italic* and https://example.com/a**b**c\n> Second line ~~strike~~',
    '- Item 1 **b**\n- Item 2 https://example.com/x*y*z\n- Item 3 ||secret||',
    '| Col A | Col B |\n| --- | --- |\n| **bold** | https://example.com/a*b*c |\n| \\*lit\\* | `code` |',
    '```ts\nconst x = "**not bold**";\n```\nAfter **bold**',
  ];
  for (const block of blocks) {
    assert.strictEqual(parseBlockMD(block, parseInlineMD), baselineParseBlockMD(block, true));
    assert.strictEqual(parseBlockMD(block), baselineParseBlockMD(block, false));
    const candSanitized = sanitizeCustomHtml(parseBlockMD(sanitizeText(block), parseInlineMD));
    const baseSanitized = sanitizeCustomHtml(baselineParseBlockMD(sanitizeText(block), true));
    assert.strictEqual(candSanitized, baseSanitized);
  }
  const tableHtml = parseBlockMD(blocks[3], parseInlineMD);
  assert.ok(tableHtml.includes('data-oysterun-md='), 'table preserves data-oysterun-md attribute');
});

check('A-10: Editor utils round-trip and parity', () => {
  const inputs = [
    '**bold** _under_ ~~s~~ ||p||',
    'a\\*b',
    'https://example.com/a*b_c~d|e',
    '中文**粗體**中文',
    'https://example.com/a*b **after**',
    '**https://example.com/a*b**',
  ];
  for (const input of inputs) {
    assertFullParity(input, `A-10 (${input})`);
  }
  for (const roundTripInput of [
    '**bold** _under_ ~~s~~ ||p||',
    'https://example.com/a*b_c~d|e',
    '中文**粗體**中文',
  ]) {
    assert.strictEqual(
      unescapeMarkdownInlineSequences(escapeMarkdownInlineSequences(roundTripInput)),
      roundTripInput,
      `round-trip failed for ${roundTripInput}`
    );
  }
});

const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), 'oysterun-p837-parity-')));

try {
  mkdirSync(join(tempRoot, 'docs'), { recursive: true });
  const sampleFile = join(tempRoot, 'docs', 'report.md');
  writeFileSync(sampleFile, '# Report\n');
  const secondFile = join(tempRoot, 'docs', 'other.md');
  writeFileSync(secondFile, '# Other\n');
  const configTs = join(tempRoot, 'docs', 'config.ts');
  writeFileSync(configTs, 'export const ok = true;\n');
  const lockedFile = join(tempRoot, 'docs', 'locked.md');
  writeFileSync(lockedFile, 'secret\n');
  chmodSync(lockedFile, 0o000);

  check('A-11: RenderBody annotation bridge (file_preview_link + external_url) on session route', () => {
    const body = `Check **summary**: [report.md](file://${sampleFile}) and [Docs](https://example.com/a*b*c?q=**1**) done.`;
    const annotations = buildLinkAnnotations({ text: body, agentId: 'perf', agentRoot: tempRoot });
    const { html, holder } = renderBodyDom({
      body,
      oysterunLinkAnnotations: annotations,
      oysterunSourceEventId: '$evtA11',
    });

    assert.ok(!html.includes('__oa_link'), 'zero __oa_link leakage');
    assert.ok(!html.includes('__oa_bridge'), 'zero __oa_bridge leakage');
    assert.strictEqual(holder.querySelector('strong')?.textContent, 'summary', 'formatting preserved (no plain fallback)');

    const anchors = [...holder.querySelectorAll('a')];
    assert.strictEqual(anchors.length, 2, `expected 2 anchors, got ${anchors.length}`);

    const fileAnchor = anchors[0];
    assert.strictEqual(fileAnchor.textContent, 'report.md');
    const fileUrl = new URL(fileAnchor.getAttribute('href') || '', ORIGIN);
    assert.strictEqual(fileUrl.pathname, '/app/sessions/perf-session/file-preview');
    assert.strictEqual(fileUrl.searchParams.get('path'), sampleFile);
    assert.strictEqual(
      fileUrl.searchParams.get('return_path'),
      '/app/sessions/perf-session/chat?focus_event_id=%24evtA11'
    );

    const extAnchor = anchors[1];
    assert.strictEqual(extAnchor.textContent, 'Docs');
    assert.strictEqual(extAnchor.getAttribute('href'), 'https://example.com/a*b*c?q=**1**');
    assert.strictEqual(extAnchor.getAttribute('target'), '_blank');
    assert.strictEqual(extAnchor.getAttribute('rel'), 'noreferrer noopener');
  });

  check('A-12: Fixed-seed randomized differential fuzzing (>=5,000 cases, zero diff)', () => {
    let state = 0x837a12f1 >>> 0;
    const nextRand = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(nextRand() * arr.length)];

    const tokens = [
      'a',
      'b',
      'x',
      ' ',
      '\t',
      '\n',
      '\u3000',
      '中',
      '文',
      '😀',
      '*',
      '**',
      '***',
      '_',
      '__',
      '~',
      '~~',
      '`',
      '|',
      '||',
      '\\',
      '\\\\',
      '\\*',
      '\\**',
      '\\~',
      '\\|',
      'http://',
      'https://',
      'ftp://',
      'mailto://',
      'magnet://',
      'HTTPS://',
      'file:///',
      'mailto:',
      '[',
      ']',
      '(',
      ')',
      '/',
      '?',
      '#',
      '&',
      '\uE000',
      '\uE001',
    ] as const;

    const TOTAL = 5500;
    for (let i = 0; i < TOTAL; i += 1) {
      const targetLen = Math.floor(nextRand() * 129);
      let s = '';
      while (s.length < targetLen) {
        const tok = pick(tokens);
        if (s.length + tok.length > 128) break;
        s += tok;
      }
      assertFullParity(s, `A-12 fuzz #${i}`);
    }
  });

  // ============================================================================
  // Group B: Side-effect & adversarial boundary matrix (B-01..B-18)
  // ============================================================================
  check('B-01: Multiple backslashes and escaped openers (alone, mid-sentence, line-start)', () => {
    const exactExpectations: Array<[string, string]> = [
      ['\\\\**bold**', '\\*<i data-md="*">bold*</i>'],
      ['\\\\*italic*', '\\*italic*'],
      ['\\\\\\**x**', '\\\\*<i data-md="*">x*</i>'],
    ];
    for (const [input, expected] of exactExpectations) {
      assert.strictEqual(parseInlineMD(input), expected, `B-01 exact ${input}`);
      assertFullParity(input, `B-01 exact (${input})`, { checkSanitized: true });
    }

    const patterns = [
      '\\*',
      '\\**',
      '\\**bold**',
      '\\\\**bold**',
      '\\\\*italic*',
      '\\\\\\**x**',
      '\\*not italic*',
      '\\*not italic\\*',
      '\\~~',
      '\\||',
      '\\\\',
      '\\\\\\*',
    ];
    for (const pat of patterns) {
      for (const variant of [pat, `prefix ${pat} suffix`, `line1\n${pat} end`]) {
        assertFullParity(variant, `B-01 (${variant})`, { checkSanitized: true });
      }
    }
  });

  check('B-02: Escaped closers', () => {
    const inputs = [
      '**one\\**two**',
      '*one\\*two*',
      '~~one\\~~two~~',
      '||one\\||two||',
      '**x\\**',
      '*x\\*',
      '~~x\\~~',
      '||x\\||',
    ];
    for (const input of inputs) {
      assertFullParity(input, `B-02 (${input})`, { checkSanitized: true });
    }
  });

  check('B-03: 150-case URL exclusion Cartesian product (5 schemes x 10 symbols x 3 positions)', () => {
    const schemes = ['http', 'https', 'ftp', 'mailto', 'magnet'] as const;
    const symbols = [
      '*x*',
      '**x**',
      '~~x~~',
      '||x||',
      '\\*',
      '\\_',
      '\\~',
      '\\`',
      '\\|',
      '\\\\',
    ] as const;
    const positions = ['path', 'query', 'hash'] as const;

    let count = 0;
    for (const scheme of schemes) {
      for (const sym of symbols) {
        for (const pos of positions) {
          count += 1;
          const url =
            pos === 'path'
              ? `${scheme}://example.com/a/${sym}/b`
              : pos === 'query'
                ? `${scheme}://example.com/p?k=${sym}&z=1`
                : `${scheme}://example.com/p#${sym}`;
          assertFullParity(url, `B-03 #${count} (${url})`, { checkSanitized: true });

          // Inside URL: no formatting tags triggered and no extra backslash inserted by escape
          const parsedUrl = parseInlineMD(url);
          assert.ok(
            !/<(strong|i|s|span|code)\b/.test(parsedUrl),
            `B-03 URL should not trigger formatting: ${url} => ${parsedUrl}`
          );
          assert.strictEqual(
            escapeMarkdownInlineSequences(url),
            url,
            `B-03 escape should not add backslashes inside URL: ${url}`
          );

          // Trailing bold after whitespace MUST still match
          const withOutside = `${url} **outside**`;
          assertFullParity(withOutside, `B-03 #${count} outside`);
          assert.ok(
            parseInlineMD(withOutside).includes('<strong data-md="**">outside</strong>'),
            `B-03 outside bold missing for ${withOutside}`
          );
        }
      }
    }
    assert.strictEqual(count, 150);
  });

  check('B-04: URL guard boundaries and non-standard schemes', () => {
    const cases = [
      'prefixhttps://example.com/a*b*c',
      'HTTPS://example.com/a*b*c',
      'mailto:user*name*@example.com',
      'file:///tmp/a*b*c',
      'https://example.com/a**x**中文',
      'https://example.com/a **bold**',
      'https://example.com/a\t**bold**',
      'https://example.com/a\n**bold**',
      'https://example.com/a\u3000**bold**',
      '**https://example.com/a**',
    ];
    for (const input of cases) {
      assertFullParity(input, `B-04 (${input})`, { checkSanitized: true });
    }
    assert.strictEqual(
      parseInlineMD('prefixhttps://example.com/a*b*c'),
      'prefixhttps://example.com/a*b*c',
      'prefixhttps:// stays guarded (no ^ anchor)'
    );
    assert.strictEqual(
      parseInlineMD('HTTPS://example.com/a*b*c'),
      'HTTPS://example.com/a<i data-md="*">b</i>c',
      'HTTPS:// is case-sensitive and NOT guarded'
    );
    assert.strictEqual(
      parseInlineMD('mailto:user*name*@example.com'),
      'mailto:user<i data-md="*">name</i>@example.com'
    );
    assert.strictEqual(
      parseInlineMD('file:///tmp/a*b*c'),
      'file:///tmp/a<i data-md="*">b</i>c'
    );
    assert.strictEqual(
      parseInlineMD('**https://example.com/a**'),
      '<strong data-md="**">https://example.com/a</strong>'
    );
    for (const ws of [' ', '\t', '\n', '\u3000']) {
      assert.ok(
        parseInlineMD(`https://example.com/a${ws}**bold**`).includes('<strong data-md="**">bold</strong>')
      );
    }
  });

  check('B-05: Dense-symbol URLs parity (6 tokens x k=8,32,128,512)', () => {
    const tokens = ['*a', '**a', '~~a', '||a', '\\*', '_'] as const;
    const sizes = [8, 32, 128, 512] as const;
    for (const token of tokens) {
      for (const k of sizes) {
        const url = `https://example.com/${token.repeat(k)}`;
        assertFullParity(url, `B-05 (${token} x ${k})`);
        const withTail = `${url} **outside**`;
        assertFullParity(withTail, `B-05 tail (${token} x ${k})`);
      }
    }
  });

  check('B-06: Long bridge file annotations (120-level deep path, single/multi + unsupported)', () => {
    const deepSegments = Array.from({ length: 120 }, (_, i) => `seg${String(i).padStart(3, '0')}`).join('/');
    const deepPath1 = `${tempRoot}/${deepSegments}/alpha_report.md`;
    const deepPath2 = `${tempRoot}/${deepSegments}/beta_report.md`;
    const body = [
      'Deep files:',
      `1. [alpha_report.md](file://${deepPath1})`,
      `2. [beta_report.md](file://${deepPath2})`,
      '3. [missing.md](/Users/nobody/missing_deep.md)',
    ].join('\n');

    const a1Start = body.indexOf(`[alpha_report.md](file://${deepPath1})`);
    const a1Raw = `[alpha_report.md](file://${deepPath1})`;
    const a2Start = body.indexOf(`[beta_report.md](file://${deepPath2})`);
    const a2Raw = `[beta_report.md](file://${deepPath2})`;
    const uStart = body.indexOf('[missing.md](/Users/nobody/missing_deep.md)');
    const uRaw = '[missing.md](/Users/nobody/missing_deep.md)';

    const annotations = [
      {
        kind: 'file_preview_link',
        source: 'markdown_link',
        display_text: 'alpha_report.md',
        collapsed_display_text: 'alpha_report.md',
        path_display_text: deepPath1,
        file_path: deepPath1,
        raw_text: a1Raw,
        target: `/app/file-preview?path=${encodeURIComponent(deepPath1)}&mode=rendered`,
        start_utf16: a1Start,
        end_utf16: a1Start + a1Raw.length,
      },
      {
        kind: 'file_preview_link',
        source: 'markdown_link',
        display_text: 'beta_report.md',
        collapsed_display_text: 'beta_report.md',
        path_display_text: deepPath2,
        file_path: deepPath2,
        raw_text: a2Raw,
        target: `/app/file-preview?path=${encodeURIComponent(deepPath2)}&mode=rendered`,
        start_utf16: a2Start,
        end_utf16: a2Start + a2Raw.length,
      },
      {
        kind: 'unsupported_local_path',
        source: 'markdown_link',
        display_text: 'missing.md',
        raw_text: uRaw,
        target: '/Users/nobody/missing_deep.md',
        start_utf16: uStart,
        end_utf16: uStart + uRaw.length,
      },
    ];

    const { html, holder } = renderBodyDom({
      body,
      oysterunLinkAnnotations: annotations,
      oysterunSourceEventId: '$evtB06',
    });
    assert.ok(!html.includes('__oa_link'), 'B-06 no __oa_link leak');
    assert.ok(!html.includes('__oa_bridge'), 'B-06 no __oa_bridge leak');

    const anchors = [...holder.querySelectorAll('a')];
    assert.strictEqual(anchors.length, 2, 'B-06 exactly 2 clickable anchors (no dup/drop)');
    assert.strictEqual(anchors[0].textContent, 'alpha_report.md');
    assert.strictEqual(anchors[1].textContent, 'beta_report.md');

    const url0 = new URL(anchors[0].getAttribute('href') || '', ORIGIN);
    const url1 = new URL(anchors[1].getAttribute('href') || '', ORIGIN);
    assert.strictEqual(url0.searchParams.get('path'), deepPath1);
    assert.strictEqual(url1.searchParams.get('path'), deepPath2);
    assert.strictEqual(
      url0.searchParams.get('return_path'),
      '/app/sessions/perf-session/chat?focus_event_id=%24evtB06'
    );
    assert.strictEqual(
      url1.searchParams.get('return_path'),
      '/app/sessions/perf-session/chat?focus_event_id=%24evtB06'
    );
    assert.ok(holder.textContent?.includes('missing.md'), 'unsupported path stays plain text');
  });

  check('B-07: Annotation clickable-only index and same-label recovery', () => {
    const body = [
      '- [Missing](/Users/nobody/nonexistent.md)',
      `- [Open](file://${sampleFile})`,
      `- [Open](file://${secondFile})`,
    ].join('\n');
    const annotations = buildLinkAnnotations({ text: body, agentId: 'perf', agentRoot: tempRoot });
    assert.strictEqual(annotations[0].kind, 'unsupported_local_path');
    assert.strictEqual(annotations[1].kind, 'file_preview_link');
    assert.strictEqual(annotations[2].kind, 'file_preview_link');

    const { html, holder } = renderBodyDom({ body, oysterunLinkAnnotations: annotations });
    assert.ok(!html.includes('__oa_link'));
    assert.ok(!html.includes('__oa_bridge'));
    const anchors = [...holder.querySelectorAll('a')];
    assert.strictEqual(anchors.length, 2);
    assert.strictEqual(anchors[0].textContent, 'Open');
    assert.strictEqual(anchors[1].textContent, 'Open');
    const p0 = new URL(anchors[0].getAttribute('href') || '', ORIGIN).searchParams.get('path');
    const p1 = new URL(anchors[1].getAttribute('href') || '', ORIGIN).searchParams.get('path');
    assert.strictEqual(p0, sampleFile);
    assert.strictEqual(p1, secondFile);
  });

  check('B-08: Markdown links with formatted labels, internal routes, and images', () => {
    const cases = [
      '[**bold** & *italic*](https://example.com/a*b*c?q=**q**#~~z~~)',
      '[Site](/sites/demo)',
      '[Scheduler](/app/scheduler)',
      '[FS](/dev/fs/report.md)',
      '![alt text](https://example.com/img*1*.png)',
    ];
    for (const input of cases) {
      assertFullParity(input, `B-08 (${input})`, { checkSanitized: true });
    }
    const parsedLink = parseInlineMD(cases[0]);
    assert.ok(parsedLink.includes('href="https://example.com/a*b*c?q=**q**#~~z~~"'));
    assert.ok(parsedLink.includes('<strong data-md="**">bold</strong>'));
    assert.ok(parsedLink.includes('<i data-md="*">italic</i>'));
  });

  check('B-09: Overlapping, nested, and adjacent formatting', () => {
    const cases = [
      '***bold-italic***',
      '**outer *inner* end**',
      '*outer **inner** end*',
      '~~**bold**~~',
      '||**secret**||',
      '**one****two**',
      '****x****',
      '~~~x~~~',
      '||||x||||',
    ];
    for (const input of cases) {
      assertFullParity(input, `B-09 (${input})`, { checkSanitized: true });
    }
  });

  check('B-10: CJK and Unicode boundaries (P640/P653)', () => {
    const cases = [
      '中文**粗體**中文',
      '中文https://example.com/a*b*c中文',
      '請看https://example.com/a。下一句',
      '😀中文**粗體**中文',
    ];
    for (const input of cases) {
      assertFullParity(input, `B-10 (${input})`, { checkSanitized: true });
    }
    const { holder } = renderBodyDom({ body: '請看https://example.com/a。下一句' });
    const anchors = [...holder.querySelectorAll('a')];
    assert.strictEqual(anchors.length, 1);
    assert.strictEqual(anchors[0].getAttribute('href'), 'https://example.com/a');
  });

  check('B-11: P497 underscores and code placeholder adjacency', () => {
    const cases = [
      'snake_case',
      'SIGNED_IN_AGAIN',
      '__init__.py',
      '_word_',
      '__word__',
      '(_中文_)',
      'https://example.com/a_b_c',
      '`code`_x_',
    ];
    for (const input of cases) {
      assertFullParity(input, `B-11 (${input})`, { checkSanitized: true });
    }
  });

  check('B-12: P499 editor escape offset record and m.new_content priority', () => {
    const source = '😀 \\*x\\* /sites/demo';
    const body = '😀 *x* /sites/demo';
    const offsets = findMarkdownEscapeOffsets(source, body);
    assert.deepStrictEqual(offsets, [3, 5]);
    assert.strictEqual(restoreMarkdownEscapes(body, offsets!), source);
    assert.deepStrictEqual(readMarkdownEscapeOffsets(body, offsets), [3, 5]);

    for (const invalid of [[5, 3], [-1], [1.5], ['3'], [99], [], 'bad', null]) {
      assert.strictEqual(readMarkdownEscapeOffsets(body, invalid), undefined);
    }

    const staleEdit = {
      body: '*x*',
      'm.relates_to': { rel_type: 'm.replace', event_id: '$orig' },
      'm.new_content': { body: 'edited' },
      [OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY]: [0, 2],
    };
    assert.strictEqual(readOysterunMarkdownEscapeRecord(staleEdit), undefined);
    const freshEdit = {
      ...staleEdit,
      'm.new_content': { body: '*x*', [OYSTERUN_MARKDOWN_ESCAPE_OFFSETS_KEY]: [0, 2] },
    };
    assert.deepStrictEqual(readOysterunMarkdownEscapeRecord(freshEdit), [0, 2]);

    const { holder } = renderBodyDom({
      body,
      oysterunMarkdownEscapeOffsets: offsets,
      oysterunLinkAnnotations: [
        {
          kind: 'browser_link',
          source: 'p499',
          raw_text: '/sites/demo',
          display_text: '/sites/demo',
          target: '/sites/demo',
          start_utf16: body.indexOf('/sites/demo'),
          end_utf16: body.length,
        },
      ],
    });
    assert.strictEqual(holder.querySelectorAll('i,em').length, 0, 'escaped *x* stays literal');
    assert.ok(holder.textContent?.includes('😀 *x* /sites/demo'));
    assert.strictEqual(holder.querySelectorAll('a').length, 1);
  });

  check('B-13: P796 file:// fallback to plain text (6 variants, zero file: links or stray \\)', () => {
    const variants = [
      `[missing.md](file://${tempRoot}/docs/missing.md)`,
      `[locked.md](file://${lockedFile})`,
      `[remote.md](file://localhost${sampleFile})`,
      `[bad.md](file://${tempRoot}/%E4.md)`,
      '[win.md](file:///C:/Users/me/win.md)',
      '[rel.md](file:rel.md)',
    ];
    for (const v of variants) {
      const annotations = buildLinkAnnotations({ text: v, agentId: 'perf', agentRoot: tempRoot });
      const { holder } = renderBodyDom({ body: v, oysterunLinkAnnotations: annotations });
      const anchors = [...holder.querySelectorAll('a')];
      assert.strictEqual(anchors.length, 0, `B-13 should have zero links for ${v}`);
      assert.ok(!holder.innerHTML.includes('file:'), `B-13 no file: href for ${v}`);
      assert.ok(!holder.textContent?.includes('\\'), `B-13 no stray backslash for ${v}`);
    }
  });

  check('B-14: Code spans and reserved characters (U+E000 / U+E001)', () => {
    const cases = [
      '`**not bold**` and **bold**',
      '[**move to `X`**](https://example.com/a)',
      '[link](https://example.com/a`b`c) and `code`',
      'literal \uE0000\uE001 and `code` and **bold**',
      'literal \uE001 only and *italic*',
    ];
    for (const input of cases) {
      assertFullParity(input, `B-14 (${input})`, { checkSanitized: true });
    }
    const clean = parseInlineMD('[**move to `X`**](https://example.com/a)');
    assert.ok(!clean.includes('\uE000') && !clean.includes('\uE001'), 'no placeholder leak');
    assert.ok(clean.includes('<code data-md="`">X</code>'));
    const attrRestore = parseInlineMD('[link](https://example.com/a`b`c) and `code`');
    assert.ok(attrRestore.includes('href="https://example.com/a`b`c"'));
    assert.ok(!attrRestore.includes('\uE000') && !attrRestore.includes('\uE001'));
  });

  check('B-15: P663/P804 code and annotation interaction', () => {
    const body = [
      `Clickable: [Open \`config.ts\`](file://${configTs})`,
      `Inline blocked: \`[Blocked](file://${configTs})\``,
      'Fenced blocked:',
      '```md',
      `[Fenced](file://${configTs})`,
      '```',
      '- List fenced blocked:',
      '  ```md',
      `  [ListFenced](file://${configTs})`,
      '  ```',
    ].join('\n');

    // Include synthetic legacy annotations targeting the code blocks to verify blocking
    const annotations = buildLinkAnnotations({ text: body, agentId: 'perf', agentRoot: tempRoot });
    const inlineRaw = `[Blocked](file://${configTs})`;
    const inlineStart = body.indexOf(inlineRaw);
    const fencedRaw = `[Fenced](file://${configTs})`;
    const fencedStart = body.indexOf(fencedRaw);
    const listFencedRaw = `[ListFenced](file://${configTs})`;
    const listFencedStart = body.indexOf(listFencedRaw);

    const legacyInjected = [
      ...annotations,
      {
        kind: 'file_preview_link',
        source: 'markdown_link',
        display_text: 'Blocked',
        raw_text: inlineRaw,
        target: `/app/file-preview?path=${encodeURIComponent(configTs)}`,
        start_utf16: inlineStart,
        end_utf16: inlineStart + inlineRaw.length,
      },
      {
        kind: 'file_preview_link',
        source: 'markdown_link',
        display_text: 'Fenced',
        raw_text: fencedRaw,
        target: `/app/file-preview?path=${encodeURIComponent(configTs)}`,
        start_utf16: fencedStart,
        end_utf16: fencedStart + fencedRaw.length,
      },
      {
        kind: 'file_preview_link',
        source: 'markdown_link',
        display_text: 'ListFenced',
        raw_text: listFencedRaw,
        target: `/app/file-preview?path=${encodeURIComponent(configTs)}`,
        start_utf16: listFencedStart,
        end_utf16: listFencedStart + listFencedRaw.length,
      },
    ];

    const { holder } = renderBodyDom({ body, oysterunLinkAnnotations: legacyInjected });
    const anchors = [...holder.querySelectorAll('a')];
    assert.strictEqual(anchors.length, 1, `expected only 1 clickable link, got ${anchors.length}`);
    assert.strictEqual(anchors[0].textContent, 'Open config.ts');
    assert.strictEqual(anchors[0].querySelector('code')?.textContent, 'config.ts');
  });

  check('B-16: Unclosed and very long malformed prefixes', () => {
    const cases = [
      '*',
      '**',
      '***',
      '~~',
      '||',
      '**open',
      `**${'a'.repeat(2000)}`,
      `https://example.com/${'a'.repeat(2000)}*`,
      `https://example.com/${'a'.repeat(2000)}**`,
    ];
    for (const input of cases) {
      assertFullParity(input, `B-16 (len=${input.length})`);
    }
  });

  check('B-17: Markdown tables with formatting, links, escapes, inline code & data-oysterun-md', () => {
    const table = [
      '| Feature | Value | Link |',
      '| :--- | :---: | ---: |',
      '| **Bold** & *Italic* | \\*escaped\\* `code` | [Site](https://example.com/a*b*c) |',
      '| ~~Strike~~ & ||Spoiler|| | https://example.com/x**y**z | `snake_case` |',
    ].join('\n');
    const cand = parseBlockMD(table, parseInlineMD);
    const base = baselineParseBlockMD(table, true);
    assert.strictEqual(cand, base);
    assert.ok(cand.includes('data-oysterun-md='));
    assert.strictEqual(
      sanitizeCustomHtml(parseBlockMD(sanitizeText(table), parseInlineMD)),
      sanitizeCustomHtml(baselineParseBlockMD(sanitizeText(table), true))
    );
  });

  check('B-18: RenderBody length gate (19,999 / 20,000 / 20,001), invalid annotations, customBody, empty', () => {
    const mkBody = (len: number) => {
      const prefix = '**bold** ';
      return prefix + 'a'.repeat(len - prefix.length);
    };
    const b19999 = mkBody(19999);
    const b20000 = mkBody(20000);
    const b20001 = mkBody(20001);
    assert.strictEqual(b19999.length, 19999);
    assert.strictEqual(b20000.length, 20000);
    assert.strictEqual(b20001.length, 20001);

    const r19999 = renderBodyDom({ body: b19999 });
    const r20000 = renderBodyDom({ body: b20000 });
    const r20001 = renderBodyDom({ body: b20001 });
    assert.strictEqual(r19999.holder.querySelector('strong')?.textContent, 'bold', '19,999 renders markdown');
    assert.strictEqual(r20000.holder.querySelector('strong')?.textContent, 'bold', '20,000 renders markdown');
    assert.strictEqual(r20001.holder.querySelector('strong'), null, '20,001 exceeds gate -> plain text');

    // Invalid annotations should not crash or break markdown rendering
    const invalidAnn = renderBodyDom({
      body: '**ok** text',
      oysterunLinkAnnotations: [{ kind: 'invalid_kind', start_utf16: -5, end_utf16: 999 }],
    });
    assert.strictEqual(invalidAnn.holder.querySelector('strong')?.textContent, 'ok');

    // customBody
    const custom = renderBodyDom({ body: 'fallback', customBody: '<strong>custom</strong>' });
    assert.strictEqual(custom.holder.querySelector('strong')?.textContent, 'custom');

    // Empty body
    const emptyTree = TestRenderer.create(
      <RenderBody
        body=""
        htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:h-optiona.test', {
          linkifyOpts: LINKIFY_OPTS,
        })}
        linkifyOpts={LINKIFY_OPTS}
      />
    );
    assert.ok(emptyTree.toJSON() !== null);
    emptyTree.unmount();
  });
} finally {
  try {
    chmodSync(join(tempRoot, 'docs', 'locked.md'), 0o644);
  } catch {
    // ignore cleanup chmod error
  }
  rmSync(tempRoot, { recursive: true, force: true });
}

console.log(`P837 parity suite: ${passed}/${passed + failures.length} checks passed`);
if (failures.length > 0) {
  console.error(`FAILED (${failures.length}):\n${failures.join('\n')}`);
  process.exitCode = 1;
}
