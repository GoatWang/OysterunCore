// P640: a URL ends before CJK text and fullwidth punctuation, for example
// "（https://host/path/）。授權完成後" links only "https://host/path/".
// Keep in sync with HTTP_URL_RE in host-service/link-annotations.mjs.
export const URL_CJK_BOUNDARY_REG =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}　-〿︰-﹏＀-￯]/u;

// P653: linkifyjs reads an ASCII letter right after some CJK words (those that start a CJK top-level domain, for
// example 中文 or 台灣) as part of that word, so "中文https://…" has no scheme left and is not a link at all. Text is
// split right before an http(s):// that follows CJK text or fullwidth punctuation; the pieces keep the text unchanged.
const URL_AFTER_CJK_REG = new RegExp(`(?<=${URL_CJK_BOUNDARY_REG.source})(?=https?:\\/\\/)`, 'giu');
export const splitTextBeforeUrlAfterCjk = (text) => text.split(URL_AFTER_CJK_REG);

// markdown-it autolinks through linkify-it, which keeps CJK text in the URL.
// Cut each match at the boundary and let linkify-it match the text before it
// again, so its own end rules (trailing punctuation, brackets) still apply.
export const withUrlCjkBoundaryMarkdownIt = (md) => {
  const { linkify } = md;
  const match = linkify.match.bind(linkify);
  const matchAtStart = linkify.matchAtStart.bind(linkify);
  const shorten = (found) => {
    const boundary = found.raw.search(URL_CJK_BOUNDARY_REG);
    if (boundary < 0) return found;
    const head = (match(found.raw.slice(0, boundary)) || []).find((entry) => entry.index === 0);
    if (!head) return null;
    return { ...head, index: found.index, lastIndex: found.index + head.lastIndex };
  };
  linkify.match = (text) => {
    const found = match(text);
    // markdown-it reads .length after test() passed, so keep an array here.
    return found ? found.map(shorten).filter(Boolean) : found;
  };
  linkify.matchAtStart = (text) => {
    const found = matchAtStart(text);
    return found ? shorten(found) : found;
  };
  return md;
};
