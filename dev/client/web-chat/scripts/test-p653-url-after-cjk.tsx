import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

// P653: a URL right after some CJK words (those that start a CJK top-level domain: 中文, 台灣, 公司, 网址) was not a
// link at all, because linkifyjs read the first letter of "https" as part of the word. Found while verifying P640;
// repro (Pixel and desktop): 看https://a.example/p1，https://b.example/p2中文https://c.example/p3。完 linked only p1 and p2.
// The Host link annotations and the Markdown renderer (linkify-it) already link it; this covers the web-chat linkify
// paths: a plain-text message, a formatted Agent reply and the boundary-only Linkify (room topic, pack attribution).

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p653.test/app' });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: dom.window.navigator.userAgent } });
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;

const React = (await import('react')).default;
const { renderToStaticMarkup } = await import('react-dom/server');
const Linkify = (await import('linkify-react')).default;
const parse = (await import('html-react-parser')).default;
const MarkdownIt = (await import('markdown-it')).default;
const { parseBlockMD, parseInlineMD } = await import('../src/app/plugins/markdown');
const { sanitizeCustomHtml, sanitizeText } = await import('../src/app/utils/sanitize');
const { getReactCustomHtmlParser, LINKIFY_OPTS } = await import('../src/app/plugins/react-custom-html-parser');
const { withOysterunSiteBrowserLinkifyOptions } = await import('../src/oysterun/OysterunSiteLinkify');
const { UrlCjkLinkify, withUrlCjkBoundaryLinkifyOptions } = await import('../src/oysterun/urlCjkBoundaryLinkify');
const { withUrlCjkBoundaryMarkdownIt } = await import('../src/oysterun/urlCjkBoundary.mjs');
const { buildLinkAnnotations } = await import('../../../host-service/link-annotations.mjs');

const readLinks = (markup: string) => {
  const container = dom.window.document.createElement('div');
  container.innerHTML = markup;
  return {
    text: container.textContent,
    links: [...container.querySelectorAll('a')].map((anchor) => anchor.textContent),
  };
};
const renderPlain = (text: string) =>
  readLinks(renderToStaticMarkup(<UrlCjkLinkify options={withOysterunSiteBrowserLinkifyOptions(LINKIFY_OPTS)}>{text}</UrlCjkLinkify>));
const renderBoundaryOnly = (text: string) =>
  readLinks(renderToStaticMarkup(<UrlCjkLinkify options={withUrlCjkBoundaryLinkifyOptions(LINKIFY_OPTS)}>{text}</UrlCjkLinkify>));
const matrixClient = { getRoom: () => undefined, getUserId: () => '@owner:p653.test' } as never;
const parserOptions = getReactCustomHtmlParser(matrixClient, undefined, { linkifyOpts: LINKIFY_OPTS });
const renderAgentReply = (body: string) =>
  readLinks(renderToStaticMarkup(
    <div>{parse(sanitizeCustomHtml(parseBlockMD(sanitizeText(body).replace(/^(\\*)&gt;/gm, '$1>'), parseInlineMD)), parserOptions)}</div>
  ));
const markdown = withUrlCjkBoundaryMarkdownIt(new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false }));
const markdownLinks = (text: string) => [...markdown.render(text).matchAll(/<a href="[^"]*">([^<]*)<\/a>/g)].map((m) => m[1]);
const hostLinks = (text: string) =>
  buildLinkAnnotations({ text }).filter((entry: { source: string }) => entry.source === 'plain_http').map((entry: { raw_text: string }) => entry.raw_text);

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const REPRO = '看https://a.example/p1，https://b.example/p2中文https://c.example/p3。完';
const REPRO_LINKS = ['https://a.example/p1', 'https://b.example/p2', 'https://c.example/p3'];

check('the repro sentence links p1, p2 and p3 in a plain message, an Agent reply and a room topic', () => {
  for (const [name, render] of [['plain', renderPlain], ['agent', renderAgentReply], ['topic', renderBoundaryOnly]] as const) {
    const rendered = render(REPRO);
    assert.deepEqual(rendered.links, REPRO_LINKS, name);
    assert.equal(rendered.text, REPRO, name);
  }
});

check('a URL right after 中文, 台灣, 公司, 网址, Japanese and Korean words is a link, ending at the CJK boundary', () => {
  for (const word of ['中文', '台灣', '公司', '网址', '網址', '甲', '見て', 'ここ', '주소']) {
    for (const scheme of ['https', 'http']) {
      const url = `${scheme}://c.example/p3`;
      const input = `${word}${url}。完`;
      for (const render of [renderPlain, renderAgentReply, renderBoundaryOnly]) {
        const rendered = render(input);
        assert.deepEqual(rendered.links, [url], input);
        assert.equal(rendered.text, input, input);
      }
    }
  }
});

check('the Host annotations and the Markdown renderer agree on the repro', () => {
  assert.deepEqual(hostLinks(REPRO), REPRO_LINKS);
  assert.deepEqual(markdownLinks(REPRO), REPRO_LINKS);
});

check('text without a scheme renders exactly as linkify-react did (no new domain rule)', () => {
  for (const input of ['台灣.tw 與 中文.com', '請看 example.com 中文', 'plain text 中文 only', '中文https 不是網址']) {
    for (const options of [withOysterunSiteBrowserLinkifyOptions(LINKIFY_OPTS), withUrlCjkBoundaryLinkifyOptions(LINKIFY_OPTS)]) {
      assert.equal(
        renderToStaticMarkup(<UrlCjkLinkify options={options}>{input}</UrlCjkLinkify>),
        renderToStaticMarkup(<Linkify options={options}>{input}</Linkify>),
        input
      );
    }
  }
});

check('the call sites use the split Linkify', () => {
  const src = resolve(import.meta.dirname, '../src');
  for (const relative of [
    'app/components/message/RenderBody.tsx',
    'app/plugins/react-custom-html-parser.tsx',
    'app/features/common-settings/general/RoomProfile.tsx',
    'app/components/room-topic-viewer/RoomTopicViewer.tsx',
    'app/components/image-pack-view/PackMeta.tsx',
  ]) {
    const source = readFileSync(resolve(src, relative), 'utf8');
    assert.match(source, /UrlCjkLinkify as Linkify/, relative);
    assert.doesNotMatch(source, /import Linkify from 'linkify-react'/, relative);
  }
});

console.log(`P653 URL after CJK text: ${passed} passed`);
