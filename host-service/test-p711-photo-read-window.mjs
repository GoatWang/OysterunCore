import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { decodeJsonPayload, decodeWebRtcFrame } from "../dev/client/connectivity/webrtc-frame.mjs";
import { OysterunWebRtcLogicalTransport } from "./connectivity/webrtc-logical-transport.mjs";
import { PHOTO_CHUNK_BYTES } from "../dev/client/connectivity/webrtc-photo-reads.mjs";

const bytes = Buffer.alloc(PHOTO_CHUNK_BYTES * 5 + 17);
for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
const photo = { method: "GET", path: "/_matrix/media/v3/download/example/photo" };

function peerPair(negotiated) {
  let holdBulk = false;
  const held = [];
  const sent = [];
  const sources = [];
  function channels(deliver) {
    return Object.fromEntries(["control", "events", "bulk"].map((label) => [label, {
      label, isOpen: () => true, bufferedAmount: () => 0,
      setBufferedAmountLowThreshold() {}, onBufferedAmountLow() {}, onClose() {}, onError() {}, close() {},
      onMessage(cb) { this.receive = cb; },
      sendBinary(frame) {
        const { header, payload } = decodeWebRtcFrame(frame);
        sent.push({ ...header, ...(header.type === "request" ? { request: decodeJsonPayload(payload) } : {}) });
        const dispatch = () => deliver(label, frame);
        if (holdBulk && label === "bulk") held.push(dispatch);
        else queueMicrotask(dispatch);
        return { buffered: false };
      },
    }]));
  }
  const clientChannels = channels((label, data) => hostChannels[label].receive(data));
  const hostChannels = channels((label, data) => clientChannels[label].receive(data));
  const client = new OysterunWebRtcLogicalTransport({ channels: clientChannels, photoReads: negotiated });
  const host = new OysterunWebRtcLogicalTransport({ channels: hostChannels, photoReads: negotiated });
  host.onRequest(async (request, { photoSignal }) => {
    if (!photoSignal) return { status: 200, body_encoding: "bytes", body: bytes };
    const source = { signal: photoSignal, offset: 0, closed: false };
    sources.push(source);
    return { status: 200, stream: new ReadableStream({
      pull(controller) {
        if (source.offset >= bytes.length) return controller.close();
        const chunk = bytes.subarray(source.offset, source.offset + PHOTO_CHUNK_BYTES);
        source.offset += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() { source.closed = true; },
    }, { highWaterMark: 0 }) };
  });
  return { client, host, sources, sent, held,
    hold() { holdBulk = true; },
    drain() { holdBulk = false; for (const fn of held.splice(0)) fn(); },
  };
}

const first = peerPair(true);
const other = peerPair(true);
first.hold();
other.hold();
const controller = new AbortController();
const departing = first.client.request(photo, { photoRead: true, requestId: "same-id", signal: controller.signal });
const observer = other.client.request(photo, { photoRead: true, requestId: "same-id" });
const continuing = first.client.request(photo, { photoRead: true, requestId: "current" });
await nextTurn();
assert.equal(first.held.length, 2);
assert.equal(first.sources.reduce((sum, source) => sum + source.offset, 0), 2 * PHOTO_CHUNK_BYTES);
assert.equal(other.held.length, 2);
controller.abort();
await assert.rejects(departing, { name: "AbortError" });
await nextTurn();
assert.equal(first.host.photoJobs.has("same-id"), false);
assert.ok(first.sources[0].closed && first.sources[0].signal.aborted);
assert.equal(first.host.photoWindow.bytes, 2 * PHOTO_CHUNK_BYTES);
assert.equal(other.sources[0].signal.aborted, false);
first.drain();
other.drain();
assert.deepEqual(Buffer.from((await continuing).response.body), bytes);
assert.deepEqual(Buffer.from((await observer).response.body), bytes);
assert.equal(first.client.pendingRequests.size, 0);
assert.equal(first.host.photoWindow.bytes, 0);

// A different bulk transfer can leave the native writer full when a photo is
// withdrawn. Its source and capacity waiter must disappear without a drain.
const congested = peerPair(true);
congested.host.channels.bulk.bufferedAmount = () => 8 * 1024 * 1024;
const leave = new AbortController();
const blocked = congested.client.request(photo, { photoRead: true, signal: leave.signal });
await nextTurn();
assert.equal(congested.host.writers.bulk.waiters.size, 1);
leave.abort();
await assert.rejects(blocked, { name: "AbortError" });
await nextTurn();
assert.equal(congested.host.writers.bulk.waiters.size, 0);
assert.equal(congested.host.photoJobs.size, 0);
assert.equal(congested.host.photoWindow.bytes, 0);
assert.ok(congested.sources[0].closed);

// A missing capability selects the original response and sends no extension.
const legacy = peerPair(false);
const oldResult = await legacy.client.request(photo, { photoRead: true });
assert.deepEqual(Buffer.from(oldResult.response.body), bytes);
assert.equal(legacy.sent.some((frame) => frame.type.startsWith("photo_") || frame.request?.photo_read), false);
const ordinary = await first.client.request(photo);
assert.deepEqual(Buffer.from(ordinary.response.body), bytes);
console.log("Peer-wide two-chunk cap, pull cancellation, late frames, independent peer, foreground bytes and legacy transfer passed.");
