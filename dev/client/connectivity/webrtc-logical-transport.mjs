import { isPhotoRead, PHOTO_CHUNK_BYTES, PhotoSendWindow, sendPhotoStream } from "./webrtc-photo-reads.mjs";
import { createConnectivityRandomId } from "./random-id.mjs";
import { sha256Hex } from "./sha256.mjs";
import {
  decodeJsonPayload,
  decodeWebRtcFrame,
  encodeJsonPayload,
  encodeWebRtcFrame,
  OYSTERUN_WEBRTC_MAX_FRAME_BYTES,
} from "./webrtc-frame.mjs";

const DEFAULT_HIGH_WATERMARK_BYTES = 4 * 1024 * 1024;
const DEFAULT_LOW_WATERMARK_BYTES = 512 * 1024;
// Leave room for the bounded JSON frame header under the 64 KiB SCTP message
// size negotiated by current Browser and node-datachannel peers.
const DEFAULT_BULK_CHUNK_BYTES = 48 * 1024;
const DEFAULT_MAX_BULK_BYTES = 128 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_DEDUPE_ENTRIES = 10_000;
const DEFAULT_MAX_COMPLETED_RESPONSE_ENTRIES = 4_096;
const DEFAULT_MAX_COMPLETED_RESPONSE_BYTES = 16 * 1024 * 1024;
export const OYSTERUN_WEBRTC_INLINE_RESPONSE_FRAME_BYTES = 32 * 1024;
export const OYSTERUN_WEBRTC_BULK_RESPONSE_SCHEMA =
  "oysterun.webrtc.bulk_response.v1";
export const OYSTERUN_WEBRTC_BULK_REQUEST_SCHEMA =
  "oysterun.webrtc.bulk_request.v1";
export const OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES = 32 * 1024;
const BULK_RESPONSE_JSON_CONTENT_TYPE =
  "application/vnd.oysterun.logical-response+json";
const BULK_RESPONSE_BODY_CONTENT_TYPE =
  "application/vnd.oysterun.logical-response-body";
const BULK_REQUEST_BODY_CONTENT_TYPE =
  "application/vnd.oysterun.logical-request-body";
// P676: a request that timed out on this connection is not proof that the
// connection is dead. The Host answers this tiny request inside the logical
// transport (never the HTTP handler) with what it knows about the named
// request ids. It is an ordinary "request" frame, so a Host from before P676
// routes it to its HTTP handler and answers 404, which the caller treats as
// "not supported" and keeps the P599 behaviour.
export const OYSTERUN_WEBRTC_REQUEST_STATUS_PATH = "/__oysterun/webrtc/request-status";
export const OYSTERUN_WEBRTC_REQUEST_STATUS_SCHEMA = "oysterun.webrtc.request_status.v1";
const MAX_REQUEST_STATUS_IDS = 16;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function withTimeout(promise, timeoutMs, message) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() =>
    clearTimeout(timeoutId)
  );
}

function assertIdentifier(value, name) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 256 ||
    !/^[A-Za-z0-9._:$-]+$/.test(value)
  ) {
    throw new Error(`${name} is invalid`);
  }
  return value;
}

function rememberBounded(set, value) {
  set.add(value);
  if (set.size <= MAX_DEDUPE_ENTRIES) return;
  set.delete(set.values().next().value);
}

function bytesToBase64(bytes) {
  if (globalThis.Buffer?.from) {
    return globalThis.Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    ).toString("base64");
  }
  let binary = "";
  const chunkBytes = 0x8000;
  for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkBytes))
    );
  }
  return globalThis.btoa(binary);
}

// P791: sha256Hex is imported from ./sha256.mjs (uses crypto.subtle when available,
// with a pure-JS FIPS 180-4 fallback for non-secure HTTP origins).

