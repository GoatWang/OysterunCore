// P744 (Owner 2026-12-04/05): websites have their own origin, so a site script can neither read the Dashboard
// sign-in nor act as the Owner. A Managed Host serves its websites at <name>--sites.<managed domain> (Q-A1 A: the
// existing wildcard certificate; custom names cannot contain "--", so nobody else can take the name); localhost, LAN
// IP and .local addresses use a second, websites-only port of the same Host (Q-A2 A). The websites address never
// accepts the Dashboard sign-in, and Dashboard requests that change something with only the sign-in cookie must come
// from the Dashboard's own origin (risk analysis C1).

export const SITE_NAME_SUFFIX = "--sites";
export const SITE_FRAME_BRIDGE_MESSAGE = "oysterun-site-frame";
export const SITE_HANDOFF_START_PATH = "/site-owner-handoff";
export const SITE_HANDOFF_ATTEMPT_COOKIE = "oysterun_site_handoff_attempt";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function siteLabelFor(label) {
  return `${label}${SITE_NAME_SUFFIX}`;
}

// Websites-only port set for this Host: OYSTERUN_SITE_PORT, then config site_port; null when none is set yet (then
// site-port.mjs allocates one and the Host keeps it in its config).
export function resolveSitePort({ envValue, configValue, port }) {
  const parse = (value, source) => {
    if (!/^[0-9]+$/.test(String(value))) throw new Error(`Invalid ${source}; use an integer from 1 to 65535.`);
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(`Invalid ${source}; use an integer from 1 to 65535.`);
    }
    return parsed;
  };
  let sitePort = null;
  if (envValue !== undefined && envValue !== "") sitePort = parse(envValue, "OYSTERUN_SITE_PORT");
  else if (configValue !== undefined && configValue !== null) sitePort = parse(configValue, "Host config site_port");
  if (sitePort === port) throw new Error("The websites port must differ from the Host port.");
  return sitePort;
}

// https://<name>.<domain> -> https://<name>--sites.<domain> (website links the Agent shares).
export function websitesOriginForManagedOrigin(origin) {
  const url = new URL(origin);
  const dot = url.hostname.indexOf(".");
  if (dot <= 0) throw new Error("Managed origin has no name label");
  url.hostname = `${siteLabelFor(url.hostname.slice(0, dot))}${url.hostname.slice(dot)}`;
  return url.origin;
}

