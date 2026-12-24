const PROVIDER_USER_LABELS = Object.freeze({
  claude: "Claude Code",
  codex: "Codex",
  xai: "Grok",
  agy: "Antigravity (agy)",
  opencode: "OpenCode",
});

const PROVIDER_SIGNIN_HINTS = Object.freeze({
  claude: "Run `claude /login` in Host Terminal",
  codex: "Run `codex login` in Host Terminal",
  xai: "Run `grok login` in Host Terminal",
  agy: "Run `agy` in a terminal on this Host to sign in",
  opencode: "Run `opencode auth login` in a terminal on this Host",
});

const CLEANUP_DIAGNOSTIC_PATTERNS = [
  /model\s+discovery\s+process\s+cleanup[^\n.;]*/gi,
  /process\s+cleanup[^\n.;]*/gi,
  /owned\s+descendant\s+absence\s+is\s+not\s+confirmed/gi,
  /detached_descendants_unprovable/gi,
  /model_discovery_cleanup_failed/gi,
  /model\s+discovery\s+cleanup\s+cannot\s+prove\s+complete\s+descendant\s+absence/gi,
];

const MAX_PROVIDER_ERROR_LENGTH = 500;

const SECRET_KEY_NAMES =
  "(?:authorization|bearer|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|auth[_-]?token|token|password|passwd|credential|secret|api[_-]?key|client[_-]?secret|private[_-]?key)";

const SECRET_QUERY_PARAM_PATTERN = new RegExp(
  `([?&]${SECRET_KEY_NAMES}=)[^&#\\s]+`,
  "gi"
);

const QUOTED_OR_UNQUOTED_SECRET_VALUE =
  '(?:"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|(?:Bearer\\s+)?[^\\s\'",;)}\\]]+)';

const SECRET_KEY_VALUE_PATTERN = new RegExp(
  `(["']?\\b${SECRET_KEY_NAMES}\\b["']?\\s*[=:]\\s*)${QUOTED_OR_UNQUOTED_SECRET_VALUE}`,
  "gi"
);

function providerUserLabel(providerId) {
  return PROVIDER_USER_LABELS[providerId] || String(providerId || "Provider");
}

function providerSignInHint(providerId) {
  return PROVIDER_SIGNIN_HINTS[providerId] || "Check provider sign-in in Host Terminal";
}

function truncateBounded(text, maxLength = MAX_PROVIDER_ERROR_LENGTH) {
  const str = String(text || "");
  return str.length > maxLength ? `${str.slice(0, maxLength)}...` : str;
}

function sanitizeSafeHttpUrl(rawUrl) {
  return String(rawUrl)
    .replace(/(https?:\/\/)([^/\s@:]+:[^/\s@]+@)/gi, "$1<redacted>@")
    .replace(SECRET_QUERY_PARAM_PATTERN, "$1<redacted>");
}

/**
 * Redact quoted, JSON, and unquoted secrets plus filesystem paths from raw
 * provider error/diagnostic text. Preserves safe actionable backticked slash
 * commands (e.g. `claude /login`) and safe http(s) URLs (with userinfo/secret
 * query params redacted) idempotently across repeated formatting passes.
 */
