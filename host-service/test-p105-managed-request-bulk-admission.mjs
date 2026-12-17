// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const managedOrigin = "https://h-abcdefghijklmnop.tunnel.oysterun.com";

globalThis.window = {
  location: {
    href: `${managedOrigin}/app/sessions`,
    origin: managedOrigin,
  },
  fetch: globalThis.fetch,
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    onLine: true,
    connection: {
      addEventListener() {},
      removeEventListener() {},
    },
  },
});
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = {
  getItem() {
    return "p105-owner-token";
  },
};

const { DirectHostBrowserConnection, ManagedHostBrowserConnection } =
  await import("../dev/client/connectivity/managed-host-browser.mjs");

let nativeFetchCount = 0;
let webRtcRequestCount = 0;
let receivedBody = null;
let receivedProgress = null;
const connection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async () => {
    nativeFetchCount += 1;
    throw new Error(
      "native Bootstrap fetch must not own a healthy WebRTC upload",
    );
  },
});
connection.start = () => null;

await connection.logicalConnection.activateWebRtc({
  connectionId: "p105-bulk-admission",
  transport: {
    async request(request, options) {
      webRtcRequestCount += 1;
      receivedBody = Buffer.from(request.body);
      options.onUploadProgress?.({
        loaded: request.body.byteLength,
        total: request.body.byteLength,
      });
      return {
        ok: true,
        response: {
          status: 200,
          status_text: "OK",
          headers: { "content-type": "application/json" },
          body_encoding: "base64",
          body_base64: Buffer.from(
            '{"content_uri":"mxc://p105/bulk"}',
          ).toString("base64"),
        },
      };
    },
    async close() {},
  },
});

const body = randomBytes(4 * 1024 * 1024);
const response = await connection.fetch(
  "/_matrix/media/v3/upload?filename=p105.bin",
  {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body,
  },
  {
    onUploadProgress: (entry) => {
      receivedProgress = entry;
    },
  },
);

assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { content_uri: "mxc://p105/bulk" });
assert.deepEqual(receivedBody, body);
assert.deepEqual(receivedProgress, {
  loaded: body.byteLength,
  total: body.byteLength,
});
assert.equal(webRtcRequestCount, 1);
assert.equal(nativeFetchCount, 0);
assert.equal(
  connection.status().transport_accounting.fallback_reasons
    .request_body_requires_bootstrap,
  undefined,
);

const nativeFetchCountDuringRequest = nativeFetchCount;
await connection.close();

let cancellationSignal = null;
let cancellationObserved = false;
let cancelledHostWorkCount = 0;
let releaseCancelledHostWork;
let markCancellationTransportEntered;
const cancellationTransportEntered = new Promise((resolve) => {
  markCancellationTransportEntered = resolve;
});
const cancellationConnection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async () => {
    throw new Error(
      "native Bootstrap fetch must not own a cancelled healthy WebRTC upload",
    );
  },
});
cancellationConnection.start = () => null;
await cancellationConnection.logicalConnection.activateWebRtc({
  connectionId: "p105-bulk-cancellation",
  transport: {
    async request(request) {
      cancellationSignal = request.signal;
      markCancellationTransportEntered();
      return new Promise((resolve, reject) => {
        releaseCancelledHostWork = () => {
          cancelledHostWorkCount += 1;
          resolve({
            ok: true,
            response: {
              status: 200,
              status_text: "OK",
              headers: { "content-type": "application/json" },
              body_encoding: "base64",
              body_base64: Buffer.from("{}").toString("base64"),
            },
          });
        };
        const abort = () => {
          cancellationObserved = true;
          reject(new DOMException("The operation was aborted.", "AbortError"));
        };
        if (request.signal?.aborted) {
          abort();
          return;
        }
        request.signal?.addEventListener("abort", abort, { once: true });
      });
    },
    async close() {},
  },
});
const cancellationController = new AbortController();
const cancelledRequest = cancellationConnection.fetch(
  "/_matrix/media/v3/upload?filename=p105-cancel.bin",
  {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body,
    signal: cancellationController.signal,
  },
);
await cancellationTransportEntered;
cancellationController.abort();
await assert.rejects(cancelledRequest, (error) => error?.name === "AbortError");
assert.ok(
  cancellationSignal,
  "selected WebRTC transport must receive a signal",
);
assert.equal(cancellationSignal.aborted, true);
assert.equal(cancellationObserved, true);
assert.equal(typeof releaseCancelledHostWork, "function");
assert.equal(cancelledHostWorkCount, 0);
await cancellationConnection.close();

// P460 added AbortSignal forwarding for the terminal start timeout. A regular,
// non-terminal safe caller must keep the same cancellation behavior.
let healthSignal;
const healthConnection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async () => { throw new Error("healthy WebRTC /health must not use Bootstrap"); },
});
healthConnection.start = () => null;
await healthConnection.logicalConnection.activateWebRtc({
  connectionId: "p460-non-terminal-signal",
  transport: {
    request(request) {
      healthSignal = request.signal;
      return new Promise((_resolve, reject) => request.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }));
    },
    async close() {},
  },
});
const healthController = new AbortController();
const healthRequest = healthConnection.fetch("/health", { signal: healthController.signal });
await Promise.resolve();
healthController.abort();
await assert.rejects(healthRequest, (error) => error?.name === "AbortError");
assert.equal(healthSignal?.aborted, true, "non-terminal caller signal reaches selected transport and aborts");
await healthConnection.close();

let bootstrapBody = null;
const bootstrapConnection = new ManagedHostBrowserConnection({
  origin: managedOrigin,
  fetchImpl: async (_input, init = {}) => {
    bootstrapBody = Buffer.from(init.body);
    return Response.json({ route: "bootstrap" });
  },
});
bootstrapConnection.start = () => null;
const bootstrapResponse = await bootstrapConnection.fetch("/voice/transcribe", {
  method: "POST",
  headers: { "Content-Type": "application/octet-stream" },
  body,
});
assert.deepEqual(await bootstrapResponse.json(), { route: "bootstrap" });
assert.deepEqual(bootstrapBody, body);
await bootstrapConnection.close();

let directBody = null;
const directConnection = new DirectHostBrowserConnection({
  origin: "http://127.0.0.1:39105",
  fetchImpl: async (_input, init = {}) => {
    directBody = Buffer.from(
      await new Request("http://127.0.0.1", init).arrayBuffer(),
    );
    return Response.json({ route: "direct" });
  },
});
const directResponse = await directConnection.fetch("/voice/transcribe", {
  method: "POST",
  headers: { "Content-Type": "application/octet-stream" },
  body,
});
assert.deepEqual(await directResponse.json(), { route: "direct" });
assert.deepEqual(directBody, body);
await directConnection.close();

process.stdout.write(
  `${JSON.stringify({
    status: "ok",
    request_bytes: body.byteLength,
    web_rtc_request_count: webRtcRequestCount,
    native_bootstrap_fetch_count_during_request: nativeFetchCountDuringRequest,
    request_body_requires_bootstrap: false,
    bootstrap_fallback_bytes: bootstrapBody.byteLength,
    direct_bytes: directBody.byteLength,
    wrapper_cancellation_signal_forwarded: true,
    cancelled_host_work_count: cancelledHostWorkCount,
  })}\n`,
);
