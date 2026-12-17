// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  boundedCloudErrorCode,
  classifyCloudRetry,
  retryDelayMs,
} from "./connectivity/cloud-retry-decision.mjs";

test("unchanged 4xx reports are terminal", () => {
  for (const status of [400, 401, 403, 404, 409, 422]) {
    assert.deepEqual(classifyCloudRetry({ status }), {
      retryable: false,
      reason: "request_rejected",
    });
  }
});

test("Retry-After and full jitter are deterministically bounded", () => {
  assert.equal(retryDelayMs({ attempt: 2, retryAfter: "7", random: () => 0 }), 7000);
  assert.equal(retryDelayMs({ attempt: 3, retryAfter: null, random: () => 0.5 }), 2000);
  assert.equal(retryDelayMs({ attempt: 99, retryAfter: null, random: () => 1 }), 30000);
});

test("only bounded transient classes retry", () => {
  assert.deepEqual(classifyCloudRetry({ status: 408 }), {
    retryable: true,
    reason: "request_timeout",
  });
  assert.deepEqual(classifyCloudRetry({ status: 429 }), {
    retryable: true,
    reason: "rate_limited",
  });
  assert.deepEqual(classifyCloudRetry({ status: 503 }), {
    retryable: true,
    reason: "server_failure",
  });
  assert.deepEqual(classifyCloudRetry(new TypeError("network failed")), {
    retryable: true,
    reason: "network_failure",
  });
});

test("arbitrary Cloud detail cannot create an unbounded error code", () => {
  assert.equal(
    boundedCloudErrorCode("connectivity_transport_usage_counter_regressed"),
    "connectivity_transport_usage_counter_regressed"
  );
  assert.equal(
    boundedCloudErrorCode("token=secret arbitrary user text", "unknown"),
    "unknown"
  );
});
