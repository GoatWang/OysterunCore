// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

// P308: the Managed browser client decodes and meters a response by the transport that actually
// carried the request, also when the path switches while the request body is being read.

const origin = "https://h-p308abcdefghijkl.tunnel.oysterun.com";
const noop = () => {};
globalThis.window = { location: { href: `${origin}/app/web`, origin }, fetch: async () => Response.json({}) };
globalThis.document = { visibilityState: "visible", addEventListener: noop, removeEventListener: noop };
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { onLine: true, connection: { addEventListener: noop, removeEventListener: noop } },
});
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = store();
globalThis.sessionStorage = store();
globalThis.RTCPeerConnection = function RTCPeerConnection() {};

const { ManagedHostBrowserConnection } = await import("../dev/client/connectivity/managed-host-browser.mjs");

const HANDOFF = "/api/browser/handoff";
const handoffJson = (via) => ({ launch_url: `/sites/p308/?handoff=fixture&via=${via}` });
const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
const toBase64 = (bytes) => Buffer.from(bytes).toString("base64");

function client({ bootstrapResponse } = {}) {
  const bootstrapCalls = [];
  const connection = new ManagedHostBrowserConnection({
    origin,
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? new TextDecoder().decode(init.body) : null;
      bootstrapCalls.push({ path, method: init?.method, body, requestId: init?.headers?.["X-Oysterun-Request-Id"] || null });
      if (bootstrapResponse) return bootstrapResponse(path, init);
      return Response.json(handoffJson("bootstrap"));
    },
  });
  connection.start = async () => {};
  const webrtcCalls = [];
  const webrtc = {
    mode: "inline",
    async request(request, { requestId }) {
      webrtcCalls.push({ path: request.path, method: request.method, requestId, body: request.body ? new TextDecoder().decode(request.body) : null });
      const bytes = encode(handoffJson("webrtc"));
      if (this.mode === "malformed") return { ok: true, response: { status: 200, status_text: "OK", headers: {}, body: bytes } };
      if (this.mode === "bulk") return { ok: true, response: { status: 200, status_text: "OK", headers: { "content-type": "application/json" }, body_encoding: "bytes", body: bytes } };
      return { ok: true, response: { status: 200, status_text: "OK", headers: { "content-type": "application/json" }, body_encoding: "base64", body_base64: toBase64(bytes) } };
    },
  };
  return { connection, webrtc, bootstrapCalls, webrtcCalls, accounting: () => connection.status().transport_accounting };
}

// Run `during` exactly inside the POST body read, like the reproduction's controlled timing.
async function withSwitchDuringBodyRead(during, run) {
  const original = Request.prototype.arrayBuffer;
  let fired = false;
  Request.prototype.arrayBuffer = async function arrayBufferWithSwitch() {
    const bytes = await original.call(this);
    if (!fired && this.method === "POST") { fired = true; await during(); }
    return bytes;
  };
  try { return await run(); } finally { Request.prototype.arrayBuffer = original; }
}

const postHandoff = (connection) => connection.fetch(HANDOFF, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ site: "p308", path: "/posts/handoff/" }) });

// 1. WebRTC selected, request dispatched on bootstrap after the body read.
{
  const c = client();
  await c.connection.logicalConnection.activateWebRtc({ transport: c.webrtc, connectionId: "rtc-1" });
  const before = c.accounting();
  const response = await withSwitchDuringBodyRead(() => c.connection.logicalConnection.activateBootstrap({ reason: "page_backgrounded" }), () => postHandoff(c.connection));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), handoffJson("bootstrap"));
  assert.equal(c.bootstrapCalls.length, 1, "sent exactly once");
  assert.equal(c.webrtcCalls.length, 0);
  const after = c.accounting();
  assert.equal(after.bootstrap_request_count - before.bootstrap_request_count, 1);
  assert.equal(after.datachannel_request_count - before.datachannel_request_count, 0);
  assert.equal(after.bootstrap_response_bytes - before.bootstrap_response_bytes, encode(handoffJson("bootstrap")).byteLength);
  assert.equal(after.datachannel_response_bytes, before.datachannel_response_bytes);
  console.log("PASS WebRTC -> bootstrap during the body read: one bootstrap POST, correct Response, metered as bootstrap");
}

