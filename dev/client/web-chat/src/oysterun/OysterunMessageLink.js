import { isOysterunThisHostOrigin } from './OysterunHostOrigins.js';

/**
 * P342: recognize a Chat message link on this Host
 * (`<origin>/app/sessions/<sessionId>/chat?focus_event_id=<event>`), so a plain
 * click opens it in the same page like Search Open instead of a new page.
 *
 * "This Host" is the current page origin or one of `hostOrigins` (every
 * address of this Host, read from its /health; P671). Any other origin, or a same-Host URL
 * that is not a message link, returns undefined and keeps its existing
 * behaviour.
 *
 * @param {unknown} rawHref
 * @param {{ currentOrigin: string, hostOrigins?: readonly string[] }} options
 * @returns {{ sessionId: string, eventId: string, path: string } | undefined}
 */
export function parseOysterunSameHostMessageLink(rawHref, { currentOrigin, hostOrigins = [] }) {
  if (typeof rawHref !== 'string' || !rawHref.trim()) return undefined;
  let current;
  let target;
  try {
    current = new URL(currentOrigin);
    target = new URL(rawHref.trim(), current.origin);
  } catch {
    return undefined;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return undefined;
  if (!isOysterunThisHostOrigin(target.origin, current.origin, hostOrigins)) return undefined;
  const match = /^\/app\/sessions\/([^/]+)\/chat\/?$/.exec(target.pathname);
  if (!match) return undefined;
  let sessionId;
  try {
    sessionId = decodeURIComponent(match[1]).trim();
  } catch {
    return undefined;
  }
  const eventId = target.searchParams.get('focus_event_id')?.trim();
  if (!sessionId || !eventId) return undefined;
  const query = new URLSearchParams({ focus_event_id: eventId });
  return {
    sessionId,
    eventId,
    path: `/app/sessions/${encodeURIComponent(sessionId)}/chat?${query.toString()}`,
  };
}

// P671: the Host address set moved to OysterunHostOrigins; kept exported here for existing callers.
export { getOysterunKnownHostOrigins, loadOysterunKnownHostOrigins } from './OysterunHostOrigins.js';

/**
 * P342: handle one click/Enter activation inside the Chat timeline. A plain
 * activation of a same-Host message link is turned into an in-page router
 * navigation (no new tab, no reload, no external browser). Modifier or
 * non-primary-button activations, other links and links outside `container`
 * are left to their existing behaviour. Returns true when handled.
 *
 * @param {{ target: unknown, button: number, metaKey: boolean, ctrlKey: boolean, shiftKey: boolean, altKey: boolean,
 *           preventDefault(): void, stopPropagation(): void }} evt
 * @param {{ contains(node: unknown): boolean }} container
 * @param {{ navigate(path: string): void, currentOrigin: string, hostOrigins?: readonly string[], onActivate?: () => void }} options
 * @returns {boolean}
 */
export function activateOysterunSameHostMessageLink(
  evt,
  container,
  { navigate, currentOrigin, hostOrigins = [], onActivate }
) {
  if (evt.button !== 0 || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) return false;
  const { target } = evt;
  if (!target || typeof target.closest !== 'function') return false;
  const anchor = target.closest('a[href]');
  if (!anchor || !container.contains(anchor)) return false;
  const messageLink = parseOysterunSameHostMessageLink(
    anchor.getAttribute('data-oysterun-inline-link-target') || anchor.getAttribute('href'),
    { currentOrigin, hostOrigins }
  );
  if (!messageLink) return false;
  evt.preventDefault();
  evt.stopPropagation();
  onActivate?.();
  navigate(messageLink.path);
  return true;
}
