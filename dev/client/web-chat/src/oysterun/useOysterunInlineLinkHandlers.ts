import { useCallback, useEffect, type KeyboardEventHandler, type MouseEventHandler } from 'react';
import { useNavigate } from 'react-router-dom';
import { getOysterunHostSessionBrowserPathOrTargetFallback } from './OysterunHostClient';
import { openOysterunAppPath } from './OysterunInAppNavigation';
import { normalizeOysterunInternalAppRouteTarget } from './OysterunInternalAppRoute';
import { activateOysterunSameHostMessageLink } from './OysterunMessageLink';
import {
  getOysterunKnownHostOrigins,
  hasLoadedOysterunKnownHostOrigins,
  isOysterunThisHostOrigin,
  isOysterunThisHostSiteOrigin,
  loadOysterunKnownHostOrigins,
  readOysterunThisHostUrl,
} from './OysterunHostOrigins';
// P598 item 9 (Owner Q2 A): the App opens Host websites and Host pages in the App on iOS and Android.
import { isOysterunNativeApp } from './device/OysterunDevice';

export const OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR = 'a[data-oysterun-inline-link-kind]';
const OYSTERUN_ROUTE_C_LOCAL_PATH_DISCLOSURE_SELECTOR = `${OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR}[data-oysterun-local-path-disclosure]`;

export type OysterunRouteCInlineLinkKind =
  | 'file_preview_link'
  | 'directory_link'
  | 'browser_link'
  | 'internal_app_route'
  | 'external_url';

export function isOysterunRouteCInlineLinkKind(
  value: string | null
): value is OysterunRouteCInlineLinkKind {
  return (
    value === 'file_preview_link' ||
    value === 'directory_link' ||
    value === 'browser_link' ||
    value === 'internal_app_route' ||
    value === 'external_url'
  );
}

function isOysterunCleanSessionRoutePath(
  pathname: string,
  expectedSurface: 'file-preview' | 'explorer'
): boolean {
  const parts = pathname.split('/').filter(Boolean);
  return (
    parts.length === 4 &&
    parts[0] === 'app' &&
    parts[1] === 'sessions' &&
    parts[3] === expectedSurface
  );
}

export function readOysterunRouteCInlineLinkTarget(
  anchor: HTMLAnchorElement,
  kind: OysterunRouteCInlineLinkKind
): string | undefined {
  const rawTarget =
    anchor.getAttribute('data-oysterun-inline-link-target') || anchor.getAttribute('href');
  if (!rawTarget) return undefined;
  if (kind === 'external_url') {
    // P671: drawn before /health listed this Host's other addresses; decide again now.
    const sitePath = readOysterunThisHostSitePath(rawTarget);
    if (sitePath) return readOysterunRouteCInlineLinkTargetFromHref(sitePath, 'browser_link');
    const thisHost = readOysterunThisHostUrl(rawTarget, window.location.origin);
    if (!thisHost) return undefined;
    if (thisHost.pathname.startsWith('/app/')) {
      return readOysterunRouteCInlineLinkTargetFromHref(thisHost.href, 'internal_app_route');
    }
    if (thisHost.pathname.startsWith('/sites/')) {
      return readOysterunRouteCInlineLinkTargetFromHref(thisHost.href, 'browser_link');
    }
    return undefined;
  }
  return readOysterunRouteCInlineLinkTargetFromHref(rawTarget, kind);
}

// P744: a /sites link on one of this Host's websites addresses, as a path on the page's own address (which sends it
// on to the websites address); undefined otherwise.
function readOysterunThisHostSitePath(rawTarget: string): string | undefined {
  let url: URL;
  try {
    url = new URL(rawTarget, window.location.origin);
  } catch {
    return undefined;
  }
  if (!isOysterunThisHostSiteOrigin(url.origin) || !url.pathname.startsWith('/sites/')) return undefined;
  return `${url.pathname}${url.search}${url.hash}`;
}

