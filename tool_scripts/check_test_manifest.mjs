#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const manifestPath = join(packageRoot, "tool_scripts", "test_manifest.json");
const allowedTiers = new Set(["landing", "release", "manual"]);
const executableExtensions = new Set([".mjs", ".js", ".cjs", ".ts", ".tsx", ".py", ".sh"]);
const ignoredDirectories = new Set([".git", "node_modules", ".next", "dist", "build"]);

function isTestFileName(name) {
  return name.startsWith("test-") || name.startsWith("test_") || name.includes(".test.");
}

function gitIgnoredPaths(paths, gitRoot) {
  if (paths.length === 0) return new Set();
  const result = spawnSync("git", ["check-ignore", "--stdin", "-z"], {
    cwd: gitRoot,
    encoding: "utf8",
    input: `${paths.join("\0")}\0`,
  });
  if (![0, 1].includes(result.status)) {
    throw new Error(`git check-ignore failed (${result.status}): ${result.stderr.trim()}`);
  }
  return new Set(result.stdout.split("\0").filter(Boolean));
}

export function discoverTestFiles(directory = packageRoot, gitRoot = packageRoot) {
  const paths = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) paths.push(...discoverTestFiles(join(directory, entry.name), gitRoot));
      continue;
    }
    if (!entry.isFile() || !executableExtensions.has(extname(entry.name)) || !isTestFileName(entry.name)) continue;
    paths.push(relative(gitRoot, join(directory, entry.name)));
  }
  const ignored = gitIgnoredPaths(paths, gitRoot);
  return paths.filter((path) => !ignored.has(path)).sort();
}

function checkManifest() {
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
assert.equal(manifest.schema_version, "oysterun.test_manifest.v1");
assert.ok(Array.isArray(manifest.tests), "tests must be an array");

const manifestPaths = [];
for (const [index, entry] of manifest.tests.entries()) {
  // Owner 2026-12-07 (round_lifecycle.md Release): a manual-tier test states why it is not run at landing.
  if (entry.tier === "manual") {
    assert.ok(typeof entry.reason === "string" && entry.reason.trim(), `entry ${index} (${entry.path}) is manual and needs a reason`);
  }
  const expectedKeys = entry.tier === "manual" ? ["path", "reason", "tier"] : ["path", "tier"];
  assert.deepEqual(Object.keys(entry).sort(), expectedKeys, `entry ${index} has unsupported fields`);
  assert.equal(typeof entry.path, "string", `entry ${index} path must be a string`);
  assert.ok(entry.path && !entry.path.startsWith("/") && !entry.path.includes(".."), `entry ${index} path must be package-relative`);
  assert.ok(allowedTiers.has(entry.tier), `entry ${index} has unsupported tier ${entry.tier}`);
  if (entry.reason !== undefined) {
    assert.equal(entry.tier, "manual", `entry ${index} reason is only valid for manual tests`);
    assert.equal(typeof entry.reason, "string", `entry ${index} reason must be a string`);
    assert.ok(entry.reason.trim(), `entry ${index} reason must not be empty`);
  }
  const absolutePath = join(packageRoot, entry.path);
  assert.ok(existsSync(absolutePath), `${entry.path} does not exist`);
  assert.ok(lstatSync(absolutePath).isFile(), `${entry.path} is not a regular file`);
  assert.ok(isTestFileName(basename(entry.path)), `${entry.path} is not test-shaped`);
  manifestPaths.push(entry.path);
}

assert.deepEqual(manifestPaths, [...manifestPaths].sort(), "manifest entries must be path-sorted");
assert.equal(new Set(manifestPaths).size, manifestPaths.length, "manifest paths must be unique");
assert.deepEqual(manifestPaths, discoverTestFiles(), "manifest must enumerate every executable test-shaped file");

const counts = Object.fromEntries([...allowedTiers].map((tier) => [tier, manifest.tests.filter((entry) => entry.tier === tier).length]));
process.stdout.write(`${JSON.stringify({ status: "ok", schema: manifest.schema_version, count: manifest.tests.length, tiers: counts })}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) checkManifest();
