function normalized(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function validateSchedulerRunCapabilityGrant({ grant, run, schedule }) {
  const scheduleId = normalized(grant?.schedule_id);
  const runId = normalized(grant?.schedule_run_id);
  const agentId = normalized(grant?.agent_id);
  if (!scheduleId || !runId || !agentId) {
    return { ok: false, reason: "scheduler_run_binding_missing" };
  }
  if (!run) return { ok: false, reason: "scheduler_run_not_found" };
  if (normalized(run.id) !== runId || normalized(run.schedule_id) !== scheduleId) {
    return { ok: false, reason: "scheduler_run_binding_mismatch" };
  }
  const claimedIdentity = run.metadata?.claimed_schedule_identity;
  if (claimedIdentity) {
    if (
      normalized(claimedIdentity.schedule_id) !== scheduleId ||
      normalized(claimedIdentity.agent_id) !== agentId
    ) {
      return { ok: false, reason: "scheduler_run_agent_mismatch" };
    }
  } else {
    if (!schedule) return { ok: false, reason: "scheduler_schedule_not_found" };
    if (normalized(schedule.agent_id) !== agentId) {
      return { ok: false, reason: "scheduler_run_agent_mismatch" };
    }
  }
  if (schedule && normalized(schedule.id) !== scheduleId) {
    return { ok: false, reason: "scheduler_schedule_binding_mismatch" };
  }
  if (schedule && normalized(schedule.agent_id) !== agentId) {
    return { ok: false, reason: "scheduler_run_agent_mismatch" };
  }
  const currentTokenHash = normalized(run.metadata?.mail_capability?.token_hash);
  if (!currentTokenHash) {
    return { ok: false, reason: "scheduler_run_capability_missing" };
  }
  if (currentTokenHash !== grant.token_hash) {
    return { ok: false, reason: "stale_scheduler_run_capability_token" };
  }
  if (run.status !== "claimed" || normalized(run.completed_at)) {
    return { ok: false, reason: "scheduler_run_not_active" };
  }
  return { ok: true, run, schedule: schedule || null };
}