function readOysterunRouteCInlineLinkTargetFromHref(
  rawTarget: string,
  kind: Exclude<OysterunRouteCInlineLinkKind, 'external_url'>
): string | undefined {
  if (kind === 'internal_app_route') {
    return normalizeOysterunInternalAppRouteTarget(
      rawTarget,
      window.location.origin,
      getOysterunKnownHostOrigins()
    );
  }
  let targetUrl: URL;
  try {
    targetUrl = new URL(rawTarget, window.location.origin);
  } catch {
    return undefined;
  }
  // P671: any address of this Host; the path opens on the page's own address.
  if (!isOysterunThisHostOrigin(targetUrl.origin, window.location.origin)) return undefined;

  if (kind === 'file_preview_link') {
    if (!isOysterunCleanSessionRoutePath(targetUrl.pathname, 'file-preview')) return undefined;
    if (!targetUrl.searchParams.get('path')?.trim()) return undefined;
    if ((targetUrl.searchParams.get('mode') || 'rendered') !== 'rendered') return undefined;
    return `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
  }
  if (kind === 'directory_link') {
    if (!isOysterunCleanSessionRoutePath(targetUrl.pathname, 'explorer')) return undefined;
    if (!targetUrl.searchParams.get('path')?.trim()) return undefined;
    return `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
  }
  if (kind === 'browser_link') {
    if (!targetUrl.pathname.startsWith('/sites/')) return undefined;
    const routeCSiteTarget = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
    if (isOysterunNativeApp()) {
      return getOysterunHostSessionBrowserPathOrTargetFallback(routeCSiteTarget);
    }
    return routeCSiteTarget;
  }
  return undefined;
}

export function hasOysterunNewTabIntent(evt: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey;
}

// P613: the page a same-Host link opens inside the App, as in the iPhone App: an
// App page as is, a website in the App's website view. Undefined for anything
// else, which keeps opening in a new tab.
export function readOysterunSameHostInPageTarget(target: string): string | undefined {
  let url: URL;
  try {
    url = new URL(target, window.location.origin);
  } catch {
    return undefined;
  }
  const sitePath = readOysterunThisHostSitePath(target);
  if (sitePath) return isOysterunNativeApp() ? getOysterunHostSessionBrowserPathOrTargetFallback(sitePath) : undefined;
  if (!isOysterunThisHostOrigin(url.origin, window.location.origin)) return undefined;
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (url.pathname.startsWith('/app/')) return path;
  // P687: a website stays in the App only in the iPhone/Android App; a desktop
  // browser opens it in a new tab again (P457).
  if (url.pathname.startsWith('/sites/') && isOysterunNativeApp())
    return getOysterunHostSessionBrowserPathOrTargetFallback(path);
  return undefined;
}

// P613: a plain linkified same-Host URL (typed in a message, no link kind) opens
// in this page on a plain desktop click; F2: in the App (Android and iPhone)
// always, where the anchor's new-window default shows nothing on Android. A
// desktop new-tab intent, another Host and an external URL keep the default.
export function readOysterunPlainSameHostLinkTarget(
  href: string,
  evt: Parameters<typeof hasOysterunNewTabIntent>[0]
): string | undefined {
  if (!isOysterunNativeApp() && hasOysterunNewTabIntent(evt)) return undefined;
  return readOysterunSameHostInPageTarget(href);
}

// P613: a link outside the chat timeline (Mail, Terminal) opens the same way.
// Returns true when it changed the current page.
export function openOysterunSameHostLink(
  target: string,
  newTabIntent: boolean,
  navigate: (path: string) => void = openOysterunAppPath
): boolean {
  const inPageTarget = newTabIntent ? undefined : readOysterunSameHostInPageTarget(target);
  if (inPageTarget) {
    navigate(inPageTarget);
    return true;
  }
  if (!hasLoadedOysterunKnownHostOrigins() && isOysterunOtherOriginUrl(target)) {
    // P671: clicked before /health answered; another address may still be this
    // Host. Open the tab now (the click allows it) and decide once it answers.
    const pendingTab = window.open('', '_blank');
    if (pendingTab) pendingTab.opener = null;
    void loadOysterunKnownHostOrigins().then(() => {
      const lateInPageTarget = newTabIntent ? undefined : readOysterunSameHostInPageTarget(target);
      if (lateInPageTarget) {
        pendingTab?.close();
        navigate(lateInPageTarget);
        return;
      }
      const lateUrl = openOysterunThisHostOrNewTabUrl(target);
      if (pendingTab) pendingTab.location.href = lateUrl;
      else window.open(lateUrl, '_blank', 'noopener,noreferrer');
    });
    return false;
  }
  window.open(openOysterunThisHostOrNewTabUrl(target), '_blank', 'noopener,noreferrer');
  return false;
}

