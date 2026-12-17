import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

// P804: CommonMark/GFM alignment for Markdown links whose [...] label contains inline code backticks.
// - Inline backticks strictly inside the [...] label keep the link clickable and preserve <code> styling.
// - Outer inline backticks, fenced code blocks, and boundary-crossing backticks stay strictly non-clickable (P663).

const ORIGIN = 'https://h-p804test.tunnel.oysterun.com';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: `${ORIGIN}/app` });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: dom.window.navigator.userAgent } });
(dom.window as unknown as { fetch: unknown }).fetch = () => Promise.reject(new Error('no network in this test'));
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
}
globals.location = dom.window.location;

const React = (await import('react')).default;
const TestRenderer = (await import('react-test-renderer')).default;
const {
  RenderBody,
  collectMarkdownCodeRangesForAnnotations,
  isAnnotationBlockedByMarkdownCode,
} = await import('../src/app/components/message/RenderBody');
const { getReactCustomHtmlParser, LINKIFY_OPTS } = await import('../src/app/plugins/react-custom-html-parser');
const { buildLinkAnnotations } = await import('../../../host-service/link-annotations.mjs');

type Node = {
  type: unknown;
  children: (string | Node)[];
  props: Record<string, unknown>;
  findAllByType?: (type: string) => Node[];
};
const textOf = (n: Node): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const mx = { getRoom: () => undefined, getUserId: () => '@owner:p804.test' } as never;

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oysterun-p804-web-')));
mkdirSync(join(folder, 'proposals'), { recursive: true });
const p803ProposalPath = join(folder, 'proposals', '20261213_3_p803_domain.md');
writeFileSync(p803ProposalPath, '# P803\n');
const agentsPath = join(folder, 'AGENTS.md');
writeFileSync(agentsPath, '# AGENTS\n');

const render = (
  body: string,
  annotations = buildLinkAnnotations({ text: body, agentId: 'fixture', agentRoot: folder })
) => {
  const tree = TestRenderer.create(
    <RenderBody
      body={body}
      htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:p804.test', { linkifyOpts: LINKIFY_OPTS })}
      linkifyOpts={LINKIFY_OPTS}
      oysterunLinkAnnotations={annotations}
    />
  );
  const anchors = tree.root.findAllByType('a') as unknown as Node[];
  const links = anchors.map((n) => ({
    text: textOf(n),
    href: String(n.props.href ?? ''),
    kind: n.props['data-oysterun-inline-link-kind'],
    inlineCodes: (n.findAllByType ? n.findAllByType('code') : []).map(textOf),
  }));
  const allInlineCodes = (tree.root.findAllByType('code') as unknown as Node[]).map(textOf);
  const codeBlocks = (tree.root.findAll((n) => n.props?.id === 'code-block-content') as unknown as Node[]).map((n) => ({
    text: textOf(n),
    anchors: (n.findAllByType ? n.findAllByType('a') : []).length,
  }));
  const collect = (value: unknown): string =>
    typeof value === 'string'
      ? value
      : Array.isArray(value)
        ? value.map(collect).join('')
        : value && typeof value === 'object'
          ? collect((value as { children?: unknown }).children ?? '')
          : '';
  const text = collect(tree.toJSON());
  tree.unmount();
  return { annotations, links, allInlineCodes, codeBlocks, text };
};

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

