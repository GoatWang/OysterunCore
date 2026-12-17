import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { formatOysterunWebsiteHandoffError } from '../../../app/features/room/routeCWebsitePopup';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import {
  createOysterunHostBrowserHandoffLaunch,
  normalizeOysterunRouteCSiteBrowserTarget,
  validateOysterunHostBrowserTarget,
} from '../../OysterunHostClient';
import { allowOysterunBrowserPageZoom } from '../../OysterunBrowserPageZoom';
import {
  loadedOysterunSiteFrameAppPath,
  oysterunSiteFramePath,
  readOysterunSiteFrameBridgeMessage,
  requestOysterunSiteFrameLinks,
} from './OysterunSiteFrameLinks';
import * as css from './StandaloneSurface.css';
import { browserShareTarget } from './browserShareTarget';
import { isOysterunNativeApp, openOysterunSystemBrowser } from '../../device/OysterunDevice';
import {OriginalStandaloneChrome} from './OriginalStandaloneChrome';

type BrowserAvailability = { available: boolean; message?: string };
export type BrowserSurfaceRuntime = {
  createHandoff(target: string): Promise<{ launchUrl: string; targetPath: string; siteOrigin?: string }>;
  validateTarget(target: string): Promise<BrowserAvailability>;
  copyText(value: string): Promise<void>;
  origin(): string;
};

const defaultRuntime: BrowserSurfaceRuntime = {
  createHandoff: createOysterunHostBrowserHandoffLaunch,
  validateTarget: validateOysterunHostBrowserTarget,
  copyText: (value) => navigator.clipboard.writeText(value),
  origin: () => window.location.origin,
};

const allowedSources = new Set(['chat', 'mail', 'preview', 'web']);
export const normalizeBrowserSource = (value: string | null): string => {
  const source = value?.trim() ?? '';
  return allowedSources.has(source) ? source : '';
};

export const safeBrowserReturnPath = (value: string | null, origin: string): string => {
  if (!value) return '';
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) return '';
    if (url.pathname !== '/app' && !url.pathname.startsWith('/app/')) return '';
    if (url.pathname === '/app/browser') return '';
    return `${url.pathname}${url.search}`;
  } catch {
    return '';
  }
};

// P744: a frame of this page's own origin can still be read (an Oysterun page it moved to); the websites address
// cannot, and reports through the bridge instead.
const loadedFrameTarget = (frame: HTMLIFrameElement | null): string => {
  try {
    return (
      normalizeOysterunRouteCSiteBrowserTarget(frame?.contentWindow?.location.href ?? '') ?? ''
    );
  } catch {
    return '';
  }
};

// When a page on the websites address sends no report (an image or video opened directly, a very large page), the
// view waits this long and then checks the page with the Host.
const SITE_FRAME_REPORT_WAIT_MS = 1_500;

// P690 Q1 A: the Host's "This website or page cannot be opened" page (the same as in a new tab) is shown as it is.
const loadedFrameWebsiteError = (frame: HTMLIFrameElement | null): boolean => {
  try {
    return Boolean(frame?.contentDocument?.querySelector('meta[name="oysterun-website-error"]'));
  } catch {
    return false;
  }
};