// P671 (P687 Q3 A): a page of this Host opens on the page's own address.
function openOysterunThisHostOrNewTabUrl(target: string): string {
  const url = readOysterunThisHostUrl(target, window.location.origin) ?? new URL(target, window.location.origin);
  return url.toString();
}

function isOysterunOtherOriginUrl(target: string): boolean {
  try {
    const url = new URL(target, window.location.origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== window.location.origin;
  } catch {
    return false;
  }
}

// P671: an App page or website of this Host written with another of its
// addresses, as the same page on the page's own address; undefined otherwise.
export function readOysterunOtherAddressNewTabUrl(href: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return undefined;
  }
  if (url.origin === window.location.origin) return undefined;
  const thisHost = readOysterunThisHostUrl(href, window.location.origin);
  if (!thisHost) return undefined;
  if (!thisHost.pathname.startsWith('/app/') && !thisHost.pathname.startsWith('/sites/')) return undefined;
  return thisHost.toString();
}

// Returns true when the link changed the current page (not a new tab).
export function openOysterunRouteCInlineLinkTarget(
  routeTarget: string,
  navigate: (path: string) => void,
  newTabIntent = false
): boolean {
  if (isOysterunNativeApp()) {
    navigate(routeTarget);
    return true;
  }
  return openOysterunSameHostLink(routeTarget, newTabIntent, navigate);
}

function isOysterunLocalPathDisclosureKind(kind: string | null): boolean {
  return kind === 'file_preview_link' || kind === 'directory_link';
}

export function resetOysterunLocalPathLink(anchor: HTMLAnchorElement): boolean {
  const collapsedText = anchor.getAttribute('data-oysterun-inline-link-collapsed-text');
  const previousText = anchor.textContent;
  const previousExpanded = anchor.getAttribute('data-oysterun-inline-link-expanded');
  if (collapsedText && previousText !== collapsedText) anchor.textContent = collapsedText;
  anchor.setAttribute('data-oysterun-inline-link-expanded', 'false');
  anchor.setAttribute('aria-expanded', 'false');
  return previousText !== anchor.textContent || previousExpanded !== 'false';
}

export function collapseOysterunLocalPathLink(anchor: HTMLAnchorElement): boolean {
  if (anchor.getAttribute('data-oysterun-inline-link-expanded') !== 'true') return false;
  resetOysterunLocalPathLink(anchor);
  return true;
}

export function expandOysterunLocalPathLink(anchor: HTMLAnchorElement): void {
  const expandedText = anchor.getAttribute('data-oysterun-inline-link-expanded-text');
  if (expandedText) anchor.textContent = expandedText;
  anchor.setAttribute('data-oysterun-inline-link-expanded', 'true');
  anchor.setAttribute('aria-expanded', 'true');
}

export function collapseOysterunLocalPathLinks(root: Element, except?: HTMLAnchorElement): boolean {
  let collapsed = false;
  root
    .querySelectorAll<HTMLAnchorElement>(
      `${OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR}[data-oysterun-inline-link-expanded="true"]`
    )
    .forEach((anchor) => {
      if (anchor !== except && collapseOysterunLocalPathLink(anchor)) collapsed = true;
    });
  return collapsed;
}

export function resetOysterunLocalPathLinks(root: Element): boolean {
  let reset = false;
  root
    .querySelectorAll<HTMLAnchorElement>(OYSTERUN_ROUTE_C_LOCAL_PATH_DISCLOSURE_SELECTOR)
    .forEach((anchor) => {
      if (resetOysterunLocalPathLink(anchor)) reset = true;
    });
  return reset;
}

export function isOysterunLocalPathDisclosureDeadArea(target: Element): boolean {
  return !target.closest(
    [
      OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR,
      'a',
      'button',
      'input',
      'textarea',
      'select',
      'summary',
      '[role="button"]',
      '[role="menu"]',
      '[role="menuitem"]',
      '[role="dialog"]',
      '[contenteditable="true"]',
    ].join(',')
  );
}

