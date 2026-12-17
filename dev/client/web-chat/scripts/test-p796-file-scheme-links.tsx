import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

// P796 (Owner 2026-12-11 A): agy's [name](file:///path) in Chat. A readable file the Host annotated opens the preview;
// one it could not open, and every file: link in a message stored before (no annotation), shows only its label as
// plain text: no brackets, no path, no backslash, never a file: link. Real Host annotations and the Chat RenderBody.

const ORIGIN = 'https://h-p796test.tunnel.oysterun.com';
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
const { RenderBody } = await import('../src/app/components/message/RenderBody');
const { getReactCustomHtmlParser, LINKIFY_OPTS } = await import('../src/app/plugins/react-custom-html-parser');
const { buildLinkAnnotations } = await import('../../../host-service/link-annotations.mjs');

type Node = { type: unknown; children: (string | Node)[]; props: Record<string, unknown> };
const textOf = (n: Node): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const mx = { getRoom: () => undefined, getUserId: () => '@owner:p796.test' } as never;

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oysterun-p796-web-')));
const file = join(folder, 'dashboard.dev.json');
writeFileSync(file, '{}');
writeFileSync(join(folder, 'AGENTS.md'), '# agents\n');
mkdirSync(join(folder, 'docs'), { recursive: true });
writeFileSync(join(folder, 'docs', 'notes.md'), 'a\nb\nc\n');
writeFileSync(join(folder, 'locked.md'), 'x\n');
chmodSync(join(folder, 'locked.md'), 0o000);

const render = (body: string, annotations = buildLinkAnnotations({ text: body, agentId: 'fixture', agentRoot: folder })) => {
  const tree = TestRenderer.create(
    <RenderBody
      body={body}
      htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:p796.test', { linkifyOpts: LINKIFY_OPTS })}
      linkifyOpts={LINKIFY_OPTS}
      oysterunLinkAnnotations={annotations}
    />
  );
  const anchors = tree.root.findAllByType('a') as unknown as Node[];
  const links = anchors.map((n) => ({
    text: textOf(n),
    href: String(n.props.href),
    kind: n.props['data-oysterun-inline-link-kind'],
  }));
  const codeBlocks = (tree.root.findAll((n) => n.props?.id === 'code-block-content') as unknown as Node[]).map((n) => ({
    text: textOf(n),
    anchors: (n as unknown as { findAllByType: (t: string) => unknown[] }).findAllByType('a').length,
  }));
  const collect = (value: unknown): string =>
    typeof value === 'string' ? value : Array.isArray(value) ? value.map(collect).join('') : value && typeof value === 'object' ? collect((value as { children?: unknown }).children ?? '') : '';
  const text = collect(tree.toJSON());
  const strong = (tree.root.findAll((n) => n.type === 'strong') as unknown as Node[]).map(textOf);
  tree.unmount();
  return { annotations, links, codeBlocks, text, strong };
};

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};
const noFileHref = (result: { links: { href: string }[] }) =>
  assert.ok(result.links.every((link) => !/^\s*file:/i.test(link.href)), JSON.stringify(result.links));

