// P640: a plain URL in Chat text ends before CJK text and fullwidth punctuation (Owner 2026-11-22: "the url
// parsing in the chat page, will include the Chinese chat at the end of the url"). The Host's plain_http
// link annotation is one of the two URL detectors the Chat uses; the other is web-chat linkify
// (dev/client/web-chat/scripts/test-p640-url-cjk-boundary.tsx).
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { buildLinkAnnotations } from "./link-annotations.mjs";

const OWNER_URL = "https://h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com/sites/oysterundiscussion/posts/p100-opencode-login/";

const plainHttp = (text) =>
  buildLinkAnnotations({ text })
    .filter((annotation) => annotation.source === "plain_http")
    .map(({ raw_text, target, start_utf16, end_utf16 }) => ({ raw_text, target, start_utf16, end_utf16 }));

const assertOnlyUrl = (text, url) => {
  const start = text.indexOf(url);
  assert.deepEqual(plainHttp(text), [{ raw_text: url, target: url, start_utf16: start, end_utf16: start + url.length }]);
};

test("P640 the Owner screenshot text links only the URL", () => {
  assertOnlyUrl(
    `- **OpenCode 登入**：正在等您點連結授權（${OWNER_URL}）。授權完成後，第 5 段就能拍 5 個 Agent 同時工作的圖。`,
    OWNER_URL,
  );
});

test("P640 URL followed directly by Chinese, fullwidth punctuation or an ideographic space", () => {
  for (const tail of ["中文說明", "）後面", "。下一句", "，然後", "、其次", "：說明", "；接著", "！", "？", "　空白"]) {
    assertOnlyUrl(`請看https://example.com/a/b${tail}`, "https://example.com/a/b");
  }
});

test("P640 URL inside CJK brackets", () => {
  for (const [open, close] of [["「", "」"], ["『", "』"], ["【", "】"], ["《", "》"], ["（", "）"]]) {
    assertOnlyUrl(`見${open}https://example.com/a?x=1${close}。`, "https://example.com/a?x=1");
  }
});

test("P640 Japanese and Korean text also end the URL", () => {
  assertOnlyUrl("https://example.com/aこちら", "https://example.com/a");
  assertOnlyUrl("https://example.com/aカタカナ", "https://example.com/a");
  assertOnlyUrl("https://example.com/a한국어", "https://example.com/a");
});

test("P640 percent-encoded paths and plain ASCII URLs are unchanged", () => {
  assertOnlyUrl("see https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=%E4%B8%AD#top 中文", "https://example.com/wiki/%E5%8F%B0%E7%81%A3?q=%E4%B8%AD#top");
  assertOnlyUrl("see https://example.com/a(b)c?d=e&f=g#h done", "https://example.com/a(b)c?d=e&f=g#h");
});
