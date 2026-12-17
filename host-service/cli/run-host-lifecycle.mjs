#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bootAutostartMessage, bootAutostartStatus } from "../linux-boot-autostart.mjs";
import {
  LOCAL_SERVICE_CONTROL_HEADER,
  readLocalServiceControlToken,
} from "../service-control-token.mjs";

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseArgs(argv) {
  const args = {
    action: "run",
    kind: null,
    channel: null,
    hostUrl: normalizeString(process.env.OYSTERUN_LIFECYCLE_HOST_URL),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--action") args.action = argv[++index] || null;
    else if (arg === "--kind") args.kind = argv[++index] || null;
    else if (arg === "--channel") args.channel = argv[++index] || null;
    else if (arg === "--host-url") args.hostUrl = argv[++index] || null;
    else throw new Error(`unknown lifecycle request argument: ${arg}`);
  }
  if (!new Set(["run", "status", "reconcile", "check"]).has(args.action)) {
    throw new Error("--action must be run, status, reconcile, or check");
  }
  if (
    args.action === "run" &&
    !new Set([
      "restart_only",
      "update_latest_and_restart",
      "update_beta_and_restart",
      "complete_update_and_restart",
      "repair_and_restart",
      "restore_and_restart",
    ]).has(args.kind)
  ) {
    throw new Error("--kind is required for a lifecycle run");
  }
  return args;
}

async function readResponse(response) {
  const raw = await response.text();
  let payload = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(payload?.error || raw || `HTTP ${response.status}`);
    error.code = payload?.code || null;
    error.helpUrl = payload?.help_url || null;
    throw error;
  }
  return payload || {};
}

function printBoundedStatus(payload, bootAutostart = bootAutostartStatus()) {
  const operation = payload.update_operation || payload.operation || {};
  const fields = {
    status: payload.status || operation.status || "unknown",
    operation_status:
      operation.status || payload.operation_status || null,
    operation_id: operation.operation_id || payload.operation_id || null,
    transaction_kind:
      operation.transaction_kind || payload.transaction_kind || null,
    phase: operation.phase || payload.phase || null,
    running: operation.running === true,
    blocking: operation.blocking === true,
    current_version: payload.current_version || null,
    target_version: operation.target_version || payload.target_version || null,
    recovery_boundary:
      payload.recovery_boundary || operation.recovery_boundary || null,
    failed_stage: operation.root_failure?.stage || null,
    failed_check: operation.root_failure?.check || null,
    failure_code: operation.root_failure?.code || null,
    safe_message: operation.root_failure?.safe_message || null,
    restart_attempted: operation.restart_attempted === true,
    rollback_result: operation.rollback_result || null,
    recovery_result: operation.recovery_result || null,
    cleanup_result: operation.cleanup_result || null,
    next_safe_action:
      payload.recovery_plan?.user_action?.kind || operation.next_safe_action || null,
    // P494: Linux start-at-boot item state; absent on macOS (launchd).
    // P494-B: the same sentence Setup shows, with the exact linger command.
    ...(bootAutostart ? { boot_autostart: bootAutostart, boot_autostart_message: bootAutostartMessage(bootAutostart) } : {}),
    secret_fields_redacted: true,
  };
  process.stdout.write(`${JSON.stringify(fields, null, 2)}\n`);
}

// Same text as the Host Preferences Update card for a failure before restart,
// built only from the operation's redacted root-failure fields.
export function formatPreRestartFailure(operation, notBefore = 0) {
  const failure = operation?.root_failure;
  if (!failure?.check || !failure?.safe_message || operation.restart_attempted !== false) return null;
  if (!(Date.parse(failure.observed_at || failure.at || "") >= notBefore)) return null;
  return `Failed check: ${failure.check} (stage: ${failure.stage || "lifecycle"}). ${failure.safe_message} Host restart was not attempted.`;
}

function assertLoopbackHostUrl(value) {
  const parsed = new URL(value);
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("lifecycle Host URL must be an uncredentialed loopback HTTP origin");
  }
  return parsed.origin;
}

// P772 (Owner 2026-12-07): a plain terminal `oysterun service:restart` asks the running Host
// the same Session-folder question as Restart Host before anything stops. Only that refusal
// stops the restart (exit 3); a Host that cannot answer is restarted as before.
async function restartCheck({ configDir, loopbackHostUrl }) {
  let response;
  try {
    const token = readLocalServiceControlToken({ configDir }).token;
    response = await fetch(`${loopbackHostUrl}/admin/restart-check`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", [LOCAL_SERVICE_CONTROL_HEADER]: token },
      body: "{}",
    });
  } catch (error) {
    process.stderr.write(`[oysterun-lifecycle] Session folder check unavailable (${error.message}); restarting as before.\n`);
    return;
  }
  if (response.ok) return;
  let payload = null;
  try { payload = JSON.parse(await response.text()); } catch { payload = null; }
  if (payload?.code === "p233_agent_folder_missing") {
    const error = new Error(`Host restart refused; nothing was changed: ${payload.error}.`);
    error.exitCode = 3;
    throw error;
  }
  process.stderr.write(`[oysterun-lifecycle] Session folder check unavailable (HTTP ${response.status}); restarting as before.\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const configDir = normalizeString(process.env.OYSTERUN_CONFIG_DIR);
  const port = normalizeString(process.env.OYSTERUN_PORT);
  if (!configDir) throw new Error("OYSTERUN_CONFIG_DIR is required");
  const hostUrl = normalizeString(args.hostUrl) ||
    (port ? `http://127.0.0.1:${port}` : null);
  if (!hostUrl) throw new Error("OYSTERUN_PORT or --host-url is required");
  const loopbackHostUrl = assertLoopbackHostUrl(hostUrl);
  if (args.action === "check") return restartCheck({ configDir, loopbackHostUrl });
  const token = readLocalServiceControlToken({ configDir }).token;
  const requestedAt = Date.now() - 1000;
  const endpoint =
    args.action === "run"
      ? "/admin/lifecycle-run"
      : args.action === "reconcile"
        ? "/admin/update-reconcile"
        : "/admin/lifecycle-status";
  const response = await fetch(`${loopbackHostUrl}${endpoint}`, {
    method: args.action === "status" ? "GET" : "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      [LOCAL_SERVICE_CONTROL_HEADER]: token,
    },
    body:
      args.action === "status"
        ? undefined
        : JSON.stringify({
            kind: args.kind,
            channel: args.channel,
            source: "terminal",
          }),
  });
  try {
    printBoundedStatus(await readResponse(response));
  } catch (error) {
    if (args.action === "run") {
      const status = await fetch(`${loopbackHostUrl}/admin/lifecycle-status`, {
        headers: { Accept: "application/json", [LOCAL_SERVICE_CONTROL_HEADER]: token },
      }).then((reply) => (reply.ok ? reply.json() : null)).catch(() => null);
      const line = formatPreRestartFailure(status?.update_operation, requestedAt);
      if (line) process.stdout.write(`${line}\n`);
    }
    throw error;
  }
}

// Imported by tests for formatPreRestartFailure; run only as the entry point.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main().catch((error) => {
  process.stderr.write(`[oysterun-lifecycle] ${error.message}\n`);
  if (error.helpUrl) process.stderr.write(`[oysterun-lifecycle] Add Linux swap: ${error.helpUrl}\n`);
  process.exitCode = error.exitCode || 1;
});
