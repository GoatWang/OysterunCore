// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ClaudeCodeAdapter } from "./adapters/claude-code-adapter.mjs";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const hostRequire = createRequire(join(hostServiceDir, "package.json"));
const hostPackageJson = JSON.parse(readFileSync(join(hostServiceDir, "package.json"), "utf8"));
const hostPackageLock = JSON.parse(readFileSync(join(hostServiceDir, "package-lock.json"), "utf8"));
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

function fakeChildProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 445;
  child.kill = () => true;
  return child;
}

test("P445 runtime resolves the JavaScript bridge without a native provider executable", () => {
  assert.equal(hostPackageJson.dependencies?.["@agentclientprotocol/claude-agent-acp"], "0.93.0");
  assert.equal(hostPackageLock.packages?.["node_modules/@anthropic-ai/claude-agent-sdk"]?.version, "0.3.300");
  assert.ok(hostRequire.resolve("@agentclientprotocol/claude-agent-acp/dist/index.js"));
  assert.ok(hostRequire.resolve("@anthropic-ai/claude-agent-sdk"));
  for (const packageName of nativePackages) {
    assert.throws(() => hostRequire.resolve(packageName), { code: "MODULE_NOT_FOUND" });
  }
});

test("P445 pinned installed bridge reads CLAUDE_CODE_EXECUTABLE", () => {
  const bridge = readFileSync(
    join(hostServiceDir, "node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js"),
    "utf8",
  );
  assert.match(
    bridge,
    /if \(process\.env\.CLAUDE_CODE_EXECUTABLE\) \{\s*return process\.env\.CLAUDE_CODE_EXECUTABLE;\s*\}/,
  );
  assert.match(
    bridge,
    /pathToClaudeCodeExecutable:\s*process\.env\.CLAUDE_CODE_EXECUTABLE\s*\?\?\s*\(await claudeCliPath\(\)\)/,
  );
});

test("P445 ACP launch passes the user-installed Claude command to the real adapter", () => {
  const spawnCalls = [];
  const adapter = new ClaudeCodeAdapter({
    command: "claude",
    runnerResolution: {
      runner_path: "/fixture/managed/claude-agent-acp",
      runner_source: "p445_runtime_test",
      package_version: "0.93.0",
    },
    claudeCliResolution: {
      resolved_command: "/fixture/user/bin/claude",
      source: "configured_command",
    },
    spawnFn: (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return fakeChildProcess();
    },
  });
  adapter.startSession({
    sessionId: "p445-runtime-session",
    cwd: "/tmp",
    agentId: "p445-agent",
  });
  assert.equal(spawnCalls.length, 1);
  // P758: Oysterun's bridge runs on Oysterun's own Node; the user's Claude is the copy it runs.
  assert.equal(spawnCalls[0].command, process.execPath);
  assert.deepEqual(spawnCalls[0].args, ["/fixture/managed/claude-agent-acp"]);
  assert.equal(spawnCalls[0].options.env.OPENAB_AGENT_COMMAND, "/fixture/user/bin/claude");
  assert.equal(spawnCalls[0].options.env.CLAUDE_CODE_EXECUTABLE, "/fixture/user/bin/claude");
});

test("P445 package materialization retains exclusions and the runnable JavaScript bridge", () => {
  execFileSync(process.execPath, [join(repoRoot, "tool_scripts/package_oysterun_npm.mjs")], {
    cwd: repoRoot,
    env: process.env,
    stdio: "pipe",
  });
  const stagingRoot = join(repoRoot, "dist/npm/oysterun");
  const packageJson = JSON.parse(readFileSync(join(stagingRoot, "package.json"), "utf8"));
  assert.ok(existsSync(join(stagingRoot, "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js")));
  assert.ok(existsSync(join(stagingRoot, "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")));
  for (const packageName of nativePackages) {
    assert.equal(packageJson.overrides?.[packageName], nativeOverride);
    assert.equal(existsSync(join(stagingRoot, "node_modules", ...packageName.split("/"))), false);
  }
});
