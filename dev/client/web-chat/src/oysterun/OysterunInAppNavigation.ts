// Records whether this document has navigated inside the app since it was
// loaded. A Chat entered in-app shows its loading state inside the Chat
// layout; only a cold document load keeps the full Oysterun splash, which
// continues the pre-React loading screen while the page itself loads.
let initialLocationKey: string | undefined;
let navigatedInApp = false;

export function noteOysterunRouterLocation(locationKey: string): void {
  if (initialLocationKey === undefined) initialLocationKey = locationKey;
  else if (locationKey !== initialLocationKey) navigatedInApp = true;
}

export function hasOysterunInAppNavigation(): boolean {
  return navigatedInApp;
}

// P463: changing page keeps the Host connection only without a new document.
// The router registers its navigation here for code outside React; before it
// does, or for another origin, the page is loaded.
type OysterunAppNavigate = (path: string, options?: { replace?: boolean }) => void;
let appNavigate: OysterunAppNavigate | null = null;

export function setOysterunAppNavigate(navigate: OysterunAppNavigate | null): void {
  appNavigate = navigate;
}

export function openOysterunAppPath(href: string, { replace = false } = {}): void {
  const target = new URL(href, window.location.origin);
  if (!appNavigate || target.origin !== window.location.origin) {
    if (replace) window.location.replace(target.toString());
    else window.location.assign(target.toString());
    return;
  }
  appNavigate(`${target.pathname}${target.search}${target.hash}`, { replace });
}

// P463: Restart and Resume keep the Session ID but need a fresh Chat client; the
// mounted Chat registers how to rebuild its own. Without one, opening the page
// starts a client anyway.
type OysterunSessionRebind = (sessionId: string, path: string) => void;
let sessionRebind: OysterunSessionRebind | null = null;

export function setOysterunSessionRebind(rebind: OysterunSessionRebind | null): void {
  sessionRebind = rebind;
}

export function reopenOysterunSessionChat(sessionId: string, path: string): void {
  if (sessionRebind) sessionRebind(sessionId, path);
  else openOysterunAppPath(path);
}
