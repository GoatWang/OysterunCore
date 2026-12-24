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

function providerUserLabel(providerId) {
  return PROVIDER_USER_LABELS[providerId] || String(providerId || "Provider");
}

function providerSignInHint(providerId) {
  return PROVIDER_SIGNIN_HINTS[providerId] || "Check provider sign-in in Host Terminal";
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
  const cleaned = stripProcessCleanupDiagnostics(rawMessage);

  // Preserve already-clear actionable messages (e.g., version update required or explicit sign-in guidance).
  if (
    code === "agy_update_required" ||
    code === "grok_update_required" ||
    code === "opencode_authentication_required" ||
    /too old for Oysterun|Update it to|is not signed in to any provider/i.test(cleaned)
  ) {
    return cleaned || `${label} needs attention before loading models.`;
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

  if (cleaned) {
    return cleaned;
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
