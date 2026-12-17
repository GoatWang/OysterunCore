#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const PRODUCT_MODULE = "telegram";

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function hasCliDashboardTokenArg(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--token" || arg.startsWith("--token=")) return true;
  }
  return false;
}

function hasLiveSessionRuntimeCapabilityEnv(env = process.env) {
  return Boolean(
    normalizeString(env.OYSTERUN_HOST_ORIGIN) &&
      (normalizeString(env.OYSTERUN_CAPABILITY_TOKEN) ||
        normalizeString(env.OYSTERUN_MAIL_WRITE_TOKEN)) &&
      normalizeString(env.OYSTERUN_SESSION_ID)
  );
}

function shouldUseCurrentSessionTelegram(argv, env = process.env) {
  const action = normalizeString(argv[0]);
  const explicitDashboardAuth =
    hasCliDashboardTokenArg(argv) || normalizeString(env.OYSTERUN_DASHBOARD_TOKEN);
  return (
    action === "status" &&
    hasLiveSessionRuntimeCapabilityEnv(env) &&
    !explicitDashboardAuth
  );
}

function resolveProductArgs(argv = process.argv.slice(2), env = process.env) {
  if (shouldUseCurrentSessionTelegram(argv, env)) {
    return ["sessions", "telegram", "get", ...argv.slice(1)];
  }
  return [PRODUCT_MODULE, ...argv];
}

// The Host gives every Session the path of its own CLI. Without it this
// helper stops instead of running another installed `oysterun`.
function resolveCli() {
  const explicit = process.env.OYSTERUN_CLI_BIN?.trim();
  if (!explicit) {
    console.error(
      `oysterun ${PRODUCT_MODULE}: OYSTERUN_CLI_BIN is not set. Run this helper inside an Oysterun Session, or set OYSTERUN_CLI_BIN to the Oysterun CLI.`
    );
    process.exit(1);
  }
  return explicit.endsWith(".mjs")
    ? { command: process.execPath, args: [explicit] }
    : { command: explicit, args: [] };
}

const cli = resolveCli();
const result = spawnSync(cli.command, [...cli.args, ...resolveProductArgs()], {
  env: process.env,
  stdio: "inherit",
});

if (result.error) {
  console.error(`oysterun ${PRODUCT_MODULE}: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 0);
