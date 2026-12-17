#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  buildNodeNpmChildEnvironment,
  resolveNodeNpmRuntimeIdentity,
} from "../host-service/node-npm-runtime-identity.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const stagingRoot = join(repoRoot, "dist", "npm", "oysterun");
const nativeOverride = "0.0.0-oysterun-provider-cli-required";
const nativePackages = [
  "@anthropic-ai/claude-agent-sdk-darwin-arm64",
  "@anthropic-ai/claude-agent-sdk-darwin-x64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
  "@anthropic-ai/claude-agent-sdk-linux-x64",
  "@anthropic-ai/claude-agent-sdk-linux-x64-musl",
  "@anthropic-ai/claude-agent-sdk-win32-arm64",
  "@anthropic-ai/claude-agent-sdk-win32-x64",
];
const platforms = [
  { name: "macos-arm64", os: "darwin", cpu: "arm64" },
  { name: "linux-x64", os: "linux", cpu: "x64" },
  { name: "linux-arm64", os: "linux", cpu: "arm64" },
];

const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    cwd: options.cwd || repoRoot,
    env: options.env || process.env,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
  });
const runNpm = (args, options = {}) =>
  run(identity.node_path, [identity.npm_cli_path, ...args], {
    ...options,
    env: buildNodeNpmChildEnvironment(
      identity,
      options.env || process.env
    ),
  });

function treeBytes(path) {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) total += treeBytes(child);
    else if (entry.isFile()) total += statSync(child).size;
  }
  return total;
}

const testRoot = mkdtempSync(join(tmpdir(), "p445-npm-native-exclusion-"));
try {
  run(process.execPath, [
    join(repoRoot, "tool_scripts", "package_oysterun_npm.mjs"),
  ]);
  const packed = JSON.parse(
    runNpm(["pack", "--json", "--pack-destination", testRoot], {
      cwd: stagingRoot,
      capture: true,
    })
  );
  const tarballPath = join(testRoot, packed[0].filename);
  const results = [];

  for (const platform of platforms) {
    const prefix = join(testRoot, platform.name, "prefix");
    const cache = join(testRoot, platform.name, "cache");
    runNpm([
      "install",
      "-g",
      tarballPath,
      "--prefix",
      prefix,
      "--cache",
      cache,
      "--ignore-scripts",
      "--os",
      platform.os,
      "--cpu",
      platform.cpu,
    ]);
    const installedRoot = join(prefix, "lib", "node_modules", "oysterun");
    const packageJson = JSON.parse(
      readFileSync(join(installedRoot, "package.json"), "utf8")
    );

    assert.equal(
      existsSync(
        join(
          installedRoot,
          "node_modules",
          "@agentclientprotocol",
          "claude-agent-acp",
          "dist",
          "index.js"
        )
      ),
      true
    );
    assert.equal(
      existsSync(
        join(
          installedRoot,
          "node_modules",
          "@anthropic-ai",
          "claude-agent-sdk",
          "sdk.mjs"
        )
      ),
      true
    );
    for (const packageName of nativePackages) {
      assert.equal(packageJson.overrides?.[packageName], nativeOverride);
      assert.equal(
        existsSync(
          join(installedRoot, "node_modules", ...packageName.split("/"))
        ),
        false,
        `${platform.name} installed ${packageName}`
      );
    }
    results.push({
      platform: platform.name,
      installed_bytes: treeBytes(installedRoot),
      native_provider_packages: [],
      claude_acp_bridge: "present",
      claude_agent_sdk_javascript: "present",
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        artifact: {
          filename: packed[0].filename,
          packed_bytes: packed[0].size,
          unpacked_bytes: packed[0].unpackedSize,
        },
        results,
      },
      null,
      2
    )
  );
} finally {
  rmSync(testRoot, { recursive: true, force: true });
}
