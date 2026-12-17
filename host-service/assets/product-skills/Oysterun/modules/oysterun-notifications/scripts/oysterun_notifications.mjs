#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const PRODUCT_MODULE = "notifications";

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
const result = spawnSync(cli.command, [...cli.args, PRODUCT_MODULE, ...process.argv.slice(2)], {
  env: process.env,
  stdio: "inherit",
});

if (result.error) {
  console.error(`oysterun ${PRODUCT_MODULE}: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 0);
