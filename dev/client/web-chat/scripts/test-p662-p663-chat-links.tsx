import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

// P662: [Scheduler](/app/scheduler) in an Agent reply was drawn as the plain text "/app/scheduler". P663: in the
// ROUND_20261120 walk case 7 reply, a code block opened in a list item showed, and copied,
// "[dashboard\.dev\.json](https://…/file-preview…)" instead of the path. Real Host annotations
// (link-annotations.mjs) and the Chat's RenderBody path, as the W1 test.

const ORIGIN = 'https://h-p662test.tunnel.oysterun.com';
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
const mx = { getRoom: () => undefined, getUserId: () => '@owner:p662.test' } as never;

const folder = mkdtempSync(join(tmpdir(), 'oysterun-p662-p663-web-'));
const file = join(folder, 'dashboard.dev.json');
writeFileSync(file, '{}');

const render = (body: string, annotations = buildLinkAnnotations({ text: body, agentId: 'fixture', agentRoot: folder })) => {
  const tree = TestRenderer.create(
    <RenderBody
      body={body}
      htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:p662.test', { linkifyOpts: LINKIFY_OPTS })}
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

try {
  // The walk case 7 reply shape: a fence indented five spaces, inside a nested list.
  const WALK_CASE_7 = [
    '2. **環境**：用這台 Mac 上的任務 Host。',
    '   - 密碼：在終端機執行下面這行，取 JSON 裡 `dashboard_password` 欄位的值。',
    '     ```',
    `     cat "${file}"`,
    '     ```',
    '3. **預備狀態**：已經裝好。',
  ].join('\n');

  check('P663 walk case 7: the code block shows the original command, without a link', () => {
    const { codeBlocks, links } = render(WALK_CASE_7);
    assert.equal(codeBlocks.length, 1);
    assert.equal(codeBlocks[0].text.trim(), `cat "${file}"`);
    assert.equal(codeBlocks[0].anchors, 0);
    assert.ok(!links.some((link) => String(link.href).includes('file-preview')));
  });

  check('P663: messages the Host already annotated keep a clean code block (web filter)', () => {
    const start = WALK_CASE_7.indexOf(file);
    const stored = [{
      kind: 'file_preview_link',
      source: 'plain_path',
      display_text: 'dashboard.dev.json',
      raw_text: file,
      target: `/app/file-preview?path=${encodeURIComponent(file)}&mode=rendered`,
      open_mode: 'file_preview',
      start_utf16: start,
      end_utf16: start + file.length,
    }];
    const { codeBlocks } = render(WALK_CASE_7, stored);
    assert.equal(codeBlocks[0].text.trim(), `cat "${file}"`);
    assert.equal(codeBlocks[0].anchors, 0);
  });

  check('P663: the same path outside code is still a file-preview link', () => {
    const { links } = render(`See ${file}\n\n- item\n  \`\`\`\n  ${file}\n  \`\`\``);
    assert.equal(links.filter((link) => link.href.includes('file-preview')).length, 1);
  });

  check('P662: [Scheduler](/app/scheduler) is a same-Host app link with its own text', () => {
    const { links } = render('- [Scheduler](/app/scheduler)\n- [Mail](/app/mail)');
    const scheduler = links.find((link) => link.text === 'Scheduler');
    assert.ok(scheduler, 'Scheduler is a link');
    assert.equal(scheduler.href, '/app/scheduler');
    assert.equal(scheduler.kind, 'internal_app_route');
    assert.ok(links.some((link) => link.text === 'Mail' && link.href === '/app/mail'));
  });

  check('P662: a message stored before the fix (unsupported /app annotation) still draws the app link', () => {
    const body = '- [Scheduler](/app/scheduler)\n- [Missing](/Users/nobody/p662-missing.md)';
    const stale = [
      ['[Scheduler](/app/scheduler)', '/app/scheduler'],
      ['[Missing](/Users/nobody/p662-missing.md)', '/Users/nobody/p662-missing.md'],
    ].map(([raw, path]) => ({
      kind: 'unsupported_local_path',
      source: 'markdown_link',
      display_text: path,
      path_display_text: path,
      path_display_kind: 'unsupported_local_path',
      raw_text: raw,
      target: `/app/unsupported-local-path?path=${encodeURIComponent(path)}`,
      open_mode: 'unsupported',
      start_utf16: body.indexOf(raw),
      end_utf16: body.indexOf(raw) + raw.length,
    }));
    const { links } = render(body, stale);
    assert.ok(links.some((link) => link.text === 'Scheduler' && link.href === '/app/scheduler'));
    assert.ok(!links.some((link) => link.text === 'Missing' || link.text.endsWith('p662-missing.md')));
  });

  check('P662 with W1 mixed links: every link keeps its own text and target', () => {
    const SESSION = `${ORIGIN}/app/sessions/680c636c-9423-4e41-a156-8adc6499a183/chat`;
    const body = [
      '- [Scheduler](/app/scheduler)',
      `- [missing](${join(folder, 'missing.md')})`,
      '- [External](https://example.com/ext)',
      '',
      `Bare: ${SESSION} and ${ORIGIN}/app/scheduler and https://example.com/ext`,
      '',
      '全形 https://example.com/b！好，https://example.com/c：冒號；https://example.com/d？問',
    ].join('\n');
    const { annotations, links } = render(body);
    assert.equal(annotations[0].kind, 'unsupported_local_path', 'the missing file leads, non-clickable (W1 shape)');
    assert.ok(links.some((link) => link.text === 'Scheduler' && link.href === '/app/scheduler'));
    assert.ok(!links.some((link) => link.text === 'missing' || link.text.endsWith('missing.md')));
    for (const annotation of annotations.filter((entry: { source: string }) => entry.source === 'plain_http')) {
      const drawn = links.filter((link) => link.text === annotation.display_text);
      assert.ok(drawn.length > 0, `link drawn for ${annotation.display_text}`);
      for (const link of drawn) {
        assert.ok([annotation.target, new URL(annotation.target).pathname].includes(link.href), `${link.text} -> ${link.href}`);
      }
    }
    const fullwidth = [...new Set(links.map((link) => link.text).filter((text) => /^https:\/\/example\.com\/[bcd]$/.test(text)))];
    assert.deepEqual(fullwidth.sort(), ['https://example.com/b', 'https://example.com/c', 'https://example.com/d']);
  });

  check('P662: a Markdown link to a missing local file shows its own link text, plain, without a backslash', () => {
    const missing = join(folder, 'missing.md');
    const { links, text, annotations } = render(`See [Missing note](${missing}) here.`);
    assert.equal(annotations[0].kind, 'unsupported_local_path');
    assert.ok(text.includes('See Missing note here.'), text);
    assert.ok(!text.includes('missing.md') && !text.includes('\\'), text);
    assert.ok(!links.some((link) => link.text === 'Missing note'));
    // A message stored before the fix has the same annotation; the web change alone fixes it.
  });

  check('P662: a bold line ending in a URL stays bold and links the URL without "**"', () => {
    const url = 'https://attention.oysterun.com/speculative-decoding/';
    const { links, text, strong } = render(`**新文章：${url}**`);
    const link = links.find((entry) => entry.text.startsWith('https://attention'));
    assert.ok(link, JSON.stringify(links));
    assert.equal(link.text, url);
    assert.equal(link.href, url);
    assert.ok(!text.includes('**'), text);
    assert.deepEqual(strong, [`新文章：${url}`]);
  });

  console.log(`P662/P663 Chat links: ${passed} passed`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
