import { isOysterunThisHostOrigin } from './OysterunHostOrigins.js';

/**
 * Normalize a same-origin Oysterun app route without deciding whether the
 * client router currently implements the destination.
 *
 * P671: `hostOrigins` are this Host's other addresses; a route on any of them
 * is this Host's route.
 *
 * @param {unknown} rawTarget
 * @param {unknown} currentOrigin
 * @param {readonly string[]} [hostOrigins]
 * @returns {string | undefined}
 */
export function normalizeOysterunInternalAppRouteTarget(rawTarget, currentOrigin, hostOrigins = []) {
  if (typeof rawTarget !== 'string' || !rawTarget.trim()) return undefined;
  if (typeof currentOrigin !== 'string' || !currentOrigin.trim()) return undefined;

  let originUrl;
  let targetUrl;
  try {
    originUrl = new URL(currentOrigin);
    targetUrl = new URL(rawTarget.trim(), originUrl.origin);
  } catch {
    return undefined;
  }

  if (!isOysterunThisHostOrigin(targetUrl.origin, originUrl.origin, hostOrigins)) return undefined;
  if (!targetUrl.pathname.startsWith('/app/')) return undefined;
  return `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
}
