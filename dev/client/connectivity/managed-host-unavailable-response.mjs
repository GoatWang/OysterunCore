const HOST_UNAVAILABLE_BODY_MAX_BYTES = 16 * 1024;
const HOST_UNAVAILABLE_MARKER =
  '<meta name="oysterun-route-state" content="host-unavailable">';
const HOST_SUSPENDED_TITLE_MARKER = '<title>Address suspended | Oysterun</title>';
const HOST_SUSPENDED_HEADING_MARKER = '<h1>This address is suspended</h1>';
const HOST_REMOTE_DISABLED_TITLE_MARKER = '<title>Remote access is disabled | Oysterun</title>';
const HOST_REMOTE_DISABLED_HEADING_MARKER = '<h1>Remote access is disabled.</h1>';

export async function isManagedHostUnavailableResponse(response) {
  if (!(response instanceof Response) || response.status !== 404) return false;
  const contentType = String(response.headers.get('content-type') || '');
  if (contentType && !contentType.toLowerCase().includes('text/html')) return false;
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > HOST_UNAVAILABLE_BODY_MAX_BYTES) {
    return false;
  }
  const body = await response.clone().text();
  return (
    new TextEncoder().encode(body).byteLength <= HOST_UNAVAILABLE_BODY_MAX_BYTES &&
    body.includes(HOST_UNAVAILABLE_MARKER)
  );
}

export function isManagedHostRemoteDisabledHtmlBody(body) {
  if (typeof body !== 'string' || !body) return false;
  if (new TextEncoder().encode(body).byteLength > HOST_UNAVAILABLE_BODY_MAX_BYTES) {
    return false;
  }
  return (
    body.includes(HOST_REMOTE_DISABLED_TITLE_MARKER) ||
    body.includes(HOST_REMOTE_DISABLED_HEADING_MARKER)
  );
}

export function isManagedHostSuspendedHtmlBody(body) {
  if (typeof body !== 'string' || !body) return false;
  if (new TextEncoder().encode(body).byteLength > HOST_UNAVAILABLE_BODY_MAX_BYTES) {
    return false;
  }
  return (
    body.includes(HOST_SUSPENDED_TITLE_MARKER) ||
    body.includes(HOST_SUSPENDED_HEADING_MARKER) ||
    isManagedHostRemoteDisabledHtmlBody(body)
  );
}

/**
 * @param {Response | null | undefined} response
 * @param {string | null} [preReadBody]
 */
export async function isManagedHostSuspendedHtmlResponse(response, preReadBody = null) {
  if (!response || response.status !== 403) return false;
  const contentType = String(response.headers?.get?.('content-type') || '');
  if (contentType && !contentType.toLowerCase().includes('text/html')) return false;
  const contentLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(contentLength) && contentLength > HOST_UNAVAILABLE_BODY_MAX_BYTES) {
    return false;
  }
  const body =
    typeof preReadBody === 'string'
      ? preReadBody
      : typeof response.clone === 'function'
        ? await response.clone().text().catch(() => '')
        : '';
  return isManagedHostSuspendedHtmlBody(body);
}