type OysterunInlineLinkHandlerOptions = {
  onSameHostMessageLinkActivate?: () => void;
  // A local path or other route link changed the current page (R1027-OW14).
  onInPageNavigate?: () => void;
};

export function useOysterunInlineLinkHandlers({
  onSameHostMessageLinkActivate,
  onInPageNavigate,
}: OysterunInlineLinkHandlerOptions = {}): {
  onClick: MouseEventHandler<HTMLDivElement>;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
} {
  const navigate = useNavigate();

  useEffect(() => {
    void loadOysterunKnownHostOrigins();
  }, []);

  const onClick: MouseEventHandler<HTMLDivElement> = useCallback(
    (evt) => {
      if (!(evt.target instanceof Element)) return;
      if (
        activateOysterunSameHostMessageLink(evt, evt.currentTarget, {
          navigate,
          currentOrigin: window.location.origin,
          hostOrigins: getOysterunKnownHostOrigins(),
          onActivate: onSameHostMessageLinkActivate,
        })
      ) {
        return;
      }
      const anchor = evt.target.closest<HTMLAnchorElement>(OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR);
      if (!anchor || !evt.currentTarget.contains(anchor)) {
        // P613/F2: a plain linkified same-Host URL, for example one typed in a message.
        const plainAnchor = evt.target.closest<HTMLAnchorElement>('a[href]');
        const plainTarget =
          plainAnchor && evt.currentTarget.contains(plainAnchor)
            ? readOysterunPlainSameHostLinkTarget(plainAnchor.getAttribute('href') || '', evt)
            : undefined;
        if (plainTarget) {
          evt.preventDefault();
          evt.stopPropagation();
          navigate(plainTarget);
          onInPageNavigate?.();
          return;
        }
        // P671 (P687 Q3 A): a typed App page or website of this Host under its other
        // address opens in the new tab on the page's own address.
        const otherAddressTarget =
          plainAnchor && evt.currentTarget.contains(plainAnchor) && !isOysterunNativeApp()
            ? readOysterunOtherAddressNewTabUrl(plainAnchor.getAttribute('href') || '')
            : undefined;
        if (otherAddressTarget) {
          evt.preventDefault();
          evt.stopPropagation();
          window.open(otherAddressTarget, '_blank', 'noopener,noreferrer');
          return;
        }
        if (isOysterunLocalPathDisclosureDeadArea(evt.target)) {
          collapseOysterunLocalPathLinks(evt.currentTarget);
        }
        return;
      }
      const kind = anchor.getAttribute('data-oysterun-inline-link-kind');
      if (!isOysterunRouteCInlineLinkKind(kind)) return;
      const localPathDisclosure =
        isOysterunLocalPathDisclosureKind(kind) ||
        anchor.getAttribute('data-oysterun-local-path-disclosure') === 'collapsed_first_click';
      if (
        localPathDisclosure &&
        anchor.getAttribute('data-oysterun-inline-link-expanded') !== 'true'
      ) {
        evt.preventDefault();
        evt.stopPropagation();
        collapseOysterunLocalPathLinks(evt.currentTarget, anchor);
        expandOysterunLocalPathLink(anchor);
        return;
      }
      const routeTarget = readOysterunRouteCInlineLinkTarget(anchor, kind);
      if (!routeTarget) return;
      evt.preventDefault();
      evt.stopPropagation();
      if (localPathDisclosure) resetOysterunLocalPathLinks(evt.currentTarget);
      if (openOysterunRouteCInlineLinkTarget(routeTarget, navigate, hasOysterunNewTabIntent(evt))) {
        onInPageNavigate?.();
      }
    },
    [navigate, onInPageNavigate, onSameHostMessageLinkActivate]
  );

  const onKeyDown: KeyboardEventHandler<HTMLDivElement> = useCallback((evt) => {
    if (evt.key !== 'Escape') return;
    if (collapseOysterunLocalPathLinks(evt.currentTarget)) {
      evt.preventDefault();
      evt.stopPropagation();
    }
  }, []);

  return { onClick, onKeyDown };
}
