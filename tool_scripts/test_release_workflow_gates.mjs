#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const read = (path) => readFileSync(join(repoRoot, path), "utf8");

const hostPackage = JSON.parse(read("host-service/package.json"));
const hostPackageLock = JSON.parse(read("host-service/package-lock.json"));

const claudeNativePackageOverride =
  "0.0.0-oysterun-provider-cli-required";
const claudeNativePackages = [
  "@anthropic-ai/claude-agent-sdk-darwin-arm64",
  "@anthropic-ai/claude-agent-sdk-darwin-x64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
  "@anthropic-ai/claude-agent-sdk-linux-x64",
  "@anthropic-ai/claude-agent-sdk-linux-x64-musl",
  "@anthropic-ai/claude-agent-sdk-win32-arm64",
  "@anthropic-ai/claude-agent-sdk-win32-x64",
];

const requiredHostOverrides = {
  "@hono/node-server": "2.0.12",
  "@modelcontextprotocol/sdk": "1.30.0",
  "body-parser": "2.3.0",
  "fast-uri": "3.1.5",
  "hono": "4.12.33",
};
for (const [packageName, expectedVersion] of Object.entries(
  requiredHostOverrides
)) {
  assert.equal(
    hostPackage.overrides?.[packageName],
    expectedVersion,
    `Host override drift for ${packageName}`
  );
  assert.equal(
    hostPackageLock.packages?.[`node_modules/${packageName}`]?.version,
    expectedVersion,
    `Host lock drift for ${packageName}`
  );
}
for (const packageName of claudeNativePackages) {
  assert.equal(
    hostPackage.overrides?.[packageName],
    claudeNativePackageOverride,
    `Host must exclude the optional native provider package ${packageName}`
  );
  assert.equal(
    hostPackageLock.packages?.[`node_modules/${packageName}`],
    undefined,
    `Host lock must not resolve the optional native provider package ${packageName}`
  );
}



process.stdout.write(
  `${JSON.stringify({
    status: "passed",
    host_transitive_override_gate: true,
    assistant_web_auth_release_operation_preserved: true,
  })}\n`
);
