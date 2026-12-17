import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

// P640: a URL in a Chat message ends before CJK text and fullwidth punctuation (Owner 2026-11-22: "the url
// parsing in the chat page, will include the Chinese chat at the end of the url"). Covers the two web-chat
// linkify paths: a plain-text message (RenderBody's Linkify with withOysterunSiteBrowserLinkifyOptions) and a
// formatted Agent reply (sanitizeText -> parseBlockMD -> sanitizeCustomHtml -> the Chat's HTML parser). The
// Host's own plain_http annotation is covered by host-service/test-p640-url-cjk-boundary.mjs.

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://p640.test/app' });
const globals = globalThis as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: dom.window.navigator.userAgent },
});
globals.HTMLElement = dom.window.HTMLElement;
globals.Node = dom.window.Node;

const React = (await import('react')).default;
const { renderToStaticMarkup } = await import('react-dom/server');
const Linkify = (await import('linkify-react')).default;
const parse = (await import('html-react-parser')).default;
const { parseBlockMD, parseInlineMD } = await import('../src/app/plugins/markdown');
const { sanitizeCustomHtml, sanitizeText } = await import('../src/app/utils/sanitize');
const { getReactCustomHtmlParser, LINKIFY_OPTS } = await import('../src/app/plugins/react-custom-html-parser');
const { withOysterunSiteBrowserLinkifyOptions } = await import('../src/oysterun/OysterunSiteLinkify');
const { withUrlCjkBoundaryLinkifyOptions } = await import('../src/oysterun/urlCjkBoundaryLinkify');

const OWNER_URL = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com/sites/oysterundiscussion/posts/p100-opencode-login/';
const OWNER_TEXT = `- **OpenCode 登入**：正在等您點連結授權（${OWNER_URL}）。授權完成後，第 5 段就能拍 5 個 Agent 同時工作的圖。`;

const readLinks = (markup: string) => {
  const container = dom.window.document.createElement('div');
  container.innerHTML = markup;
  return {
    text: container.textContent,
    links: [...container.querySelectorAll('a')].map((anchor) => ({
      text: anchor.textContent,
      href: anchor.getAttribute('href'),
    })),
  };
};

const renderPlain = (text: string, opts = LINKIFY_OPTS) =>
  readLinks(
    renderToStaticMarkup(
      <Linkify options={withOysterunSiteBrowserLinkifyOptions(opts)}>{text}</Linkify>
    )
  );

const matrixClient = { getRoom: () => undefined, getUserId: () => '@owner:p640.test' } as never;
const parserOptions = getReactCustomHtmlParser(matrixClient, undefined, { linkifyOpts: LINKIFY_OPTS });
const renderAgentReply = (body: string) =>
  readLinks(
    renderToStaticMarkup(
      <div>
        {parse(
          sanitizeCustomHtml(parseBlockMD(sanitizeText(body).replace(/^(\\*)&gt;/gm, '$1>'), parseInlineMD)),
          parserOptions
        )}
      </div>
    )
  );

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const assertOnlyLink = (rendered: ReturnType<typeof readLinks>, input: string, text: string, href = text) => {
  assert.deepEqual(rendered.links, [{ text, href }], input);
};

check('the Owner screenshot text, formatted Agent reply, links only the URL and keeps the Chinese text', () => {
  const rendered = renderAgentReply(OWNER_TEXT);
  // A same-Host site URL keeps the P457 browser_link path; only its end moves.
  assert.equal(rendered.links.length, 1);
  assert.equal(rendered.links[0].text, OWNER_URL);
  assert.ok(rendered.text?.includes(`${OWNER_URL}）。授權完成後，第 5 段`), rendered.text ?? '');
});

check('the Owner screenshot text as a plain-text message', () => {
  const plain = OWNER_TEXT.replace(/^- \*\*OpenCode 登入\*\*/, 'OpenCode 登入');
  const rendered = renderPlain(plain);
  assert.equal(rendered.links.length, 1);
  assert.equal(rendered.links[0].text, OWNER_URL);
  assert.equal(rendered.text, plain);
});

check('URL followed directly by Chinese, fullwidth punctuation or an ideographic space', () => {
  for (const tail of ['中文說明', '）後面', '。下一句', '，然後', '、其次', '：說明', '；接著', '！', '？', '　空白']) {
    const input = `請看https://example.com/a/b${tail}`;
    const rendered = renderPlain(input);
    assertOnlyLink(rendered, input, 'https://example.com/a/b');
    assert.equal(rendered.text, input);
  }
});

check('URL inside CJK brackets', () => {
  for (const [open, close] of [['「', '」'], ['『', '』'], ['【', '】'], ['《', '》'], ['（', '）']]) {
    const input = `見${open}https://example.com/a?x=1${close}。`;
    const rendered = renderPlain(input);
    assertOnlyLink(rendered, input, 'https://example.com/a?x=1');
    assert.equal(rendered.text, input);
  }
});

check('ASCII punctuation before the CJK boundary is still trimmed', () => {
  const input = '網址 https://example.com/a.。下一句';
  const rendered = renderPlain(input);
  assertOnlyLink(rendered, input, 'https://example.com/a');
  assert.equal(rendered.text, input);
});

check('a scheme directly followed by CJK is not a link', () => {
  const input = '請看 https://中文 這裡';
  const rendered = renderPlain(input);
  assert.deepEqual(rendered.links, []);
  assert.equal(rendered.text, input);
});

