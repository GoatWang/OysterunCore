function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export const LIFECYCLE_PROGRESS_SCHEMA = "oysterun.lifecycle_progress.v1";

const LIFECYCLE_PROGRESS_STAGES = Object.freeze({
  update: Object.freeze([
    "checking_and_preparing",
    "saving_session_restore_state",
    "installing_new_version",
    "verifying_new_version",
    "restart_countdown",
    "restarting_and_signing_in",
  ]),
  restart: Object.freeze([
    "saving_session_restore_state",
    "restart_countdown",
    "restarting_and_signing_in",
  ]),
});

export function normalizeLifecycleProgress(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const kind = normalizeString(value.kind);
  const stages = LIFECYCLE_PROGRESS_STAGES[kind];
  const currentStep = Number.isInteger(value.current_step)
    ? value.current_step
    : null;
  const status = normalizeString(value.status);
  const stageStartedAt = normalizeString(value.stage_started_at);
  if (
    value.schema !== LIFECYCLE_PROGRESS_SCHEMA ||
    !stages ||
    currentStep === null ||
    currentStep < 1 ||
    currentStep > stages.length ||
    value.total_steps !== stages.length ||
    value.stage !== stages[currentStep - 1] ||
    !["running", "failed", "complete"].includes(status) ||
    !Number.isFinite(Date.parse(stageStartedAt || ""))
  ) {
    return null;
  }
  const failedAt = normalizeString(value.failed_at);
  const completedAt = normalizeString(value.completed_at);
  return {
    schema: LIFECYCLE_PROGRESS_SCHEMA,
    kind,
    current_step: currentStep,
    total_steps: stages.length,
    stage: stages[currentStep - 1],
    status,
    stage_started_at: stageStartedAt,
    failed_at:
      status === "failed" && Number.isFinite(Date.parse(failedAt || ""))
        ? failedAt
        : null,
    completed_at:
      status === "complete" && Number.isFinite(Date.parse(completedAt || ""))
        ? completedAt
        : null,
  };
}

export function createLifecycleProgress(kind, step = 1, at = new Date().toISOString()) {
  const stages = LIFECYCLE_PROGRESS_STAGES[kind];
  if (!stages || !Number.isInteger(step) || step < 1 || step > stages.length) {
    throw new Error("Invalid Host lifecycle progress stage.");
  }
  if (!Number.isFinite(Date.parse(at))) {
    throw new Error("Host lifecycle progress requires a valid stage time.");
  }
  return {
    schema: LIFECYCLE_PROGRESS_SCHEMA,
    kind,
    current_step: step,
    total_steps: stages.length,
    stage: stages[step - 1],
    status: "running",
    stage_started_at: at,
    failed_at: null,
    completed_at: null,
  };
}

export function advanceLifecycleProgress(progress, step, at = new Date().toISOString()) {
  const current = normalizeLifecycleProgress(progress);
  if (!current || current.status !== "running") {
    throw new Error("Host lifecycle progress is not running.");
  }
  if (step < current.current_step) {
    throw new Error("Host lifecycle progress cannot move backwards.");
  }
  if (step === current.current_step) return current;
  return createLifecycleProgress(current.kind, step, at);
}

export function failLifecycleProgress(progress, at = new Date().toISOString()) {
  const current = normalizeLifecycleProgress(progress);
  if (!current) return null;
  if (current.status === "failed") return current;
  if (current.status === "complete") {
    throw new Error("Completed Host lifecycle progress cannot fail.");
  }
  if (!Number.isFinite(Date.parse(at))) {
    throw new Error("Host lifecycle progress requires a valid failure time.");
  }
  return { ...current, status: "failed", failed_at: at, completed_at: null };
}

export function completeLifecycleProgress(progress, at = new Date().toISOString()) {
  const current = normalizeLifecycleProgress(progress);
  if (!current || current.status !== "running") return current;
  if (!Number.isFinite(Date.parse(at))) {
    throw new Error("Host lifecycle progress requires a valid completion time.");
  }
  return {
    ...createLifecycleProgress(current.kind, current.total_steps, current.stage_started_at),
    status: "complete",
    completed_at: at,
  };
}
