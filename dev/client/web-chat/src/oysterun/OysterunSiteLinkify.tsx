import React from 'react';
import { IntermediateRepresentation, Opts } from 'linkifyjs';
import { normalizeOysterunRouteCSiteBrowserTarget } from './OysterunSiteTarget';
import { withUrlCjkBoundaryLinkifyOptions } from './urlCjkBoundaryLinkify';

// P457: every same-Host site link in a message takes the browser_link path,
// from plain text, from an anchor and from text inside a formatted message.
export const buildOysterunSiteBrowserAnchorProps = (
  target: unknown,
  source = 'html_anchor'
) => {
  if (typeof target !== 'string') return undefined;
  const browserTarget = normalizeOysterunRouteCSiteBrowserTarget(target);
  if (!browserTarget) return undefined;
  return {
    href: browserTarget,
    target: undefined,
    rel: undefined,
    'data-oysterun-inline-link-kind': 'browser_link',
    'data-oysterun-inline-link-source': source,
    'data-oysterun-inline-link-target': browserTarget,
    'data-oysterun-inline-link-original-target': target,
    'data-oysterun-inline-link-route-surface': 'host_site',
    'data-oysterun-inline-link-return-to': undefined,
  };
};

// P640: the CJK boundary runs first, so a site link is judged on the shortened URL.
export const withOysterunSiteBrowserLinkifyOptions = (linkifyOpts: Opts): Opts => {
  const originalRender = linkifyOpts.render;
  return withUrlCjkBoundaryLinkifyOptions({
    ...linkifyOpts,
    render: (ir: IntermediateRepresentation) => {
      const { tagName, attributes, content } = ir;
      if (tagName === 'a') {
        const browserAnchorProps = buildOysterunSiteBrowserAnchorProps(attributes.href, 'linkify');
        if (browserAnchorProps) return <a {...browserAnchorProps}>{content}</a>;
      }
      if (typeof originalRender === 'function') return originalRender(ir);
      if (tagName === 'a') return <a {...attributes}>{content}</a>;
      return content;
    },
  });
};
