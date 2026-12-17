// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { adaptNodeDataChannel } from "./connectivity/data-channel-adapter.mjs";
import { encodeJsonPayload } from "../dev/client/connectivity/webrtc-frame.mjs";
import {
  createNodeWebRtcPeer,
  getNodeWebRtcRuntimeStatus,
  shutdownNodeWebRtcRuntime,
} from "./connectivity/node-webrtc-runtime.mjs";
import {
  OYSTERUN_WEBRTC_BULK_REQUEST_SCHEMA,
  OYSTERUN_WEBRTC_BULK_RESPONSE_SCHEMA,
  OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES,
  OysterunWebRtcLogicalTransport,
} from "./connectivity/webrtc-logical-transport.mjs";

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitUntil(predicate, message, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  throw new Error(message);
}

function createPeerPair() {
  const left = createNodeWebRtcPeer({
    peerName: "p037-left",
  });
  const right = createNodeWebRtcPeer({
    peerName: "p037-right",
  });
  left.onLocalDescription((description) =>
    right.setRemoteDescription(description)
  );
  right.onLocalDescription((description) =>
    left.setRemoteDescription(description)
  );
  left.onLocalCandidate((candidate) => right.addRemoteCandidate(candidate));
  right.onLocalCandidate((candidate) => left.addRemoteCandidate(candidate));

  const leftChannels = {
    control: adaptNodeDataChannel(left.createOrderedDataChannel("control")),
    events: adaptNodeDataChannel(left.createOrderedDataChannel("events")),
    bulk: adaptNodeDataChannel(left.createOrderedDataChannel("bulk")),
  };
  const rightChannels = {};
  right.onDataChannel((channel) => {
    const adapted = adaptNodeDataChannel(channel);
    rightChannels[adapted.label] = adapted;
  });
  return { left, right, leftChannels, rightChannels };
}

