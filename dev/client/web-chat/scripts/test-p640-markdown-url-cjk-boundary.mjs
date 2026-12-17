import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import MarkdownIt from 'markdown-it';
import { renderStandaloneMarkdown } from '../src/oysterun/surfaces/preview/standalonePreviewMarkdown.mjs';
import { withUrlCjkBoundaryMarkdownIt } from '../src/oysterun/urlCjkBoundary.mjs';

// P640 (Owner 2026-11-22 choice A: extend to every place with the same bug): file-preview Markdown and Mail
// Markdown autolink through markdown-it + linkify-it; an autolinked URL ends before CJK text and fullwidth
// punctuation. The Chat linkify paths are covered by test-p640-url-cjk-boundary.tsx.

const OWNER_URL = 'https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com/sites/oysterundiscussion/posts/p100-opencode-login/';
const OWNER_TEXT = `- **OpenCode 登入**：正在等您點連結授權（${OWNER_URL}）。授權完成後，第 5 段就能拍 5 個 Agent 同時工作的圖。`;

const src = new URL('../src/', import.meta.url);
const read = (relative) => readFileSync(new URL(relative, src), 'utf8');
// Same options as the Mail renderer in OriginalMailConsumer.ts (its instance is local to the Mail runtime).
const mailRenderer = withUrlCjkBoundaryMarkdownIt(new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false }));
mailRenderer.disable(['image']);

const anchors = (html) => [...html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(([, href, text]) => ({ href, text }));
const textOf = (html) => html.replace(/<[^>]+>/g, '').trim();

const renderers = {
  preview: (markdown) => renderStandaloneMarkdown(markdown, undefined),
  mail: (markdown) => mailRenderer.render(markdown),
};

for (const [name, render] of Object.entries(renderers)) {
  const assertOnlyLink = (markdown, url) => {
    const html = render(markdown);
    assert.deepEqual(anchors(html), [{ href: url, text: url }], `${name}: ${markdown}`);
    return html;
  };

  test(`P640 ${name}: the Owner screenshot text links only the URL`, () => {
    const html = assertOnlyLink(OWNER_TEXT, OWNER_URL);
    assert.match(textOf(html), /p100-opencode-login\/）。授權完成後，第 5 段/);
  });

  test(`P640 ${name}: URL followed directly by Chinese, fullwidth punctuation or an ideographic space`, () => {
    for (const tail of ['中文說明', '）後面', '。下一句', '，然後', '、其次', '：說明', '；接著', '！', '？', '　空白']) {
      assertOnlyLink(`請看 https://example.com/a/b${tail}`, 'https://example.com/a/b');
      // Directly after Chinese, with no space before the scheme.
      assertOnlyLink(`請看https://example.com/a/b${tail}`, 'https://example.com/a/b');
    }
  });

  test(`P640 ${name}: URL inside CJK brackets`, () => {
    for (const [open, close] of [['「', '」'], ['『', '』'], ['【', '】'], ['《', '》'], ['（', '）']]) {
      assertOnlyLink(`見${open}https://example.com/a?x=1${close}。`, 'https://example.com/a?x=1');
    }
  });

  test(`P640 ${name}: ASCII punctuation before the boundary is trimmed, a bare scheme is not a link`, () => {
    assertOnlyLink('網址 https://example.com/a.。下一句', 'https://example.com/a');
    assert.deepEqual(anchors(render('請看 https://中文 這裡')), []);
  });

  test(`P640 ${name}: percent-encoded and plain ASCII URLs are unchanged`, () => {
    for (const [markdown, url] of [
      ['see https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=%E4%B8%AD#top 中文', 'https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=%E4%B8%AD#top'],
      ['see https://example.com/a(b)c?d=e&f=g#h done', 'https://example.com/a(b)c?d=e&f=g#h'],
      ['see https://example.com/a. done', 'https://example.com/a'],
      ['see (https://example.com/a), done', 'https://example.com/a'],
    ]) {
      const html = render(markdown);
      assert.equal(anchors(html).length, 1, `${name}: ${markdown}`);
      assert.equal(anchors(html)[0].href.replace(/&amp;/g, '&'), url, `${name}: ${markdown}`);
    }
  });

  test(`P640 ${name}: two URLs in one line each end at their boundary`, () => {
    const html = render('甲https://a.example/x中文乙https://b.example/y。');
    assert.deepEqual(anchors(html), [
      { href: 'https://a.example/x', text: 'https://a.example/x' },
      { href: 'https://b.example/y', text: 'https://b.example/y' },
    ]);
  });

  test(`P640 ${name}: three URLs separated only by fullwidth punctuation and Chinese text`, () => {
    const html = render('全形 https://example.com/b！好，https://example.com/c：冒號；https://example.com/d？問');
    assert.deepEqual(
      anchors(html),
      ['https://example.com/b', 'https://example.com/c', 'https://example.com/d'].map((url) => ({ href: url, text: url }))
    );
  });
}

test('P640 the preview and Mail markdown-it instances both take the boundary', () => {
  assert.match(
    read('oysterun/surfaces/preview/standalonePreviewMarkdown.mjs'),
    /const renderer = withUrlCjkBoundaryMarkdownIt\(new MarkdownIt\(\{ html: false, linkify: true, breaks: true, typographer: false \}\)\);/
  );
  assert.match(
    read('oysterun/surfaces/mail/OriginalMailConsumer.ts'),
    /const renderer = withUrlCjkBoundaryMarkdownIt\(new MarkdownIt\(\{html:false,linkify:true,breaks:true,typographer:false\}\)\);/
  );
});
