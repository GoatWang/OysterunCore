// P297: classify one Claude ACP model probe failure at the single-model boundary.
// Recognition (rules) is separate from handling (policy): a new error class is
// one more rule, not a change to the discovery loop. Only an explicit
// model-local rejection is excludable; authentication, transport, rate-limit
// and unknown failures stop the discovery.

const MAX_DETAIL_LENGTH = 300;

export const CLAUDE_MODEL_PROBE_CATEGORIES = Object.freeze({
  MODEL_LOCAL_UNAVAILABLE: "model_local_unavailable",
  PROVIDER_AUTH: "provider_auth",
  TRANSPORT: "transport",
  RATE_LIMIT: "rate_limit",
  UNKNOWN: "unknown",
});

// Handling policy per category. Only model_local_unavailable excludes the model.
export const CLAUDE_MODEL_PROBE_POLICY = Object.freeze({
  model_local_unavailable: "exclude_model",
  provider_auth: "stop_discovery",
  transport: "stop_discovery",
  rate_limit: "stop_discovery",
  unknown: "stop_discovery",
});

const TRANSPORT_ERROR_CODES = new Set([
  "claude_acp_discovery_timeout",
  "claude_acp_runner_exit",
  "claude_acp_runner_error",
  "claude_acp_runner_malformed_json",
  "claude_acp_runner_stdin_unavailable",
]);

// Ordered rules; the first match wins. `match` receives
// { code, rpcCode, message, details, text } where text = message + details.
export const CLAUDE_MODEL_PROBE_RULES = Object.freeze([
  Object.freeze({
    id: "usage_credits_required",
    category: CLAUDE_MODEL_PROBE_CATEGORIES.MODEL_LOCAL_UNAVAILABLE,
    // The provider states that this exact model needs credits AND that the
    // active model did not change. Neither phrase alone is enough.
    match: ({ code, details }) =>
      code === "claude_acp_runner_rpc_error" &&
      /usage credits are required/i.test(details) &&
      /\bmodel not changed\b/i.test(details),
  }),
  Object.freeze({
    id: "transport_failure",
    category: CLAUDE_MODEL_PROBE_CATEGORIES.TRANSPORT,
    match: ({ code, text }) =>
      TRANSPORT_ERROR_CODES.has(code) ||
      /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|network error|fetch failed)\b/i.test(text),
  }),
  Object.freeze({
    id: "authentication_failure",
    category: CLAUDE_MODEL_PROBE_CATEGORIES.PROVIDER_AUTH,
    match: ({ text }) =>
      /\b(401|403)\b|authentication|unauthori[sz]ed|forbidden|invalid api key|not logged in|please run \/login|oauth token|credentials? (?:expired|invalid)/i.test(text),
  }),
  Object.freeze({
    id: "rate_limited",
    category: CLAUDE_MODEL_PROBE_CATEGORIES.RATE_LIMIT,
    match: ({ text }) => /\b(429|529)\b|rate.?limit|overloaded|too many requests/i.test(text),
  }),
]);

export function sanitizeProviderErrorText(value) {
  if (typeof value !== "string" || !value) return "";
  return value
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "<redacted>")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <redacted>")
    .replace(/\b(token|password|credential|secret|api[_-]?key|authorization)(\s*[=:]\s*)[^\s,;]+/gi, "$1$2<redacted>")
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, "<redacted>")
    .replace(/(?:\/[^\s'",;:]+){2,}/g, "<path_redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DETAIL_LENGTH);
}

export function classifyClaudeModelProbeError(error, rules = CLAUDE_MODEL_PROBE_RULES) {
  const code = typeof error?.code === "string" ? error.code : null;
  const rpcCode = error?.details?.rpc_code ?? null;
  const message = sanitizeProviderErrorText(String(error?.details?.rpc_message || error?.message || ""));
  const details = sanitizeProviderErrorText(String(error?.details?.rpc_details || ""));
  const input = { code, rpcCode, message, details, text: `${message} ${details}` };
  const rule = rules.find((candidate) => candidate.match(input));
  const category = rule ? rule.category : CLAUDE_MODEL_PROBE_CATEGORIES.UNKNOWN;
  return {
    category,
    rule: rule ? rule.id : null,
    action: CLAUDE_MODEL_PROBE_POLICY[category] || "stop_discovery",
    error_code: code,
    rpc_code: rpcCode,
    message,
    details,
  };
}
