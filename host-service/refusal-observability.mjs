import { appendHostRuntimeDiagnostic } from "./host-runtime-diagnostics.mjs";

const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_MAX_KEYS = 512;
const DEFAULT_DAILY_RECORD_LIMIT = 1_500;

export const P482_UNAUTHENTICATED_BROWSER_EVENT_TYPES = new Set([
  "session_switch_failed",
  "browser_diagnostic_send_failed",
  "browser_diagnostic_failures_resent",
  "browser_visible_heartbeat",
  "browser_page_frozen",
  "browser_page_resumed",
]);

function boundedPath(value) {
  if (typeof value !== "string") return "/";
  try {
    return new URL(value, "http://oysterun.invalid").pathname.slice(0, 256) || "/";
  } catch {
    return "/";
  }
}

export function classifyObservedRequestTransport(req) {
  return req?.headers?.["x-oysterun-logical-transport"] === "webrtc"
    ? "managed_data_channel"
    : "tunnel";
}

export function refusedRequestRateLimitKey(refusalKind, record) {
  return [
    refusalKind,
    record.request_method,
    record.request_path,
    record.status_code,
    record.transport,
    record.bearer_present ? "bearer" : "no-bearer",
    record.cookie_present ? "cookie" : "no-cookie",
    record.refusal_code || "unspecified",
    record.dashboard_session_valid ? "signed-in" : "anonymous",
  ].join(":");
}

export function buildRefusedRequestRecord(req, statusCode, fields = {}) {
  return {
    request_method: String(req?.method || "UNKNOWN").slice(0, 16),
    request_path: boundedPath(req?.url),
    status_code: statusCode,
    transport: classifyObservedRequestTransport(req),
    bearer_present:
      typeof req?.headers?.authorization === "string" &&
      /^Bearer\s+\S+/i.test(req.headers.authorization),
    cookie_present:
      typeof req?.headers?.cookie === "string" && req.headers.cookie.length > 0,
    ...fields,
  };
}

// P482 correction 2: each source has its own daily budget, so anonymous callers
// of the public URL cannot use up the records of a signed-in page.
export function createRateLimitedRuntimeDiagnostic({
  budget = "default",
  now = Date.now,
  intervalMs = DEFAULT_INTERVAL_MS,
  maxKeys = DEFAULT_MAX_KEYS,
  dailyRecordLimit = DEFAULT_DAILY_RECORD_LIMIT,
  append = appendHostRuntimeDiagnostic,
} = {}) {
  const entries = new Map();
  let dailyState = null;
  return function record(key, payload) {
    const current = now();
    const day = new Date(current).toISOString().slice(0, 10);
    if (!dailyState || dailyState.day !== day) {
      dailyState = { day, written: 0, exhaustionWritten: false, suppressed: 0 };
    }
    const previous = entries.get(key);
    if (previous && current - previous.lastWrittenAt < intervalMs) {
      previous.suppressed += 1;
      return { written: false, rate_limited: true };
    }
    if (dailyState.written >= dailyRecordLimit) {
      dailyState.suppressed += 1;
      if (!dailyState.exhaustionWritten) {
        dailyState.exhaustionWritten = true;
        append({
          level: "warn",
          kind: "p482_daily_diagnostic_budget_exhausted",
          context: {
            budget,
            utc_day: day,
            daily_record_limit: dailyRecordLimit,
            suppressed_count: dailyState.suppressed,
          },
          raw_secret_material_exposed: false,
        });
      }
      return { written: false, daily_budget_exhausted: true };
    }
    if (!previous && entries.size >= maxKeys) {
      const oldestKey = entries.keys().next().value;
      entries.delete(oldestKey);
    }
    const suppressed = previous?.suppressed || 0;
    entries.delete(key);
    entries.set(key, { lastWrittenAt: current, suppressed: 0 });
    dailyState.written += 1;
    return append({
      ...payload,
      rate_limit_interval_ms: intervalMs,
      suppressed_since_previous: suppressed,
      raw_secret_material_exposed: false,
    });
  };
}

// P482 correction 3: refusals of requests that carried a valid dashboard
// session use their own budget, which anonymous callers cannot use up.
export function createRefusalRecorder({
  isSignedIn,
  append = appendHostRuntimeDiagnostic,
  now = Date.now,
  dailyRecordLimit = DEFAULT_DAILY_RECORD_LIMIT,
} = {}) {
  const anonymous = createRateLimitedRuntimeDiagnostic({ budget: "refusals", append, now, dailyRecordLimit });
  const signedIn = createRateLimitedRuntimeDiagnostic({
    budget: "refusals_signed_in",
    append,
    now,
    dailyRecordLimit,
  });
  return function recordRefusedRequest(req, statusCode, refusalKind, fields = {}) {
    if (req) req.oysterunRefusalRecorded = true;
    const sessionValid = Boolean(req && isSignedIn(req));
    const record = buildRefusedRequestRecord(req, statusCode, {
      ...fields,
      dashboard_session_valid: sessionValid,
    });
    return (sessionValid ? signedIn : anonymous)(refusedRequestRateLimitKey(refusalKind, record), {
      level: "warn",
      kind: refusalKind,
      context: record,
    });
  };
}

export function createGlobalWindowBudget({
  now = Date.now,
  windowMs = 60_000,
  limit = 6,
} = {}) {
  let windowStartedAt = 0;
  let accepted = 0;
  let suppressed = 0;
  return function consume() {
    const current = now();
    if (windowStartedAt === 0 || current - windowStartedAt >= windowMs) {
      const suppressedInPreviousWindow = suppressed;
      windowStartedAt = current;
      accepted = 0;
      suppressed = 0;
      if (accepted < limit) {
        accepted += 1;
        return { allowed: true, suppressed_in_previous_window: suppressedInPreviousWindow };
      }
    }
    if (accepted >= limit) {
      suppressed += 1;
      return { allowed: false, suppressed_count: suppressed };
    }
    accepted += 1;
    return { allowed: true, suppressed_in_previous_window: 0 };
  };
}

export function authorizeBrowserDiagnostic({
  dashboardToken,
  eventType,
  consumeUnauthenticatedBudget,
}) {
  if (dashboardToken) return { allowed: true, authenticated: true };
  if (!P482_UNAUTHENTICATED_BROWSER_EVENT_TYPES.has(eventType)) {
    return {
      allowed: false,
      status_code: 401,
      code: "managed_webrtc_owner_auth_required",
    };
  }
  const budget = consumeUnauthenticatedBudget();
  if (!budget.allowed) {
    return {
      allowed: false,
      status_code: 429,
      code: "browser_diagnostic_rate_limited",
      suppressed_count: budget.suppressed_count,
    };
  }
  return { allowed: true, authenticated: false, ...budget };
}
