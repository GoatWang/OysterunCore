// P758: `$OYSTERUN_CLI_BIN` is the Oysterun CLI that Sessions and Scheduler runs
// call. bin/oysterun.mjs starts with `#!/usr/bin/env node`, so run directly it
// would take whatever node comes first on the user's Session PATH. The Host
// therefore writes a small launcher that always runs it with Oysterun's own
// Node, the one running this Host.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, isAbsolute, join, resolve } from "path";
import { fileURLToPath } from "url";
import { getConfigDir } from "./config.mjs";
import { hostStorageArea } from "./storage-layout.mjs";

export const OYSTERUN_CLI_LAUNCHER_NAME = "oysterun-cli";
export const OYSTERUN_PRODUCT_CLI_MODULE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "bin",
  "oysterun.mjs"
);

function shellQuote(value) {
  return `'${String(value).replace(/'/gu, `'\\''`)}'`;
}

export function renderOysterunCliLauncher({ nodeBin, cliModule }) {
  for (const [label, value] of Object.entries({ nodeBin, cliModule })) {
    if (typeof value !== "string" || !isAbsolute(value) || /[\0\r\n]/u.test(value)) {
      throw new Error(`Oysterun CLI launcher ${label} must be an absolute path`);
    }
  }
  return [
    "#!/bin/sh",
    "# Written by the Oysterun Host: runs the Oysterun CLI with Oysterun's own Node.",
    `exec ${shellQuote(nodeBin)} ${shellQuote(cliModule)} "$@"`,
    "",
  ].join("\n");
}

// Idempotent: rewrites the file only when its content differs, atomically.
export function ensureOysterunCliLauncher({ runtimeDir, cliModule, nodeBin = process.execPath }) {
  if (typeof runtimeDir !== "string" || !isAbsolute(runtimeDir)) {
    throw new Error("Oysterun CLI launcher runtimeDir must be an absolute path");
  }
  const content = renderOysterunCliLauncher({ nodeBin, cliModule });
  const launcherPath = join(runtimeDir, OYSTERUN_CLI_LAUNCHER_NAME);
  let existing = null;
  try {
    existing = readFileSync(launcherPath, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (existing !== content) {
    mkdirSync(dirname(launcherPath), { recursive: true });
    const temporaryPath = `${launcherPath}.${process.pid}.tmp`;
    writeFileSync(temporaryPath, content, { mode: 0o755 });
    chmodSync(temporaryPath, 0o755);
    renameSync(temporaryPath, launcherPath);
  } else {
    chmodSync(launcherPath, 0o755);
  }
  return launcherPath;
}

// The launcher of this Host: in its runtime folder, for its own bin/oysterun.mjs.
export function ensureHostOysterunCliLauncher({ configDir = getConfigDir() } = {}) {
  if (!existsSync(OYSTERUN_PRODUCT_CLI_MODULE)) {
    throw new Error(`Oysterun product CLI bin is required: ${OYSTERUN_PRODUCT_CLI_MODULE}`);
  }
  return ensureOysterunCliLauncher({
    runtimeDir: hostStorageArea(configDir, "runtime"),
    cliModule: OYSTERUN_PRODUCT_CLI_MODULE,
  });
}
