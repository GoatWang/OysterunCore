#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computePackageTreeSha256 } from "./oysterun_release_receipt_lib.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PACKAGE_ROOT = resolve(scriptDir, "..");

function parseArgs(argv) {
  const result = { packageRoot: DEFAULT_PACKAGE_ROOT, receiptPath: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--package-root") {
      result.packageRoot = resolve(argv[++index] || "");
    } else if (arg === "--receipt") {
      result.receiptPath = resolve(argv[++index] || "");
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return result;
}

export function verifyOysterunReleaseReceipt({
  packageRoot,
  receiptPath = null,
}) {
  const resolvedPackageRoot = resolve(packageRoot);
  const resolvedReceiptPath =
    receiptPath ||
    join(dirname(resolvedPackageRoot), "oysterun-release-receipt.json");
  if (!existsSync(resolvedReceiptPath)) {
    throw new Error(
      `release receipt is missing; run npm run publish:beta:prepare: ${resolvedReceiptPath}`
    );
  }
  const packageJson = JSON.parse(
    readFileSync(join(resolvedPackageRoot, "package.json"), "utf8")
  );
  const receipt = JSON.parse(readFileSync(resolvedReceiptPath, "utf8"));
  if (receipt.schema !== "oysterun.npm_release_receipt.v1") {
    throw new Error(`unsupported release receipt schema: ${receipt.schema}`);
  }
  if (receipt.package_version !== packageJson.version) {
    throw new Error(
      `release receipt version mismatch: expected ${packageJson.version}, got ${receipt.package_version}`
    );
  }
  const tree = computePackageTreeSha256(resolvedPackageRoot);
  if (receipt.package_tree_sha256 !== tree.sha256) {
    throw new Error(
      `release receipt package tree mismatch: expected ${receipt.package_tree_sha256}, got ${tree.sha256}`
    );
  }
  if (receipt.package_tree_file_count !== tree.file_count) {
    throw new Error(
      `release receipt file count mismatch: expected ${receipt.package_tree_file_count}, got ${tree.file_count}`
    );
  }
  const requiredGates = [
    "release_workflow_contract",
    "package_layout",
    "native_runtime",
    "fresh_install",
    "fresh_install_host_cold_start",
    "health",
    "pack_dry_run",
  ];
  const failedGates = requiredGates.filter(
    (gate) => receipt.gates?.[gate] !== "passed"
  );
  if (failedGates.length > 0) {
    throw new Error(`release receipt gates are incomplete: ${failedGates.join(", ")}`);
  }
  return {
    status: "ok",
    package_version: packageJson.version,
    package_tree_sha256: tree.sha256,
    package_tree_file_count: tree.file_count,
    release_receipt: resolvedReceiptPath,
  };
}

try {
  const result = verifyOysterunReleaseReceipt(
    parseArgs(process.argv.slice(2))
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(
    `[oysterun-release-receipt] ${error?.message || String(error)}\n`
  );
  process.exitCode = 1;
}
