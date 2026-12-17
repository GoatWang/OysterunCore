import { resolveSchedulerMutationReceipt } from "./scheduler-run-product-contract.mjs";

export const SCHEDULER_AUDIT_PERSISTENCE_FAILURE =
  "scheduler_mutation_audit_persistence_failed";

function mutationStateForStatus(status) {
  return status >= 200 && status < 300 ? "committed" : "not_committed";
}

export function finalizeSchedulerMutationResponse({
  audit,
  status,
  body,
  recordAudit,
  recordFailureDiagnostic = () => ({ written: false }),
}) {
  if (!audit || audit.finalized === true || audit.recorded === true) {
    return { status, body };
  }

  const receipt = resolveSchedulerMutationReceipt({
    grant: audit.grant,
    scope: audit.scope,
    method: audit.method,
    path: audit.path,
    status,
    body,
    targetIdentity: audit.targetIdentity,
  });
  audit.finalized = true;
  if (!receipt) return { status, body };

  try {
    recordAudit(receipt);
    audit.recorded = true;
    return {
      status,
      body:
        body && typeof body === "object" && !Array.isArray(body)
          ? { ...body, scheduler_run_audit: receipt }
          : body,
    };
  } catch {
    audit.recorded = false;
    const mutationState = mutationStateForStatus(status);
    let durableFailureRecord = false;
    try {
      durableFailureRecord =
        recordFailureDiagnostic({
          level: "error",
          kind: SCHEDULER_AUDIT_PERSISTENCE_FAILURE,
          response_kind: "host_500",
          audit_persistence: "failed",
          mutation_state: mutationState,
          schedule_id: receipt.schedule_id,
          schedule_run_id: receipt.schedule_run_id,
          agent_id: receipt.agent_id,
          capability_scope: receipt.capability_scope,
          operation: receipt.operation,
          target_identity: receipt.target_identity,
          operation_outcome: receipt.operation_outcome,
          raw_secret_material_exposed: false,
        })?.written === true;
    } catch {
      durableFailureRecord = false;
    }
    return {
      status: 500,
      body: {
        error: "Scheduler mutation audit persistence failed.",
        code: SCHEDULER_AUDIT_PERSISTENCE_FAILURE,
        audit_persistence: "failed",
        mutation_state: mutationState,
        mutation_committed: mutationState === "committed",
        durable_host_failure_recorded: durableFailureRecord,
        operation: receipt.operation,
        target_identity: receipt.target_identity,
        operation_outcome: receipt.operation_outcome,
        schedule_id: receipt.schedule_id,
        schedule_run_id: receipt.schedule_run_id,
        agent_id: receipt.agent_id,
        capability_scope: receipt.capability_scope,
        raw_secret_material_exposed: false,
      },
    };
  }
}
