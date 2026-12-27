#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyOysterunPackageLayout } from "./verify_oysterun_package_layout.mjs";
import { verifyPrivateTmuxExecutable } from "../host-service/private-tmux-runtime.mjs";

const CLAUDE_ACP_PACKAGE = "@agentclientprotocol/claude-agent-acp";
const CLAUDE_ACP_TRANSITIVE_PACKAGES = [
  "@agentclientprotocol/sdk",
  "@anthropic-ai/claude-agent-sdk",
  "zod",
];
const CLAUDE_ACP_PROBE_TIMEOUT_MS = 60000;

function parseArgs(argv) {
  const result = {
    packageRoot: null,
    expectedVersion: null,
    probeClaudeAcpInitialize: true,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--package-root") {
      result.packageRoot = argv[++index] || null;
    } else if (arg === "--expected-version") {
      result.expectedVersion = argv[++index] || null;
    } else if (arg === "--package-install") {
      result.probeClaudeAcpInitialize = false;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return result;
}

function readResolvedPackageJson(require, packageName) {
  let current = dirname(require.resolve(packageName));
  while (true) {
    const packageJsonPath = join(current, "package.json");
    if (existsSync(packageJsonPath)) {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
      if (packageJson.name === packageName) return packageJson;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`Unable to locate ${packageName} package.json`);
    }
    current = parent;
  }
}

function assertDependencyOwnedByPackageRoot({
  packageRoot,
  resolvedDependencyPath,
  packageName,
}) {
  const expectedRoot = `${realpathSync(
    join(resolve(packageRoot), "node_modules")
  )}${sep}`;
  const resolvedPath = realpathSync(resolvedDependencyPath);
  if (!resolvedPath.startsWith(expectedRoot)) {
    throw new Error(
      `${packageName} resolved outside installed package root: ${resolvedPath}`
    );
  }
}

function findPackageJson(requireFromPackage, packageName) {
  try {
    return requireFromPackage.resolve(`${packageName}/package.json`);
  } catch (error) {
    if (error?.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
  }
  let current = dirname(requireFromPackage.resolve(packageName));
  while (isAbsolute(current)) {
    const candidate = join(current, "package.json");
    try {
      const manifest = JSON.parse(readFileSync(candidate, "utf8"));
      if (manifest.name === packageName) return candidate;
    } catch {
      // Continue toward the package root.
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`unable to locate package manifest for ${packageName}`);
}

function assertOwnedByPackageRoot(packageRoot, targetPath, label) {
  const canonicalPackageRoot = realpathSync(packageRoot);
  const canonicalTargetPath = realpathSync(targetPath);
  const allowedRoots = [canonicalPackageRoot];
  const globalModulesRoot = dirname(canonicalPackageRoot);
  if (basename(globalModulesRoot) === "node_modules") {
    allowedRoots.push(globalModulesRoot);
  }
  const owned = allowedRoots.some((root) => {
    const targetRelative = relative(root, canonicalTargetPath);
    return (
      targetRelative === "" ||
      (targetRelative !== ".." &&
        !targetRelative.startsWith(
          `..${process.platform === "win32" ? "\\" : "/"}`
        ))
    );
  });
  if (!owned) {
    throw new Error(
      `${label} resolved outside the installed Oysterun dependency boundary`
    );
  }
}

async function probeClaudeAcpRunner(runnerPath) {
  const requestId = 1;
  const request = {
    jsonrpc: "2.0",
    id: requestId,
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientInfo: {
        name: "Oysterun runtime verification",
        version: "1",
      },
      capabilities: {
        fs: {
          readTextFile: false,
          writeTextFile: false,
        },
        terminal: false,
      },
    },
  };
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn(runnerPath, [], {
      env: {
        ...process.env,
        OPENAB_AGENT_COMMAND: process.execPath,
        CLAUDE_CODE_EXECUTABLE: process.execPath,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error, result = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.stdin?.end?.();
      proc.kill?.("SIGTERM");
      if (error) rejectPromise(error);
      else resolvePromise(result);
    };
    const inspectLines = () => {
      const lines = stdout.split("\n");
      stdout = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let payload;
        try {
          payload = JSON.parse(line);
        } catch {
          continue;
        }
        if (payload.id !== requestId) continue;
        if (payload.error) {
          finish(
            new Error(
              `Claude ACP initialize probe failed: ${payload.error.message || "unknown JSON-RPC error"}`
            )
          );
          return;
        }
        if (payload.result?.protocolVersion !== 1) {
          finish(new Error("Claude ACP initialize probe returned an invalid protocol version"));
          return;
        }
        finish(null, {
          protocol_version: payload.result.protocolVersion,
          agent_version: payload.result.agentInfo?.version || null,
        });
        return;
      }
    };
    const timer = setTimeout(() => {
      finish(
        new Error(
          `Claude ACP initialize probe timed out after ${CLAUDE_ACP_PROBE_TIMEOUT_MS}ms${
            stderr.trim() ? `: ${stderr.trim().slice(0, 400)}` : ""
          }`
        )
      );
    }, CLAUDE_ACP_PROBE_TIMEOUT_MS);
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      stdout += chunk;
      inspectLines();
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-800);
    });
    proc.on("error", (error) => finish(error));
    proc.on("exit", (code, signal) => {
      if (!settled) {
        finish(
          new Error(
            `Claude ACP initialize probe exited before response (code=${code}, signal=${signal || "none"})`
          )
        );
      }
    });
    proc.stdin.write(`${JSON.stringify(request)}\n`);
  });
}

