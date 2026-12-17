import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

// P651: File Preview of a .md file with bare URLs drew every Host-annotated URL as a link inside a second link
// (RenderBody wraps the annotation Markdown in Linkify, which linkified the URL text inside the Host link), and the
// paragraphs lost their lines because the Mail / standalone-preview `.markdown-doc { display: grid }` rules of the
// wrapper around File Preview won over File Preview's own `display: block` (same specificity, loaded later), so every
// link and text run became its own row. Found while verifying P640 (Beta 1e75f4214 and the P640 head, same result).
// Chat links are unchanged: only File Preview's linkify options skip existing links.

const ORIGIN = 'https://p651.test';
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
const { getReactCustomHtmlParser } = await import('../src/app/plugins/react-custom-html-parser');
const { buildLinkAnnotations } = await import('../../../host-service/link-annotations.mjs');

type Node = { type: string; parent: Node | null; children: (string | Node)[] };
const textOf = (n: Node): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const mx = { getRoom: () => undefined, getUserId: () => '@owner:p651.test' } as never;
const src = resolve(import.meta.dirname, '../src');

// The P640 evidence file (verifier-b-desktop/p640-preview.md), shortened.
const MD = [
  '# P651 preview',
  '',
  '正在等您點連結授權（https://example.com/sites/oysterundiscussion/posts/p100-opencode-login/）。授權完成後，第 5 段繼續',
  '',
  '全形 https://example.com/b！好，https://example.com/c：冒號；https://example.com/d？問',
  '',
  'ASCII two https://example.com/one and https://example.com/two end',
].join('\n');

// As PreviewSurfaceRoute's Session renderer: the file body, the Host annotations and the route's linkify options.
const renderPreview = (linkifyOpts: object) => {
  const annotations = buildLinkAnnotations({ text: MD });
  const tree = TestRenderer.create(
    <RenderBody
      body={MD}
      customBody={undefined}
      htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:p651.test', { linkifyOpts })}
      linkifyOpts={linkifyOpts}
      oysterunLinkAnnotations={annotations}
    />
  );
  const anchors = tree.root.findAllByType('a') as unknown as Node[];
  const result = {
    links: anchors.map(textOf),
    nested: anchors.filter((anchor) => {
      for (let parent = anchor.parent; parent; parent = parent.parent) if (parent.type === 'a') return true;
      return false;
    }).length,
  };
  tree.unmount();
  return result;
};

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const routeSource = readFileSync(resolve(src, 'oysterun/surfaces/preview/PreviewSurfaceRoute.tsx'), 'utf8');
const PREVIEW_LINKIFY_OPTS = { ignoreTags: ['a'] };

check('File Preview linkify options skip links the Host already made', () => {
  assert.match(routeSource, /const linkifyOpts: Opts = \{ ignoreTags: \['a'\] \};/);
});

check('with them every URL is one link, none inside another', () => {
  const { links, nested } = renderPreview(PREVIEW_LINKIFY_OPTS);
  assert.equal(nested, 0);
  assert.deepEqual(links, [
    'https://example.com/sites/oysterundiscussion/posts/p100-opencode-login/',
    'https://example.com/b',
    'https://example.com/c',
    'https://example.com/d',
    'https://example.com/one',
    'https://example.com/two',
  ]);
});

check('Chat options are unchanged (the same render without the File Preview option)', () => {
  const { nested } = renderPreview({});
  assert.ok(nested > 0, 'Chat keeps its current markup; P651 changes File Preview only');
});

check('File Preview keeps normal block flow over the wrapper grid rules', () => {
  const css = readFileSync(resolve(src, 'oysterun/preview/PreviewSurface.css.ts'), 'utf8');
  // One element selector more than `.p273-mail .markdown-doc` / `.p273-standalone-preview .markdown-doc`.
  assert.match(css, /globalStyle\(`\$\{Content\} div\.markdown-doc`, \{\s*display: 'block',/);
  const mail = readFileSync(resolve(src, 'oysterun/surfaces/mail/MailSurface.css'), 'utf8');
  const standalone = readFileSync(resolve(src, 'oysterun/surfaces/preview/OriginalStandalonePreview.css'), 'utf8');
  assert.match(mail, /\.p273-mail \.markdown-doc\s*\{\s*display: grid;/);
  assert.match(standalone, /\.p273-standalone-preview \.markdown-doc \{\s*display: grid;/);
});

// F1 (team-verifier HP): the Session File Preview (the route a Chat link opens) passes the Preview search options
// to the Chat HTML parser, whose grid-era rule dropped the second <br> of a blank line, so paragraphs lost their gap.
check('Session File Preview keeps the blank line between paragraphs', () => {
  const body = 'First paragraph https://example.com/one\n\nSecond paragraph\n\nThird paragraph';
  const annotations = buildLinkAnnotations({ text: body });
  const tree = TestRenderer.create(
    <RenderBody
      body={body}
      htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:p651.test', {
        linkifyOpts: PREVIEW_LINKIFY_OPTS,
        highlightCurrentMatch: 0,
      })}
      linkifyOpts={PREVIEW_LINKIFY_OPTS}
      oysterunLinkAnnotations={annotations}
    />
  );
  const breaks = tree.root.findAll((node) => (node as unknown as { type: string }).type === 'br').length;
  tree.unmount();
  assert.equal(breaks, 4, 'two blank lines = two <br> each');
});

console.log(`P651 md preview links: ${passed} passed`);
