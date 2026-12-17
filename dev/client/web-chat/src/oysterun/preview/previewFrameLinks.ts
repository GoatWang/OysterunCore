// P688: a link the user clicks inside an HTML file preview opens by the chat
// link rules. The Host appends a small click bridge to the HTML when the frame
// address carries OYSTERUN_PREVIEW_LINKS_PARAM; the bridge posts the clicked
// address here, and the route's onFrameLink opens it as chat does. The frame
// keeps its sandbox, so this page only acts on a real user click (user
// activation).
import { useEffect, useRef, type RefObject } from 'react';

export const OYSTERUN_PREVIEW_LINKS_PARAM = 'oysterun_preview';
export const OYSTERUN_PREVIEW_LINK_MESSAGE = 'oysterun-preview-link';

export function withOysterunPreviewLinkBridge(assetUrl: string): string {
  return `${assetUrl}${assetUrl.includes('?') ? '&' : '?'}${OYSTERUN_PREVIEW_LINKS_PARAM}=links`;
}

export type OysterunPreviewFrameLink = { href: string; newTab: boolean };

// The link to open for one message, or undefined when the message is not a
// user click reported by this preview frame.
export function readOysterunPreviewFrameLink(
  event: Pick<MessageEvent, 'data' | 'source'>,
  frameWindow: Window | null | undefined,
  userActive: boolean
): OysterunPreviewFrameLink | undefined {
  if (!frameWindow || event.source !== frameWindow) return undefined;
  if (!userActive) return undefined;
  const data = event.data as { type?: unknown; href?: unknown; newTab?: unknown } | null;
  if (!data || typeof data !== 'object' || data.type !== OYSTERUN_PREVIEW_LINK_MESSAGE) return undefined;
  if (typeof data.href !== 'string') return undefined;
  let url: URL;
  try {
    url = new URL(data.href);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  return { href: url.toString(), newTab: data.newTab === true };
}

function isUserActive(): boolean {
  return (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
}

export function useOysterunPreviewFrameLinks(
  frameRef: RefObject<HTMLIFrameElement>,
  onFrameLink: ((link: OysterunPreviewFrameLink) => void) | undefined
): void {
  const onFrameLinkRef = useRef(onFrameLink);
  onFrameLinkRef.current = onFrameLink;
  const enabled = !!onFrameLink;
  useEffect(() => {
    if (!enabled) return undefined;
    const onMessage = (event: MessageEvent) => {
      const link = readOysterunPreviewFrameLink(event, frameRef.current?.contentWindow, isUserActive());
      if (link) onFrameLinkRef.current?.(link);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [enabled, frameRef]);
}
