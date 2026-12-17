import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// W1 (ROUND_20261120 walk, R1): in an Agent reply whose Host annotations start with a non-clickable one (the Markdown
// link [Scheduler](/app/scheduler), an unsupported local path shown as plain text), every later link was drawn with
// the next annotation's text and target: the first bare link showed and opened /app/scheduler, and the 全形 line
// linked c, d, d. The link's bridge index counted all annotations while the lookup counted only clickable ones.
// Real Host annotations (link-annotations.mjs) and the Chat's RenderBody path. Since P662 /app/scheduler is an app
// link with no Host annotation, so a missing local file now leads the reply as the non-clickable annotation.

const ORIGIN = 'https://h-w1test.tunnel.oysterun.com';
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

type Node = { children: (string | Node)[]; props: Record<string, unknown> };
const textOf = (n: Node): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const mx = { getRoom: () => undefined, getUserId: () => '@owner:w1.test' } as never;

const renderLinks = (body: string) => {
  const annotations = buildLinkAnnotations({ text: body });
  const tree = TestRenderer.create(
    <RenderBody
      body={body}
      htmlReactParserOptions={getReactCustomHtmlParser(mx, '!room:w1.test', { linkifyOpts: LINKIFY_OPTS })}
      linkifyOpts={LINKIFY_OPTS}
      oysterunLinkAnnotations={annotations}
    />
  );
  const links = (tree.root.findAllByType('a') as unknown as Node[]).map((n) => ({
    text: textOf(n),
    href: String(n.props.href),
    target: n.props['data-oysterun-inline-link-target'],
  }));
  tree.unmount();
  return { annotations, links };
};

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const SESSION = `${ORIGIN}/app/sessions/680c636c-9423-4e41-a156-8adc6499a183/chat`;
const SCHEDULER = `${ORIGIN}/app/scheduler`;
const BODY = [
  'Walk links',
  '- [Missing](/Users/nobody/w1-missing.md)',
  '- [Scheduler](/app/scheduler)',
  '- [External](https://example.com/ext)',
  '',
  `Bare: ${SESSION} and ${SCHEDULER} and https://example.com/ext`,
  '',
  '全形 https://example.com/b！好，https://example.com/c：冒號；https://example.com/d？問',
].join('\n');

check('the Host annotations start with a non-clickable unsupported local path', () => {
  const { annotations } = renderLinks(BODY);
  assert.equal(annotations[0].kind, 'unsupported_local_path');
  assert.equal(annotations[0].display_text, '/Users/nobody/w1-missing.md');
});

check('every bare link after it keeps its own text and target (the walk R1 reply)', () => {
  const { annotations, links } = renderLinks(BODY);
  for (const annotation of annotations.filter((entry: { source: string }) => entry.source === 'plain_http')) {
    const drawn = links.filter((link) => link.text === annotation.display_text);
    assert.ok(drawn.length > 0, `link drawn for ${annotation.display_text}`);
    for (const link of drawn) {
      assert.ok(
        [annotation.target, new URL(annotation.target).pathname].includes(link.href),
        `${annotation.display_text} opens ${link.href}`
      );
    }
  }
  // Nothing is drawn with another link's text: the bare scheduler address appears only for its own annotation.
  assert.ok(links.every((link) => link.text !== SCHEDULER || [SCHEDULER, '/app/scheduler'].includes(link.href)));
  assert.ok(links.some((link) => link.text === SESSION), 'the walk-target link is drawn');
});

check('the 全形 line links b, c and d once each', () => {
  const { links } = renderLinks(BODY);
  const fullwidth = [...new Set(links.map((link) => link.text).filter((text) => /^https:\/\/example\.com\/[bcd]$/.test(text)))];
  assert.deepEqual(fullwidth.sort(), ['https://example.com/b', 'https://example.com/c', 'https://example.com/d']);
  for (const link of links.filter((entry) => /^https:\/\/example\.com\/[bcd]$/.test(entry.text))) {
    assert.equal(link.href, link.text);
  }
});

check('the unsupported local path stays plain text, as before', () => {
  const { links } = renderLinks(BODY);
  assert.ok(!links.some((link) => link.text === 'Missing' || link.text === '/Users/nobody/w1-missing.md'));
});

check('P662: [Scheduler](/app/scheduler) is an app link with its own text', () => {
  const { links } = renderLinks(BODY);
  assert.ok(links.some((link) => link.text === 'Scheduler' && link.href === '/app/scheduler'));
});

console.log(`W1 annotation bridge index: ${passed} passed`);