// Host header -> { hostname, port } (hostname lower-case, IPv6 kept in brackets); null when unusable.
export function parseRequestHost(hostHeader) {
  const value = typeof hostHeader === "string" ? hostHeader.trim() : "";
  if (!value || /[\s/?#@\\]/.test(value)) return null;
  try {
    const url = new URL(`http://${value}`);
    return { hostname: url.hostname.toLowerCase(), port: url.port };
  } catch {
    return null;
  }
}

// Addresses that have no second name: loopback, IP literals and mDNS .local names use the websites port.
export function isLocalAddressHostname(hostname) {
  const name = String(hostname || "").toLowerCase();
  if (!name) return false;
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local")) return true;
  if (name.startsWith("[") && name.endsWith("]")) return true;
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(name);
}

function managedLabels(routeNames) {
  const labels = [];
  const add = (hostname, kind) => {
    if (typeof hostname !== "string" || !hostname.includes(".")) return;
    const dot = hostname.indexOf(".");
    labels.push({ kind, label: hostname.slice(0, dot).toLowerCase(), domain: hostname.slice(dot + 1).toLowerCase() });
  };
  add(routeNames?.managed_hostname, "managed");
  add(routeNames?.custom_hostname, "custom");
  return labels;
}

/**
 * The websites origin for a Dashboard request, or null when this address has none available now (then the Host shows
 * an explanation, never the websites on the Dashboard origin). sitesProxyActive: { managed, custom } frp proxy states.
 * P852: supports explicit selfHostedDashboardOrigin <-> selfHostedSitesOrigin mapping without guessing an external
 * HTTP websites port when selfHostedSitesOrigin is omitted.
 */
export function siteOriginForDashboardRequest({
  hostHeader,
  forwardedProto,
  routeNames,
  sitesProxyActive,
  siteListening,
  sitePort,
  selfHostedDashboardOrigin = null,
  selfHostedSitesOrigin = null,
}) {
  const host = parseRequestHost(hostHeader);
  if (!host) return null;
  const names = managedLabels(routeNames);
  const managedOrigin = (entry) =>
    entry && sitesProxyActive?.[entry.kind] === true ? `https://${siteLabelFor(entry.label)}.${entry.domain}` : null;
  const named = names.find((entry) => host.hostname === `${entry.label}.${entry.domain}`);
  if (named) return managedOrigin(named);

  // Explicit self-hosted Dashboard -> self-hosted Websites origin mapping (exact host+port match).
  if (selfHostedDashboardOrigin) {
    try {
      const shDash = new URL(selfHostedDashboardOrigin);
      const reqProto =
        String(forwardedProto || "").split(",")[0].trim().toLowerCase() === "https"
          ? "https:"
          : shDash.protocol;
      const reqOrigin = new URL(`${reqProto}//${host.hostname}${host.port ? `:${host.port}` : ""}`).origin;
      if (reqOrigin === shDash.origin) {
        // When accessed via the configured self-hosted Dashboard origin, NEVER guess an external HTTP port:
        // return ONLY the explicitly configured selfHostedSitesOrigin (or null if omitted).
        return selfHostedSitesOrigin ? new URL(selfHostedSitesOrigin).origin : null;
      }
    } catch {
      // Fall through if malformed.
    }
  }

  if (isLocalAddressHostname(host.hostname)) {
    return siteListening ? `http://${host.hostname}:${sitePort}` : null;
  }
  // Another name (the user's own domain or proxy): prefer configured self-hosted Websites origin if set,
  // else active Managed websites address (Owner Q-A2 A).
  if (selfHostedSitesOrigin) {
    try {
      return new URL(selfHostedSitesOrigin).origin;
    } catch {
      // Ignore malformed origin.
    }
  }
  const publicName = names.find((entry) => entry.kind === "custom" && sitesProxyActive?.custom === true) ||
    names.find((entry) => entry.kind === "managed");
  return managedOrigin(publicName);
}

/**
 * The Dashboard origin a websites-address request belongs to (auto handoff and the frame bridge's parent), or null.
 * Managed: <label>--sites.<domain> -> https://<label>.<domain> for this Host's own labels only.
 * Self-hosted (P852): exact configured selfHostedSitesOrigin -> selfHostedDashboardOrigin.
 * Websites port: the same name on the Host port.
 */
export function dashboardOriginForSiteRequest({
  hostHeader,
  forwardedProto,
  routeNames,
  port,
  sitePort,
  localPort,
  selfHostedDashboardOrigin = null,
  selfHostedSitesOrigin = null,
}) {
  const host = parseRequestHost(hostHeader);
  if (!host) return null;
  for (const entry of managedLabels(routeNames)) {
    if (host.hostname === `${siteLabelFor(entry.label)}.${entry.domain}`) return `https://${entry.label}.${entry.domain}`;
  }
  if (selfHostedSitesOrigin && selfHostedDashboardOrigin) {
    try {
      const shSites = new URL(selfHostedSitesOrigin);
      const shDash = new URL(selfHostedDashboardOrigin);
      const reqProto =
        String(forwardedProto || "").split(",")[0].trim().toLowerCase() === "https"
          ? "https:"
          : shSites.protocol;
      const reqOrigin = new URL(`${reqProto}//${host.hostname}${host.port ? `:${host.port}` : ""}`).origin;
      if (reqOrigin === shSites.origin) {
        return shDash.origin;
      }
    } catch {
      // Ignore malformed origins.
    }
  }
  // On the websites port the Oysterun page is the same name on the Host port (a local or LAN address, or the
  // user's own domain pointing at this Host: Verifier D2).
  if (localPort === sitePort && Number(host.port || 80) === sitePort) {
    return `http://${host.hostname}:${port}`;
  }
  return null;
}

// /health site_origins: this Host's websites addresses it can name (Managed names once active, active self-hosted sites, loopback port).
export function listSiteOrigins({
  routeNames,
  sitesProxyActive,
  siteListening,
  sitePort,
  selfHostedSitesOrigin = null,
}) {
  const origins = [];
  if (selfHostedSitesOrigin) {
    try {
      origins.push(new URL(selfHostedSitesOrigin).origin);
    } catch {
      // Ignore malformed origin.
    }
  }
  for (const entry of managedLabels(routeNames)) {
    if (sitesProxyActive?.[entry.kind] === true) origins.push(`https://${siteLabelFor(entry.label)}.${entry.domain}`);
  }
  if (siteListening) origins.push(`http://localhost:${sitePort}`, `http://127.0.0.1:${sitePort}`);
  return [...new Set(origins)];
}

// The origin a browser gives this request's page: Host header and the Relay's x-forwarded-proto.
export function requestOwnOrigin(headers) {
  const host = parseRequestHost(headers?.host);
  if (!host) return null;
  const proto = String(headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https" ? "https" : "http";
  try {
    return new URL(`${proto}://${host.hostname}${host.port ? `:${host.port}` : ""}`).origin;
  } catch {
    return null;
  }
}

/**
 * C1: a request that changes something (any method but GET/HEAD/OPTIONS), signed in only by the Dashboard cookie
 * (no Authorization header), is accepted only from a page of the same origin. A website address, the websites port
 * or another Host's page sends the cookie too (same site), but its Origin differs. Requests with a Bearer or without
 * the cookie are unaffected.
 */
export function isCookieMutationAllowed({ method, headers, dashboardCookiePresent }) {
  if (SAFE_METHODS.has(String(method || "").toUpperCase())) return true;
  if (!dashboardCookiePresent) return true;
  if (typeof headers?.authorization === "string" && headers.authorization.trim()) return true;
  const origin = typeof headers?.origin === "string" ? headers.origin.trim() : "";
  if (!origin || origin === "null") return false;
  let presented;
  try {
    presented = new URL(origin).origin;
  } catch {
    return false;
  }
  return presented === requestOwnOrigin(headers);
}

// Which link click the websites frame hands to the App page (only when the page asks for it, in the App): an Oysterun
// page of the parent's origin, or an outside site. Links within the websites address, other parent pages (they come
// back to the websites address) and non-http links keep the browser default (null).
export function readSiteFrameLinkTarget(href, documentUrl, parentOrigin) {
  let url;
  let here;
  try {
    url = new URL(href);
    here = new URL(documentUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.origin === here.origin) return null;
  if (url.origin === parentOrigin) {
    return url.pathname === "/app" || url.pathname.startsWith("/app/")
      ? { kind: "app", path: `${url.pathname}${url.search}${url.hash}` }
      : null;
  }
  return { kind: "outside", href: url.href };
}

// Runs inside every HTML page of the websites address that is shown in a frame of its Oysterun page. It reports
// the page address and whether it is the Host's "cannot be opened" page, and, when the App page asks, hands link
// clicks over. It only posts to the one parent origin and only listens to that parent; it carries no sign-in.
function installSiteFrameBridge(readTarget, messageType, parentOrigin) {
  if (window.parent === window) return;
  const post = (message) => {
    try {
      window.parent.postMessage(Object.assign({ type: messageType }, message), parentOrigin);
    } catch (error) {
      // A parent of another origin drops the message.
    }
  };
  const report = (reason) =>
    post({
      kind: "location",
      reason,
      href: location.href,
      websiteError: Boolean(document.querySelector('meta[name="oysterun-website-error"]')),
    });
  let interceptLinks = false;
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== parentOrigin) return;
    const data = event.data;
    if (data && data.type === messageType && data.kind === "links") interceptLinks = data.intercept === true;
  });
  window.addEventListener("click", (event) => {
    if (!interceptLinks || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target && event.target.closest && event.target.closest("a[href]");
    if (!anchor) return;
    const target = readTarget(anchor.href, document.URL, parentOrigin);
    if (!target) return;
    event.preventDefault();
    post(target.kind === "app" ? { kind: "open-app", path: target.path } : { kind: "open-outside", href: target.href });
  });
  window.addEventListener("hashchange", () => report("history"));
  window.addEventListener("popstate", () => report("history"));
  report("load");
}

export function buildSiteFrameBridgeScript(parentOrigin) {
  return `<script>(${installSiteFrameBridge.toString()})(${readSiteFrameLinkTarget.toString()}, ${JSON.stringify(
    SITE_FRAME_BRIDGE_MESSAGE
  )}, ${JSON.stringify(parentOrigin).replace(/</g, "\\u003c")});</script>`;
}

export function isHtmlContentType(contentType) {
  return /^text\/html\b/i.test(String(contentType || ""));
}