async function main() {
  const pair = createPeerPair();
  await waitUntil(
    () =>
      pair.left.state() === "connected" &&
      pair.right.state() === "connected" &&
      ["control", "events", "bulk"].every(
        (name) =>
          pair.leftChannels[name]?.isOpen() &&
          pair.rightChannels[name]?.isOpen()
      ),
    "node-datachannel peer pair did not open all logical channels"
  );

  const diagnostics = [];
  const leftTransport = new OysterunWebRtcLogicalTransport({
    channels: pair.leftChannels,
    diagnostic: (event) => diagnostics.push(event),
  });
  const rightTransport = new OysterunWebRtcLogicalTransport({
    channels: pair.rightChannels,
    maxCompletedResponseEntries: 2,
    diagnostic: (event) => diagnostics.push(event),
  });

  let requestHandlerCalls = 0;
  const requestBodies = new Map();
  const smallRawBody = Buffer.from("p096-small-response");
  const messagesBody = randomBytes(2 * 1024 * 1024 + 123);
  const syncBody = randomBytes(768 * 1024 + 17);
  const largeJsonText = "p096-json-".repeat(20_000);
  rightTransport.onRequest(async (request) => {
    requestHandlerCalls += 1;
    assert.equal(request.headers.Authorization, "Bearer p037-test");
    if (request.path.startsWith("/p105-request-body/")) {
      const bytes =
        request.body instanceof Uint8Array
          ? Buffer.from(request.body)
          : Buffer.from(request.body_base64 || "", "base64");
      requestBodies.set(request.path, bytes);
      return {
        status: 200,
        body: {
          bytes: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      };
    }
    if (request.path === "/p096-small-raw") {
      return {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
        body_encoding: "bytes",
        body: smallRawBody,
      };
    }
    if (request.path.startsWith("/_matrix/client/v3/rooms/room/messages")) {
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body_encoding: "bytes",
        body: messagesBody,
      };
    }
    if (request.path === "/_matrix/client/v3/sync?p096=bulk") {
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body_encoding: "bytes",
        body: syncBody,
      };
    }
    if (request.path === "/p096-large-json") {
      return {
        status: 200,
        body: { payload: largeJsonText },
      };
    }
    return {
      status: 200,
      request_id: request.request_id,
      body: { route: request.path },
    };
  });

  const request = {
    method: "GET",
    path: "/sessions",
    headers: { Authorization: "Bearer p037-test" },
    request_id: "p037-request-envelope",
  };
  const firstResponse = await leftTransport.request(request, {
    requestId: "p037-request-1",
  });
  const duplicateResponse = await leftTransport.request(request, {
    requestId: "p037-request-1",
  });
  assert.deepEqual(firstResponse, duplicateResponse);
  assert.equal(firstResponse.ok, true);
  assert.equal(firstResponse.response.body.route, "/sessions");
  assert.equal(
    requestHandlerCalls,
    1,
    "duplicate request must not rerun Host work"
  );
  await leftTransport.request(
    { ...request, path: "/mail/items" },
    { requestId: "p037-request-2" }
  );
  await leftTransport.request(
    { ...request, path: "/scheduler/schedules" },
    { requestId: "p037-request-3" }
  );
  assert.equal(requestHandlerCalls, 3);
  assert.equal(
    rightTransport.completedRequestResponses.size,
    2,
    "completed response cache must remain count bounded"
  );
  assert.ok(
    rightTransport.completedRequestResponseBytes <=
      rightTransport.maxCompletedResponseBytes,
    "completed response cache must remain byte bounded"
  );

  const requestSizeCases = [
    0,
    1,
    OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES,
    512 * 1024,
    512 * 1024 + 1,
    1024 * 1024,
    4 * 1024 * 1024,
    8 * 1024 * 1024,
  ];
  for (const byteLength of requestSizeCases) {
    const body = randomBytes(byteLength);
    const progress = [];
    const path = `/p105-request-body/${byteLength}`;
    const result = await leftTransport.request(
      {
        ...request,
        method: "POST",
        path,
        headers: {
          ...request.headers,
          "Content-Type": "application/octet-stream",
        },
        body,
      },
      {
        requestId: `p105-request-${byteLength}`,
        timeoutMs: 120_000,
        onUploadProgress: (entry) => progress.push(entry),
      }
    );
    const sha256 = createHash("sha256").update(body).digest("hex");
    assert.equal(result.response.body.bytes, byteLength);
    assert.equal(result.response.body.sha256, sha256);
    assert.deepEqual(requestBodies.get(path), body);
    assert.equal(progress.at(-1)?.loaded ?? 0, byteLength);
    assert.equal(progress.at(-1)?.total ?? 0, byteLength);
  }
  assert.ok(
    diagnostics.some((event) => event.event_type === "bulk_request_started"),
    "large request bodies must enter request-side bulk"
  );
  assert.ok(
    diagnostics.some((event) => event.event_type === "bulk_request_aggregated"),
    "the receiver must aggregate bulk before invoking Host work"
  );
  assert.ok(
    !diagnostics.some(
      (event) =>
        event.event_type === "bulk_request_started" &&
        event.request_bytes <= OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES
    ),
    "small request bodies must remain inline"
  );
  const cancelledHandlerCalls = requestHandlerCalls;
  const cancelController = new AbortController();
  await assert.rejects(
    () =>
      leftTransport.request(
        {
          ...request,
          method: "POST",
          path: "/p105-request-body/cancelled",
          headers: {
            ...request.headers,
            "Content-Type": "application/octet-stream",
          },
          body: randomBytes(1024 * 1024),
        },
        {
          requestId: "p105-request-cancelled",
          timeoutMs: 120_000,
          signal: cancelController.signal,
          onUploadProgress: () => cancelController.abort(),
        }
      ),
    (error) => error?.name === "AbortError",
    "cancellation during request bulk must abort before Host work"
  );
  await waitUntil(
    () =>
      diagnostics.some(
        (event) => event.event_type === "bulk_transfer_cancelled"
      ) &&
      rightTransport.incomingBulk.size === 0 &&
      rightTransport.pendingBulkRequests.size === 0,
    "cancelled request bulk was not cleaned"
  );
  assert.equal(requestHandlerCalls, cancelledHandlerCalls);
  assert.ok(
    diagnostics.some((event) => event.event_type === "bulk_transfer_cancelled"),
    "request bulk cancellation must be observable without payload data"
  );
  assert.ok(
    diagnostics.some(
      (event) => event.event_type === "completed_response_cache_evicted"
    ),
    "bounded response cache eviction must be observable"
  );

  const smallRawResponse = await leftTransport.request(
    { ...request, path: "/p096-small-raw" },
    { requestId: "p096-small-raw" }
  );
  assert.equal(smallRawResponse.response.body_encoding, "base64");
  assert.deepEqual(
    Buffer.from(smallRawResponse.response.body_base64, "base64"),
    smallRawBody,
    "small responses must retain the existing single control-frame contract"
  );

  const handlerCallsBeforeMessages = requestHandlerCalls;
  const messagesRequest = {
    ...request,
    path: "/_matrix/client/v3/rooms/room/messages?dir=b&limit=30",
  };
  const messagesResponse = await leftTransport.request(messagesRequest, {
    requestId: "p096-messages-bulk",
  });
  const duplicateMessagesResponse = await leftTransport.request(
    messagesRequest,
    { requestId: "p096-messages-bulk" }
  );
  assert.equal(
    requestHandlerCalls,
    handlerCallsBeforeMessages + 1,
    "duplicate bulk response request must not rerun Host work"
  );
  assert.equal(messagesResponse.response.body_encoding, "bytes");
  assert.deepEqual(Buffer.from(messagesResponse.response.body), messagesBody);
  assert.deepEqual(
    Buffer.from(duplicateMessagesResponse.response.body),
    messagesBody
  );
  const duplicateTransferIds = diagnostics
    .filter(
      (event) =>
        event.event_type === "bulk_response_started" &&
        event.request_id === "p096-messages-bulk"
    )
    .map((event) => event.transfer_id);
  assert.equal(duplicateTransferIds.length, 2);
  assert.equal(
    new Set(duplicateTransferIds).size,
    2,
    "cached bulk response replay must use a fresh transfer identity"
  );

  const syncBulkResponse = await leftTransport.request(
    { ...request, path: "/_matrix/client/v3/sync?p096=bulk" },
    { requestId: "p096-sync-bulk" }
  );
  assert.deepEqual(Buffer.from(syncBulkResponse.response.body), syncBody);

  const largeJsonResponse = await leftTransport.request(
    { ...request, path: "/p096-large-json" },
    { requestId: "p096-large-json" }
  );
  assert.equal(largeJsonResponse.response.body.payload, largeJsonText);

  rightTransport.onRequest(async (request) => {
    requestHandlerCalls += 1;
    assert.equal(request.headers.Authorization, "Bearer p037-test");
    await sleep(40);
    if (request.path === "/p096-late-large") {
      return {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
        body_encoding: "bytes",
        body: messagesBody,
      };
    }
    return {
      status: 200,
      request_id: request.request_id,
      body: { route: request.path },
    };
  });
  await assert.rejects(
    () =>
      leftTransport.request(
        { ...request, path: "/_matrix/client/v3/sync?timeout=30000" },
        { requestId: "p082-sync-short-timeout", timeoutMs: 10 }
      ),
    /timed out/,
    "short request-specific timeout must expire independently of the transport default"
  );
  await assert.rejects(
    () =>
      leftTransport.handleControlFrame(
        {
          type: "bulk_request",
          request_id: "p105-oversized-request",
          transfer_id: "p105-oversized-request-transfer",
        },
        encodeJsonPayload({
          schema: OYSTERUN_WEBRTC_BULK_REQUEST_SCHEMA,
          request_id: "p105-oversized-request",
          transfer_id: "p105-oversized-request-transfer",
          total_bytes: leftTransport.maxBulkBytes + 1,
          chunk_bytes: leftTransport.bulkChunkBytes,
          chunk_count: 1,
          body_sha256: "0".repeat(64),
          content_type: "application/octet-stream",
          side_effect_class: "non_idempotent_mutation",
          idempotency_key: null,
          restart_policy: "restart_same_request_identity_before_acceptance",
          request_envelope: {
            method: "POST",
            path: "/p105-oversized-request",
            body_encoding: "bulk",
          },
        })
      ),
    /manifest is invalid/,
    "oversized request manifests must fail before allocation"
  );
  const longSyncResponse = await leftTransport.request(
    { ...request, path: "/_matrix/client/v3/sync?timeout=30000" },
    { requestId: "p082-sync-long-timeout", timeoutMs: 100 }
  );
  assert.equal(
    longSyncResponse.response.body.route,
    "/_matrix/client/v3/sync?timeout=30000"
  );

  await assert.rejects(
    () =>
      leftTransport.request(
        { ...request, path: "/p096-late-large" },
        { requestId: "p096-late-large", timeoutMs: 10 }
      ),
    /timed out/
  );
  await sleep(100);
  const responseAfterLateBulk = await leftTransport.request(
    { ...request, path: "/p096-after-late-bulk" },
    { requestId: "p096-after-late-bulk", timeoutMs: 100 }
  );
  assert.equal(
    responseAfterLateBulk.response.body.route,
    "/p096-after-late-bulk"
  );

  await assert.rejects(
    () =>
      leftTransport.handleControlFrame(
        {
          type: "bulk_response",
          request_id: "p096-oversized",
          transfer_id: "p096-oversized-transfer",
        },
        encodeJsonPayload({
          schema: OYSTERUN_WEBRTC_BULK_RESPONSE_SCHEMA,
          request_id: "p096-oversized",
          transfer_id: "p096-oversized-transfer",
          total_bytes: leftTransport.maxBulkBytes + 1,
          payload_encoding: "response_json",
        })
      ),
    /manifest is invalid/,
    "oversized response manifests must fail before allocation"
  );
  await assert.rejects(
    () =>
      leftTransport.handleBulkFrame(
        {
          type: "bulk_chunk",
          transfer_id: "p096-reordered-transfer",
          request_id: "p096-reordered",
          sequence: 1,
          final: true,
          total_bytes: 1,
          content_type: "application/vnd.oysterun.logical-response-body",
        },
        new Uint8Array([1])
      ),
    /must begin at sequence zero/,
    "reordered response chunks must fail deterministically"
  );

  const corruptRequestBody = new Uint8Array([0x50, 0x31, 0x30, 0x35]);
  const corruptRequestId = "p105-corrupt-request";
  const corruptTransferId = "p105-corrupt-request-transfer";
  await rightTransport.handleControlFrame(
    {
      type: "bulk_request",
      request_id: corruptRequestId,
      transfer_id: corruptTransferId,
    },
    encodeJsonPayload({
      schema: OYSTERUN_WEBRTC_BULK_REQUEST_SCHEMA,
      request_id: corruptRequestId,
      transfer_id: corruptTransferId,
      total_bytes: OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES + 1,
      chunk_bytes: rightTransport.bulkChunkBytes,
      chunk_count: 1,
      body_sha256: "0".repeat(64),
      content_type: "application/octet-stream",
      side_effect_class: "non_idempotent_mutation",
      idempotency_key: null,
      restart_policy: "restart_same_request_identity_before_acceptance",
      request_envelope: {
        method: "POST",
        path: "/p105-corrupt-request",
        headers: { Authorization: "Bearer p037-test" },
        body_encoding: "bulk",
      },
    })
  );
  await assert.rejects(
    () =>
      rightTransport.handleBulkFrame(
        {
          type: "bulk_chunk",
          transfer_id: corruptTransferId,
          request_id: corruptRequestId,
          sequence: 0,
          final: true,
          total_bytes: OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES + 1,
          content_type: "application/vnd.oysterun.logical-request-body",
        },
        new Uint8Array(OYSTERUN_WEBRTC_INLINE_REQUEST_BODY_BYTES + 1).fill(
          corruptRequestBody[0]
        )
      ),
    /SHA-256 does not match/,
    "corrupt request bulk must fail before Host work"
  );
  rightTransport.clearPendingBulkRequest(corruptTransferId, corruptRequestId);

  const receivedEvents = [];
  rightTransport.onEvent((event) => receivedEvents.push(event));
  await leftTransport.sendEvent(
    { event_id: "$p037-event", body: "P037 event" },
    { eventId: "$p037-event" }
  );
  await leftTransport.sendEvent(
    { event_id: "$p037-event", body: "P037 event" },
    { eventId: "$p037-event" }
  );
  await waitUntil(
    () => receivedEvents.length === 1,
    "deduplicated event was not delivered exactly once"
  );

  const bulkPayload = randomBytes(4 * 1024 * 1024);
  let receivedBulk = null;
  rightTransport.onBulk((transfer) => {
    receivedBulk = transfer;
  });
  const bulkAck = await leftTransport.sendBulk(bulkPayload, {
    transferId: "p037-bulk-1",
    contentType: "application/octet-stream",
  });
  assert.equal(bulkAck.status, "accepted");
  assert.equal(bulkAck.accepted_bytes, bulkPayload.byteLength);
  assert.deepEqual(Buffer.from(receivedBulk.bytes), bulkPayload);

  assert.match(pair.left.remoteFingerprintSha256(), /^[0-9a-f]{64}$/);
  assert.match(pair.right.remoteFingerprintSha256(), /^[0-9a-f]{64}$/);
  assert.equal(pair.left.supportsFutureAudioTrack(), true);
  assert.ok(
    diagnostics.some((event) => event.event_type === "frame_buffered"),
    "native buffered sends must be observed without retrying them"
  );

  leftTransport.fail(new Error("p037-forced-transport-failure"));
  await assert.rejects(
    () =>
      leftTransport.request(request, {
        requestId: "p037-request-after-failure",
      }),
    /p037-forced-transport-failure/,
    "a failed transport must reject new work"
  );
  await leftTransport.close();
  await rightTransport.close({ graceful: false });
  pair.left.close();
  pair.right.close();
  await sleep(100);
  assert.equal(getNodeWebRtcRuntimeStatus().active_peer_count, 0);
  shutdownNodeWebRtcRuntime();

  process.stdout.write(
    `${JSON.stringify({
      status: "ok",
      host_webrtc: getNodeWebRtcRuntimeStatus(),
      request_handler_calls: requestHandlerCalls,
      completed_response_cache_bounded: true,
      event_delivery_count: receivedEvents.length,
      bulk_bytes: bulkPayload.byteLength,
      adaptive_messages_bytes: messagesBody.byteLength,
      adaptive_sync_bytes: syncBody.byteLength,
      adaptive_large_json_bytes: Buffer.byteLength(largeJsonText),
      request_bulk_size_cases: requestSizeCases,
      timed_out_bulk_drained: true,
      malformed_bulk_failed_closed: true,
      frame_buffered_observed: true,
      dtls_fingerprint_sha256: true,
      future_audio_track_api: true,
    })}\n`
  );
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