export async function verifyOysterunRuntime({
  packageRoot,
  expectedVersion = null,
  probeClaudeAcpInitialize = true,
}) {
  const resolvedPackageRoot = resolve(packageRoot);
  const packageLayout = verifyOysterunPackageLayout({
    packageRoot: resolvedPackageRoot,
  });
  const packageJsonPath = join(resolvedPackageRoot, "package.json");
  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  if (packageJson.name !== "oysterun") {
    throw new Error(`runtime package must be oysterun: ${packageJsonPath}`);
  }
  if (expectedVersion && packageJson.version !== expectedVersion) {
    throw new Error(
      `runtime package version mismatch: expected ${expectedVersion}, got ${packageJson.version}`
    );
  }

  const expectedSqliteVersion = packageJson.dependencies?.["better-sqlite3"];
  if (!/^\d+\.\d+\.\d+$/.test(expectedSqliteVersion || "")) {
    throw new Error("better-sqlite3 must use an exact semver dependency");
  }
  const expectedWebRtcVersion = packageJson.dependencies?.["node-datachannel"];
  if (!/^\d+\.\d+\.\d+$/.test(expectedWebRtcVersion || "")) {
    throw new Error("node-datachannel must use an exact semver dependency");
  }

  const require = createRequire(packageJsonPath);
  assertDependencyOwnedByPackageRoot({
    packageRoot: resolvedPackageRoot,
    resolvedDependencyPath: require.resolve("better-sqlite3/package.json"),
    packageName: "better-sqlite3",
  });
  const installedSqlitePackage = require("better-sqlite3/package.json");
  if (installedSqlitePackage.version !== expectedSqliteVersion) {
    throw new Error(
      `better-sqlite3 version mismatch: expected ${expectedSqliteVersion}, got ${installedSqlitePackage.version}`
    );
  }

  const Database = require("better-sqlite3");
  const database = new Database(":memory:");
  try {
    const row = database.prepare("SELECT 1 AS runtime_ready").get();
    if (row?.runtime_ready !== 1) {
      throw new Error("better-sqlite3 in-memory query returned an invalid result");
    }
  } finally {
    database.close();
  }

  const resolvedWebRtcEntry = require.resolve("node-datachannel");
  assertDependencyOwnedByPackageRoot({
    packageRoot: resolvedPackageRoot,
    resolvedDependencyPath: resolvedWebRtcEntry,
    packageName: "node-datachannel",
  });
  const installedWebRtcPackage = readResolvedPackageJson(
    require,
    "node-datachannel"
  );
  if (installedWebRtcPackage.version !== expectedWebRtcVersion) {
    throw new Error(
      `node-datachannel version mismatch: expected ${expectedWebRtcVersion}, got ${installedWebRtcPackage.version}`
    );
  }
  const nodeDataChannel = require("node-datachannel");
  const nativeWebRtcVersion = nodeDataChannel.getLibraryVersion();
  if (
    typeof nativeWebRtcVersion !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(nativeWebRtcVersion)
  ) {
    throw new Error("node-datachannel native runtime did not report a version");
  }

  await import(
    pathToFileURL(
      join(
        resolvedPackageRoot,
        "host-service",
        "connectivity",
        "data-channel-adapter.mjs"
      )
    ).href
  );

  const expectedAcpVersion = packageJson.dependencies?.[CLAUDE_ACP_PACKAGE];
  if (!/^\d+\.\d+\.\d+$/.test(expectedAcpVersion || "")) {
    throw new Error(`${CLAUDE_ACP_PACKAGE} must use an exact semver dependency`);
  }
  const acpPackageJsonPath = findPackageJson(require, CLAUDE_ACP_PACKAGE);
  assertOwnedByPackageRoot(
    resolvedPackageRoot,
    acpPackageJsonPath,
    CLAUDE_ACP_PACKAGE
  );
  const acpPackageJson = JSON.parse(readFileSync(acpPackageJsonPath, "utf8"));
  if (acpPackageJson.version !== expectedAcpVersion) {
    throw new Error(
      `${CLAUDE_ACP_PACKAGE} version mismatch: expected ${expectedAcpVersion}, got ${acpPackageJson.version}`
    );
  }
  const runnerRelativePath =
    typeof acpPackageJson.bin === "string"
      ? acpPackageJson.bin
      : acpPackageJson.bin?.["claude-agent-acp"];
  if (!runnerRelativePath) {
    throw new Error(`${CLAUDE_ACP_PACKAGE} does not declare claude-agent-acp bin`);
  }
  const runnerPath = resolve(dirname(acpPackageJsonPath), runnerRelativePath);
  const runnerStat = statSync(runnerPath);
  if (!runnerStat.isFile() || (runnerStat.mode & 0o111) === 0) {
    throw new Error(`Claude ACP runner is missing or not executable: ${runnerPath}`);
  }

  const transitiveVersions = {};
  for (const dependency of CLAUDE_ACP_TRANSITIVE_PACKAGES) {
    const dependencyPackageJsonPath = findPackageJson(require, dependency);
    assertOwnedByPackageRoot(
      resolvedPackageRoot,
      dependencyPackageJsonPath,
      dependency
    );
    const dependencyPackageJson = JSON.parse(
      readFileSync(dependencyPackageJsonPath, "utf8")
    );
    transitiveVersions[dependency] = dependencyPackageJson.version;
  }

  const acpModuleRelativePath =
    typeof acpPackageJson.exports?.["."] === "string"
      ? acpPackageJson.exports["."]
      : acpPackageJson.exports?.["."]?.import || acpPackageJson.module || acpPackageJson.main;
  if (!acpModuleRelativePath) {
    throw new Error(`${CLAUDE_ACP_PACKAGE} does not declare an importable module entry`);
  }
  const acpModuleEntry = resolve(
    dirname(acpPackageJsonPath),
    acpModuleRelativePath
  );
  assertOwnedByPackageRoot(
    resolvedPackageRoot,
    acpModuleEntry,
    `${CLAUDE_ACP_PACKAGE} module`
  );
  if (!statSync(acpModuleEntry).isFile()) {
    throw new Error(`Claude ACP module entry is missing: ${acpModuleEntry}`);
  }
  await import(pathToFileURL(acpModuleEntry).href);
  const acpProbe = probeClaudeAcpInitialize
    ? await probeClaudeAcpRunner(runnerPath)
    : null;

  const privateTmux = verifyPrivateTmuxExecutable({
    packageRoot: resolvedPackageRoot,
  });

  return {
    status: "ok",
    package_name: packageJson.name,
    package_version: packageJson.version,
    better_sqlite3_version: installedSqlitePackage.version,
    sqlite_memory_database: true,
    node_datachannel_version: installedWebRtcPackage.version,
    libdatachannel_version: nativeWebRtcVersion,
    package_layout: packageLayout.status,
    private_tmux_verified: privateTmux.verified === true,
    private_tmux_version: privateTmux.version,
    private_tmux_target: privateTmux.targetKey,
    private_tmux_sha256: privateTmux.sha256,
    host_connectivity_import: true,
    claude_acp_version: acpPackageJson.version,
    claude_acp_runner_executable: true,
    claude_acp_module_import: true,
    claude_acp_initialize_probe: acpProbe !== null,
    claude_acp_probe_agent_version: acpProbe?.agent_version || null,
    verification_mode: probeClaudeAcpInitialize
      ? "release_runtime"
      : "package_install",
    claude_acp_transitive_versions: transitiveVersions,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = args.packageRoot || resolve(scriptDir, "..");
  const result = await verifyOysterunRuntime({
    packageRoot,
    expectedVersion: args.expectedVersion,
    probeClaudeAcpInitialize: args.probeClaudeAcpInitialize,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `[oysterun-runtime-verify] ${error?.message || String(error)}\n`
  );
  process.exitCode = 1;
}
