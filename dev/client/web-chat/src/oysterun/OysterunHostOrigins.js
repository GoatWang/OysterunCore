/**
 * P671: one Host can be reached at several addresses (its permanent h- Managed
 * address, its custom Managed name, its local port). The Host lists them in
 * /health `host_origins`; a link to any of them is a link to this Host, wherever
 * the page itself was opened. Until /health answers, only the page origin
 * counts. Another Host and an external URL never count.
 */

let knownHostOrigins = [];
// P744: this Host's websites addresses (/health site_origins). A /sites link there is this Host's website; they are
// never App addresses.
let knownSiteOrigins = [];
let knownHostOriginsLoaded = false;
let knownHostOriginsRequest = null;
const knownHostOriginsListeners = new Set();

/**
 * Messages drawn before /health answered are drawn again once it does.
 *
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribeOysterunKnownHostOrigins(listener) {
  knownHostOriginsListeners.add(listener);
  return () => knownHostOriginsListeners.delete(listener);
}

/**
 * @param {(input: string) => Promise<{ ok: boolean, json(): Promise<unknown> }>} [fetchImpl]
 * @returns {Promise<readonly string[]>}
 */
export function loadOysterunKnownHostOrigins(fetchImpl = globalThis.fetch?.bind(globalThis)) {
  if (knownHostOriginsRequest || typeof fetchImpl !== 'function') {
    return knownHostOriginsRequest || Promise.resolve(knownHostOrigins);
  }
  knownHostOriginsRequest = Promise.resolve()
    .then(() => fetchImpl('/health'))
    .then((response) => (response.ok ? response.json() : null))
    .then((health) => {
      const origins = Array.isArray(health?.host_origins) ? health.host_origins : [];
      knownHostOrigins = origins.filter((origin) => typeof origin === 'string' && origin.trim()).map((o) => o.trim());
      const siteOrigins = Array.isArray(health?.site_origins) ? health.site_origins : [];
      knownSiteOrigins = siteOrigins.filter((origin) => typeof origin === 'string' && origin.trim()).map((o) => o.trim());
      knownHostOriginsLoaded = true;
      for (const listener of knownHostOriginsListeners) listener();
      return knownHostOrigins;
    })
    .catch(() => {
      knownHostOriginsRequest = null;
      return knownHostOrigins;
    });
  return knownHostOriginsRequest;
}

/**
 * P852: Immediately refresh host_origins & site_origins after saving/toggling/clearing
 * self-hosted URLs so in-page link recognition updates without requiring a page reload.
 *
 * @param {(input: string) => Promise<{ ok: boolean, json(): Promise<unknown> }>} [fetchImpl]
 * @returns {Promise<readonly string[]>}
 */
export function refreshOysterunKnownHostOrigins(fetchImpl = globalThis.fetch?.bind(globalThis)) {
  knownHostOriginsRequest = null;
  return loadOysterunKnownHostOrigins(fetchImpl);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('oysterun:refresh-host-origins', () => {
    void refreshOysterunKnownHostOrigins();
  });
}

/**
 * False until /health has answered once (a link decided earlier is decided
 * again when it does).
 *
 * @returns {boolean}
 */
export function hasLoadedOysterunKnownHostOrigins() {
  return knownHostOriginsLoaded;
}

/** @returns {readonly string[]} */
export function getOysterunKnownHostOrigins() {
  return knownHostOrigins;
}

/**
 * @param {string} origin
 * @param {string} currentOrigin the page origin
 * @param {readonly string[]} [hostOrigins]
 * @returns {boolean}
 */
export function isOysterunThisHostOrigin(origin, currentOrigin, hostOrigins = knownHostOrigins) {
  if (origin === currentOrigin) return true;
  return hostOrigins.some((value) => {
    try {
      return new URL(value).origin === origin;
    } catch {
      return false;
    }
  });
}

/**
 * P744: an address of this Host's websites (a /sites link there is this Host's website).
 *
 * @param {string} origin
 * @param {readonly string[]} [siteOrigins]
 * @returns {boolean}
 */
export function isOysterunThisHostSiteOrigin(origin, siteOrigins = knownSiteOrigins) {
  return siteOrigins.some((value) => {
    try {
      return new URL(value).origin === origin;
    } catch {
      return false;
    }
  });
}

/**
 * The same page of this Host on the page's own address, keeping pathname,
 * search and hash (P687 Q3 A: the sign-in belongs to the current address), or
 * undefined for another Host, an external URL or a non-http link.
 *
 * @param {string} target
 * @param {string} currentOrigin
 * @param {readonly string[]} [hostOrigins]
 * @returns {URL | undefined}
 */
export function readOysterunThisHostUrl(target, currentOrigin, hostOrigins = knownHostOrigins) {
  let url;
  try {
    url = new URL(target, currentOrigin);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (!isOysterunThisHostOrigin(url.origin, new URL(currentOrigin).origin, hostOrigins)) return undefined;
  return new URL(`${url.pathname}${url.search}${url.hash}`, currentOrigin);
}
