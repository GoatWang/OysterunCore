// P695: which links in a Mail open inside Oysterun, and at which address.
// A link to any address this Host reports (P671 host_origins) is this Host;
// it opens on the page's own address, keeping path, query and fragment.
import { isOysterunThisHostOrigin, isOysterunThisHostSiteOrigin } from '../../OysterunHostOrigins.js';

export const MAIL_APP_PAGE_PATH = '/app/scheduler';

// Opened in this page by the parent when the script-free Mail frame loads them
// (P605/P613 mechanism); WebKit runs no click listener inside that frame.
export const MAIL_SAME_PAGE_KINDS = Object.freeze(['app-page', 'file-preview', 'explorer']);

/**
 * @param {string} rawHref
 * @param {string} base the page origin
 * @param {readonly string[]} [hostOrigins] defaults to the Host's reported list
 * @returns {string} a same-Host path, an absolute external URL, the raw
 *   fragment link, or "" for a link the Mail must disable
 */
export function normalizeTrustedMailHref(rawHref, base, hostOrigins) {
  const href = String(rawHref || '').trim();
  if (!href || href.startsWith('#')) return href;
  let resolved;
  try {
    resolved = new URL(href, base);
  } catch {
    return '';
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
  // P744: a website link on this Host's websites address is this Host's website too.
  if (isOysterunThisHostSiteOrigin(resolved.origin) && resolved.pathname.startsWith('/sites/')) {
    return `${resolved.pathname}${resolved.search}${resolved.hash || ''}`;
  }
  if (isOysterunThisHostOrigin(resolved.origin, base, hostOrigins)) {
    if (
      resolved.pathname === '/app/file-preview' ||
      resolved.pathname === '/app/explorer' ||
      resolved.pathname === MAIL_APP_PAGE_PATH ||
      resolved.pathname.startsWith('/sites/')
    ) {
      return `${resolved.pathname}${resolved.search}${resolved.hash || ''}`;
    }
    return '';
  }
  return resolved.toString();
}
