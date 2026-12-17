// P631: where a link in the App's website view goes. Used only in the iPhone and Android App (BrowserSurface); a
// desktop or phone browser keeps the site's own link behavior.
// P744: the website frame is on the Host's websites address (another origin), so the website view can no longer read
// it. The Host adds a small bridge to each HTML page there, which reports the page address and the Host's "cannot be
// opened" page, and, when this page asks (in the App), hands link clicks over. Only navigation is accepted from it.

export const OYSTERUN_SITE_FRAME_BRIDGE_MESSAGE = 'oysterun-site-frame';

export const isOysterunAppPath = (pathname: string): boolean => pathname === '/app' || pathname.startsWith('/app/');

export type OysterunSiteFrameBridgeMessage =
  | { kind: 'location'; href: string; websiteError: boolean; reason: 'load' | 'history' }
  | { kind: 'open-app'; path: string }
  | { kind: 'open-outside'; url: string };

/** The Oysterun page the site frame has loaded by itself (a script navigation back to this page's origin), or ''. */
export function loadedOysterunSiteFrameAppPath(frameWindow: Window | null | undefined, appOrigin: string): string {
  try {
    const location = frameWindow?.location;
    if (!location || location.origin !== appOrigin || !isOysterunAppPath(location.pathname)) return '';
    return `${location.pathname}${location.search}${location.hash}`;
  } catch {
    return '';
  }
}

const httpUrl = (value: unknown): URL | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
};

/**
 * One bridge message from the website frame, or undefined when it is not from this frame on its websites address or
 * not a known navigation message.
 */
export function readOysterunSiteFrameBridgeMessage(
  event: Pick<MessageEvent, 'data' | 'origin' | 'source'>,
  frameWindow: Window | null | undefined,
  siteOrigin: string
): OysterunSiteFrameBridgeMessage | undefined {
  if (!frameWindow || event.source !== frameWindow || !siteOrigin || event.origin !== siteOrigin) return undefined;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || data.type !== OYSTERUN_SITE_FRAME_BRIDGE_MESSAGE) return undefined;
  if (data.kind === 'location') {
    const url = httpUrl(data.href);
    if (!url || url.origin !== siteOrigin) return undefined;
    return {
      kind: 'location',
      href: url.href,
      websiteError: data.websiteError === true,
      reason: data.reason === 'history' ? 'history' : 'load',
    };
  }
  if (data.kind === 'open-app') {
    if (typeof data.path !== 'string' || !data.path.startsWith('/')) return undefined;
    const url = new URL(data.path, 'https://oysterun.invalid');
    if (url.origin !== 'https://oysterun.invalid' || !isOysterunAppPath(url.pathname)) return undefined;
    return { kind: 'open-app', path: `${url.pathname}${url.search}${url.hash}` };
  }
  if (data.kind === 'open-outside') {
    const url = httpUrl(data.href);
    if (!url || url.origin === siteOrigin) return undefined;
    return { kind: 'open-outside', url: url.href };
  }
  return undefined;
}

/** In the App, ask the bridge in the frame to hand link clicks over (an outside site, an Oysterun page). */
export function requestOysterunSiteFrameLinks(frameWindow: MessageEventSource | null, siteOrigin: string): void {
  try {
    (frameWindow as Window | null)?.postMessage(
      { type: OYSTERUN_SITE_FRAME_BRIDGE_MESSAGE, kind: 'links', intercept: true },
      siteOrigin
    );
  } catch {
    // The frame moved to another origin; it gets the request with its next report.
  }
}

/** The /sites path of a page on the websites address, or '' for any other address. */
export function oysterunSiteFramePath(href: string, siteOrigin: string): string {
  const url = httpUrl(href);
  if (!url || url.origin !== siteOrigin || !url.pathname.startsWith('/sites/')) return '';
  return `${url.pathname}${url.search}${url.hash}`;
}
