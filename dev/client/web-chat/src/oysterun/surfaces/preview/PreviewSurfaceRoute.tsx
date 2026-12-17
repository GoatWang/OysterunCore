import React, { useEffect, useMemo } from 'react';
import { renderStandaloneCode } from './standalonePreviewCode';
import './standalonePreviewCodeTheme.css';
import { standalonePreviewParser } from './standalonePreviewParser';
import { renderStandaloneMarkdown } from './standalonePreviewMarkdown.mjs';
import type { Opts } from 'linkifyjs';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { RenderBody } from '../../../app/components/message/RenderBody';
import { getReactCustomHtmlParser } from '../../../app/plugins/react-custom-html-parser';
import { useMatrixClient } from '../../../app/hooks/useMatrixClient';
import { useRoom } from '../../../app/hooks/useRoom';
import { OysterunPreviewSurface } from '../../preview';
import {
  normalizePreviewRouteMode,
  type OysterunPreviewMarkdownRenderInput,
  type OysterunPreviewRendererAdapter,
  type OysterunPreviewRoute,
} from '../../preview';
import { getOysterunHostSessionIdFromPathname } from '../../OysterunHostClient';
import {
  createOysterunPreviewNavigationAdapter,
  oysterunPreviewClipboardAdapter,
  oysterunPreviewRequestAdapter,
} from './PreviewSurfaceAdapter';
import { SessionSurfaceStatus } from '../SessionSurfaceStatus';
import { openOysterunSameHostLink, useOysterunInlineLinkHandlers } from '../../useOysterunInlineLinkHandlers';
import { isOysterunNativeApp } from '../../device/OysterunDevice';
import { OriginalStandalonePreview, standalonePreviewPresentation } from './OriginalStandalonePreview';

// P651: the Host already turned an annotated URL into a link; linkify must not add a second link inside it.
const linkifyOpts: Opts = { ignoreTags: ['a'] };

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const resolveMarkdownAssets = (content: string, assetUrl?: string): string => {
  if (!assetUrl) return content;
  let base: URL;
  try {
    base = new URL('.', new URL(assetUrl, window.location.origin));
  } catch {
    return content;
  }
  return content.replace(/(!?\[[^\]\n]*\]\()([^\s)]+)(\))/g, (source, open, target, close) => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(target)) return source;
    try {
      const resolved = new URL(target, base);
      if (resolved.origin !== window.location.origin) return source;
      return `${open}${resolved.pathname}${resolved.search}${resolved.hash}${close}`;
    } catch {
      return source;
    }
  });
};

// P688: links inside a Markdown preview follow the chat link rules.
function PreviewMarkdownLinks({ children }: { children: React.ReactNode }) {
  const { onClick, onKeyDown } = useOysterunInlineLinkHandlers();
  return (
    <div data-oysterun-preview-links="chat-rules" onClick={onClick} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

// P688: a link clicked in an HTML preview opens as in chat; as Terminal, a
// modifier never asks for a new tab in the App.
const openPreviewFrameLink = (link: { href: string; newTab: boolean }): void => {
  openOysterunSameHostLink(link.href, !isOysterunNativeApp() && link.newTab);
};

const createPreviewRenderer = (
  mx: ReturnType<typeof useMatrixClient> | undefined,
  roomId: string,
  standalone = false
): OysterunPreviewRendererAdapter => ({
  ...(standalone ? { renderCode: renderStandaloneCode } : {}),
  renderMarkdown(input: OysterunPreviewMarkdownRenderInput) {
    const highlightRegex = input.query
      ? new RegExp(escapeRegExp(input.query), input.caseSensitive ? 'g' : 'gi')
      : undefined;
    const htmlReactParserOptions = mx
      ? getReactCustomHtmlParser(mx, roomId, {
          linkifyOpts,
          highlightRegex,
          highlightCurrentMatch: input.currentMatch,
        })
      : standalone ? standalonePreviewParser(highlightRegex, input.currentMatch) : {};
    return (
      <PreviewMarkdownLinks>
        <RenderBody
          body={resolveMarkdownAssets(input.content, input.assetUrl)}
          customBody={standalone
            ? renderStandaloneMarkdown(resolveMarkdownAssets(input.content, input.assetUrl), input.assetUrl)
            : undefined}
          htmlReactParserOptions={htmlReactParserOptions}
          linkifyOpts={linkifyOpts}
          oysterunLinkAnnotations={input.linkAnnotations}
          highlightRegex={highlightRegex}
        />
      </PreviewMarkdownLinks>
    );
  },
});

function SessionPreviewSurfaceRoute() {
  const mx = useMatrixClient();
  const room = useRoom();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const sessionId = getOysterunHostSessionIdFromPathname(location.pathname) ?? '';
  const route = useMemo<OysterunPreviewRoute>(
    () => ({
      sessionId,
      path: searchParams.get('path')?.trim() ?? '',
      mode: normalizePreviewRouteMode(searchParams.get('mode')),
      returnPath: searchParams.get('return_path') ?? undefined,
      returnViaHistory: location.state?.oysterunPreviewReturnViaHistory === true,
    }),
    [location.state, searchParams, sessionId]
  );
  const navigation = useMemo(() => createOysterunPreviewNavigationAdapter(navigate), [navigate]);
  const previewRenderer = useMemo(() => createPreviewRenderer(mx, room.roomId), [mx, room.roomId]);

  if (!sessionId || !route.path) {
    return <div role="alert">Preview requires a Session and file path.</div>;
  }

  return (
    <OysterunPreviewSurface
      route={route}
      request={oysterunPreviewRequestAdapter}
      navigation={navigation}
      clipboard={oysterunPreviewClipboardAdapter}
      renderer={previewRenderer}
      onFrameLink={openPreviewFrameLink}
      statusRegion={<SessionSurfaceStatus />}
    />
  );
}

function StandalonePreviewSurfaceRoute() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const route = useMemo<OysterunPreviewRoute>(
    () => ({
      path: searchParams.get('path')?.trim() ?? '',
      mode: normalizePreviewRouteMode(searchParams.get('mode')),
      returnPath: searchParams.get('return_path') ?? undefined,
      returnViaHistory: location.state?.oysterunPreviewReturnViaHistory === true,
    }),
    [location.state, searchParams]
  );
  const navigation = useMemo(() => createOysterunPreviewNavigationAdapter(navigate), [navigate]);
  const previewRenderer = useMemo(() => createPreviewRenderer(undefined, '', true), []);

  // The original standalone router falls back to Sessions for an absent path.
  useEffect(() => {
    if (!route.path) navigate('/app/sessions', { replace: true });
  }, [navigate, route.path]);
  if (!route.path) return null;

  return (
    <OriginalStandalonePreview>
    <OysterunPreviewSurface
      presentation={standalonePreviewPresentation}
      route={route}
      request={oysterunPreviewRequestAdapter}
      navigation={navigation}
      clipboard={oysterunPreviewClipboardAdapter}
      renderer={previewRenderer}
      onFrameLink={openPreviewFrameLink}
      statusRegion={<SessionSurfaceStatus appearance="original" />}
    />
    </OriginalStandalonePreview>
  );
}

export function PreviewSurfaceRoute({ standalone = false }: { standalone?: boolean }) {
  return standalone ? <StandalonePreviewSurfaceRoute /> : <SessionPreviewSurfaceRoute />;
}
