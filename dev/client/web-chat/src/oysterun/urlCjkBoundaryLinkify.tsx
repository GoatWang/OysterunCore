import React from 'react';
import Linkify from 'linkify-react';
import { find, IntermediateRepresentation, Opts } from 'linkifyjs';
import { URL_CJK_BOUNDARY_REG, splitTextBeforeUrlAfterCjk } from './urlCjkBoundary.mjs';

export type UrlCjkBoundarySplit = {
  link?: { value: string; href: string };
  text: string;
  rest: string;
};

// P640: returns undefined when the linkified text has no CJK boundary.
// Otherwise re-runs linkify on the text before the boundary, so its own end
// rules (trailing ASCII punctuation, unmatched brackets) still apply. `text`
// is plain text after the link; `rest` may hold further URLs and is always
// shorter than the content.
export const splitLinkifiedTextAtCjkBoundary = (
  content: string
): UrlCjkBoundarySplit | undefined => {
  const boundary = content.search(URL_CJK_BOUNDARY_REG);
  if (boundary < 0) return undefined;
  const head = content.slice(0, boundary);
  const match = find(head).find((entry) => entry.start === 0 && entry.isLink);
  if (!match) return { text: head, rest: content.slice(boundary) };
  return {
    link: { value: match.value, href: match.href },
    text: '',
    rest: content.slice(match.end),
  };
};

// P640: linkify keeps CJK text and fullwidth punctuation in the URL; end the
// link there, render it with the caller's render, and linkify the remainder
// again: it can hold further URLs that linkify had kept in the first link.
export const withUrlCjkBoundaryLinkifyOptions = (linkifyOpts: Opts): Opts => {
  const originalRender = linkifyOpts.render;
  const renderLink = (ir: IntermediateRepresentation) => {
    if (typeof originalRender === 'function') return originalRender(ir);
    if (ir.tagName === 'a') return <a {...ir.attributes}>{ir.content}</a>;
    return ir.content;
  };
  const opts: Opts = {
    ...linkifyOpts,
    render: (ir: IntermediateRepresentation) => {
      const split =
        ir.tagName === 'a' && typeof ir.content === 'string'
          ? splitLinkifiedTextAtCjkBoundary(ir.content)
          : undefined;
      if (!split) return renderLink(ir);
      return (
        <>
          {split.link &&
            renderLink({
              ...ir,
              attributes: { ...ir.attributes, href: split.link.href },
              content: split.link.value,
            })}
          {split.text}
          {split.rest && <UrlCjkLinkify options={opts}>{split.rest}</UrlCjkLinkify>}
        </>
      );
    },
  };
  return opts;
};

// P653: children for linkify with every string split before an http(s):// that follows CJK text
// (splitTextBeforeUrlAfterCjk); elements keep their type and props, their children are split the same way.
const splitChildrenBeforeUrlAfterCjk = (node: React.ReactNode): React.ReactNode => {
  if (typeof node === 'string') {
    const pieces = splitTextBeforeUrlAfterCjk(node);
    return pieces.length > 1 ? pieces : node;
  }
  if (Array.isArray(node)) return node.map(splitChildrenBeforeUrlAfterCjk);
  if (React.isValidElement<{ children?: React.ReactNode }>(node) && node.props.children !== undefined) {
    return React.cloneElement(node, undefined, splitChildrenBeforeUrlAfterCjk(node.props.children));
  }
  return node;
};

// P653: linkify-react's Linkify with the CJK split above; same props.
export function UrlCjkLinkify({ children, ...props }: React.ComponentProps<typeof Linkify>) {
  return <Linkify {...props}>{splitChildrenBeforeUrlAfterCjk(children)}</Linkify>;
}