function isSha256Hex(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function requestSideEffectClass(method) {
  if (method === "GET" || method === "HEAD") return "safe_read";
  if (method === "PUT" || method === "DELETE") return "idempotent_mutation";
  return "non_idempotent_mutation";
}

function responseBodyBytes(envelope) {
  const response = envelope?.response;
  if (
    envelope?.ok === true &&
    response?.body_encoding === "bytes" &&
    response.body instanceof Uint8Array
  ) {
    return response.body;
  }
  return null;
}

function responseEnvelopeWithoutBody(envelope) {
  const {
    body: _body,
    body_base64: _bodyBase64,
    ...response
  } = envelope.response;
  return {
    ...envelope,
    response: {
      ...response,
      body_encoding: "bulk",
    },
  };
}

function responseFitsInlineFrame(requestId, payload) {
  if (payload.byteLength >= OYSTERUN_WEBRTC_INLINE_RESPONSE_FRAME_BYTES) {
    return false;
  }
  return (
    encodeWebRtcFrame(
      { type: "response", request_id: requestId, channel: "control" },
      payload
    ).byteLength <= OYSTERUN_WEBRTC_INLINE_RESPONSE_FRAME_BYTES
  );
}

function isRequestStatusRequest(request) {
  return request?.method === "GET" && typeof request.path === "string" &&
    (request.path === OYSTERUN_WEBRTC_REQUEST_STATUS_PATH ||
      request.path.startsWith(`${OYSTERUN_WEBRTC_REQUEST_STATUS_PATH}?`));
}

// P676 (Owner 2026-11-25): what a Session-data request timing out on the
// current WebRTC connection means for that connection. Rebuild only on real
// loss; a slow path, a large response ahead in the Host's single SCTP send
// queue, or a slow Host keeps the connection.
//  - Host answers the probe: a named request "unknown" -> rebuild_request_lost
//    (it never reached the Host: the P599 2026-11-22 case); "answered" ->
//    keep_progress (the response is on its way); "in_progress" ->
//    keep_host_working (a rebuild would not make the Host faster).
//  - Host before P676 -> rebuild_legacy_host (the P599 behaviour).
//  - Probe unanswered: keep waiting while any frame arrived in the last
//    max(2 s, 8 x RTT); no frame for that long and no answer for
//    max(1.5 s, 6 x RTT) -> rebuild_dead. A probe that times out while data
//    still flows -> keep_progress; one that fails -> rebuild_dead.
export function requestTimeoutDecisionLimits(rttMs) {
  const rtt = Number.isFinite(rttMs) && rttMs >= 0 ? rttMs : 0;
  return { silenceMs: Math.max(2_000, Math.round(8 * rtt)), probeTimeoutMs: Math.max(1_500, Math.round(6 * rtt)) };
}

export async function decideAfterRequestTimeout(transport, requestIds, {
  rttMs = null,
  pollMs = 50,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const { silenceMs, probeTimeoutMs } = requestTimeoutDecisionLimits(rttMs);
  const startedAt = now();
  const outcome = (decision) => ({
    decision, waited_ms: Math.max(0, Math.round(now() - startedAt)),
    rtt_ms: Number.isFinite(rttMs) ? Math.round(rttMs) : null, silence_limit_ms: silenceMs, probe_limit_ms: probeTimeoutMs,
  });
  let answer = null;
  transport.queryRequestStatus(requestIds).then(
    (value) => { answer = { value }; },
    (error) => { answer = { error }; }
  );
  for (;;) {
    if (transport.closed) return outcome("connection_closed");
    if (answer?.value) {
      if (!answer.value.supported) return outcome("rebuild_legacy_host");
      const statuses = requestIds.map((id) => answer.value.statuses[id]);
      if (statuses.some((status) => status !== "answered" && status !== "in_progress")) return outcome("rebuild_request_lost");
      return outcome(statuses.every((status) => status === "answered") ? "keep_progress" : "keep_host_working");
    }
    const silentFor = now() - transport.lastReceivedAt;
    if (answer?.error) {
      return outcome(/timed out/.test(answer.error?.message || "") && silentFor < silenceMs ? "keep_progress" : "rebuild_dead");
    }
    if (silentFor >= silenceMs && now() - startedAt >= probeTimeoutMs) return outcome("rebuild_dead");
    await sleep(pollMs);
  }
}

// P676 scope correction 1 (2026-11-29): the P463 /health probe after a failed
// WebRTC request queues behind a large response in the same SCTP send queue.
//  - Answered within the probe limit (2 s) -> health_answered.
//  - Unanswered at that limit while any frame arrived in the last
//    max(2 s, 8 x RTT) -> keep waiting; answered later -> keep_progress.
//  - No frame for that long after the probe limit, or the probe fails ->
//    rebuild_dead (the P463 rebuild). A probe that times out at maxWaitMs
//    while data still flows -> keep_progress.
// rttMs may be a promise: the probe is sent before the RTT is known.
export async function decideAfterHealthProbe(transport, {
  probeTimeoutMs,
  rttMs = null,
  maxWaitMs = 120_000,
  pollMs = 50,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const startedAt = now();
  let answer = null;
  transport.request({ method: "GET", path: "/health", headers: {} }, { timeoutMs: maxWaitMs }).then(
    () => { answer = { answered: true, at: now() }; },
    (error) => { answer = { error }; }
  );
  const rtt = await rttMs;
  const { silenceMs } = requestTimeoutDecisionLimits(rtt);
  const outcome = (decision) => ({
    decision, waited_ms: Math.max(0, Math.round(now() - startedAt)),
    rtt_ms: Number.isFinite(rtt) ? Math.round(rtt) : null, silence_limit_ms: silenceMs, probe_limit_ms: probeTimeoutMs,
  });
  for (;;) {
    if (answer?.answered) return outcome(answer.at - startedAt <= probeTimeoutMs ? "health_answered" : "keep_progress");
    if (transport.closed) return outcome("connection_closed");
    const silentFor = now() - transport.lastReceivedAt;
    if (answer?.error) {
      return outcome(/timed out/.test(answer.error?.message || "") && silentFor < silenceMs ? "keep_progress" : "rebuild_dead");
    }
    if (silentFor >= silenceMs && now() - startedAt >= probeTimeoutMs) return outcome("rebuild_dead");
    await sleep(pollMs);
  }
}

class BufferedChannelWriter {
  constructor(
    channel,
    {
      highWatermarkBytes = DEFAULT_HIGH_WATERMARK_BYTES,
      lowWatermarkBytes = DEFAULT_LOW_WATERMARK_BYTES,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      diagnostic,
    } = {}
  ) {
    if (lowWatermarkBytes >= highWatermarkBytes) {
      throw new Error(
        "DataChannel low watermark must be below its high watermark"
      );
    }
    this.channel = channel;
    this.highWatermarkBytes = highWatermarkBytes;
    this.lowWatermarkBytes = lowWatermarkBytes;
    this.timeoutMs = timeoutMs;
    this.diagnostic = diagnostic;
    this.waiters = new Set();
    channel.setBufferedAmountLowThreshold(lowWatermarkBytes);
    channel.onBufferedAmountLow(() => {
      if (channel.bufferedAmount() > lowWatermarkBytes) return;
      for (const waiter of this.waiters) waiter.resolve();
      this.waiters.clear();
    });
    channel.onClose(() => {
      const error = new Error(`DataChannel ${channel.label} closed`);
      for (const waiter of this.waiters) waiter.reject(error);
      this.waiters.clear();
    });
    channel.onError((error) => {
      for (const waiter of this.waiters) waiter.reject(error);
      this.waiters.clear();
    });
  }

  async waitForCapacity(nextBytes = 0, signal) {
    while (
      this.channel.bufferedAmount() + nextBytes >
      this.highWatermarkBytes
    ) {
      if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      const waiter = deferred();
      const abort = () => waiter.reject(new DOMException("The operation was aborted.", "AbortError"));
      this.waiters.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        if (this.channel.bufferedAmount() + nextBytes <= this.highWatermarkBytes) return;
        await withTimeout(
          waiter.promise,
          this.timeoutMs,
          `DataChannel ${this.channel.label} backpressure timed out`
        );
      } finally {
        this.waiters.delete(waiter);
        signal?.removeEventListener("abort", abort);
      }
    }
  }

  async send(frame, signal) {
    if (!this.channel.isOpen()) {
      throw new Error(`DataChannel ${this.channel.label} is not open`);
    }
    await this.waitForCapacity(frame.byteLength, signal);
    if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    const result = this.channel.sendBinary(frame);
    this.diagnostic?.({
      event_type: result.buffered ? "frame_buffered" : "frame_sent",
      channel: this.channel.label,
      frame_bytes: frame.byteLength,
      buffered_bytes: this.channel.bufferedAmount(),
    });
  }

  async drain() {
    if (this.channel.bufferedAmount() <= this.lowWatermarkBytes) return;
    const waiter = deferred();
    this.waiters.add(waiter);
    await withTimeout(
      waiter.promise,
      this.timeoutMs,
      `DataChannel ${this.channel.label} drain timed out`
    );
  }
}

export class OysterunWebRtcLogicalTransport {
  constructor({
    channels,
    photoReads = false,
    pathKind = "webrtc",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    bulkChunkBytes = DEFAULT_BULK_CHUNK_BYTES,
    maxBulkBytes = DEFAULT_MAX_BULK_BYTES,
    maxCompletedResponseEntries = DEFAULT_MAX_COMPLETED_RESPONSE_ENTRIES,
    maxCompletedResponseBytes = DEFAULT_MAX_COMPLETED_RESPONSE_BYTES,
    maxPendingBulkResponseBytes = maxBulkBytes,
    diagnostic,
  }) {
    for (const name of ["control", "events", "bulk"]) {
      if (!channels?.[name]) throw new Error(`Missing ${name} DataChannel`);
      if (channels[name].label !== name) {
        throw new Error(
          `Expected ${name} DataChannel, received ${channels[name].label}`
        );
      }
    }
    if (bulkChunkBytes <= 0 || bulkChunkBytes > 512 * 1024) {
      throw new Error("bulkChunkBytes must be between 1 and 524288");
    }
    if (
      !Number.isInteger(maxCompletedResponseEntries) ||
      maxCompletedResponseEntries < 1
    ) {
      throw new Error("maxCompletedResponseEntries must be a positive integer");
    }
    if (
      !Number.isInteger(maxCompletedResponseBytes) ||
      maxCompletedResponseBytes < OYSTERUN_WEBRTC_MAX_FRAME_BYTES
    ) {
      throw new Error(
        "maxCompletedResponseBytes must hold at least one maximum WebRTC frame"
      );
    }
    if (
      !Number.isInteger(maxPendingBulkResponseBytes) ||
      maxPendingBulkResponseBytes < 1 ||
      maxPendingBulkResponseBytes > maxBulkBytes
    ) {
      throw new Error(
        "maxPendingBulkResponseBytes must be between 1 and maxBulkBytes"
      );
    }

    this.photoReads = photoReads;
    this.photoJobs = new Map();
    this.photoWindow = new PhotoSendWindow();
    this.channels = channels;
    this.pathKind = pathKind;
    this.timeoutMs = timeoutMs;
    this.bulkChunkBytes = bulkChunkBytes;
    this.maxBulkBytes = maxBulkBytes;
    this.maxCompletedResponseEntries = maxCompletedResponseEntries;
    this.maxCompletedResponseBytes = maxCompletedResponseBytes;
    this.maxPendingBulkResponseBytes = maxPendingBulkResponseBytes;
    this.diagnostic = diagnostic;
    this.closed = false;
    this.failedError = null;
    this.requestHandler = null;
    this.eventHandler = null;
    this.bulkHandler = null;
    this.pendingRequests = new Map();
    this.incomingRequests = new Map();
    this.completedRequestResponses = new Map();
    this.completedRequestResponseBytes = 0;
    this.pendingBulkAcks = new Map();
    this.incomingBulk = new Map();
    this.pendingBulkResponses = new Map();
    this.bulkResponseByRequestId = new Map();
    this.pendingBulkRequests = new Map();
    this.bulkRequestByRequestId = new Map();
    this.pendingBulkRequestTimers = new Map();
    this.completedIncomingBulk = new Map();
    this.completedIncomingBulkBytes = 0;
    this.ignoredBulkResponseTransfers = new Set();
    this.cancelledBulkTransfers = new Set();
    this.completedBulk = new Set();
    this.seenEvents = new Set();
    // P676: when any frame last arrived on this connection (data is flowing).
    this.lastReceivedAt = Date.now();
    this.writers = Object.fromEntries(
      Object.entries(channels).map(([name, channel]) => [
        name,
        new BufferedChannelWriter(channel, {
          timeoutMs,
          diagnostic: (event) => this.emitDiagnostic(event),
        }),
      ])
    );

    channels.control.onMessage((frame) => this.receive("control", frame));
    channels.events.onMessage((frame) => this.receive("events", frame));
    channels.bulk.onMessage((frame) => this.receive("bulk", frame));
    for (const channel of Object.values(channels)) {
      channel.onError((error) => this.fail(error));
      channel.onClose(() => this.fail(new Error(`${channel.label} closed`)));
    }
    this.emitDiagnostic({ event_type: "logical_transport_ready" });
  }

  emitDiagnostic(event) {
    this.diagnostic?.({
      schema: "oysterun.connectivity.logical_transport_diagnostic.v1",
      at: new Date().toISOString(),
      path_kind: this.pathKind,
      ...event,
    });
  }

  onRequest(handler) {
    this.requestHandler = handler;
  }

  onEvent(handler) {
    this.eventHandler = handler;
  }

  onBulk(handler) {
    this.bulkHandler = handler;
  }

  assertUsable() {
    if (this.closed) throw new Error("Logical transport is closed");
    if (this.failedError) throw this.failedError;
  }

  async sendFrame(channel, header, payload, signal) {
    this.assertUsable();
    const frame = encodeWebRtcFrame({ ...header, channel }, payload);
    await this.writers[channel].send(frame, signal);
  }

  async request(
    request,
    {
      requestId = createConnectivityRandomId(),
      timeoutMs = this.timeoutMs,
      signal = null,
      onUploadProgress = null,
      photoRead = false,
    } = {}
  ) {
    this.assertUsable();
    assertIdentifier(requestId, "requestId");
    if (
      !request ||
      typeof request.method !== "string" ||
      !/^[A-Z]+$/.test(request.method) ||
      typeof request.path !== "string" ||
      !request.path.startsWith("/") ||
      request.path.startsWith("//")
    ) {
      throw new Error("Logical transport request method or path is invalid");
    }
    if (this.pendingRequests.has(requestId)) {
      throw new Error(`Request ${requestId} is already pending`);
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
      throw new Error("Logical transport request timeout must be 1..120000ms");
    }
    const pending = deferred();
    // Avoid unhandled rejection if signal aborts while sendBulk/sendFrame is
    // still running before awaiting pending.promise.
    pending.promise.catch(() => {});
    const photo = this.photoReads && photoRead && isPhotoRead(request);
    if (photo) pending.photo = { chunks: [], bytes: 0 };
    // P776: honour AbortSignal for every request (not only photo/bulk) so a
    // caller-aborted request (such as the 5 s session_data_refresh_timeout)
    // immediately removes itself from pendingRequests and releases its lease.
    const onAbort = () =>
      pending.reject(
        new DOMException(
          photo ? "Photo cancelled" : "The operation was aborted.",
          "AbortError"
        )
      );
    let photoSent = false;
    this.pendingRequests.set(requestId, pending);
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    try {
      const body =
        request.body instanceof Uint8Array
          ? request.body
          : request.body instanceof ArrayBuffer
          ? new Uint8Array(request.body)
          : null;
      if (body && body.byteLength > OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES) {
        if (body.byteLength > this.maxBulkBytes) {
          throw new Error("Bulk request body exceeds the bounded limit");
        }
        if (signal?.aborted) {
          throw new DOMException("The operation was aborted.", "AbortError");
        }
        const transferId = createConnectivityRandomId();
        const {
          body: _body,
          body_base64: _bodyBase64,
          ...requestEnvelope
        } = request;
        const bodySha256 = await sha256Hex(body);
        if (signal?.aborted) {
          throw new DOMException("The operation was aborted.", "AbortError");
        }
        const manifest = {
          schema: OYSTERUN_WEBRTC_BULK_REQUEST_SCHEMA,
          transfer_id: transferId,
          request_id: requestId,
          total_bytes: body.byteLength,
          chunk_bytes: this.bulkChunkBytes,
          chunk_count: Math.max(
            1,
            Math.ceil(body.byteLength / this.bulkChunkBytes)
          ),
          body_sha256: bodySha256,
          content_type:
            request.headers?.["content-type"] ||
            request.headers?.["Content-Type"] ||
            "application/octet-stream",
          side_effect_class: requestSideEffectClass(request.method),
          idempotency_key:
            request.headers?.["idempotency-key"] ||
            request.headers?.["Idempotency-Key"] ||
            null,
          restart_policy: "restart_same_request_identity_before_acceptance",
          request_envelope: {
            ...requestEnvelope,
            body_encoding: "bulk",
          },
        };
        await this.sendFrame(
          "control",
          {
            type: "bulk_request",
            request_id: requestId,
            transfer_id: transferId,
          },
          encodeJsonPayload(manifest)
        );
        this.emitDiagnostic({
          event_type: "bulk_request_started",
          request_id: requestId,
          transfer_id: transferId,
          request_bytes: body.byteLength,
        });
        try {
          await this.sendBulk(body, {
            transferId,
            requestId,
            contentType: BULK_REQUEST_BODY_CONTENT_TYPE,
            timeoutMs,
            signal,
            onProgress: onUploadProgress,
          });
        } catch (error) {
          await this.sendFrame(
            "control",
            {
              type: "bulk_cancel",
              transfer_id: transferId,
              request_id: requestId,
            },
            encodeJsonPayload({ reason: error?.name || "bulk_request_failed" })
          ).catch(() => {});
          throw error;
        }
        this.emitDiagnostic({
          event_type: "bulk_request_completed",
          request_id: requestId,
          transfer_id: transferId,
          request_bytes: body.byteLength,
        });
      } else {
        const requestPayload = body
          ? (() => {
              const { body: _body, ...requestEnvelope } = request;
              return {
                ...requestEnvelope,
                body_encoding: "base64",
                body_base64: bytesToBase64(body),
              };
            })()
          : request;
        if (body)
          onUploadProgress?.({
            loaded: body.byteLength,
            total: body.byteLength,
          });
        await this.sendFrame(
          "control",
          { type: "request", request_id: requestId },
          encodeJsonPayload(photo ? { ...requestPayload, photo_read: true } : requestPayload),
          signal || undefined
        );
        if (photo) {
          photoSent = true;
        }
      }
      return await withTimeout(
        pending.promise,
        timeoutMs,
        `Request ${requestId} timed out`
      );
    } catch (error) {
      if (photoSent) {
        void this.sendFrame("control", { type: "photo_cancel", request_id: requestId }).catch(() => {});
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.pendingRequests.delete(requestId);
      const transferId = this.bulkResponseByRequestId.get(requestId);
      if (transferId) {
        this.bulkResponseByRequestId.delete(requestId);
        this.pendingBulkResponses.delete(transferId);
        this.forgetCompletedIncomingBulk(transferId);
        rememberBounded(this.ignoredBulkResponseTransfers, transferId);
      }
      const requestTransferId = this.bulkRequestByRequestId.get(requestId);
      if (requestTransferId) {
        this.clearPendingBulkRequest(requestTransferId, requestId);
        this.forgetCompletedIncomingBulk(requestTransferId);
      }
    }
  }

  async sendEvent(event, { eventId } = {}) {
    this.assertUsable();
    const resolvedEventId = assertIdentifier(
      eventId || event?.event_id,
      "eventId"
    );
    await this.sendFrame(
      "events",
      { type: "event", event_id: resolvedEventId },
      encodeJsonPayload(event)
    );
  }

  async sendBulk(
    bytes,
    {
      transferId = createConnectivityRandomId(),
      contentType = "application/octet-stream",
      requestId = null,
      timeoutMs = this.timeoutMs,
      signal = null,
      onProgress = null,
    } = {}
  ) {
    this.assertUsable();
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    assertIdentifier(transferId, "transferId");
    if (requestId != null) assertIdentifier(requestId, "requestId");
    if (payload.byteLength > this.maxBulkBytes) {
      throw new Error("Bulk transfer exceeds the bounded limit");
    }
    const pending = deferred();
    // Avoid unhandled rejection if signal aborts while sendBulk/sendFrame is
    // still running before awaiting pending.promise.
    pending.promise.catch(() => {});
    this.pendingBulkAcks.set(transferId, pending);
    try {
      const chunkCount = Math.max(
        1,
        Math.ceil(payload.byteLength / this.bulkChunkBytes)
      );
      for (let sequence = 0; sequence < chunkCount; sequence += 1) {
        if (signal?.aborted) {
          throw new DOMException("The operation was aborted.", "AbortError");
        }
        const start = sequence * this.bulkChunkBytes;
        const end = Math.min(payload.byteLength, start + this.bulkChunkBytes);
        await this.sendFrame(
          "bulk",
          {
            type: "bulk_chunk",
            transfer_id: transferId,
            sequence,
            final: sequence === chunkCount - 1,
            total_bytes: payload.byteLength,
            content_type: contentType,
            ...(requestId ? { request_id: requestId } : {}),
          },
          payload.subarray(start, end)
        );
        onProgress?.({ loaded: end, total: payload.byteLength });
      }
      return await withTimeout(
        pending.promise,
        timeoutMs,
        `Bulk transfer ${transferId} acknowledgement timed out`
      );
    } finally {
      this.pendingBulkAcks.delete(transferId);
    }
  }

  receive(expectedChannel, frame) {
    if (this.closed || this.failedError) return;
    this.lastReceivedAt = Date.now();
    void this.handleFrame(expectedChannel, frame).catch((error) =>
      this.fail(error)
    );
  }

  rememberCompletedRequestResponse(requestId, cached) {
    const existing = this.completedRequestResponses.get(requestId);
    if (existing) {
      this.completedRequestResponseBytes -= existing.cacheBytes;
      this.completedRequestResponses.delete(requestId);
    }
    this.completedRequestResponses.set(requestId, cached);
    this.completedRequestResponseBytes += cached.cacheBytes;
    while (
      this.completedRequestResponses.size > this.maxCompletedResponseEntries ||
      this.completedRequestResponseBytes > this.maxCompletedResponseBytes
    ) {
      const oldestRequestId = this.completedRequestResponses
        .keys()
        .next().value;
      const oldest = this.completedRequestResponses.get(oldestRequestId);
      this.completedRequestResponses.delete(oldestRequestId);
      this.completedRequestResponseBytes -= oldest.cacheBytes;
      this.emitDiagnostic({
        event_type: "completed_response_cache_evicted",
        response_bytes: oldest.cacheBytes,
      });
    }
  }

  rememberCompletedIncomingBulk(transferId, bytes) {
    const existing = this.completedIncomingBulk.get(transferId);
    if (existing) {
      this.completedIncomingBulkBytes -= existing.byteLength;
      this.completedIncomingBulk.delete(transferId);
    }
    if (bytes.byteLength > this.maxPendingBulkResponseBytes) {
      throw new Error(
        "Pending bulk response exceeds the bounded reorder limit"
      );
    }
    this.completedIncomingBulk.set(transferId, bytes);
    this.completedIncomingBulkBytes += bytes.byteLength;
    while (
      this.completedIncomingBulk.size > this.maxCompletedResponseEntries ||
      this.completedIncomingBulkBytes > this.maxPendingBulkResponseBytes
    ) {
      const oldestTransferId = this.completedIncomingBulk.keys().next().value;
      const oldest = this.completedIncomingBulk.get(oldestTransferId);
      this.completedIncomingBulk.delete(oldestTransferId);
      this.completedIncomingBulkBytes -= oldest.byteLength;
      rememberBounded(this.ignoredBulkResponseTransfers, oldestTransferId);
    }
  }

  forgetCompletedIncomingBulk(transferId) {
    const complete = this.completedIncomingBulk.get(transferId);
    if (!complete) return null;
    this.completedIncomingBulk.delete(transferId);
    this.completedIncomingBulkBytes -= complete.byteLength;
    return complete;
  }

  clearPendingBulkRequest(transferId, requestId = null) {
    const timer = this.pendingBulkRequestTimers.get(transferId);
    if (timer) clearTimeout(timer);
    this.pendingBulkRequestTimers.delete(transferId);
    this.pendingBulkRequests.delete(transferId);
    if (requestId) this.bulkRequestByRequestId.delete(requestId);
  }

  prepareCompletedResponse(requestId, response) {
    const rawBody = responseBodyBytes(response);
    if (rawBody) {
      const inlineResponse = {
        ...response,
        response: {
          ...response.response,
          body_encoding: "base64",
          body_base64: bytesToBase64(rawBody),
        },
      };
      delete inlineResponse.response.body;
      const inlinePayload = encodeJsonPayload(inlineResponse);
      if (responseFitsInlineFrame(requestId, inlinePayload)) {
        return {
          kind: "inline",
          payload: inlinePayload,
          cacheBytes: inlinePayload.byteLength,
        };
      }
      return {
        kind: "response_body",
        responseEnvelope: responseEnvelopeWithoutBody(response),
        bytes: new Uint8Array(rawBody),
        cacheBytes: rawBody.byteLength,
      };
    }

    const payload = encodeJsonPayload(response);
    if (responseFitsInlineFrame(requestId, payload)) {
      return { kind: "inline", payload, cacheBytes: payload.byteLength };
    }
    return {
      kind: "response_json",
      bytes: payload,
      cacheBytes: payload.byteLength,
    };
  }

  async sendPreparedResponse(requestId, prepared) {
    if (prepared.kind === "inline") {
      await this.sendFrame(
        "control",
        { type: "response", request_id: requestId },
        prepared.payload
      );
      return;
    }

    const transferId = createConnectivityRandomId();
    const payloadEncoding =
      prepared.kind === "response_body" ? "response_body" : "response_json";
    const manifest = {
      schema: OYSTERUN_WEBRTC_BULK_RESPONSE_SCHEMA,
      transfer_id: transferId,
      request_id: requestId,
      total_bytes: prepared.bytes.byteLength,
      payload_encoding: payloadEncoding,
      ...(prepared.responseEnvelope
        ? { response_envelope: prepared.responseEnvelope }
        : {}),
    };
    await this.sendFrame(
      "control",
      {
        type: "bulk_response",
        request_id: requestId,
        transfer_id: transferId,
      },
      encodeJsonPayload(manifest)
    );
    this.emitDiagnostic({
      event_type: "bulk_response_started",
      request_id: requestId,
      transfer_id: transferId,
      response_bytes: prepared.bytes.byteLength,
    });
    await this.sendBulk(prepared.bytes, {
      transferId,
      requestId,
      contentType:
        prepared.kind === "response_body"
          ? BULK_RESPONSE_BODY_CONTENT_TYPE
          : BULK_RESPONSE_JSON_CONTENT_TYPE,
    });
    this.emitDiagnostic({
      event_type: "bulk_response_completed",
      request_id: requestId,
      transfer_id: transferId,
      response_bytes: prepared.bytes.byteLength,
    });
  }

  async handleFrame(expectedChannel, frame) {
    const { header, payload } = decodeWebRtcFrame(frame);
    if (header.channel !== expectedChannel) {
      throw new Error(
        `Frame declared ${header.channel} on ${expectedChannel} DataChannel`
      );
    }
    if (expectedChannel === "control") {
      await this.handleControlFrame(header, payload);
    } else if (expectedChannel === "events") {
      await this.handleEventFrame(header, payload);
    } else {
      await this.handleBulkFrame(header, payload);
    }
  }

  async handleControlFrame(header, payload) {
    if (this.photoReads && header.type === "photo_cancel") {
      const job = this.photoJobs.get(assertIdentifier(header.request_id, "request_id"));
      if (job) {
        this.emitDiagnostic({
          event_type: "photo_read_cancelled",
          request_id: header.request_id,
          outstanding_photo_bytes: this.photoWindow.bytes,
        });
        job.abort();
      }
      return;
    }
    if (this.photoReads && header.type === "photo_received") {
      const id = assertIdentifier(header.request_id, "request_id");
      if (Number.isSafeInteger(header.sequence)) this.photoWindow.release(id + ":" + header.sequence);
      return;
    }
    if (header.type === "response") {
      const requestId = assertIdentifier(header.request_id, "request_id");
      const pending = this.pendingRequests.get(requestId);
      if (!pending) return;
      pending.resolve(decodeJsonPayload(payload));
      return;
    }
    if (header.type === "bulk_response") {
      const requestId = assertIdentifier(header.request_id, "request_id");
      const transferId = assertIdentifier(header.transfer_id, "transfer_id");
      const manifest = decodeJsonPayload(payload);
      if (
        manifest?.schema !== OYSTERUN_WEBRTC_BULK_RESPONSE_SCHEMA ||
        manifest.request_id !== requestId ||
        manifest.transfer_id !== transferId ||
        !Number.isInteger(manifest.total_bytes) ||
        manifest.total_bytes < 0 ||
        manifest.total_bytes > this.maxBulkBytes ||
        !["response_body", "response_json"].includes(manifest.payload_encoding)
      ) {
        throw new Error("Bulk response manifest is invalid");
      }
      const pending = this.pendingRequests.get(requestId);
      if (!pending) {
        rememberBounded(this.ignoredBulkResponseTransfers, transferId);
        this.forgetCompletedIncomingBulk(transferId);
        return;
      }
      const existingTransferId = this.bulkResponseByRequestId.get(requestId);
      if (existingTransferId && existingTransferId !== transferId) {
        throw new Error("Request received more than one bulk response");
      }
      this.bulkResponseByRequestId.set(requestId, transferId);
      this.pendingBulkResponses.set(transferId, manifest);
      await this.completeBulkResponseIfReady(transferId);
      return;
    }
    if (header.type === "bulk_request") {
      const requestId = assertIdentifier(header.request_id, "request_id");
      const transferId = assertIdentifier(header.transfer_id, "transfer_id");
      const manifest = decodeJsonPayload(payload);
      if (
        manifest?.schema !== OYSTERUN_WEBRTC_BULK_REQUEST_SCHEMA ||
        manifest.request_id !== requestId ||
        manifest.transfer_id !== transferId ||
        !Number.isInteger(manifest.total_bytes) ||
        manifest.total_bytes <= OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES ||
        manifest.total_bytes > this.maxBulkBytes ||
        !Number.isInteger(manifest.chunk_bytes) ||
        manifest.chunk_bytes !== this.bulkChunkBytes ||
        !Number.isInteger(manifest.chunk_count) ||
        manifest.chunk_count !==
          Math.max(1, Math.ceil(manifest.total_bytes / manifest.chunk_bytes)) ||
        !isSha256Hex(manifest.body_sha256) ||
        typeof manifest.content_type !== "string" ||
        ![
          "safe_read",
          "idempotent_mutation",
          "non_idempotent_mutation",
        ].includes(manifest.side_effect_class) ||
        (manifest.idempotency_key !== null &&
          typeof manifest.idempotency_key !== "string") ||
        manifest.restart_policy !==
          "restart_same_request_identity_before_acceptance" ||
        !manifest.request_envelope ||
        manifest.request_envelope.body_encoding !== "bulk" ||
        !/^[A-Z]+$/.test(manifest.request_envelope.method) ||
        typeof manifest.request_envelope.path !== "string" ||
        !manifest.request_envelope.path.startsWith("/") ||
        manifest.request_envelope.path.startsWith("//") ||
        manifest.request_envelope.body != null ||
        manifest.request_envelope.body_base64 != null ||
        manifest.content_type.length > 256 ||
        (manifest.idempotency_key !== null &&
          (manifest.idempotency_key.length < 1 ||
            manifest.idempotency_key.length > 256))
      ) {
        throw new Error("Bulk request manifest is invalid");
      }
      const existingTransferId = this.bulkRequestByRequestId.get(requestId);
      if (existingTransferId && existingTransferId !== transferId) {
        throw new Error("Request received more than one pending bulk body");
      }
      this.bulkRequestByRequestId.set(requestId, transferId);
      this.pendingBulkRequests.set(transferId, manifest);
      if (!this.pendingBulkRequestTimers.has(transferId)) {
        this.pendingBulkRequestTimers.set(
          transferId,
          setTimeout(() => {
            this.clearPendingBulkRequest(transferId, requestId);
            this.forgetCompletedIncomingBulk(transferId);
            this.fail(
              new Error("Bulk request body timed out before completion")
            );
          }, this.timeoutMs)
        );
      }
      await this.completeBulkRequestIfReady(transferId);
      return;
    }
    if (header.type === "bulk_cancel") {
      const transferId = assertIdentifier(header.transfer_id, "transfer_id");
      const requestId =
        header.request_id == null
          ? null
          : assertIdentifier(header.request_id, "request_id");
      this.incomingBulk.delete(transferId);
      rememberBounded(this.cancelledBulkTransfers, transferId);
      this.clearPendingBulkRequest(transferId, requestId);
      this.forgetCompletedIncomingBulk(transferId);
      this.emitDiagnostic({
        event_type: "bulk_transfer_cancelled",
        transfer_id: transferId,
        ...(requestId ? { request_id: requestId } : {}),
      });
      return;
    }
    if (header.type === "bulk_ack") {
      const transferId = assertIdentifier(header.transfer_id, "transfer_id");
      this.pendingBulkAcks.get(transferId)?.resolve(decodeJsonPayload(payload));
      return;
    }
    if (header.type !== "request") {
      throw new Error(`Unsupported control frame type: ${header.type}`);
    }

    const requestId = assertIdentifier(header.request_id, "request_id");
    const request = decodeJsonPayload(payload);
    if (isRequestStatusRequest(request)) {
      await this.answerRequestStatus(requestId, request);
      return;
    }
    await this.handleIncomingRequest(requestId, request);
  }

  // P676: "in_progress" = the handler is working on it or its body is still
  // arriving; "answered" = its response was sent (it may still be in flight
  // behind a large response); "unknown" = it never reached this Host on this
  // connection. Frames on the ordered control channel arrive in order, so a
  // request sent before this probe that is unknown here was lost.
  requestStatus(requestId) {
    if (this.photoJobs.has(requestId) || this.incomingRequests.has(requestId) || this.bulkRequestByRequestId.has(requestId)) return "in_progress";
    if (this.completedRequestResponses.has(requestId)) return "answered";
    return "unknown";
  }

  async answerRequestStatus(requestId, request) {
    const ids = new URL(request.path, "http://request-status.invalid").searchParams
      .get("ids")?.split(",").filter(Boolean).slice(0, MAX_REQUEST_STATUS_IDS) || [];
    const statuses = {};
    for (const id of ids) {
      statuses[assertIdentifier(id, "request_id")] = this.requestStatus(id);
    }
    await this.sendFrame(
      "control",
      { type: "response", request_id: requestId },
      encodeJsonPayload({
        ok: true,
        response: { status: 200, request_status: { schema: OYSTERUN_WEBRTC_REQUEST_STATUS_SCHEMA, statuses } },
      })
    );
  }

  // P676 (browser side): ask the Host about request ids that timed out here.
  // Resolves { supported: false } for a Host before P676.
  async queryRequestStatus(requestIds, { timeoutMs = 120_000 } = {}) {
    const ids = requestIds.slice(0, MAX_REQUEST_STATUS_IDS).map((id) => assertIdentifier(id, "request_id"));
    const result = await this.request(
      { method: "GET", path: `${OYSTERUN_WEBRTC_REQUEST_STATUS_PATH}?ids=${ids.join(",")}`, headers: {} },
      { timeoutMs }
    );
    const status = result?.response?.request_status;
    if (result?.ok !== true || status?.schema !== OYSTERUN_WEBRTC_REQUEST_STATUS_SCHEMA) return { supported: false };
    return { supported: true, statuses: status.statuses || {} };
  }

  async handleIncomingRequest(requestId, request) {
    if (this.photoReads && request.photo_read === true && isPhotoRead(request)) {
      if (!this.photoJobs.has(requestId)) await this.handlePhotoRead(requestId, request);
      return;
    }
    let responsePromise = this.incomingRequests.get(requestId);
    if (!responsePromise) {
      const cached = this.completedRequestResponses.get(requestId);
      if (cached) {
        await this.sendPreparedResponse(requestId, cached);
        return;
      }
      if (!this.requestHandler) {
        throw new Error("Logical transport request handler is not configured");
      }
      responsePromise = Promise.resolve()
        .then(() =>
          this.requestHandler(request, {
            requestId,
            pathKind: this.pathKind,
          })
        )
        .then(
          (response) => ({ ok: true, response }),
          (error) => ({
            ok: false,
            error: {
              code: error?.code || "logical_transport_request_failed",
              message: error?.message || String(error),
            },
          })
        );
      this.incomingRequests.set(requestId, responsePromise);
    }
    const response = await responsePromise;
    this.incomingRequests.delete(requestId);
    const cached = this.prepareCompletedResponse(requestId, response);
    this.rememberCompletedRequestResponse(requestId, cached);
    await this.sendPreparedResponse(requestId, cached);
  }

  async handlePhotoRead(requestId, request) {
    const controller = new AbortController();
    const { signal } = controller;
    this.photoJobs.set(requestId, controller);
    try {
      const result = await this.requestHandler(request, {
        requestId, pathKind: this.pathKind, photoSignal: signal,
      });
      if (signal.aborted) {
        await result.stream?.cancel();
        return;
      }
      if (!result.stream) {
        const prepared = this.prepareCompletedResponse(requestId, { ok: true, response: result });
        await this.sendPreparedResponse(requestId, prepared);
        return;
      }
      await sendPhotoStream({
        requestId,
        result,
        window: this.photoWindow,
        signal,
        maxBytes: this.maxBulkBytes,
        send: (type, fields, data) => this.sendFrame(
          "bulk",
          { type, request_id: requestId, ...fields },
          type === "photo_end" ? encodeJsonPayload(data) : data,
          signal
        ),
      });
    } catch (error) {
      if (!signal.aborted) {
        await this.sendFrame(
          "control",
          { type: "response", request_id: requestId },
          encodeJsonPayload({ ok: false, error: { code: "photo_read_failed", message: error.message } })
        );
      }
    } finally {
      this.photoJobs.delete(requestId);
    }
  }

  async receivePhotoFrame(header, payload) {
    const id = assertIdentifier(header.request_id, "request_id");
    const pending = this.pendingRequests.get(id);
    const photo = pending?.photo;
    if (header.type === "photo_chunk") {
      if (!Number.isSafeInteger(header.sequence) || header.sequence < 0 ||
          !payload.length || payload.length > PHOTO_CHUNK_BYTES) throw new Error("Invalid photo chunk");
      if (photo) {
        if (header.sequence !== photo.chunks.length || photo.bytes + payload.length > this.maxBulkBytes) {
          throw new Error("Invalid photo sequence or length");
        }
        photo.chunks.push(payload);
        photo.bytes += payload.length;
      }
      // Late chunks from a cancelled read still occupy the sender's window.
      await this.sendFrame("control", { type: "photo_received", request_id: id, sequence: header.sequence });
      return;
    }
    if (!photo) return;
    const response = decodeJsonPayload(payload);
    if (!Number.isInteger(response.status) || header.total_bytes !== photo.bytes ||
        header.sequence !== photo.chunks.length) throw new Error("Invalid photo completion");
    const bytes = new Uint8Array(photo.bytes);
    let offset = 0;
    for (const chunk of photo.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    pending.resolve({ ok: true, response: { ...response, body_encoding: "bytes", body: bytes } });
  }

  async completeBulkRequestIfReady(transferId) {
    const manifest = this.pendingBulkRequests.get(transferId);
    if (!manifest) return false;
    const bytes = this.forgetCompletedIncomingBulk(transferId);
    if (!bytes) return false;
    if (bytes.byteLength !== manifest.total_bytes) {
      throw new Error("Bulk request length does not match its manifest");
    }
    if ((await sha256Hex(bytes)) !== manifest.body_sha256) {
      throw new Error("Bulk request SHA-256 does not match its manifest");
    }
    this.clearPendingBulkRequest(transferId, manifest.request_id);
    const { body_encoding: _bodyEncoding, ...requestEnvelope } =
      manifest.request_envelope;
    this.emitDiagnostic({
      event_type: "bulk_request_aggregated",
      request_id: manifest.request_id,
      transfer_id: transferId,
      request_bytes: bytes.byteLength,
    });
    await this.handleIncomingRequest(manifest.request_id, {
      ...requestEnvelope,
      body_encoding: "bytes",
      body: bytes,
    });
    return true;
  }

  async completeBulkResponseIfReady(transferId) {
    const manifest = this.pendingBulkResponses.get(transferId);
    if (!manifest) return false;
    const bytes = this.forgetCompletedIncomingBulk(transferId);
    if (!bytes) return false;
    if (bytes.byteLength !== manifest.total_bytes) {
      throw new Error("Bulk response length does not match its manifest");
    }
    const pending = this.pendingRequests.get(manifest.request_id);
    this.pendingBulkResponses.delete(transferId);
    this.bulkResponseByRequestId.delete(manifest.request_id);
    if (!pending) {
      rememberBounded(this.ignoredBulkResponseTransfers, transferId);
      return false;
    }

    let response;
    if (manifest.payload_encoding === "response_json") {
      response = decodeJsonPayload(bytes);
    } else {
      if (
        !manifest.response_envelope?.ok ||
        !Number.isInteger(manifest.response_envelope?.response?.status) ||
        manifest.response_envelope.response.body_encoding !== "bulk"
      ) {
        throw new Error("Bulk response body envelope is invalid");
      }
      response = {
        ...manifest.response_envelope,
        response: {
          ...manifest.response_envelope.response,
          body_encoding: "bytes",
          body: bytes,
        },
      };
    }
    pending.resolve(response);
    this.emitDiagnostic({
      event_type: "bulk_response_aggregated",
      request_id: manifest.request_id,
      transfer_id: transferId,
      response_bytes: bytes.byteLength,
    });
    return true;
  }

  async handleEventFrame(header, payload) {
    if (header.type !== "event") {
      throw new Error(`Unsupported event frame type: ${header.type}`);
    }
    const eventId = assertIdentifier(header.event_id, "event_id");
    if (this.seenEvents.has(eventId)) {
      this.emitDiagnostic({
        event_type: "duplicate_event_suppressed",
        event_id: eventId,
      });
      return;
    }
    rememberBounded(this.seenEvents, eventId);
    await this.eventHandler?.(decodeJsonPayload(payload));
  }

  async handleBulkFrame(header, payload) {
    if (this.photoReads && (header.type === "photo_chunk" || header.type === "photo_end")) {
      await this.receivePhotoFrame(header, payload);
      return;
    }
    if (header.type !== "bulk_chunk") {
      throw new Error(`Unsupported bulk frame type: ${header.type}`);
    }
    const transferId = assertIdentifier(header.transfer_id, "transfer_id");
    if (this.cancelledBulkTransfers.has(transferId)) {
      if (header.final === true) this.cancelledBulkTransfers.delete(transferId);
      return;
    }
    if (this.completedBulk.has(transferId)) {
      await this.sendBulkAck(transferId, header.total_bytes);
      return;
    }
    if (
      !Number.isInteger(header.sequence) ||
      header.sequence < 0 ||
      !Number.isInteger(header.total_bytes) ||
      header.total_bytes < 0 ||
      header.total_bytes > this.maxBulkBytes
    ) {
      throw new Error("Bulk frame metadata is invalid");
    }
    let transfer = this.incomingBulk.get(transferId);
    if (!transfer) {
      if (header.sequence !== 0) {
        throw new Error("Bulk transfer must begin at sequence zero");
      }
      const requestId =
        header.request_id == null
          ? null
          : assertIdentifier(header.request_id, "request_id");
      if (
        [
          BULK_RESPONSE_BODY_CONTENT_TYPE,
          BULK_RESPONSE_JSON_CONTENT_TYPE,
          BULK_REQUEST_BODY_CONTENT_TYPE,
        ].includes(header.content_type) &&
        requestId == null
      ) {
        throw new Error("Internal bulk transfer requires a request id");
      }
      transfer = {
        contentType: header.content_type,
        requestId,
        totalBytes: header.total_bytes,
        receivedBytes: 0,
        nextSequence: 0,
        chunks: [],
      };
      this.incomingBulk.set(transferId, transfer);
    }
    if (
      transfer.totalBytes !== header.total_bytes ||
      transfer.contentType !== header.content_type ||
      transfer.requestId !== (header.request_id ?? null)
    ) {
      throw new Error("Bulk transfer metadata changed between chunks");
    }
    if (header.sequence < transfer.nextSequence) return;
    if (header.sequence !== transfer.nextSequence) {
      throw new Error("Bulk transfer sequence is not contiguous");
    }
    transfer.chunks.push(payload.slice());
    transfer.receivedBytes += payload.byteLength;
    transfer.nextSequence += 1;
    if (transfer.receivedBytes > transfer.totalBytes) {
      throw new Error("Bulk transfer exceeds declared length");
    }
    if (!header.final) return;
    if (transfer.receivedBytes !== transfer.totalBytes) {
      throw new Error("Bulk transfer final length is invalid");
    }

    const complete = new Uint8Array(transfer.totalBytes);
    let offset = 0;
    for (const chunk of transfer.chunks) {
      complete.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.incomingBulk.delete(transferId);
    const internalBulkResponse =
      transfer.requestId != null &&
      [
        BULK_RESPONSE_BODY_CONTENT_TYPE,
        BULK_RESPONSE_JSON_CONTENT_TYPE,
      ].includes(transfer.contentType);
    const internalBulkRequest =
      transfer.requestId != null &&
      transfer.contentType === BULK_REQUEST_BODY_CONTENT_TYPE;
    if (internalBulkResponse || internalBulkRequest) {
      if (this.ignoredBulkResponseTransfers.has(transferId)) {
        this.ignoredBulkResponseTransfers.delete(transferId);
      } else {
        this.rememberCompletedIncomingBulk(transferId, complete);
        if (internalBulkResponse) {
          await this.completeBulkResponseIfReady(transferId);
        }
      }
    } else {
      await this.bulkHandler?.({
        transfer_id: transferId,
        content_type: transfer.contentType,
        bytes: complete,
      });
    }
    rememberBounded(this.completedBulk, transferId);
    await this.sendBulkAck(transferId, complete.byteLength);
    if (internalBulkRequest) {
      await this.completeBulkRequestIfReady(transferId);
    }
  }

  async sendBulkAck(transferId, acceptedBytes) {
    await this.sendFrame(
      "control",
      { type: "bulk_ack", transfer_id: transferId },
      encodeJsonPayload({
        status: "accepted",
        transfer_id: transferId,
        accepted_bytes: acceptedBytes,
      })
    );
  }

  fail(error) {
    if (this.closed || this.failedError) return;
    this.failedError =
      error instanceof Error
        ? error
        : new Error(String(error || "Transport failed"));
    this.emitDiagnostic({
      event_type: "logical_transport_failed",
      error_code: error?.code || "logical_transport_error",
      error_message: error?.message || String(error),
    });
    for (const pending of this.pendingRequests.values()) {
      pending.reject(this.failedError);
    }
    for (const pending of this.pendingBulkAcks.values()) {
      pending.reject(this.failedError);
    }
    for (const job of this.photoJobs.values()) job.abort();
    this.photoWindow.chunks.clear();
    this.incomingBulk.clear();
    this.pendingBulkResponses.clear();
    this.bulkResponseByRequestId.clear();
    this.pendingBulkRequests.clear();
    this.bulkRequestByRequestId.clear();
    for (const timer of this.pendingBulkRequestTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingBulkRequestTimers.clear();
    this.completedIncomingBulk.clear();
    this.completedIncomingBulkBytes = 0;
    this.ignoredBulkResponseTransfers.clear();
    this.cancelledBulkTransfers.clear();
  }

  async close({ graceful = true } = {}) {
    if (this.closed) return;
    if (graceful && !this.failedError) {
      try {
        await Promise.all(
          Object.values(this.writers).map((writer) => writer.drain())
        );
      } catch (error) {
        this.emitDiagnostic({
          event_type: "graceful_close_drain_failed",
          error_code: error?.code || "logical_transport_drain_failed",
          error_message: error?.message || String(error),
        });
      }
    }
    this.closed = true;
    const error = new Error("Logical transport closed");
    for (const pending of this.pendingRequests.values()) pending.reject(error);
    for (const pending of this.pendingBulkAcks.values()) pending.reject(error);
    for (const job of this.photoJobs.values()) job.abort();
    this.photoWindow.chunks.clear();
    this.incomingBulk.clear();
    this.pendingBulkResponses.clear();
    this.bulkResponseByRequestId.clear();
    this.pendingBulkRequests.clear();
    this.bulkRequestByRequestId.clear();
    for (const timer of this.pendingBulkRequestTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingBulkRequestTimers.clear();
    this.completedIncomingBulk.clear();
    this.completedIncomingBulkBytes = 0;
    this.ignoredBulkResponseTransfers.clear();
    this.cancelledBulkTransfers.clear();
    for (const channel of Object.values(this.channels)) channel.close();
    this.emitDiagnostic({ event_type: "logical_transport_closed" });
  }
}
