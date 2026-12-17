const HOST_UNAVAILABLE_BODY_MAX_BYTES = 16 * 1024;
const HOST_UNAVAILABLE_MARKER =
  '<meta name="oysterun-route-state" content="host-unavailable">';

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