try {
  check('a readable file and a #L line open the file preview with the label', () => {
    const body = `Read [AGENTS.md](file://${folder}/AGENTS.md) and [notes.md](file://${folder}/docs/notes.md#L2-L3).`;
    const result = render(body);
    assert.deepEqual(result.links.map((link) => link.text), ['AGENTS.md', 'notes.md']);
    noFileHref(result);
    assert.doesNotMatch(result.text, /file:|\]\(/);
    assert.ok(result.annotations.every((annotation: { kind: string }) => annotation.kind === 'file_preview_link'));
    assert.match(String(result.annotations[1].target), /notes\.md%3A2&/);
  });

  check('a file:/// path the Host cannot open shows decoded full path (or label + path) as plain text', () => {
    const body = `Missing [missing.md](file://${folder}/missing.md), locked [locked.md](file://${folder}/locked.md), desc [設計文件](file://${folder}/docs/my%20missing.md#L12-L20), cn [中文缺失.md](file://${encodeURI(`${folder}/docs/中文缺失.md`)}), done.`;
    const result = render(body);
    assert.deepEqual(result.links, []);
    noFileHref(result);
    assert.doesNotMatch(result.text, /file:|\]\(|\\\./);
    assert.equal(
      result.text,
      `Missing ${folder}/missing.md, locked ${folder}/locked.md, desc 設計文件 (${folder}/docs/my missing.md), cn ${folder}/docs/中文缺失.md, done.`
    );
  });

  check('invalid or non-local file: URIs keep only the plain label, never clickable', () => {
    const body = `Localhost [a.md](file://localhost${folder}/AGENTS.md), win [b.md](file:///C:/Users/me/b.md), rel [c.md](file:c.md), bad [d.md](file://${folder}/%E4.md).`;
    const result = render(body);
    assert.deepEqual(result.links, []);
    noFileHref(result);
    assert.equal(result.text, 'Localhost a.md, win b.md, rel c.md, bad d.md.');
  });

  check('a P662 missing absolute Markdown link no longer shows missing\\.md', () => {
    const result = render(`See [missing.md](${folder}/missing.md) and [a_b*c.md](${folder}/gone.md).`);
    assert.equal(result.text, 'See missing.md and a_b*c.md.');
  });

  check('an old message with no annotations applies the same full-path vs label rule for file: links', () => {
    const body = `Old reply: [AGENTS.md](file://${folder}/AGENTS.md#L1) and **bold** with [設計文件](file:///Users/x/my%20doc.md) and [bad.md](file://localhost/Users/x/bad.md).`;
    const result = render(body, []);
    assert.deepEqual(result.links, []);
    noFileHref(result);
    assert.equal(
      result.text,
      `Old reply: ${folder}/AGENTS.md and bold with 設計文件 (/Users/x/my doc.md) and bad.md.`
    );
    assert.deepEqual(result.strong, ['bold'], 'other Markdown still renders');
    const plain = render('Plain [AGENTS.md](file:///Users/x/AGENTS.md) only', []);
    assert.equal(plain.text, 'Plain /Users/x/AGENTS.md only');
    assert.deepEqual(plain.links, []);
  });

  check('mixed: Host-annotated links stay links while an unannotated file: link shows its decoded path', () => {
    const body = `[AGENTS.md](file://${folder}/AGENTS.md) then [old.md](file:///nowhere/old.md)`;
    const annotations = buildLinkAnnotations({ text: body, agentId: 'fixture', agentRoot: folder })
      .filter((annotation: { raw_text: string }) => annotation.raw_text.includes('AGENTS.md'));
    const result = render(body, annotations);
    assert.deepEqual(result.links.map((link) => link.text), ['AGENTS.md']);
    noFileHref(result);
    assert.equal(result.text, 'AGENTS.md then /nowhere/old.md');
  });

  check('a file: link inside code stays code; bare file:/// text is not a link', () => {
    const fenced = render('```\n[AGENTS.md](file:///Users/x/AGENTS.md)\n```', []);
    assert.match(fenced.codeBlocks.map((block) => block.text).join(''), /\[AGENTS\.md\]\(file:\/\/\/Users\/x\/AGENTS\.md\)/);
    const inline = render('Use `[a](file:///x/a)` here', []);
    assert.match(inline.text, /\[a\]\(file:\/\/\/x\/a\)/);
    const bare = render('open file:///Users/x/AGENTS.md now', []);
    assert.deepEqual(bare.links, []);
    assert.equal(bare.text, 'open file:///Users/x/AGENTS.md now');
  });

  console.log(`ok - P796 Chat file: links (${passed} checks)`);
} finally {
  try { chmodSync(join(folder, 'locked.md'), 0o644); } catch {}
  rmSync(folder, { recursive: true, force: true });
}
