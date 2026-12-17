// P772 recovery prompt (Owner 2026-12-07: "Provide a debug and recover prompt to the user
// To allow user to user tui agent or other provider app to debug"). For the rare lifecycle
// states that still refuse another update, Host restart or reinstall (Oysterun cannot prove
// which process is the Host, the Host identity is wrong, the operation record cannot be read,
// the service stop cannot be proved, or no restore is available after a real restart), the
// page offers this prompt to copy and the terminal refusal names the file that holds it. The
// prompt gives a coding agent the state, the exact refusal, where to look, the supported
// commands and the actions it must not take, and asks it to explain its plan and wait for the
// user's consent before changing anything. It never contains a token, password or credential.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hostStorageArea } from "./storage-layout.mjs";

// Lifecycle states that refuse another update, Host restart or reinstall.
export function lifecycleRecoveryPromptApplies(operation) {
  const status = normalizeString(operation?.status);
  if (status !== "update_recovery_required" && status !== "restart_recovery_required") return false;
  const next = normalizeString(operation?.next_safe_action);
  // A state with a named page action (Go back, Update & Restart) already has its way out.
  return !next || next === "export_diagnostics";
}

export function lifecycleRecoveryPromptPath(configDir, operationId) {
  const safe = String(operationId || "unknown").replace(/[^A-Za-z0-9_-]/g, "-");
  return join(hostStorageArea(configDir, "operations"), `oysterun-recovery-prompt-${safe}.txt`);
}

// P785 row 3a (`stoppedSafely`): the update or restart did not happen and the Host already put everything back,
// but the cause on this machine (disk, memory, Node.js, settings, a deleted Session folder) makes another try fail
// the same way. Same content rules; the state and the "try again" step differ.
export function buildLifecycleRecoveryPrompt({ operation, configDir, stack = null, port = null, refusal = null,
  stoppedSafely = false }) {
  const restart = normalizeString(operation?.status) === "restart_recovery_required" ||
    normalizeString(operation?.transaction_kind) === "restart_only";
  const failure = operation?.root_failure || operation?.diagnostic_summary?.root_failure || operation?.latest_failure || null;
  const reason = redact(normalizeString(refusal) || normalizeString(operation?.recovery_reason) ||
    normalizeString(operation?.error) || normalizeString(failure?.safe_message) || normalizeString(failure?.message) ||
    "The Host could not prove that an automatic recovery is safe.");
  const check = [failure?.stage, failure?.check, failure?.code].filter(Boolean).join(" / ") || "-";
  const logsDir = join(configDir, "logs");
  const commands = [
    "oysterun service:lifecycle-status   (read-only: the operation, its first failure and the next safe action)",
    "oysterun service:logs               (read-only: the last Host log lines)",
    stoppedSafely
      ? restart
        ? "oysterun service:restart           (only after the cause is fixed and I agree: tries the Host restart again)"
        : "oysterun service:update --channel " + (normalizeString(operation?.channel) || "latest") +
          "   (only after the cause is fixed and I agree: tries the update again)"
      : restart
      ? "oysterun service:restart           (continues the unfinished Host restart with its original Session snapshot)"
      : "oysterun service:complete-update / oysterun service:repair / oysterun service:restore\n" +
        "                                     (only the one that service:lifecycle-status names as the next safe action)",
  ];
  return [
    "You are helping me recover my Oysterun Host. Investigate first and change nothing until I agree.",
    "",
    "## State",
    stoppedSafely
      ? `- Oysterun ${restart ? "Host restart" : "update"} did not succeed. The Host put everything back and is running; ` +
        "trying again will fail the same way until the cause on this computer is fixed."
      : `- Oysterun ${restart ? "Host restart" : "update"} needs a manual check; Oysterun refused another update, Host restart or reinstall.`,
    `- Operation: ${normalizeString(operation?.operation_id) || "-"} (status ${normalizeString(operation?.status) || "-"}, ` +
      `version ${normalizeString(operation?.current_version) || "-"}${normalizeString(operation?.target_version) ? ` -> ${operation.target_version}` : ""}).`,
    `- ${stoppedSafely ? "Reason" : "Host refusal"}: ${reason}`,
    `- First failure (stage / check / code): ${redact(check)}`,
    ...(stack ? [`- Stack: ${stack}${port ? `, port ${port}` : ""}.`] : []),
    "",
    "## Where to look",
    `- Host config folder: ${configDir}`,
    `- Host logs: ${logsDir} (or run oysterun service:logs)`,
    `- Lifecycle operation logs: ${hostStorageArea(configDir, "operations")}`,
    `- Lifecycle operation records and receipts: ${hostStorageArea(configDir, "lifecycle")}`,
    "- Diagnostic summary: Host Preferences > Update > Download diagnostic summary (a redacted file).",
    "",
    "## Supported commands",
    ...commands.map((line) => `- ${line}`),
    "",
    "## Do not",
    "- Do not edit any database or SQLite file directly, and do not run sqlite3 on the Host's stores.",
    "- Do not delete or rewrite Host state, operation records, receipts or credential files.",
    "- Do not kill processes by name pattern (pkill/killall); stop only an exact PID you have proved.",
    "- Do not run a bare `npm install -g` of Oysterun or edit its installed package.",
    "- Do not print or copy passwords, tokens or credential file contents.",
    "",
    "## What I need from you",
    "1. Read the status, logs and receipts above and find the cause.",
    "2. Explain the cause and your exact plan (each command and what it changes) BEFORE you act.",
    "3. Act only after I say yes, one step at a time, and re-run oysterun service:lifecycle-status after each step.",
    "",
  ].join("\n");
}

// Saved next to the operation logs with the Host's private mode (600); rewritten only when it changes.
export function writeLifecycleRecoveryPrompt(options) {
  const path = lifecycleRecoveryPromptPath(options.configDir, options.operation?.operation_id);
  const text = buildLifecycleRecoveryPrompt(options);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return { path, text };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { encoding: "utf8", mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
  return { path, text };
}

// The terminal refusal names the saved prompt; empty when the state has its own way out.
export function lifecycleRecoveryPromptRefusalText(options) {
  if (!lifecycleRecoveryPromptApplies(options.operation)) return "";
  const { path } = writeLifecycleRecoveryPrompt(options);
  return ` A recovery prompt for your coding agent (Claude Code, Codex or another) is saved at ${path}; ` +
    "the same prompt is under Host Preferences > Update > Copy recovery prompt.";
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// Refusal texts are already redacted by the Host; this also drops anything shaped like a secret.
function redact(value) {
  return String(value)
    .replace(/(password|token|secret|authorization|cookie)\s*[=:]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b(?:sk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted]");
}
