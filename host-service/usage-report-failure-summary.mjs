import { appendHostRuntimeDiagnostic } from "./host-runtime-diagnostics.mjs";

const HOUR_MS = 60 * 60 * 1000;
const SUMMARY_FIELDS = Object.freeze([
  "error_code",
  "retry_classification",
  "retry_reason",
  "circuit_state",
  "terminal_disposition",
  "status_code",
]);

function boundedCode(value) {
  if (Number.isInteger(value) && value >= 0) return value;
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : "unspecified";
}

// P616 (Owner 2026-11-20 "OK we can do it"): a WebRTC usage report that keeps failing
// wrote one Host log line and one P482 record per attempt, using up the P482 daily
// budget. Each hour's failures become one summary record per kind of failure (count,
// first and last time, codes only, never request content or credentials), written to
// the Host diagnostics outside the daily budgets, and one Host log line.
export function createUsageReportFailureSummary({
  now = Date.now,
  windowMs = HOUR_MS,
  append = appendHostRuntimeDiagnostic,
  log = (line) => console.log(line),
} = {}) {
  let windowStartedAt = null;
  let groups = new Map();

  const flush = () => {
    if (windowStartedAt === null || groups.size === 0) {
      windowStartedAt = null;
      return 0;
    }
    const windowStart = new Date(windowStartedAt).toISOString();
    const windowEnd = new Date(windowStartedAt + windowMs).toISOString();
    let written = 0;
    for (const group of groups.values()) {
      const context = {
        event_type: "managed_webrtc_usage_report_failed_summary",
        window_started_at: windowStart,
        window_ended_at: windowEnd,
        failure_count: group.count,
        first_failure_at: group.first,
        last_failure_at: group.last,
        ...group.codes,
      };
      append({ level: "warn", kind: "managed_webrtc_usage_report_failed_summary", context });
      log(`[managed-webrtc] ${JSON.stringify(context)}`);
      written += 1;
    }
    windowStartedAt = null;
    groups = new Map();
    return written;
  };

  const record = (event = {}) => {
    const current = now();
    if (windowStartedAt !== null && current - windowStartedAt >= windowMs) flush();
    if (windowStartedAt === null) windowStartedAt = current;
    const codes = Object.fromEntries(
      SUMMARY_FIELDS.filter((field) => event[field] !== undefined && event[field] !== null).map((field) => [
        field,
        boundedCode(event[field]),
      ])
    );
    const key = JSON.stringify(codes);
    const at = new Date(current).toISOString();
    const group = groups.get(key) || { count: 0, first: at, last: at, codes };
    group.count += 1;
    group.last = at;
    groups.set(key, group);
  };

  // A quiet hour still closes the window that has failures.
  const tick = () => {
    if (windowStartedAt !== null && now() - windowStartedAt >= windowMs) flush();
  };

  return { record, flush, tick };
}