try {
  check('unit: isAnnotationBlockedByMarkdownCode distinguishes label-interior inline code from outer/fenced/boundary code', () => {
    const insideBody = 'See [P803 — 遷移至 `@oysterun.com`](file:///tmp/p803.md) now.';
    const insideStart = insideBody.indexOf('[');
    const insideEnd = insideBody.indexOf(')') + 1;
    assert.equal(
      isAnnotationBlockedByMarkdownCode(
        insideBody,
        { start: insideStart, end: insideEnd, source: 'markdown_link' },
        collectMarkdownCodeRangesForAnnotations(insideBody)
      ),
      false,
      'inline code strictly inside [...] label must not block markdown_link'
    );

    const outerBody = 'Use `[P803](file:///tmp/p803.md)` here.';
    const outerStart = outerBody.indexOf('[');
    const outerEnd = outerBody.indexOf(')') + 1;
    assert.equal(
      isAnnotationBlockedByMarkdownCode(
        outerBody,
        { start: outerStart, end: outerEnd, source: 'markdown_link' },
        collectMarkdownCodeRangesForAnnotations(outerBody)
      ),
      true,
      'outer inline code wrapping link must block markdown_link'
    );

    const fencedBody = '```\n[P803 — `@oysterun.com`](file:///tmp/p803.md)\n```';
    const fencedStart = fencedBody.indexOf('[');
    const fencedEnd = fencedBody.indexOf(')') + 1;
    assert.equal(
      isAnnotationBlockedByMarkdownCode(
        fencedBody,
        { start: fencedStart, end: fencedEnd, source: 'markdown_link' },
        collectMarkdownCodeRangesForAnnotations(fencedBody)
      ),
      true,
      'fenced code block must always block markdown_link'
    );

    const crossingRightBody = 'Bad [a `b](file:///tmp/c.md)` end.';
    const crossingRightStart = crossingRightBody.indexOf('[');
    const crossingRightEnd = crossingRightBody.indexOf(')') + 1;
    assert.equal(
      isAnnotationBlockedByMarkdownCode(
        crossingRightBody,
        { start: crossingRightStart, end: crossingRightEnd, source: 'markdown_link' },
        collectMarkdownCodeRangesForAnnotations(crossingRightBody)
      ),
      true,
      'inline code crossing ](url) boundary must block markdown_link'
    );

    const crossingLeftBody = 'Bad `x [a` b](file:///tmp/c.md) end.';
    const crossingLeftStart = crossingLeftBody.indexOf('[');
    const crossingLeftEnd = crossingLeftBody.indexOf(')') + 1;
    assert.equal(
      isAnnotationBlockedByMarkdownCode(
        crossingLeftBody,
        { start: crossingLeftStart, end: crossingLeftEnd, source: 'markdown_link' },
        collectMarkdownCodeRangesForAnnotations(crossingLeftBody)
      ),
      true,
      'inline code crossing [ boundary must block markdown_link'
    );

    const plainBody = 'Path `/tmp/p803.md` stays code.';
    const plainStart = plainBody.indexOf('/tmp/p803.md');
    const plainEnd = plainStart + '/tmp/p803.md'.length;
    assert.equal(
      isAnnotationBlockedByMarkdownCode(
        plainBody,
        { start: plainStart, end: plainEnd, source: 'plain_path' },
        collectMarkdownCodeRangesForAnnotations(plainBody)
      ),
      true,
      'plain_path inside inline code must remain blocked'
    );
  });

  check('DOM: [P803 — 遷移至 `@oysterun.com`](file://...) renders as clickable file_preview_link with inline <code>', () => {
    const body = `Read [P803 — 遷移至 \`@oysterun.com\`](file://${p803ProposalPath}) for details.`;
    const result = render(body);
    assert.equal(result.links.length, 1, `expected 1 link, got ${JSON.stringify(result.links)}`);
    assert.equal(result.annotations.length, 1);
    assert.equal(result.annotations[0].kind, 'file_preview_link');
    assert.equal(result.links[0].kind, 'internal_app_route');
    assert.equal(result.links[0].text, 'P803 — 遷移至 @oysterun.com');
    assert.deepEqual(result.links[0].inlineCodes, ['@oysterun.com']);
    assert.match(result.links[0].href, /\/app\/file-preview\?/);
    assert.doesNotMatch(result.links[0].href, /^\s*file:/i);
    assert.doesNotMatch(result.text, /file:|\]\(/);
  });

  check('DOM: multiple inline code spans in one markdown link label preserve every <code> inside the anchor', () => {
    const body = `Compare [\`AGENTS.md\` and \`@oysterun.com\`](file://${agentsPath}) together.`;
    const result = render(body);
    assert.equal(result.links.length, 1);
    assert.equal(result.annotations[0].kind, 'file_preview_link');
    assert.equal(result.links[0].kind, 'internal_app_route');
    assert.equal(result.links[0].text, 'AGENTS.md and @oysterun.com');
    assert.deepEqual(result.links[0].inlineCodes, ['AGENTS.md', '@oysterun.com']);
    assert.doesNotMatch(result.text, /file:|\]\(/);
  });

  check('DOM: relative local markdown link with inline backticks in label renders clickable with <code>', () => {
    const body = 'Open [Check `AGENTS.md` contract](./AGENTS.md).';
    const result = render(body);
    assert.equal(result.links.length, 1);
    assert.equal(result.annotations[0].kind, 'file_preview_link');
    assert.equal(result.links[0].kind, 'internal_app_route');
    assert.equal(result.links[0].text, 'Check AGENTS.md contract');
    assert.deepEqual(result.links[0].inlineCodes, ['AGENTS.md']);
  });

  check('DOM: outer inline backticks `[P803](file://...)` remain pure code and non-clickable', () => {
    const body = `Literal \`[P803](file://${p803ProposalPath})\` stays code.`;
    const result = render(body);
    assert.deepEqual(result.links, []);
    assert.ok(
      result.allInlineCodes.some((code) => code.includes(`[P803](file://${p803ProposalPath})`)),
      `expected raw markdown link inside <code>, got ${JSON.stringify(result.allInlineCodes)}`
    );
  });

  check('DOM: fenced code block file:// link remains pure code and non-clickable', () => {
    const body = `\`\`\`md\n[P803 — \`@oysterun.com\`](file://${p803ProposalPath})\n\`\`\``;
    const result = render(body);
    assert.deepEqual(result.links, []);
    assert.equal(result.codeBlocks.length, 1);
    assert.equal(result.codeBlocks[0].anchors, 0);
    assert.match(result.codeBlocks[0].text, /\[P803 — `@oysterun\.com`\]\(file:\/\//);
  });

  check('DOM: malformed backticks crossing link boundaries are NOT misclassified as links', () => {
    const body = `Malformed [a \`b](file://${p803ProposalPath})\` sample.`;
    const result = render(body);
    assert.deepEqual(result.links, []);
    assert.ok(
      result.allInlineCodes.some((code) => code.includes(`b](file://${p803ProposalPath})`)),
      `expected boundary-crossing span to stay code, got ${JSON.stringify(result.allInlineCodes)}`
    );
  });

  check('DOM: http/https markdown link with inline backticks in label renders clickable with <code>; outer-backticked stays code', () => {
    const body = 'Visit [See `@oysterun.com` docs](https://oysterun.com/docs) and keep `[raw](https://oysterun.com/raw)` as code.';
    const result = render(body);
    assert.equal(result.links.length, 1, `expected 1 http link, got ${JSON.stringify(result.links)}`);
    assert.equal(result.links[0].href, 'https://oysterun.com/docs');
    assert.equal(result.links[0].text, 'See @oysterun.com docs');
    assert.deepEqual(result.links[0].inlineCodes, ['@oysterun.com']);
    assert.ok(
      result.allInlineCodes.includes('[raw](https://oysterun.com/raw)'),
      `expected outer-backticked https link to remain code, got ${JSON.stringify(result.allInlineCodes)}`
    );
  });

  check('DOM: mixed message with label-code link, outer-code link, and normal link renders each accurately', () => {
    const body = [
      `1. [P803 — 遷移至 \`@oysterun.com\`](file://${p803ProposalPath})`,
      `2. \`[P803](file://${p803ProposalPath})\``,
      `3. [AGENTS.md](file://${agentsPath})`,
    ].join('\n');
    const result = render(body);
    assert.equal(result.links.length, 2, `expected 2 clickable links, got ${JSON.stringify(result.links)}`);
    assert.equal(result.links[0].text, 'P803 — 遷移至 @oysterun.com');
    assert.deepEqual(result.links[0].inlineCodes, ['@oysterun.com']);
    assert.equal(result.links[1].text, 'AGENTS.md');
    assert.deepEqual(result.links[1].inlineCodes, []);
    assert.ok(
      result.allInlineCodes.some((code) => code.includes(`[P803](file://${p803ProposalPath})`)),
      'item 2 must remain inline code'
    );
  });

  console.log(`ok - P804 Markdown link label inline code (${passed} checks)`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