check('percent-encoded paths and plain ASCII URLs are unchanged', () => {
  for (const [input, url] of [
    ['see https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=%E4%B8%AD#top 中文', 'https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=%E4%B8%AD#top'],
    ['see https://example.com/a(b)c?d=e&f=g#h done', 'https://example.com/a(b)c?d=e&f=g#h'],
    ['see https://example.com/a. done', 'https://example.com/a'],
    ['see (https://example.com/a), done', 'https://example.com/a'],
  ]) {
    const rendered = renderPlain(input);
    assertOnlyLink(rendered, input, url);
    assert.equal(rendered.text, input);
  }
});

check('a caller render (mention handler) receives the shortened link', () => {
  const seen: string[] = [];
  const rendered = renderPlain('看https://example.com/a中文', {
    ...LINKIFY_OPTS,
    render: ({ attributes, content }) => {
      seen.push(`${attributes.href}|${content}`);
      return <a href={attributes.href}>{content}</a>;
    },
  });
  assert.deepEqual(seen, ['https://example.com/a|https://example.com/a']);
  assertOnlyLink(rendered, 'caller render', 'https://example.com/a');
});

// F1 (Verifier B, 2026-11-23): a later URL that follows Chinese text or fullwidth punctuation after an earlier URL on
// the same line was kept inside the first linkify match and rendered as plain text.
const SEPARATED_ONLY_BY_CJK: [string, string[]][] = [
  ['甲https://a.example/x中文乙https://b.example/y。', ['https://a.example/x', 'https://b.example/y']],
  ['看https://a.example/x，https://b.example/y', ['https://a.example/x', 'https://b.example/y']],
  [
    '全形 https://example.com/b！好，https://example.com/c：冒號；https://example.com/d？問',
    ['https://example.com/b', 'https://example.com/c', 'https://example.com/d'],
  ],
  ['https://a.example/1。https://a.example/2、https://a.example/3', ['https://a.example/1', 'https://a.example/2', 'https://a.example/3']],
];

const assertSeparatedLinks = (rendered: ReturnType<typeof readLinks>, input: string, urls: string[]) => {
  assert.deepEqual(rendered.links, urls.map((url) => ({ text: url, href: url })), input);
};

check('two and three URLs separated only by Chinese text or fullwidth punctuation, plain-text message', () => {
  for (const [input, urls] of SEPARATED_ONLY_BY_CJK) {
    const rendered = renderPlain(input);
    assertSeparatedLinks(rendered, input, urls);
    assert.equal(rendered.text, input);
  }
});

check('two and three URLs separated only by Chinese text or fullwidth punctuation, formatted Agent reply', () => {
  for (const [input, urls] of SEPARATED_ONLY_BY_CJK) {
    const rendered = renderAgentReply(input);
    assertSeparatedLinks(rendered, input, urls);
    assert.equal(rendered.text?.trim(), input);
  }
});

// Owner 2026-11-22 choice A: the room topic, room settings topic and sticker-pack attribution use linkify
// without the Chat site-link wrapper; they take only the CJK boundary.
const renderBoundaryOnly = (text: string) =>
  readLinks(
    renderToStaticMarkup(<Linkify options={withUrlCjkBoundaryLinkifyOptions(LINKIFY_OPTS)}>{text}</Linkify>)
  );

check('room topic, room settings and sticker-pack attribution use the boundary options', () => {
  const srcRoot = resolve(import.meta.dirname, '../src');
  for (const relative of [
    'app/components/room-topic-viewer/RoomTopicViewer.tsx',
    'app/features/common-settings/general/RoomProfile.tsx',
    'app/components/image-pack-view/PackMeta.tsx',
  ]) {
    const source = readFileSync(resolve(srcRoot, relative), 'utf8');
    assert.match(source, /<Linkify options=\{withUrlCjkBoundaryLinkifyOptions\(LINKIFY_OPTS\)\}>/, relative);
    assert.doesNotMatch(source, /<Linkify options=\{LINKIFY_OPTS\}>/, relative);
  }
});

check('boundary-only options: Owner text, CJK tails and brackets end the link, ASCII unchanged', () => {
  const plain = OWNER_TEXT.replace(/^- \*\*OpenCode 登入\*\*/, 'OpenCode 登入');
  const owner = renderBoundaryOnly(plain);
  assert.deepEqual(owner.links, [{ text: OWNER_URL, href: OWNER_URL }]);
  assert.equal(owner.text, plain);
  for (const [input, url] of [
    ['請看https://example.com/a/b中文說明', 'https://example.com/a/b'],
    ['見「https://example.com/a?x=1」。', 'https://example.com/a?x=1'],
    ['網址 https://example.com/a，然後', 'https://example.com/a'],
    ['see https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=1 ok', 'https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=1'],
    ['see https://example.com/a. done', 'https://example.com/a'],
  ]) {
    const rendered = renderBoundaryOnly(input);
    assertOnlyLink(rendered, input, url);
    assert.equal(rendered.text, input);
  }
  for (const [input, urls] of SEPARATED_ONLY_BY_CJK) {
    const rendered = renderBoundaryOnly(input);
    assertSeparatedLinks(rendered, input, urls);
    assert.equal(rendered.text, input);
  }
  // Without the site-link wrapper a same-Host site URL stays an ordinary new-tab link.
  const anchor = renderToStaticMarkup(
    <Linkify options={withUrlCjkBoundaryLinkifyOptions(LINKIFY_OPTS)}>{`看${OWNER_URL}。`}</Linkify>
  );
  assert.match(anchor, /target="_blank"/);
  assert.doesNotMatch(anchor, /data-oysterun-inline-link-kind/);
});

console.log(`P640 web-chat URL CJK boundary: ${passed} passed`);
