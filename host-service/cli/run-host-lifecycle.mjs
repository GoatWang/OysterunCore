#!/usr/bin/env node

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
  if (!new Set(["run", "status", "reconcile"]).has(args.action)) {
    throw new Error("--action must be run, status, or reconcile");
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
    throw new Error(payload?.error || raw || `HTTP ${response.status}`);
  }
  return payload || {};
}

function printBoundedStatus(payload) {
  const operation = payload.update_operation || payload.operation || {};
  const fields = {
    status: payload.status || operation.status || "unknown",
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
    secret_fields_redacted: true,
  };
  process.stdout.write(`${JSON.stringify(fields, null, 2)}\n`);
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const configDir = normalizeString(process.env.OYSTERUN_CONFIG_DIR);
  const port = normalizeString(process.env.OYSTERUN_PORT);
  if (!configDir) throw new Error("OYSTERUN_CONFIG_DIR is required");
  const hostUrl = normalizeString(args.hostUrl) ||
    (port ? `http://127.0.0.1:${port}` : null);
  if (!hostUrl) throw new Error("OYSTERUN_PORT or --host-url is required");
  const loopbackHostUrl = assertLoopbackHostUrl(hostUrl);
  const token = readLocalServiceControlToken({ configDir }).token;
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
  printBoundedStatus(await readResponse(response));
}

main().catch((error) => {
  process.stderr.write(`[oysterun-lifecycle] ${error.message}\n`);
  process.exitCode = 1;
});