export function redactSensitiveProviderErrorText(rawText) {
  const text = String(rawText || "");
  if (!text) return "";

  // 1. Redact all quoted, JSON, and unquoted credentials/secrets first.
  let redacted = text
    .replace(SECRET_KEY_VALUE_PATTERN, "$1<redacted>")
    .replace(
      /\bBearer\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z0-9._~+/=-]{6,})/gi,
      "Bearer <redacted>"
    )
    .replace(
      /\b(?:sk|pk|xai|ghp|gho|ghu|ghs|glpat|oyr|ant|anthropic)[-_][A-Za-z0-9._-]{6,}/gi,
      "<redacted>"
    );

  // 2. Protect safe backticked slash commands (e.g., `claude /login`) and safe
  //    http(s) URLs before path redaction so repeated passes never corrupt them.
  const preserved = [];
  const stash = (value) => {
    const idx = preserved.length;
    preserved.push(value);
    return `__OYSTERUN_SAFE_TOKEN_${idx}__`;
  };

  redacted = redacted.replace(
    /`[a-z0-9._-]+(?:\s+[a-z0-9._/-]+)*\s+\/[a-z0-9._-]+`/gi,
    (match) => stash(match)
  );
  redacted = redacted.replace(
    /\bhttps?:\/\/[^\s'"<>()[\]{}]+/gi,
    (match) => {
      const trailing = match.match(/[.,;:!?)]+$/)?.[0] || "";
      const core = trailing ? match.slice(0, -trailing.length) : match;
      return `${stash(sanitizeSafeHttpUrl(core))}${trailing}`;
    }
  );

  // 3. Redact file:// URLs, Windows paths, and Unix absolute paths (including quoted paths).
  redacted = redacted
    .replace(/\bfile:\/\/[^\s'",;)}\]`]+/gi, "<path_redacted>")
    .replace(/\b[A-Za-z]:\\[^\s'",;)}\]`]+/g, "<path_redacted>")
    .replace(/(?:\/[^\s'",;)}\]`]+)+/g, "<path_redacted>");

  // 4. Restore protected safe commands and sanitized URLs.
  redacted = redacted.replace(/__OYSTERUN_SAFE_TOKEN_(\d+)__/g, (_m, idx) => {
    return preserved[Number(idx)] ?? "";
  });

  return redacted;
}

export function stripProcessCleanupDiagnostics(rawText) {
  let text = String(rawText || "");
  for (const pattern of CLEANUP_DIAGNOSTIC_PATTERNS) {
    text = text.replace(pattern, "");
  }
  return text
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s:.;,-]+|[\s:;-]+$/g, "")
    .trim();
}

function looksLikeUntrustedOrUnactionableNoise(text) {
  const value = String(text || "").trim();
  if (!value) return true;
  if (
    /\bat\s+\S+\s*\((?:file:)?(?:\/\/)?<path_redacted>/i.test(value) ||
    /\bfile:(?:\/\/)?<path_redacted>/i.test(value)
  ) {
    return true;
  }
  // Structured JSON / object dumps containing secrets or paths should map to known safe guidance.
  if (/\{[^}]*(?:<redacted>|<path_redacted>|"[^"]+"\s*:)[^}]*\}/.test(value)) {
    return true;
  }
  const strippedPlaceholders = value
    .replace(/<(?:redacted|path_redacted)>/g, "")
    .replace(
      /\b(?:authorization|bearer|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|auth[_-]?token|token|password|passwd|credential|secret|api[_-]?key|client[_-]?secret|private[_-]?key|command|path)\s*[=:]\s*/gi,
      ""
    )
    .replace(/[\s:.;,()[\]{}"'-]+/g, "");
  return strippedPlaceholders.length === 0;
}

export function sanitizeProviderUserReason(rawReason, providerId = null) {
  const cleaned = stripProcessCleanupDiagnostics(rawReason);
  if (!cleaned) return null;
  if (cleaned === "provider_unavailable") return "provider_unavailable";
  if (cleaned === "refresh_already_running") return "refresh_already_running";
  return formatProviderDiscoveryUserError(providerId, cleaned);
}

export function formatProviderDiscoveryUserError(providerId, errorOrMessage) {
  const label = providerUserLabel(providerId);
  const signInHint = providerSignInHint(providerId);
  const code =
    errorOrMessage && typeof errorOrMessage === "object"
      ? String(errorOrMessage.code || "").trim()
      : "";
  const rawMessage =
    errorOrMessage && typeof errorOrMessage === "object"
      ? String(errorOrMessage.message || "")
      : String(errorOrMessage || "");
  const stripped = stripProcessCleanupDiagnostics(rawMessage);
  const cleaned = redactSensitiveProviderErrorText(stripped);

  // Preserve already-clear actionable messages (e.g., version update required or explicit sign-in guidance),
  // with any embedded secrets or filesystem paths already redacted and safe commands/URLs preserved.
  if (
    code === "agy_update_required" ||
    code === "grok_update_required" ||
    code === "opencode_authentication_required" ||
    /too old for Oysterun|Update it to|is not signed in to any provider|couldn't load its model list right now|is not signed in on this Host|CLI is not available on this Host|model check timed out/i.test(
      cleaned
    )
  ) {
    return truncateBounded(cleaned || `${label} needs attention before loading models.`);
  }

  // Actionable auth/sign-in failures across all 5 providers.
  if (
    /authentication_required|auth_required|not_authenticated|unauthorized/i.test(code) ||
    /\b(not logged in|not signed in|sign in required|authentication required|unauthorized|401)\b/i.test(cleaned)
  ) {
    return `${label} is not signed in on this Host. ${signInHint}, then retry.`;
  }

  // Command unavailable / missing CLI.
  if (
    /command_unavailable|provider_unavailable|ENOENT/i.test(code) ||
    /\b(command is not configured|could not be resolved|not installed|ENOENT)\b/i.test(cleaned)
  ) {
    return `${label} CLI is not available on this Host. Install or configure ${label}, then retry.`;
  }

  // Timeouts (preserve explicit custom timeout wording when not raw ACP jargon).
  if (
    /timeout|ETIMEDOUT/i.test(code) &&
    !/fixture/i.test(cleaned)
  ) {
    return `${label} model check timed out. ${signInHint} if needed, then retry.`;
  }

  // Raw ACP / app-server exit or protocol crashes -> plain actionable language.
  if (
    /\b(ACP exited|app-server exited|json-?rpc|stderr:|spawn .* failed|exited unexpectedly|closed before|process exited with code)\b/i.test(cleaned)
  ) {
    return `${label} couldn't load its model list right now. ${signInHint} or verify the CLI works in Host Terminal, then retry.`;
  }

  if (cleaned && !looksLikeUntrustedOrUnactionableNoise(cleaned)) {
    return truncateBounded(cleaned);
  }

  return `${label} couldn't load its model list right now. ${signInHint}, then retry.`;
}

export function formatProviderAuthUnknownUserMessage(providerId, error) {
  const label = providerUserLabel(providerId);
  const signInHint = providerSignInHint(providerId);
  const timedOut =
    Boolean(error?.killed) ||
    error?.code === "ETIMEDOUT" ||
    /timed out|timeout/i.test(String(error?.message || ""));
  if (timedOut) {
    return `Could not determine ${label} sign-in state (check timed out). ${signInHint}, then try again.`;
  }
  return `Could not determine ${label} sign-in state. ${signInHint}, then try again.`;
}
