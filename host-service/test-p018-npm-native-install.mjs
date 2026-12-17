// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (path) => readFileSync(join(repoRoot, path), "utf8");
const readJson = (path) => JSON.parse(read(path));

const rootPackage = readJson("package.json");
const rootLock = readJson("package-lock.json");
const hostPackage = readJson("host-service/package.json");
const hostLock = readJson("host-service/package-lock.json");
const packageSource = read("tool_scripts/package_oysterun_npm.mjs");
const packageManifestSource = read(
  "tool_scripts/oysterun_npm_package_manifest.mjs"
);
const verifierSource = read("tool_scripts/verify_oysterun_runtime.mjs");
const installerSource = read("tool_scripts/install_oysterun_update.mjs");
const serverSource = read("host-service/server.mjs");
const docs = read("docs/routec/dev/npm_native_dependency_install.md");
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

assert.match(hostPackage.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
assert.equal(rootPackage.dependencies["better-sqlite3"], "12.8.0");
assert.equal(hostPackage.dependencies["better-sqlite3"], "12.8.0");
assert.equal(rootLock.packages[""].dependencies["better-sqlite3"], "12.8.0");
assert.equal(hostLock.packages[""].dependencies["better-sqlite3"], "12.8.0");
assert.equal(rootLock.packages["node_modules/better-sqlite3"].version, "12.8.0");
assert.equal(hostLock.packages["node_modules/better-sqlite3"].version, "12.8.0");

assert.match(
  packageSource,
  /postinstall:\s*"node tool_scripts\/verify_oysterun_runtime\.mjs --package-install"/
);
assert.match(packageSource, /npmRequiredToolScripts/);
assert.match(packageManifestSource, /"verify_oysterun_package_layout\.mjs"/);
assert.match(packageManifestSource, /"verify_oysterun_release_receipt\.mjs"/);
assert.match(packageManifestSource, /"verify_oysterun_runtime\.mjs"/);
assert.match(packageManifestSource, /"install_oysterun_update\.mjs"/);
assert.match(packageManifestSource, /"oysterun_update_restart_runner\.mjs"/);
assert.match(packageManifestSource, /"dev\/client\/connectivity\/"/);
const bundledDependenciesMatch = packageSource.match(
  /bundledDependencies:\s*(\[[^\]]*\])/
);
assert.ok(bundledDependenciesMatch, "packager must declare bundledDependencies");
const bundledDependencies = JSON.parse(bundledDependenciesMatch[1]);
assert.deepEqual(bundledDependencies, [
  "@agentclientprotocol/claude-agent-acp",
]);
for (const packageName of claudeNativePackages) {
  assert.equal(
    bundledDependencies.includes(packageName),
    false,
    `native Claude package must not be bundled: ${packageName}`
  );
}

assert.match(verifierSource, /new Database\(":memory:"\)/);
assert.match(verifierSource, /SELECT 1 AS runtime_ready/);
assert.match(verifierSource, /better-sqlite3 version mismatch/);
assert.match(verifierSource, /arg === "--package-install"/);
assert.match(verifierSource, /probeClaudeAcpInitialize\s*\?\s*"release_runtime"/);
assert.match(verifierSource, /:\s*"package_install"/);
assert.match(verifierSource, /claude_acp_initialize_probe:\s*acpProbe !== null/);

assert.match(installerSource, /stagingPrefix/);
assert.match(installerSource, /previousPackageRoot/);
assert.match(installerSource, /renameSync\(activePackageRoot, previousPackageRoot\)/);
assert.match(installerSource, /renameSync\(previousPackageRoot, activePackageRoot\)/);
assert.match(installerSource, /replaceCliLink/);
assert.match(installerSource, /verifyRuntime/);
assert.match(installerSource, /verifyTargetConfigCompatibility/);
assert.match(installerSource, /OYSTERUN_CONFIG_DIR: validationConfigDir/);

assert.match(serverSource, /install_oysterun_update\.mjs/);
assert.match(serverSource, /--expected-version/);
assert.match(serverSource, /--active-package-root/);
assert.match(serverSource, /--config-dir/);
assert.match(
  serverSource,
  /Update preparation did not retain a verified prior package for restart rollback/
);
assert.match(serverSource, /buildNodeNpmChildEnvironment/);
assert.doesNotMatch(installerSource, /run\("npm"/);
assert.match(installerSource, /runNpm\(identity/);
assert.match(docs, /Fresh Install/);
assert.match(docs, /Update And Restart/);
assert.match(docs, /in-memory SQLite database/);
assert.match(docs, /bundled JavaScript-only Claude ACP bridge/);
assert.match(docs, /native Claude provider packages are excluded/);

console.log("P018 npm native dependency install contract: passed");
