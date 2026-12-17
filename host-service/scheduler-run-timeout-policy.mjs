export const DEFAULT_SCHEDULER_RUN_TIMEOUT_SECONDS = 60 * 60;
export const MIN_SCHEDULER_RUN_TIMEOUT_SECONDS = 60;
export const MAX_SCHEDULER_RUN_TIMEOUT_SECONDS = 24 * 60 * 60;

function contractError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function normalizeSchedulerRunTimeoutSeconds(
  value,
  { fieldName = "run_timeout_seconds" } = {}
) {
  if (!Number.isInteger(value)) {
    throw contractError(
      "scheduler_run_timeout_invalid",
      `${fieldName} must be a whole number of seconds`
    );
  }
  if (
    value < MIN_SCHEDULER_RUN_TIMEOUT_SECONDS ||
    value > MAX_SCHEDULER_RUN_TIMEOUT_SECONDS
  ) {
    throw contractError(
      "scheduler_run_timeout_out_of_range",
      `${fieldName} must be between ${MIN_SCHEDULER_RUN_TIMEOUT_SECONDS} and ${MAX_SCHEDULER_RUN_TIMEOUT_SECONDS} seconds`
    );
  }
  return value;
}

export function resolveSchedulerRunTimeout(
  value,
  { present = value !== undefined, source = null } = {}
) {
  if (!present) {
    return {
      seconds: DEFAULT_SCHEDULER_RUN_TIMEOUT_SECONDS,
      source: source || "default_missing",
      explicit: false,
    };
  }
  const seconds = normalizeSchedulerRunTimeoutSeconds(value);
  const normalizedSource = ["default", "default_missing"].includes(source)
    ? source
    : "explicit";
  return {
    seconds,
    source: normalizedSource,
    explicit: normalizedSource === "explicit",
  };
}

export function parseSchedulerRunTimeoutDuration(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw contractError(
      "scheduler_run_timeout_invalid",
      "--run-timeout requires a finite duration such as 15m, 2h, or 3600s"
    );
  }
  const normalized = value.trim().toLowerCase();
  if (["unlimited", "none", "infinite", "infinity", "no-limit"].includes(normalized)) {
    throw contractError(
      "scheduler_run_timeout_unlimited_forbidden",
      "Scheduler run timeout must be finite; unlimited is not supported"
    );
  }
  const match = normalized.match(/^([0-9]+)(s|m|h)$/);
  if (!match) {
    throw contractError(
      "scheduler_run_timeout_invalid",
      "--run-timeout must be a whole-number duration using s, m, or h"
    );
  }
  const amount = Number(match[1]);
  const multiplier = match[2] === "h" ? 3600 : match[2] === "m" ? 60 : 1;
  return normalizeSchedulerRunTimeoutSeconds(amount * multiplier, {
    fieldName: "--run-timeout",
  });
}

export function schedulerRunTimeoutMilliseconds(value, options = {}) {
  return resolveSchedulerRunTimeout(value, options).seconds * 1000;
}
