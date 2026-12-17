// P668 (Owner A + "show them isolatedly"): a failed plan-limit read gets a short, secret-free code (recorded in the
// diagnostics and shown by the page); a transient failure is read again once after a few seconds before the backoff;
// providers answer independently.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { PLAN_LIMIT_QUICK_RETRY_MS, PlanLimitService, planLimitErrorCode, planLimitFailure } from "./plan-limit-service.mjs";

const limits = { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1800000000 } } };
const err = (props, message = "secret-token account@example.com") => Object.assign(new Error(message), props);

test("P668 error codes name the cause without message text", () => {
  assert.equal(planLimitErrorCode(err({ code: "model_discovery_guardian_startup_timeout" })), "model_discovery_guardian_startup_timeout");
  assert.equal(planLimitErrorCode(err({ code: "plan_limit_timeout" })), "plan_limit_timeout");
  assert.equal(planLimitErrorCode(err({ code: -32603 })), "rpc_error_-32603");
  assert.equal(planLimitErrorCode(err({ code: "ENOENT" })), "spawn_ENOENT");
  assert.equal(planLimitErrorCode(new Error("Quota provider exited")), "provider_exited");
  assert.equal(planLimitErrorCode(new Error("Invalid quota protocol response")), "invalid_protocol_response");
  assert.equal(planLimitErrorCode(err({})), "unknown_error");
  assert.equal(planLimitErrorCode(err({ code: "some private text with spaces" })), "unknown_error");
  const failure = planLimitFailure(err({ code: "model_discovery_guardian_startup_timeout" }));
  assert.deepEqual(failure, { status: "no_data", reason: "provider_query_failed", windows: [], error_code: "model_discovery_guardian_startup_timeout" });
  assert.doesNotMatch(JSON.stringify(failure), /secret|example\.com/);
  assert.equal(planLimitFailure(err({ code: "auth_required" })).reason, "authentication_required");
});

test("P668 a transient failure is read again once and recovers without a backoff", async () => {
  let calls = 0;
  const waits = [];
  const failures = [];
  const service = new PlanLimitService({
    clock: () => 0,
    wait: async (ms) => { waits.push(ms); },
    onFailure: (record) => failures.push(record),
    readers: { codex: async () => { calls += 1; if (calls === 1) throw err({ code: "model_discovery_guardian_startup_timeout" }); return limits; } },
  });
  const result = await service.get("codex");
  assert.equal(result.status, "available");
  assert.equal(result.backoff_ms, 0);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [PLAN_LIMIT_QUICK_RETRY_MS]);
  assert.ok(PLAN_LIMIT_QUICK_RETRY_MS >= 1000 && PLAN_LIMIT_QUICK_RETRY_MS <= 10000, "a few seconds");
  assert.deepEqual(failures, [{ provider: "codex", reason: "provider_query_failed", error_code: "model_discovery_guardian_startup_timeout", attempt: 1, will_retry: true }]);
});

test("P668 a second failure is published with its code and starts the original 60-second backoff", async () => {
  let calls = 0;
  const failures = [];
  const service = new PlanLimitService({
    clock: () => 0, wait: async () => {}, onFailure: (record) => failures.push(record),
    readers: { xai: async () => { calls += 1; throw new Error("Quota provider exited"); } },
  });
  const result = await service.get("xai");
  assert.equal(calls, 2);
  assert.equal(result.reason, "provider_query_failed");
  assert.equal(result.error_code, "provider_exited");
  assert.equal(result.backoff_ms, 60000);
  assert.deepEqual(failures.map((f) => [f.attempt, f.will_retry, f.error_code]), [[1, true, "provider_exited"], [2, false, "provider_exited"]]);
  assert.equal((await service.get("xai")).backoff_ms, 60000, "cached until the backoff ends, no extra reads");
  assert.equal(calls, 2);
});

test("P668 a lasting cause (login, missing provider, timeout) is not retried at once", async () => {
  for (const [error, reason] of [[err({ code: "auth_required" }), "authentication_required"], [err({ code: "provider_unavailable" }), "provider_unavailable"], [err({ code: "plan_limit_timeout" }), "provider_timeout"]]) {
    let calls = 0;
    const failures = [];
    const service = new PlanLimitService({ clock: () => 0, wait: async () => { throw new Error("no wait expected"); }, onFailure: (r) => failures.push(r),
      readers: { claude: async () => { calls += 1; throw error; } } });
    const result = await service.get("claude");
    assert.equal(result.reason, reason);
    assert.equal(calls, 1, reason);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].will_retry, false);
  }
});

test("P668 one provider failing or slow does not hold back another", async () => {
  let releaseClaude;
  const service = new PlanLimitService({
    clock: () => 0, wait: async () => {},
    readers: {
      claude: () => new Promise((resolve) => { releaseClaude = resolve; }),
      codex: async () => limits,
      xai: async () => { throw err({ code: "model_discovery_guardian_startup_timeout" }); },
    },
  });
  const claude = service.get("claude");
  assert.equal((await service.get("codex")).status, "available", "codex answers while claude is still reading");
  assert.equal((await service.get("xai")).error_code, "model_discovery_guardian_startup_timeout");
  releaseClaude({ rate_limits_available: false });
  assert.equal((await claude).reason, "plan_limits_unavailable_for_login");
});

test("P668 a failure hook error never breaks the read", async () => {
  const service = new PlanLimitService({ clock: () => 0, wait: async () => {}, onFailure: () => { throw new Error("disk full"); },
    readers: { codex: async () => { throw new Error("Quota provider exited"); } } });
  assert.equal((await service.get("codex")).error_code, "provider_exited");
});
