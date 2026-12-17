// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import {
  classifyWebRtcHostEndpoint,
  createWebRtcHostRequestDispatcher,
} from "./connectivity/webrtc-host-dispatcher.mjs";
import { hostOriginFromRequest } from "./matrix-facade.mjs";

async function main() {
  const received = [];
  const largeResponseBody = Buffer.alloc(2 * 1024 * 1024 + 123, 0x5a);
  const server = createServer((request, response) => {
    received.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      cookie: request.headers.cookie,
      request_id: request.headers["x-oysterun-request-id"],
      host_origin: hostOriginFromRequest(request),
      logical_transport: request.headers["x-oysterun-logical-transport"],
    });
    const requestChunks = [];
    request.on("data", (chunk) => requestChunks.push(chunk));
    if (request.method !== "GET" && request.method !== "HEAD") {
      request.on("end", () => {
        received.at(-1).body = Buffer.concat(requestChunks).toString("hex");
      });
    }
    const expectedAuthorization = request.url.startsWith("/_matrix/")
      ? "Bearer matrix-facade-token"
      : "Bearer connection-bound-token";
    if (request.headers.authorization !== expectedAuthorization) {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          errcode: "M_UNKNOWN_TOKEN",
          error: "Authentication required",
        })
      );
      return;
    }
    response.writeHead(200, {
      "Content-Type":
        request.url === "/large-response"
          ? "application/octet-stream"
          : "application/json",
      "Set-Cookie": "must_not_escape_dispatcher=true",
    });
    if (request.url === "/large-response") {
      response.end(largeResponseBody);
      return;
    }
    response.end(
      JSON.stringify({
        status: "ok",
        route: request.url,
        request_id: request.headers["x-oysterun-request-id"],
        credential_base_url: hostOriginFromRequest(request),
      })
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const completedRequests = [];
  const dispatcher = createWebRtcHostRequestDispatcher({
    loopbackOrigin: `http://127.0.0.1:${address.port}`,
    authenticatedHostOrigin: "https://h-p037.tunnel.oysterun.com",
    connectionAuthHeaders: {
      Authorization: "Bearer connection-bound-token",
    },
    onRequestCompleted: (event) => completedRequests.push(event),
  });

  try {
    const response = await dispatcher(
      {
        method: "GET",
        path: "/sessions?limit=20",
        headers: {
          Authorization: "Bearer attacker-controlled-token",
          "X-Oysterun-RouteC": "foundation",
        },
      },
      { requestId: "p037-dispatch-1" }
    );
    assert.equal(response.status, 200);
    assert.equal(response.body_encoding, "bytes");
    assert.ok(response.body instanceof Uint8Array);
    assert.equal(Object.hasOwn(response.headers, "set-cookie"), false);
    assert.deepEqual(received, [
      {
        method: "GET",
        url: "/sessions?limit=20",
        authorization: "Bearer connection-bound-token",
        cookie: undefined,
        request_id: "p037-dispatch-1",
        host_origin: "https://h-p037.tunnel.oysterun.com",
        logical_transport: "webrtc",
      },
    ]);
    const body = JSON.parse(Buffer.from(response.body).toString("utf8"));
    assert.equal(body.request_id, "p037-dispatch-1");
    assert.equal(
      body.credential_base_url,
      "https://h-p037.tunnel.oysterun.com"
    );

    const largeResponse = await dispatcher(
      {
        method: "GET",
        path: "/large-response",
      },
      { requestId: "p096-large-dispatch" }
    );
    assert.equal(largeResponse.status, 200);
    assert.equal(largeResponse.body_encoding, "bytes");
    assert.deepEqual(Buffer.from(largeResponse.body), largeResponseBody);

    const rawRequestBody = Buffer.from("p105-unified-request-body");
    const rawRequestResponse = await dispatcher(
      {
        method: "POST",
        path: "/p105-request-body",
        headers: { "Content-Type": "application/octet-stream" },
        body_encoding: "bytes",
        body: rawRequestBody,
      },
      { requestId: "p105-raw-request-body" }
    );
    assert.equal(rawRequestResponse.status, 200);
    assert.equal(received.at(-1).body, rawRequestBody.toString("hex"));
    await assert.rejects(
      () =>
        dispatcher(
          {
            method: "POST",
            path: "/p105-ambiguous-body",
            body_encoding: "bytes",
            body: rawRequestBody,
            body_base64: rawRequestBody.toString("base64"),
          },
          { requestId: "p105-ambiguous-body" }
        ),
      /two body encodings/
    );

    const directMatrixResponse = await new Promise((resolve, reject) => {
      const request = httpRequest(
        {
          hostname: "127.0.0.1",
          port: address.port,
          path: "/_matrix/client/v3/account/whoami",
          headers: {
            Authorization: "Bearer matrix-facade-token",
            Host: "h-p037.tunnel.oysterun.com",
            "X-Forwarded-Host": "attacker.invalid",
            "X-Forwarded-Proto": "https",
          },
        },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
            })
          );
        }
      );
      request.on("error", reject);
      request.end();
    });
    assert.equal(directMatrixResponse.status, 200);
    const directMatrixBody = directMatrixResponse.body;
    assert.equal(
      directMatrixBody.credential_base_url,
      "https://h-p037.tunnel.oysterun.com"
    );
    assert.equal(received.at(-1).logical_transport, undefined);

    const matrixResponse = await dispatcher(
      {
        method: "GET",
        path: "/_matrix/client/v3/sync?timeout=30000&since=routec_s4",
        headers: {
          Authorization: "Bearer matrix-facade-token",
          Cookie: "dashboard_cookie=must_not_reach_matrix_facade",
        },
      },
      { requestId: "p037-matrix-sync-1" }
    );
    assert.equal(matrixResponse.status, 200);
    assert.deepEqual(received.at(-1), {
      method: "GET",
      url: "/_matrix/client/v3/sync?timeout=30000&since=routec_s4",
      authorization: "Bearer matrix-facade-token",
      cookie: undefined,
      request_id: "p037-matrix-sync-1",
      host_origin: "https://h-p037.tunnel.oysterun.com",
      logical_transport: "webrtc",
    });
    const matrixBody = JSON.parse(
      Buffer.from(matrixResponse.body).toString("utf8")
    );
    assert.equal(
      matrixBody.credential_base_url,
      "https://h-p037.tunnel.oysterun.com"
    );
    assert.equal(
      classifyWebRtcHostEndpoint("/session/snapshot"),
      "session_snapshot"
    );
    assert.deepEqual(
      completedRequests.map((entry) => entry.endpoint_class),
      ["sessions", "other", "other", "matrix_sync"]
    );
    assert.ok(
      completedRequests.every(
        (entry) =>
          entry.status_code === 200 &&
          Number.isInteger(entry.response_bytes) &&
          entry.response_bytes > 0
      )
    );

    await assert.rejects(
      () =>
        dispatcher(
          {
            method: "GET",
            path: "/sessions",
            headers: { Host: "attacker.invalid" },
          },
          { requestId: "p217-spoofed-host" }
        ),
      /authority header is not allowed/
    );
    await assert.rejects(
      () =>
        dispatcher(
          {
            method: "GET",
            path: "/sessions",
            headers: {
              "X-Oysterun-Authenticated-Host-Origin":
                "https://attacker.invalid",
              "X-Oysterun-Authenticated-Host-Origin-Signature": "0".repeat(64),
            },
          },
          { requestId: "p217-spoofed-replay-attestation" }
        ),
      /authority header is not allowed/
    );
    assert.throws(
      () =>
        hostOriginFromRequest({
          headers: {
            host: "127.0.0.1",
            "x-forwarded-host": "attacker.invalid",
            "x-forwarded-proto": "https",
            "x-oysterun-logical-transport": "webrtc",
            "x-oysterun-authenticated-host-origin": "https://attacker.invalid",
            "x-oysterun-authenticated-host-origin-signature": "0".repeat(64),
          },
        }),
      /replay origin authority is invalid/
    );
    await assert.rejects(
      () =>
        dispatcher(
          {
            method: "GET",
            path: "/sessions",
            headers: { "X-Forwarded-Proto": "http" },
          },
          { requestId: "p217-spoofed-proto" }
        ),
      /authority header is not allowed/
    );
    await assert.rejects(
      () =>
        dispatcher(
          {
            method: "GET",
            path: "https://attacker.invalid/sessions",
          },
          { requestId: "p037-bad-path" }
        ),
      /path is invalid/
    );
    await assert.rejects(
      () =>
        dispatcher(
          {
            method: "GET",
            path: "/sessions",
            body_base64: Buffer.from("not allowed").toString("base64"),
          },
          { requestId: "p037-get-body" }
        ),
      /cannot contain a body/
    );

    process.stdout.write(
      `${JSON.stringify({
        status: "ok",
        loopback_host_auth_rechecked: true,
        connection_auth_not_overridable: true,
        matrix_facade_auth_preserved: true,
        managed_external_origin_preserved: true,
        direct_managed_credential_base_url_equal: true,
        direct_forwarded_host_spoof_rejected: true,
        managed_authority_spoof_rejected: true,
        loopback_replay_destination_only: true,
        matrix_dashboard_cookie_not_forwarded: true,
        request_id_preserved: true,
        set_cookie_not_relayed: true,
        absolute_path_rejected: true,
        bounded_endpoint_accounting: true,
        large_response_bytes: largeResponseBody.byteLength,
        raw_request_body_bytes: rawRequestBody.byteLength,
      })}\n`
    );
  } finally {
    server.close();
    await once(server, "close");
  }
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
