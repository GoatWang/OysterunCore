import {
  createManagedHostOriginReplayHeaders,
  MANAGED_HOST_ORIGIN_HEADER,
  MANAGED_HOST_ORIGIN_SIGNATURE_HEADER,
} from "./managed-host-origin-authority.mjs";

const ALLOWED_METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const CONNECTION_AUTH_HEADERS = new Set(["authorization", "cookie"]);
const INTERNAL_TRANSPORT_HEADER = "x-oysterun-logical-transport";
const AUTHORITY_HEADERS = new Set([
  "forwarded",
  "host",
  "origin",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  MANAGED_HOST_ORIGIN_HEADER,
  MANAGED_HOST_ORIGIN_SIGNATURE_HEADER,
]);
const MAX_LOGICAL_RESPONSE_BYTES = 128 * 1024 * 1024;
const MATRIX_FACADE_PATH_PREFIX = "/_matrix/";
const MATRIX_SYNC_PATH = /^\/_matrix\/client\/[^/]+\/sync(?:\?|$)/;
const SESSION_SNAPSHOT_PATH = /^\/session\/snapshot(?:\?|$)/;

export function classifyWebRtcHostEndpoint(path) {
  if (MATRIX_SYNC_PATH.test(path)) return "matrix_sync";
  if (SESSION_SNAPSHOT_PATH.test(path)) return "session_snapshot";
  if (/^\/sessions\/history(?:\?|$)/.test(path)) return "sessions_history";
  if (/^\/sessions(?:\?|$)/.test(path)) return "sessions";
  if (/^\/agents\/catalog(?:\?|$)/.test(path)) return "agents_catalog";
  if (/^\/providers(?:\?|$)/.test(path)) return "providers";
  return "other";
}

function assertHostPath(path) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    path.includes("\0")
  ) {
    throw new Error("WebRTC Host request path is invalid");
  }
  const parsed = new URL(path, "http://oysterun-loopback.invalid");
  if (parsed.origin !== "http://oysterun-loopback.invalid") {
    throw new Error("WebRTC Host request path must be relative");
  }
  return `${parsed.pathname}${parsed.search}`;
}

function normalizeAuthenticatedHostOrigin(value) {
  let origin;
  try {
    origin = new URL(value);
  } catch {
    throw new Error(
      "WebRTC Host dispatcher requires an authenticated Host origin"
    );
  }
  if (
    origin.protocol !== "https:" ||
    !origin.hostname ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(
      "WebRTC Host dispatcher authenticated Host origin is invalid"
    );
  }
  return origin;
}

function buildHeaders(
  requestHeaders,
  connectionAuthHeaders,
  requestId,
  path,
  authenticatedHostOrigin
) {
  const headers = new Headers();
  const matrixFacadeRequest = path.startsWith(MATRIX_FACADE_PATH_PREFIX);
  new Headers(requestHeaders || {}).forEach((value, key) => {
    const normalized = key.toLowerCase();
    if (AUTHORITY_HEADERS.has(normalized)) {
      throw new Error(
        `WebRTC Host request authority header is not allowed: ${key}`
      );
    }
    if (
      HOP_BY_HOP_HEADERS.has(normalized) ||
      normalized === "cookie" ||
      (normalized === "authorization" && !matrixFacadeRequest) ||
      normalized === INTERNAL_TRANSPORT_HEADER
    ) {
      return;
    }
    headers.set(key, value);
  });
  if (!matrixFacadeRequest) {
    new Headers(connectionAuthHeaders || {}).forEach((value, key) => {
      const normalized = key.toLowerCase();
      if (!CONNECTION_AUTH_HEADERS.has(normalized)) {
        throw new Error(`Unsupported connection auth header: ${key}`);
      }
      headers.set(key, value);
    });
  }
  headers.set("X-Forwarded-Host", authenticatedHostOrigin.host);
  headers.set(
    "X-Forwarded-Proto",
    authenticatedHostOrigin.protocol.slice(0, -1)
  );
  for (const [key, value] of Object.entries(
    createManagedHostOriginReplayHeaders(authenticatedHostOrigin.origin)
  )) {
    headers.set(key, value);
  }
  headers.set("X-Oysterun-Request-Id", requestId);
  headers.set("X-Oysterun-Logical-Transport", "webrtc");
  return headers;
}

function decodeRequestBody(request) {
  if (request.body != null) {
    if (!(request.body instanceof Uint8Array)) {
      throw new Error("WebRTC Host request body must be bytes");
    }
    if (request.body_encoding != null && request.body_encoding !== "bytes") {
      throw new Error("WebRTC Host byte request body encoding is invalid");
    }
    if (request.body_base64 != null) {
      throw new Error("WebRTC Host request cannot contain two body encodings");
    }
    return Buffer.from(
      request.body.buffer,
      request.body.byteOffset,
      request.body.byteLength
    );
  }
  if (request.body_base64 == null) return undefined;
  if (typeof request.body_base64 !== "string") {
    throw new Error("WebRTC Host request body_base64 must be a string");
  }
  return Buffer.from(request.body_base64, "base64");
}

export function createWebRtcHostRequestDispatcher({
  loopbackOrigin,
  authenticatedHostOrigin,
  connectionAuthHeaders,
  fetchImpl = globalThis.fetch,
  onRequestCompleted = null,
}) {
  const origin = new URL(loopbackOrigin);
  const externalOrigin = normalizeAuthenticatedHostOrigin(
    authenticatedHostOrigin
  );
  if (
    origin.protocol !== "http:" ||
    !["127.0.0.1", "::1", "[::1]", "localhost"].includes(origin.hostname) ||
    origin.pathname !== "/"
  ) {
    throw new Error("WebRTC Host dispatcher requires an HTTP loopback origin");
  }

  return async function dispatchWebRtcHostRequest(request, { requestId, photoSignal } = {}) {
    const method = String(request?.method || "").toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      throw new Error(`Unsupported WebRTC Host request method: ${method}`);
    }
    const path = assertHostPath(request.path);
    if (typeof requestId !== "string" || !requestId) {
      throw new Error("WebRTC Host request id is required");
    }
    const headers = buildHeaders(
      request.headers,
      connectionAuthHeaders,
      requestId,
      path,
      externalOrigin
    );
    const body = decodeRequestBody(request);
    if ((method === "GET" || method === "HEAD") && body !== undefined) {
      throw new Error(`${method} WebRTC Host request cannot contain a body`);
    }
    const response = await fetchImpl(`${origin.origin}${path}`, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: photoSignal,
    });
    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      if (
        !HOP_BY_HOP_HEADERS.has(key.toLowerCase()) &&
        key.toLowerCase() !== "set-cookie"
      ) {
        responseHeaders[key] = value;
      }
    });
    const metadata = {
      status: response.status,
      status_text: response.statusText,
      headers: responseHeaders,
    };
    const recordBytes = (responseBytes) => onRequestCompleted?.({
      endpoint_class: classifyWebRtcHostEndpoint(path),
      response_bytes: responseBytes,
      status_code: response.status,
    });
    if (photoSignal && response.body) {
      return { ...metadata, stream: response.body, recordBytes };
    }
    const responseBody = Buffer.from(await response.arrayBuffer());
    if (responseBody.byteLength > MAX_LOGICAL_RESPONSE_BYTES) {
      const error = new Error("WebRTC Host response exceeds the bounded logical transport limit");
      error.code = "logical_transport_response_too_large";
      throw error;
    }
    recordBytes(responseBody.byteLength);
    return { ...metadata, body_encoding: "bytes", body: responseBody };
  };
}
