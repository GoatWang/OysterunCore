import { isOysterunThisHostOrigin, isOysterunThisHostSiteOrigin } from './OysterunHostOrigins';

// P671: a website of this Host under any of its addresses (P744: its websites addresses too); the path is opened
// on the page's own address, which sends it on to the websites address.
export function normalizeOysterunRouteCSiteBrowserTarget(target: string): string | undefined {
  const trimmedTarget = target.trim();
  if (!trimmedTarget) return undefined;
  let parsedTarget: URL;
  try {
    parsedTarget = new URL(trimmedTarget, window.location.origin);
  } catch {
    return undefined;
  }
  if (
    !isOysterunThisHostOrigin(parsedTarget.origin, window.location.origin) &&
    !isOysterunThisHostSiteOrigin(parsedTarget.origin)
  ) {
    return undefined;
  }
  if (!parsedTarget.pathname.startsWith('/sites/')) return undefined;
  return `${parsedTarget.pathname}${parsedTarget.search}${parsedTarget.hash}`;
}