export function BrowserSurface({ runtime = defaultRuntime }: { runtime?: BrowserSurfaceRuntime }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const target = normalizeOysterunRouteCSiteBrowserTarget(params.get('target') ?? '') ?? '';
  const sessionId = params.get('session_id')?.trim() ?? '';
  const source = normalizeBrowserSource(params.get('source'));
  const returnPath = safeBrowserReturnPath(params.get('return_path'), runtime.origin());
  const fallback = sessionId ? `/app/sessions/${encodeURIComponent(sessionId)}/chat` : '/app/web';
  const routeKey = `${target}\n${sessionId}\n${source}\n${returnPath}`;
  const [history, setHistory] = useState<string[]>(target ? [target] : []);
  const [index, setIndex] = useState(target ? 0 : -1);
  const [launchUrl, setLaunchUrl] = useState('');
  const [siteOrigin, setSiteOrigin] = useState('');
  const [loading, setLoading] = useState(Boolean(target));
  const [unavailable, setUnavailable] = useState(!target);
  const [status, setStatus] = useState(target ? 'Loading website...' : 'Website unavailable.');
  const [error, setError] = useState(
    target ? '' : "This website isn't available in the built-in browser."
  );
  useEffect(() => {
    if (error && !unavailable) showOysterunShellNotice(error, { error: true });
  }, [error, unavailable]);
  const launchId = useRef(0);
  const validationId = useRef(0);
  const historyNavigation = useRef(false);
  const loadedNavigationTarget = useRef('');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const reportBeforeLoad = useRef(false);
  const reportWait = useRef<number | undefined>(undefined);
  const priorRouteKey = useRef(routeKey);
  const currentTarget = history[index] ?? target;

  // P350: pinch zoom and pan for the site shown here (the App viewport is restored when the surface closes).
  useEffect(() => allowOysterunBrowserPageZoom(), []);

  useEffect(() => {
    if (priorRouteKey.current === routeKey) return;
    priorRouteKey.current = routeKey;
    launchId.current += 1;
    validationId.current += 1;
    historyNavigation.current = false;
    setHistory(target ? [target] : []);
    setIndex(target ? 0 : -1);
    setLaunchUrl('');
    setLoading(Boolean(target));
    setUnavailable(!target);
    setStatus(target ? 'Loading website...' : 'Website unavailable.');
    setError(target ? '' : "This website isn't available in the built-in browser.");
  }, [routeKey, target]);

  useEffect(() => {
    if (!currentTarget) return;
    if (loadedNavigationTarget.current === currentTarget) {
      loadedNavigationTarget.current = '';
      return;
    }
    const requestId = launchId.current + 1;
    launchId.current = requestId;
    setLoading(true);
    setUnavailable(false);
    setStatus('Opening website...');
    setError('');
    setLaunchUrl('');
    runtime
      .createHandoff(currentTarget)
      .then((handoff) => {
        if (launchId.current !== requestId) return;
        const nextTarget =
          normalizeOysterunRouteCSiteBrowserTarget(handoff.targetPath) ?? currentTarget;
        if (nextTarget !== currentTarget) {
          setHistory((values) =>
            values.map((value, position) => (position === index ? nextTarget : value))
          );
        }
        setSiteOrigin(handoff.siteOrigin || new URL(handoff.launchUrl, runtime.origin()).origin);
        setLaunchUrl(handoff.launchUrl);
      })
      .catch((cause: unknown) => {
        if (launchId.current !== requestId) return;
        setLoading(false);
        setUnavailable(true);
        setStatus('Website unavailable.');
        setError(formatOysterunWebsiteHandoffError(cause));
      });
  }, [currentTarget, index, runtime]);

  // P674 (Owner 2026-11-24): the link is known from the route as soon as the page opens; copying does not wait
  // for the handoff, the frame load or the validation. It follows the current page and is off once unavailable.
  const shareTarget = useMemo(
    () => browserShareTarget(unavailable, currentTarget, target),
    [currentTarget, target, unavailable]
  );
  const browserState = unavailable ? 'unavailable' : loading ? 'loading' : 'ready';
  const leave = () => navigate(returnPath || fallback, { replace: true });

  // P631 (Owner 2026-11-27, P687 edge case 4): in the App, an Oysterun page linked from the site opens in the App itself,
  // not a second App inside the site frame; it is then an ordinary App page (Owner 2026-11-29: no return to the site).
  const openAppPage = (path: string) => {
    navigate(path);
  };
  const openAppPageRef = useRef(openAppPage);
  openAppPageRef.current = openAppPage;

  const recordLoadedTarget = async () => {
    if (!target) return;
    const native = isOysterunNativeApp();
    const appPath = native ? loadedOysterunSiteFrameAppPath(frameRef.current?.contentWindow, window.location.origin) : '';
    if (appPath) {
      openAppPage(appPath);
      return;
    }
    const readable = loadedFrameTarget(frameRef.current);
    if (readable) {
      await recordLoadedPage(readable, loadedFrameWebsiteError(frameRef.current));
      return;
    }
    // P744: the page on the websites address reports itself (bridge); its report can come before or after this load
    // event. Without one, check the current page with the Host after a short wait.
    if (reportBeforeLoad.current) {
      reportBeforeLoad.current = false;
      return;
    }
    window.clearTimeout(reportWait.current);
    reportWait.current = window.setTimeout(() => {
      reportWait.current = undefined;
      void recordLoadedPage(currentTarget, false);
    }, SITE_FRAME_REPORT_WAIT_MS);
  };
  const recordLoadedTargetRef = useRef(recordLoadedTarget);
  recordLoadedTargetRef.current = recordLoadedTarget;

  const recordLoadedPage = async (loadedTarget: string, websiteError: boolean) => {
    if (!target) return;
    const requestId = validationId.current + 1;
    validationId.current = requestId;
    if (websiteError) {
      historyNavigation.current = false;
      setLoading(false);
      setUnavailable(false);
      setError('');
      setStatus('Website cannot be opened.');
      return;
    }
    const normalizedLoaded = normalizeOysterunRouteCSiteBrowserTarget(loadedTarget || currentTarget);
    if (!normalizedLoaded) {
      setLoading(false);
      setUnavailable(true);
      setStatus('Website unavailable.');
      setError("This website isn't available.");
      return;
    }
    const availability = await runtime.validateTarget(normalizedLoaded);
    if (validationId.current !== requestId) return;
    if (!availability.available) {
      setLoading(false);
      setUnavailable(true);
      setLaunchUrl('');
      setStatus('Website unavailable.');
      setError(availability.message || "This website isn't available.");
      return;
    }
    const preserveForward = historyNavigation.current && history[index] === normalizedLoaded;
    if (preserveForward && history[index] === normalizedLoaded) {
      // Keep the existing forward entries while completing a Back/Forward load.
    } else if (preserveForward && history.includes(normalizedLoaded)) {
      setIndex(history.indexOf(normalizedLoaded));
    } else {
      const next = history.slice(0, Math.max(index + 1, 0));
      if (next[next.length - 1] !== normalizedLoaded) next.push(normalizedLoaded);
      loadedNavigationTarget.current = normalizedLoaded;
      setHistory(next);
      setIndex(Math.max(next.length - 1, 0));
    }
    historyNavigation.current = false;
    setLoading(false);
    setUnavailable(false);
    setError('');
    setStatus('Website loaded.');
  };

  const recordLoadedPageRef = useRef(recordLoadedPage);
  recordLoadedPageRef.current = recordLoadedPage;

  // P744 (P631, Owner 2026-11-22, P629; risk analysis A4/C6): the bridge in the website frame reports each page and,
  // in the App, hands over link clicks: an outside site opens in the phone's browser (Safari on iPhone, the default
  // browser on Android), an Oysterun page in the App. Only these navigation messages are accepted, only from this
  // frame on its websites address.
  useEffect(() => {
    if (!siteOrigin) return undefined;
    const onMessage = (event: MessageEvent) => {
      const message = readOysterunSiteFrameBridgeMessage(event, frameRef.current?.contentWindow, siteOrigin);
      if (!message) return;
      const native = isOysterunNativeApp();
      if (message.kind === 'location') {
        if (native) requestOysterunSiteFrameLinks(event.source, siteOrigin);
        if (message.reason === 'load') {
          if (reportWait.current !== undefined) {
            window.clearTimeout(reportWait.current);
            reportWait.current = undefined;
          } else {
            reportBeforeLoad.current = true;
          }
        }
        void recordLoadedPageRef.current(oysterunSiteFramePath(message.href, siteOrigin), message.websiteError);
        return;
      }
      if (!native) return;
      if (message.kind === 'open-app') openAppPageRef.current(message.path);
      else window.open(message.url, '_blank', 'noopener');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [siteOrigin]);
  useEffect(() => () => window.clearTimeout(reportWait.current), []);

  const moveHistory = (nextIndex: number, nextStatus: string) => {
    if (!history[nextIndex]) return;
    historyNavigation.current = true;
    setLoading(true);
    setUnavailable(false);
    setError('');
    setStatus(nextStatus);
    setIndex(nextIndex);
  };

  // P674 (Owner 2026-11-27): in the App, the page shown now (this Host's address, with its query and #part) opens in the
  // phone's browser; available as soon as copying is.
  const openExternal = () => {
    if (!shareTarget) return;
    openOysterunSystemBrowser(new URL(shareTarget, siteOrigin || runtime.origin()).toString()).catch((cause: unknown) => {
      showOysterunShellNotice(
        cause instanceof Error && cause.message ? cause.message : 'Could not open the browser.',
        { error: true, durationMs: 4_200 }
      );
    });
  };

  const share = async () => {
    if (!shareTarget) {
      showOysterunShellNotice('Website link is unavailable.', { error: true });
      return;
    }
    try {
      // P744: the link names the websites address itself.
      await runtime.copyText(new URL(shareTarget, siteOrigin || runtime.origin()).toString());
      showOysterunShellNotice('Website link copied.');
    } catch (cause) {
      console.warn('[oysterun-browser] copy website link failed', cause);
      showOysterunShellNotice("Couldn't copy the website link.", { error: true });
    }
  };

  return (
    <main
      className={`${css.Root} p273-mail p273-standalone`}
      data-oysterun-browser-route-target={target}
      data-oysterun-browser-route-source={source}
      data-oysterun-browser-return-path={returnPath}
      data-oysterun-browser-state={browserState}
    >
      <OriginalStandaloneChrome screen="browser" browser={{loading,unavailable,index,length:history.length,shareTarget,previous:()=>moveHistory(index-1,'Loading previous page...'),next:()=>moveHistory(index+1,'Loading next page...'),share:()=>void share(),openExternal:isOysterunNativeApp()?openExternal:undefined,leave}} />
      <div className="standalone-workspace"><div className="browser-view"><div className="page-screen"><section className="panel browser-surface-panel">
      <div className="hidden" data-oysterun-browser-status={browserState}>{status}</div>
      {/* P786: other errors are shown only as the page-top notice (P449 A39); the unavailable panel stays (C14). */}
      {unavailable && <div className="empty-state"><div><strong>Website unavailable</strong><div className="empty-copy">{error || "This website isn't available in the built-in browser."}</div></div></div>}
      {!unavailable && launchUrl && (
        <iframe
          className={css.Frame}
          data-oysterun-browser-expected-target={currentTarget}
          data-oysterun-browser-launch-surface="browser_handoff"
          onLoad={() => recordLoadedTargetRef.current()}
          ref={frameRef}
          referrerPolicy="same-origin"
          src={launchUrl}
          title="Oysterun Website"
        />
      )}
      </section></div></div></div>
    </main>
  );
}
