// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { resolveOnboardLifecycleObservation } from "./onboard-lifecycle-status.mjs";

const lifecycleClientSource = readFileSync(
  new URL("./cli/run-host-lifecycle.mjs", import.meta.url),
  "utf8"
);
assert.match(
  lifecycleClientSource,
  /operation_status:\s*\n?\s*operation\.status \|\| payload\.operation_status \|\| null/,
  "the flattened lifecycle response must retain the underlying operation status"
);

const operationId = "p262-operation";

assert.deepEqual(
  resolveOnboardLifecycleObservation(
    {
      status: "update_status",
      update_operation: {
        operation_id: operationId,
        status: "update_complete",
      },
    },
    operationId
  ),
  { operation_id: operationId, status: "update_complete" }
);

assert.deepEqual(
  resolveOnboardLifecycleObservation(
    {
      status: "update_status",
      operation_status: "update_complete",
      operation_id: operationId,
    },
    operationId
  ),
  { operation_id: operationId, status: "update_complete" }
);

assert.deepEqual(
  resolveOnboardLifecycleObservation(
    { operation_id: operationId, status: "restart_complete" },
    operationId
  ),
  { operation_id: operationId, status: "restart_complete" }
);

assert.throws(
  () =>
    resolveOnboardLifecycleObservation(
      {
        status: "update_status",
        update_operation: {
          operation_id: "replacement-operation",
          status: "update_complete",
        },
      },
      operationId
    ),
  /another lifecycle operation replaced p262-operation: replacement-operation/
);

assert.equal(
  resolveOnboardLifecycleObservation({ status: "update_status" }, operationId)
    .status,
  "update_status"
);

console.log("P262 onboarding lifecycle status selection tests passed.");