// 2. Bootstrap selected, request dispatched on WebRTC after the body read.
{
  const c = client();
  const before = c.accounting();
  const response = await withSwitchDuringBodyRead(() => c.connection.logicalConnection.activateWebRtc({ transport: c.webrtc, connectionId: "rtc-2" }), () => postHandoff(c.connection));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), handoffJson("webrtc"));
  assert.equal(c.webrtcCalls.length, 1, "sent exactly once");
  assert.equal(c.bootstrapCalls.length, 0);
  const after = c.accounting();
  assert.equal(after.datachannel_request_count - before.datachannel_request_count, 1);
  assert.equal(after.bootstrap_request_count - before.bootstrap_request_count, 0);
  assert.equal(after.datachannel_response_bytes - before.datachannel_response_bytes, encode(handoffJson("webrtc")).byteLength);
  console.log("PASS bootstrap -> WebRTC during the body read: one data-channel POST, correct Response, metered as datachannel");
}

// 3. Unchanged paths: pure WebRTC inline and bulk, pure bootstrap.
{
  const c = client();
  await c.connection.logicalConnection.activateWebRtc({ transport: c.webrtc, connectionId: "rtc-3" });
  const inline = await postHandoff(c.connection);
  assert.deepEqual(await inline.json(), handoffJson("webrtc"));
  c.webrtc.mode = "bulk";
  const bulk = await c.connection.fetch("/websites");
  assert.deepEqual(await bulk.json(), handoffJson("webrtc"));
  assert.equal(c.webrtcCalls.length, 2);
  assert.equal(c.bootstrapCalls.length, 0);
  assert.equal(c.accounting().datachannel_request_count, 2);
  const b = client();
  const plain = await postHandoff(b.connection);
  assert.deepEqual(await plain.json(), handoffJson("bootstrap"));
  assert.equal(b.bootstrapCalls.length, 1);
  assert.equal(b.accounting().bootstrap_request_count, 1);
  console.log("PASS pure WebRTC (inline, bulk) and pure bootstrap requests unchanged");
}

// 4. Replay semantics unchanged: a failed safe bootstrap read is replayed once after WebRTC promotion;
//    a failed handoff POST is never resent.
for (const method of ["GET", "POST"]) {
  let c;
  c = client({
    bootstrapResponse: async () => {
      await c.connection.logicalConnection.activateWebRtc({ transport: c.webrtc, connectionId: `rtc-replay-${method}` });
      throw new TypeError("Failed to fetch");
    },
  });
  const call = method === "GET" ? c.connection.fetch("/websites") : postHandoff(c.connection);
  if (method === "GET") {
    const replayed = await call;
    assert.deepEqual(await replayed.json(), handoffJson("webrtc"));
    assert.equal(c.bootstrapCalls.length, 1);
    assert.equal(c.webrtcCalls.length, 1, "safe read replayed exactly once on WebRTC");
  } else {
    await assert.rejects(call);
    assert.equal(c.bootstrapCalls.length, 1);
    assert.equal(c.webrtcCalls.length, 0, "handoff POST is never resent");
  }
}
console.log("PASS replay semantics unchanged: safe read replayed once, handoff POST never resent");

// 5. A genuinely malformed response is still an explicit error, on either transport.
{
  const c = client();
  c.webrtc.mode = "malformed";
  await c.connection.logicalConnection.activateWebRtc({ transport: c.webrtc, connectionId: "rtc-5" });
  await assert.rejects(postHandoff(c.connection), /Managed WebRTC Host response is malformed/);
  const m = client();
  const brokenBootstrap = { request: async () => ({ ok: true, response: { status: 200, headers: {}, body: "not bytes" } }) };
  await m.connection.logicalConnection.changeActiveTransport({ transport: brokenBootstrap, pathKind: "bootstrap", connectionId: null, reason: "p308_test" });
  await assert.rejects(postHandoff(m.connection), /Managed Bootstrap Host response is malformed/);
  const s = client();
  await s.connection.logicalConnection.activateWebRtc({ transport: s.webrtc, connectionId: "rtc-5b" });
  s.webrtc.mode = "malformed";
  await assert.rejects(withSwitchDuringBodyRead(async () => {}, () => postHandoff(s.connection)), /Managed WebRTC Host response is malformed/);
  console.log("PASS malformed logical results are still rejected explicitly (WebRTC and bootstrap)");
}
