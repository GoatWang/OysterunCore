import MarkdownIt from 'markdown-it';
import { withUrlCjkBoundaryMarkdownIt } from '../../urlCjkBoundary.mjs';
// Original d991 documentPreview options; HTML still passes through the existing
// RenderBody sanitizer, internal-link bridge and React pipeline.
// P640: autolinked URLs end before CJK text and fullwidth punctuation.
const renderer = withUrlCjkBoundaryMarkdownIt(new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false }));
const image = renderer.renderer.rules.image;
renderer.renderer.rules.image = (tokens, index, options, env, self) => {
  const token = tokens[index];
  const src = token.attrGet('src');
  const value = String(src || '').trim();
  if (!value) return '';
  if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value)) {
    if (!env.assetUrl) return '';
    try { token.attrSet('src', new URL(value, env.assetUrl).href); } catch { return ''; }
  }
  token.attrSet('loading', 'lazy');
  return image(tokens, index, options, env, self);
};
const link = renderer.renderer.rules.link_open || ((tokens, index, options, env, self) => self.renderToken(tokens, index, options));
renderer.renderer.rules.link_open = (tokens, index, options, env, self) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return link(tokens, index, options, env, self);
};
export function renderStandaloneMarkdown(content, assetUrl) {
  return renderer.render(content, { assetUrl });
}
