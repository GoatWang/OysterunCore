import { readFileSync } from "node:fs";

const STABLE_ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const POLICY = Object.freeze(
  JSON.parse(
    readFileSync(
      new URL("./retry-policy.json", import.meta.url),
      "utf8"
    )
  )
);

if (
  POLICY.schema !== "oysterun.connectivity.retry_policy.v1" ||
  !Number.isInteger(POLICY.max_attempts) ||
  !Number.isInteger(POLICY.max_elapsed_ms)
) {
  throw new Error("Connectivity retry policy is invalid");
}

export const CLOUD_RETRY_POLICY = POLICY;

export function boundedCloudErrorCode(value, fallback = "unknown") {
  const candidate = typeof value === "string" ? value.trim().toLowerCase() : "";
  return STABLE_ERROR_CODE.test(candidate) ? candidate : fallback;
}

export function classifyCloudRetry(error) {
  const status = Number(error?.status);
  if (!Number.isInteger(status)) {
    return { retryable: true, reason: "network_failure" };
  }
  if (status === 408) return { retryable: true, reason: "request_timeout" };
  if (status === 429) return { retryable: true, reason: "rate_limited" };
  if (
    status >= POLICY.retryable_http_status_range.min &&
    status <= POLICY.retryable_http_status_range.max
  ) {
    return { retryable: true, reason: "server_failure" };
  }
  return { retryable: false, reason: "request_rejected" };
}

export function retryDelayMs({ attempt, retryAfter, random = Math.random }) {
  const parsedRetryAfter =
    typeof retryAfter === "string" && retryAfter.trim() !== ""
      ? Number(retryAfter)
      : Number.NaN;
  if (Number.isFinite(parsedRetryAfter) && parsedRetryAfter >= 0) {
    return Math.min(POLICY.max_delay_ms, Math.floor(parsedRetryAfter * 1000));
  }
  const ceiling = Math.min(
    POLICY.max_delay_ms,
    POLICY.base_delay_ms * 2 ** Math.max(0, attempt - 1)
  );
  return Math.floor(Math.max(0, Math.min(1, random())) * ceiling);
}
