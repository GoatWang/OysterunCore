// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  HOST_PRODUCT_CAPABILITY_BACKED_API,
  HOST_PRODUCT_CAPABILITY_SCOPES,
  listHostBackedProductCapabilityScopes,
} from "./runtime-capability-catalog.mjs";
import { validateSchedulerRunCapabilityGrant } from "./runtime-capability-lifecycle.mjs";
import { SchedulerService } from "./scheduler-service.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const tokenHash = "hash-only-proof";
const grant = {
  grant_kind: "scheduler_run",
  token_hash: tokenHash,
  schedule_id: "schedule-1",
  schedule_run_id: "run-1",
  agent_id: "agent-1",
};
const schedule = { id: "schedule-1", agent_id: "agent-1" };
const run = {
  id: "run-1",
  schedule_id: "schedule-1",
  status: "claimed",
  completed_at: null,
  metadata: { mail_capability: { token_hash: tokenHash } },
};

test("G1 single catalog is complete and future backed scopes join automatically", () => {
  // P611 usage:read, P610 skills:read (ROUND_20261119), and P835 bug_report:read/draft joined the catalog.
  assert.equal(HOST_PRODUCT_CAPABILITY_SCOPES.length, 24);
  assert.ok(
    HOST_PRODUCT_CAPABILITY_SCOPES.includes("usage:read") &&
      HOST_PRODUCT_CAPABILITY_SCOPES.includes("skills:read") &&
      HOST_PRODUCT_CAPABILITY_SCOPES.includes("bug_report:read") &&
      HOST_PRODUCT_CAPABILITY_SCOPES.includes("bug_report:draft")
  );
  assert.deepEqual(
    HOST_PRODUCT_CAPABILITY_SCOPES,
    Object.keys(HOST_PRODUCT_CAPABILITY_BACKED_API)
  );
  const future = listHostBackedProductCapabilityScopes({
    ...HOST_PRODUCT_CAPABILITY_BACKED_API,
    "future:ordinary_product_api": true,
  });
  assert.ok(future.includes("future:ordinary_product_api"));
  assert.throws(
    () => listHostBackedProductCapabilityScopes({ "host:restart": true }),
    /Prohibited runtime capability/
  );
});

test("G1 Scheduler lifecycle accepts only the exact active run identity", () => {
  assert.equal(
    validateSchedulerRunCapabilityGrant({ grant, run, schedule }).ok,
    true
  );
  const cases = [
    ["missing", { grant: { ...grant, schedule_run_id: null }, run, schedule }, "scheduler_run_binding_missing"],
    ["wrong-run", { grant, run: { ...run, id: "run-2" }, schedule }, "scheduler_run_binding_mismatch"],
    ["wrong-schedule", { grant, run: { ...run, schedule_id: "schedule-2" }, schedule }, "scheduler_run_binding_mismatch"],
    ["wrong-Agent", { grant, run, schedule: { ...schedule, agent_id: "agent-2" } }, "scheduler_run_agent_mismatch"],
    ["stale", { grant, run: { ...run, metadata: { mail_capability: { token_hash: "old" } } }, schedule }, "stale_scheduler_run_capability_token"],
    ["completed-run", { grant, run: { ...run, status: "dispatched", completed_at: "2026-09-13T00:00:00.000Z" }, schedule }, "scheduler_run_not_active"],
  ];
  for (const [label, input, reason] of cases) {
    assert.equal(validateSchedulerRunCapabilityGrant(input).reason, reason, label);
  }
});

test("G1 both grant kinds consume the catalog and retain live target checks", () => {
  const server = readFileSync(join(here, "server.mjs"), "utf8");
  const scheduler = readFileSync(join(here, "scheduler-service.mjs"), "utf8");
  assert.ok(server.includes("const AGENT_RUNTIME_CAPABILITY_NAMES = HOST_PRODUCT_CAPABILITY_SCOPES"));
  assert.ok(server.includes('allowExpiredGrantKinds: ["live_session", "scheduler_run"]'));
  assert.ok(!server.includes('reason: "scheduler_run_scope_not_allowed"'));
  assert.ok(scheduler.includes("scopes: HOST_PRODUCT_CAPABILITY_SCOPES"));
  for (const reason of [
    "stale_live_session_runtime_token",
    "grant_agent_session_mismatch",
    "target_session_not_running",
    "target_session_agent_mismatch",
  ]) assert.ok(server.includes(reason), reason);
});

test("G1 Scheduler grant carries every catalog scope with hash-only metadata", () => {
  const rawToken = "p205-ephemeral-provider-env-token";
  let requestedScopes = null;
  const capability = SchedulerService.prototype.createRunScopedMailCapability.call(
    {
      getHostOrigin: () => "http://127.0.0.1:1",
      getHostBinding: () => ({ version: 1, host_id: "local-fixture", pin: "0".repeat(64), port: 1, origins: [] }),
      mailStore: {
        createCapabilityGrant(input) {
          requestedScopes = input.scopes;
          return {
            token: rawToken,
            grant: {
              grant_kind: input.grantKind,
              token_hash: tokenHash,
              scopes: [...input.scopes],
              recipient_user_id: input.recipientUserId,
              schedule_id: input.scheduleId,
              schedule_run_id: input.scheduleRunId,
              agent_id: input.agentId,
              expires_at: "2026-09-13T01:00:00.000Z",
            },
          };
        },
      },
    },
    {
      schedule: { id: "schedule-1", agent_id: "agent-1" },
      run: { id: "run-1" },
      targetBinding: { kind: "agent" },
      triggerType: "scheduled",
    }
  );
  assert.deepEqual(requestedScopes, HOST_PRODUCT_CAPABILITY_SCOPES);
  assert.deepEqual(capability.metadata.scopes, HOST_PRODUCT_CAPABILITY_SCOPES);
  assert.equal(capability.env.OYSTERUN_CAPABILITY_TOKEN, rawToken);
  assert.equal(capability.redactionValues[0], rawToken);
  assert.ok(!JSON.stringify(capability.metadata).includes(rawToken));
  assert.equal(capability.metadata.raw_token_persisted, false);
  assert.equal(capability.metadata.raw_token_returned, false);
  for (const key of capability.metadata.cleared_inherited_env_vars) {
    assert.equal(capability.env[key], "");
    assert.ok(!capability.metadata.env_vars.includes(key));
  }
});

test("G1 catalog and lifecycle fixtures contain no raw token", () => {
  const rawToken = "p205-raw-token-must-not-appear";
  assert.ok(!JSON.stringify({ grant, run, schedule, scopes: HOST_PRODUCT_CAPABILITY_SCOPES }).includes(rawToken));
  assert.ok(!JSON.stringify(grant).includes(rawToken));
});
