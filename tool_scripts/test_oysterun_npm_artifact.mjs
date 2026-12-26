#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertSufficientUpdateDiskSpace } from "./install_oysterun_update.mjs";
import {
  buildNodeNpmChildEnvironment,
  resolveNodeNpmRuntimeIdentity,
} from "../host-service/node-npm-runtime-identity.mjs";

import { loadArtifactHostTarget, preflightArtifactHostTarget } from "./npm_artifact_host_target.mjs";
import { hostStoragePath } from "../host-service/storage-layout.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const stagingRoot = join(repoRoot, "dist", "npm", "oysterun");
const CLAUDE_NATIVE_PACKAGE_OVERRIDE =
  "0.0.0-oysterun-provider-cli-required";
const CLAUDE_NATIVE_PACKAGES = [
  "@anthropic-ai/claude-agent-sdk-darwin-arm64",
  "@anthropic-ai/claude-agent-sdk-darwin-x64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64",
  "@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
  "@anthropic-ai/claude-agent-sdk-linux-x64",
  "@anthropic-ai/claude-agent-sdk-linux-x64-musl",
  "@anthropic-ai/claude-agent-sdk-win32-arm64",
  "@anthropic-ai/claude-agent-sdk-win32-x64",
];

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd || repoRoot,
    env: options.env || process.env,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
  });
}

const packageToolchain = resolveNodeNpmRuntimeIdentity({
  nodeBin: process.execPath,
});

function runNpm(args, options = {}) {
  return run(
    packageToolchain.node_path,
    [packageToolchain.npm_cli_path, ...args],
    {
      ...options,
      env: buildNodeNpmChildEnvironment(
        packageToolchain,
        options.env || process.env
      ),
    }
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function listUpdateOperationDirectories(prefix) {
  if (!existsSync(prefix)) return [];
  return readdirSync(prefix).filter((name) =>
    name.startsWith(".oysterun-update-")
  );
}

function writeLegacyPackageFixture(packageRoot) {
  mkdirSync(join(packageRoot, "bin"), { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    `${JSON.stringify({ name: "oysterun", version: "1.4.9" })}\n`
  );
  writeFileSync(
    join(packageRoot, "bin", "oysterun.mjs"),
    "#!/usr/bin/env node\nconsole.log('rollback-fixture');\n"
  );
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function buildIsolatedHostEnv({ homeDir, configDir, port }) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(OYSTERUN_|MATRIX_|SYNAPSE_|P262_|NODE_)/.test(key))
  );
  return {
    ...env,
    HOME: homeDir,
    PATH: [
      dirname(process.execPath),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ].join(":"),
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: String(port),
    OYSTERUN_CONNECTION_MODE: "direct",
    OYSTERUN_BOUNDARY_TEST: "1",
    ...(process.env.OYSTERUN_EXPECTED_CLOUD_URL
      ? { OYSTERUN_EXPECTED_CLOUD_URL: process.env.OYSTERUN_EXPECTED_CLOUD_URL }
      : {}),
  };
}

// Provider CLIs are user installations, not dependencies of the Oysterun tgz.
// Compare the API with the installed canonical resolver; a credential-free Host
// must report an unavailable CLI truthfully rather than receive a fabricated one.
export function assertInstalledProviderAvailability(providersBody, expected) {
  const providers = providersBody?.providers;
  assert(Array.isArray(providers), "fresh-installed /providers must expose a provider catalog");
  const availability = Object.fromEntries(providers.map(p => [p.id, p.command_available]));
  for (const id of ["claude", "codex"]) {
    assert(providers.filter(p => p.id === id).length === 1 &&
      typeof availability[id] === "boolean" && availability[id] === expected[id],
      `fresh-installed /providers ${id} availability differs from installed command resolution (actual=${availability[id]}, expected=${expected[id]})`);
  }
  return availability;
}

const canonicalJson = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
      : item);

export async function verifyInstalledHostColdStart({
  installedRoot,
  target,
  preflightOptions = {},
  fetchImpl = fetch,
  spawnFn = spawn,
}) {
  const { config, device, dashboardUser, dashboardPassword, connectivityMode } =
    await preflightArtifactHostTarget(target, installedRoot, preflightOptions);
  const homeDir = target.home_dir;
  const configDir = target.config_dir;
  const port = target.port;
  // b9b169773 moved Host config and identity to the v2 storage layout; resolve
  // them the same way preflightArtifactHostTarget does.
  const protectedPaths = ["config.json", "cloud_identity.json"].map(name => hostStoragePath(configDir, name));
  for (const extraName of ["credentials/dashboard.json", "config.dev.json"]) {
    const extraPath = hostStoragePath(configDir, extraName);
    if (existsSync(extraPath) && !protectedPaths.includes(extraPath)) {
      protectedPaths.push(extraPath);
    }
  }
  const protectedBefore = protectedPaths.map(path => readFileSync(path));
  const childEnv = { ...buildIsolatedHostEnv({ homeDir, configDir, port }), OYSTERUN_STACK: target.stack, OYSTERUN_RELEASE_STACK: target.stack, OYSTERUN_REPO_ROOT: installedRoot };
  const { resolveProviderCommand } = await import(pathToFileURL(join(installedRoot, "host-service/provider-command-detection.mjs")).href);
  const { readUserLoginShellPath, resolveUserLoginShellIdentity } = await import(
    pathToFileURL(join(installedRoot, "host-service/user-login-shell-path.mjs")).href
  );
  const { path: userPath } = await readUserLoginShellPath({
    identity: resolveUserLoginShellIdentity({ env: childEnv }),
  });
  const expectedProviderAvailability = Object.fromEntries(["claude", "codex"].map(id =>
    [id, resolveProviderCommand(id, { config, env: childEnv, homeDir, userPath }).status === "resolved"]));
  const child = spawnFn(process.execPath, ["server.mjs"], {
    cwd: join(installedRoot, "host-service"),
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise(resolveExit => child.once("exit", resolveExit));
  // Drain without echoing live registration/QR material into release logs.
  child.stdout.resume();
  child.stderr.resume();

  try {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `fresh-installed registered Host exited before health (exit=${child.exitCode}, signal=${child.signalCode})`
        );
      }
      let response = null;
      try {
        response = await fetchImpl(`http://127.0.0.1:${port}/health`);
      } catch {
        // Host may not be listening yet.
      }
      if (response?.ok) {
        const body = await response.json();
        assert(body.status === "ok", `unexpected Host health status: ${JSON.stringify(body.status ?? null)}`);
        // P296 retired connection_mode and the Direct URL; P848 allows registered
        // Local only Hosts without a managed route. preflightArtifactHostTarget
        // already validated Managed vs Local only and same-Host Cloud identity.
        assert(body.device_id === device, "fresh-installed Host must retain registered identity");
        if (connectivityMode === "local_only") {
          const localHealthSummary = `remote_state=${JSON.stringify(body.remote_state ?? null)}, remote_ready=${JSON.stringify(body.remote_ready ?? null)}, tunnel.managed=${JSON.stringify(body.tunnel?.managed ?? null)}`;
          assert(
            body.remote_state === "local_only",
            `fresh-installed local-only Host must report remote_state="local_only" (${localHealthSummary})`
          );
          assert(
            body.remote_ready === false,
            `fresh-installed local-only Host must not claim remote_ready (${localHealthSummary})`
          );
          assert(
            body.tunnel?.managed !== true,
            `fresh-installed local-only Host must not enable managed tunnel (${localHealthSummary})`
          );
        }
        const loginResponse = await fetchImpl(`http://127.0.0.1:${port}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: dashboardUser,
            password: dashboardPassword,
          }),
        });
        const loginBody = await loginResponse.json();
        assert(
          loginResponse.ok && typeof loginBody.token === "string",
          "fresh-installed Host dashboard login must succeed"
        );
        const providersResponse = await fetchImpl(
          `http://127.0.0.1:${port}/providers`,
          { headers: { Authorization: `Bearer ${loginBody.token}` } }
        );
        const providersBody = await providersResponse.json();
        assert(providersResponse.ok, "fresh-installed /providers request must succeed");
        const providerAvailability = assertInstalledProviderAvailability(providersBody, expectedProviderAvailability);
        return {
          port,
          connectivity_mode: connectivityMode,
          health_status: body.status,
          managed_tunnel: body.tunnel?.managed ?? null,
          provider_availability: providerAvailability,
          expected_provider_availability: expectedProviderAvailability,
          registered_identity: true,
          child_pid: child.pid,
          child_exited_before_return: true,
          node: process.execPath,
          host_folder: installedRoot,
          config_dir: configDir,
          agent_folder: target.browser_root,
          service_label: target.service_label,
          task_ref: target.task_ref,
        };
      }
      await delay(200);
    }
    throw new Error(
      "timed out waiting for fresh-installed registered Host /health"
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const deadline = Date.now() + 5000;
      while (
        child.exitCode === null &&
        child.signalCode === null &&
        Date.now() < deadline
      ) {
        await delay(100);
      }
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
    await exited;
    for (const [index, path] of protectedPaths.entries()) {
      const after = readFileSync(path);
      if (after.equals(protectedBefore[index])) continue;
      // P744: the only allowed change is a Host without a websites port keeping the one it chose on first start.
      const before = JSON.parse(protectedBefore[index].toString("utf8"));
      const { site_port: sitePort, ...rest } = JSON.parse(after.toString("utf8"));
      assert(
        index === 0 && !Object.hasOwn(before, "site_port") && Number.isInteger(sitePort) && sitePort !== port &&
          canonicalJson(rest) === canonicalJson(before),
        "registered Host protected config/identity changed"
      );
    }
  }
}

async function main() {
  const target = loadArtifactHostTarget();
  const testRoot = target.test_root;
  assert(!existsSync(testRoot), "artifact test_root collision; never overwrite retained evidence");
  mkdirSync(testRoot, { recursive: true, mode: 0o700 });
  const prefix = join(testRoot, "prefix");
  const cache = join(testRoot, "cache");
  try {
    run(process.execPath, [join(scriptDir, "package_oysterun_npm.mjs")]);
    const packageJson = JSON.parse(
      readFileSync(join(stagingRoot, "package.json"), "utf8")
    );
    assert(
      packageJson.dependencies?.["better-sqlite3"] === "12.8.0",
      "generated package must pin better-sqlite3 12.8.0"
    );
    assert(
      packageJson.dependencies?.["node-datachannel"] === "0.32.3",
      "generated package must pin node-datachannel 0.32.3"
    );
    assert(
      packageJson.dependencies?.["@agentclientprotocol/claude-agent-acp"] ===
        "0.93.0",
      "generated package must pin @agentclientprotocol/claude-agent-acp 0.93.0"
    );
    for (const packageName of CLAUDE_NATIVE_PACKAGES) {
      assert(
        packageJson.overrides?.[packageName] ===
          CLAUDE_NATIVE_PACKAGE_OVERRIDE,
        `generated package must exclude the optional native provider package ${packageName}`
      );
    }
    assert(
      packageJson.scripts?.postinstall ===
        "node tool_scripts/verify_oysterun_runtime.mjs --package-install",
      "generated package must verify package-owned runtime artifacts without spawning a competing provider during postinstall"
    );
    assert(
      packageJson.scripts?.prepublishOnly ===
        "node tool_scripts/verify_oysterun_package_layout.mjs && node tool_scripts/verify_oysterun_release_receipt.mjs",
      "generated package must require layout and verified release receipt immediately before publish"
    );
    assert(
      packageJson.scripts?.["service:update"] ===
        "tool_scripts/oysterun_release_service.sh update" &&
        packageJson.scripts?.["service:complete-update"] ===
          "tool_scripts/oysterun_release_service.sh complete-update" &&
        packageJson.scripts?.["service:repair"] ===
          "tool_scripts/oysterun_release_service.sh repair" &&
        packageJson.scripts?.["service:restore"] ===
          "tool_scripts/oysterun_release_service.sh restore" &&
        packageJson.scripts?.["service:lifecycle-status"] ===
          "tool_scripts/oysterun_release_service.sh lifecycle-status",
      "generated package must expose the canonical unified lifecycle and recovery entry points"
    );
    assert(
      packageJson.bundledDependencies?.length === 1 &&
        packageJson.bundledDependencies[0] ===
          "@agentclientprotocol/claude-agent-acp",
      "generated package must bundle only the Claude ACP JavaScript bridge dependency closure"
    );
    assert(
      existsSync(
        join(
          stagingRoot,
          "node_modules",
          "@agentclientprotocol",
          "claude-agent-acp",
          "dist",
          "index.js"
        )
      ) &&
        existsSync(
          join(
            stagingRoot,
            "node_modules",
            "@anthropic-ai",
            "claude-agent-sdk",
            "sdk.mjs"
          )
        ),
      "npm staging package must contain the curated Claude bridge JavaScript"
    );

    const packOutput = JSON.parse(
      runNpm(["pack", "--json"], { cwd: stagingRoot, capture: true })
    );
    const tarballPath = join(stagingRoot, packOutput[0].filename);
    const tarballFiles = new Set(packOutput[0].files.map((entry) => entry.path));
    assert(
      tarballFiles.has("tool_scripts/verify_oysterun_runtime.mjs") &&
        tarballFiles.has("tool_scripts/install_oysterun_update.mjs") &&
        tarballFiles.has("tool_scripts/oysterun_update_restart_runner.mjs") &&
        tarballFiles.has("host-service/lifecycle-diagnostics.mjs") &&
        tarballFiles.has("host-service/service-definition-migration.mjs") &&
        tarballFiles.has("tool_scripts/preflight_oysterun_restart.sh") &&
        tarballFiles.has("host-service/cli/assert-lifecycle-operation-available.mjs") &&
        tarballFiles.has("host-service/cli/run-host-lifecycle.mjs") &&
        tarballFiles.has("host-service/host-lifecycle-recovery.mjs") &&
        tarballFiles.has("host-service/provider-command-detection.mjs") &&
        tarballFiles.has("host-service/host-restart-login-gate.mjs") &&
        tarballFiles.has("dev/client/connectivity/data-channel-adapter.mjs") &&
        tarballFiles.has("dev/client/connectivity/logical-host-connection.mjs") &&
        tarballFiles.has("dev/client/connectivity/random-id.mjs") &&
        tarballFiles.has("dev/client/connectivity/webrtc-frame.mjs") &&
        tarballFiles.has("dev/client/connectivity/webrtc-logical-transport.mjs") &&
        tarballFiles.has("dev/client/web/index.html"),
      "npm tarball must include native verification, the unified lifecycle coordinator/preflight, provider command resolver/docs, restart login gate, shared connectivity runtime, and generated dashboard"
    );
    assert(
      tarballFiles.has(
        "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js"
      ) &&
        tarballFiles.has(
          "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"
        ) &&
        ![...tarballFiles].some((path) =>
          CLAUDE_NATIVE_PACKAGES.some((packageName) =>
            path.startsWith(`node_modules/${packageName}/`)
          )
        ),
      "npm tarball must contain the Claude bridge JavaScript without native provider packages"
    );

    const installArgs = [
      "install",
      "-g",
      tarballPath,
      "--prefix",
      prefix,
      "--cache",
      cache,
      "--prefer-online",
      "--foreground-scripts",
    ];
    runNpm(installArgs);
    const installedRoot = join(prefix, "lib", "node_modules", "oysterun");
    const installedCli = join(prefix, "bin", "oysterun");
    assert(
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
      "fresh install must retain the Claude ACP JavaScript bridge"
    );
    assert(
      existsSync(
        join(
          installedRoot,
          "node_modules",
          "@anthropic-ai",
          "claude-agent-sdk",
          "sdk.mjs"
        )
      ),
      "fresh install must retain the Claude Agent SDK JavaScript"
    );
    for (const packageName of CLAUDE_NATIVE_PACKAGES) {
      assert(
        !existsSync(
          join(installedRoot, "node_modules", ...packageName.split("/"))
        ),
        `fresh install must not contain the provider executable package ${packageName}`
      );
    }
    assert(
      run(installedCli, ["--version"], { capture: true }).includes(packageJson.version),
      "fresh install CLI must report the packaged version"
    );
    const installedHelp = run(installedCli, ["--help"], { capture: true });
    assert(
      installedHelp.includes("Oysterun") &&
        installedHelp.includes("service:update --channel latest|beta") &&
        installedHelp.includes("service:lifecycle-status") &&
        installedHelp.includes("service:restart [--restore-sessions]"),
      "fresh install CLI help must expose the unified lifecycle entry points without Host config"
    );
    assert(
      existsSync(join(installedRoot, "tool_scripts", "preflight_oysterun_restart.sh")) &&
        existsSync(join(installedRoot, "host-service", "cli", "run-host-lifecycle.mjs")) &&
        existsSync(join(installedRoot, "host-service", "cli", "assert-lifecycle-operation-available.mjs")),
      "fresh install must retain the packaged P112 lifecycle scripts"
    );
    run(process.execPath, [
      join(installedRoot, "tool_scripts", "verify_oysterun_runtime.mjs"),
      "--package-root",
      installedRoot,
      "--expected-version",
      packageJson.version,
    ]);
    const packageProviderHome = join(testRoot, "package-provider-home");
    const packageProviderConfigDir = join(
      packageProviderHome,
      ".oysterun-stacks",
      "p085_artifact",
      "host"
    );
    const packageProviderClaude = join(
      packageProviderHome,
      ".local",
      "bin",
      "claude"
    );
    mkdirSync(dirname(packageProviderClaude), { recursive: true });
    mkdirSync(packageProviderConfigDir, { recursive: true });
    writeFileSync(packageProviderClaude, "#!/bin/sh\nexit 0\n");
    chmodSync(packageProviderClaude, 0o755);
    // This config-sync fixture proves discovery, not provider authentication.
    // Both commands must be fixture-owned rather than inherited from the machine.
    const packageProviderCodex = join(dirname(packageProviderClaude), "codex");
    writeFileSync(packageProviderCodex, "#!/bin/sh\nexit 0\n");
    chmodSync(packageProviderCodex, 0o755);
    const packageProviderPassword = "p085-artifact-test-password";
    const { hashDashboardPassword: hashInstalledDashboardPassword } = await import(
      pathToFileURL(
        join(installedRoot, "host-service", "dashboard-password.mjs")
      ).href
    );
    writeFileSync(
      join(packageProviderConfigDir, "config.json"),
      `${JSON.stringify(
        {
          connection_mode: "direct",
          port: 39086,
          dashboard_user: "admin",
          dashboard_password_hash:
            hashInstalledDashboardPassword(packageProviderPassword),
          claude_command: null,
          codex_command: null,
          provider_command_intent: { claude: "auto", codex: "auto" },
        },
        null,
        2
      )}\n`
    );
    writeFileSync(
      join(packageProviderConfigDir, "config.dev.json"),
      `${JSON.stringify({
        dashboard_user: "admin",
        dashboard_password: packageProviderPassword,
      })}\n`
    );
    // The nested fixture must not inherit the outer release task's Host
    // targets (OYSTERUN_STACKS_DIR, OYSTERUN_STACK, Matrix paths, ...), or it
    // writes under the outer task root instead of packageProviderConfigDir.
    const packageProviderEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))
      ),
      HOME: packageProviderHome,
      PATH: [
        // Prefer these explicit fixture-owned executables over machine PATH.
        dirname(packageProviderClaude),
        dirname(process.execPath),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ].join(":"),
      OYSTERUN_CONFIG_DIR: packageProviderConfigDir,
      OYSTERUN_STACKS_DIR: join(packageProviderHome, ".oysterun-stacks"),
      OYSTERUN_PORT: "39086",
      OYSTERUN_NODE_BIN: process.execPath,
    };
    const installedSyncScript = join(
      installedRoot,
      "tool_scripts",
      "sync_host_stack_config.mjs"
    );
    run(process.execPath, [installedSyncScript], { env: packageProviderEnv });
    const firstPackageSync = readFileSync(
      join(packageProviderConfigDir, "config.json"),
      "utf8"
    );
    run(process.execPath, [installedSyncScript], { env: packageProviderEnv });
    const secondPackageSync = readFileSync(
      join(packageProviderConfigDir, "config.json"),
      "utf8"
    );
    assert(
      firstPackageSync === secondPackageSync,
      "installed package config sync must be byte-stable on the second pass"
    );
    const syncedPackageConfig = JSON.parse(secondPackageSync);
    assert(
      syncedPackageConfig.claude_command === packageProviderClaude &&
        syncedPackageConfig.codex_command === packageProviderCodex,
      "installed package sync must find user-local Claude and Codex"
    );
    const { buildProviderLaunchPath } = await import(
      pathToFileURL(
        join(installedRoot, "host-service", "provider-command-detection.mjs")
      ).href
    );
    const packageLaunchPath = buildProviderLaunchPath({
      config: syncedPackageConfig,
      env: packageProviderEnv,
      homeDir: packageProviderHome,
      nodeBin: process.execPath,
    });
    assert(
      packageLaunchPath.split(":").filter(
        (entry) => entry === dirname(packageProviderClaude)
      ).length === 1,
      "installed package LaunchAgent PATH must include user-local Claude exactly once"
    );
    run(
      "bash",
      [
        join(installedRoot, "tool_scripts", "install_oysterun_launch_agents.sh"),
        "--stack",
        "p085_artifact",
        "--port",
        "39086",
        "--no-start",
      ],
      { env: packageProviderEnv }
    );
    const launchAgentDirectory = join(
      packageProviderHome,
      "Library",
      "LaunchAgents"
    );
    const preparedIdentity = JSON.parse(readFileSync(
      hostStoragePath(packageProviderConfigDir, "node-npm-runtime-identity.json"), "utf8"
    ));
    assert(preparedIdentity.node_path === packageToolchain.node_path &&
      preparedIdentity.npm_cli_path === packageToolchain.npm_cli_path,
      "no-start service preparation must persist the matching Node/npm identity");
    if (process.platform === "darwin") {
    const packagePlists = readdirSync(launchAgentDirectory).filter((name) =>
      name.endsWith(".plist")
    );
    assert(
      packagePlists.length === 1,
      `expected one isolated package LaunchAgent plist, got ${packagePlists.length}`
    );
    const packagePlist = readFileSync(
      join(launchAgentDirectory, packagePlists[0]),
      "utf8"
    );
    const packagePlistLaunchPath = packagePlist.match(
      /<key>PATH<\/key>\s*<string>([^<]+)<\/string>/
    )?.[1];
    // P659: the definition PATH is the recorded Node folder plus the fixed
    // system folders; provider folders come from the launch PATH above.
    const expectedPlistLaunchPath = [...new Set([dirname(packageToolchain.node_path),
      "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":");
    assert(
      packagePlistLaunchPath === expectedPlistLaunchPath &&
        !String(packagePlistLaunchPath || "").split(":").includes(dirname(packageProviderClaude)),
      `installed package plist PATH must be the Node folder plus system folders, without provider folders; launch path ${JSON.stringify(
        packagePlistLaunchPath
      )}; keys ${JSON.stringify(
        [...packagePlist.matchAll(/<key>([^<]+)<\/key>/g)].map(
          (match) => match[1]
        )
      )}`
    );
    } else {
      assert(process.platform === "linux", "unsupported artifact service platform");
      assert(!existsSync(launchAgentDirectory),
        "Linux no-start service preparation must not create macOS LaunchAgents");
    }
    run(process.execPath, [
      "--input-type=module",
      "--eval",
      `await import(${JSON.stringify(
        pathToFileURL(
          join(installedRoot, "host-service", "connectivity", "data-channel-adapter.mjs")
        ).href
      )})`,
    ]);
    const coldStart = await verifyInstalledHostColdStart({
      installedRoot,
      target,
    });
    const restartColdStart = await verifyInstalledHostColdStart({
      installedRoot,
      target,
    });

    rmSync(join(installedRoot, "node_modules", "better-sqlite3"), {
      recursive: true,
      force: true,
    });
    rmSync(join(installedRoot, "node_modules", "node-datachannel"), {
      recursive: true,
      force: true,
    });
    const installedRequire = createRequire(join(installedRoot, "package.json"));
    // ACP SDK 0.27+ does not export ./package.json; its entry is dist/acp.js.
    const installedAcpSdkRoot = dirname(
      dirname(installedRequire.resolve("@agentclientprotocol/sdk"))
    );
    rmSync(installedAcpSdkRoot, { recursive: true, force: true });
    let corruptedRuntimeRejected = false;
    try {
      run(process.execPath, [
        join(installedRoot, "tool_scripts", "verify_oysterun_runtime.mjs"),
        "--package-root",
        installedRoot,
        "--expected-version",
        packageJson.version,
      ]);
    } catch {
      corruptedRuntimeRejected = true;
    }
    assert(
      corruptedRuntimeRejected,
      "runtime verification must reject a missing Claude ACP transitive dependency"
    );
    runNpm([...installArgs, "--force"]);
    run(process.execPath, [
      join(installedRoot, "tool_scripts", "verify_oysterun_runtime.mjs"),
      "--package-root",
      installedRoot,
      "--expected-version",
      packageJson.version,
    ]);

    let lowDiskRejected = false;
    try {
      assertSufficientUpdateDiskSpace({
        targetPath: testRoot,
        requiredBytes: 2n,
        readFilesystemStats: () => ({ bavail: 1n, bsize: 1n }),
      });
    } catch (error) {
      lowDiskRejected =
        error?.code === "OYSTERUN_UPDATE_INSUFFICIENT_DISK_SPACE";
    }
    assert(
      lowDiskRejected,
      "update disk preflight must reject insufficient free space before staging"
    );

    const successPrefix = join(testRoot, "success-prefix");
    const successConfigDir = join(testRoot, "success-config");
    const successActiveRoot = join(
      successPrefix,
      "lib",
      "node_modules",
      "oysterun"
    );
    writeLegacyPackageFixture(successActiveRoot);
    mkdirSync(successConfigDir, { recursive: true });
    writeFileSync(join(successConfigDir, "config.json"), `${JSON.stringify({ port: target.port })}\n`);
    const updateToolchain = resolveNodeNpmRuntimeIdentity({
      nodeBin: process.execPath,
    });
    const pathDecoyDir = join(testRoot, "path-decoy", "bin");
    const pathDecoyMarker = join(testRoot, "path-decoy-executed");
    const pathDecoyNpm = join(pathDecoyDir, "npm");
    mkdirSync(pathDecoyDir, { recursive: true });
    writeFileSync(
      pathDecoyNpm,
      `#!/bin/sh\ntouch ${JSON.stringify(pathDecoyMarker)}\nexit 97\n`
    );
    chmodSync(pathDecoyNpm, 0o755);
    run(
      process.execPath,
      [
        join(scriptDir, "install_oysterun_update.mjs"),
        "--package-spec",
        tarballPath,
        "--expected-version",
        packageJson.version,
        "--active-package-root",
        successActiveRoot,
        "--node-bin",
        updateToolchain.node_path,
        "--npm-cli",
        updateToolchain.npm_cli_path,
        "--identity-digest",
        updateToolchain.toolchain_identity_digest,
        "--config-dir",
        successConfigDir,
      ],
      {
        env: {
          ...process.env,
          PATH: `${pathDecoyDir}:${process.env.PATH || ""}`,
        },
      }
    );
    assert(
      !existsSync(pathDecoyMarker),
      "transactional updater must not execute PATH-selected decoy npm"
    );
    assert(
      JSON.parse(readFileSync(join(successActiveRoot, "package.json"), "utf8"))
        .version === packageJson.version,
      "successful transactional update must activate the target package"
    );
    assert(
      listUpdateOperationDirectories(successPrefix).length === 0,
      "successful transactional update must remove its temporary operation root"
    );

    const rollbackPrefix = join(testRoot, "rollback-prefix");
    const rollbackConfigDir = join(testRoot, "rollback-config");
    const rollbackActiveRoot = join(
      rollbackPrefix,
      "lib",
      "node_modules",
      "oysterun"
    );
    writeLegacyPackageFixture(rollbackActiveRoot);
    mkdirSync(rollbackConfigDir, { recursive: true });
    writeFileSync(
      join(rollbackConfigDir, "config.json"),
      `${JSON.stringify({ port: target.port })}\n`
    );
    const fakeToolchainRoot = join(testRoot, "fake-toolchain");
    const fakeNode = join(fakeToolchainRoot, "bin", "node");
    const fakeNpm = join(
      fakeToolchainRoot,
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js"
    );
    mkdirSync(dirname(fakeNode), { recursive: true });
    mkdirSync(dirname(fakeNpm), { recursive: true });
    symlinkSync(process.execPath, fakeNode);
    writeFileSync(
      fakeNpm,
      [
        'import { spawnSync } from "node:child_process";',
        `const args = process.argv.slice(2);`,
        `if (args.includes(${JSON.stringify(rollbackPrefix)})) {`,
        '  process.stderr.write("forced active install failure\\n");',
        "  process.exit(73);",
        "}",
        `const result = spawnSync(process.execPath, [${JSON.stringify(
          updateToolchain.npm_cli_path
        )}, ...args], { stdio: "inherit", env: process.env });`,
        "if (result.error) throw result.error;",
        "process.exit(result.status ?? 1);",
      ].join("\n")
    );
    const fakeToolchain = resolveNodeNpmRuntimeIdentity({
      nodeBin: fakeNode,
      npmCli: fakeNpm,
    });
    let rollbackFailed = false;
    try {
      run(
        process.execPath,
        [
          join(scriptDir, "install_oysterun_update.mjs"),
          "--package-spec",
          tarballPath,
          "--expected-version",
          packageJson.version,
          "--active-package-root",
          rollbackActiveRoot,
          "--node-bin",
          fakeToolchain.node_path,
          "--npm-cli",
          fakeToolchain.npm_cli_path,
          "--identity-digest",
          fakeToolchain.toolchain_identity_digest,
          "--config-dir",
          rollbackConfigDir,
        ],
        {
          env: {
            ...process.env,
            PATH: process.env.PATH || "",
          },
        }
      );
    } catch {
      rollbackFailed = true;
    }
    assert(rollbackFailed, "forced active install failure must fail the updater");
    assert(
      JSON.parse(readFileSync(join(rollbackActiveRoot, "package.json"), "utf8"))
        .version === "1.4.9",
      "failed active install must restore the previous package"
    );
    assert(
      readFileSync(join(rollbackActiveRoot, "bin", "oysterun.mjs"), "utf8").includes(
        "rollback-fixture"
      ),
      "failed active install must restore previous package files"
    );
    assert(
      listUpdateOperationDirectories(rollbackPrefix).length === 0,
      "successful rollback must remove its temporary operation root"
    );

    process.stdout.write(
      `${JSON.stringify({
        status: "passed",
        package_version: packageJson.version,
        fresh_install: true,
        fresh_install_host_cold_start: coldStart,
        fresh_install_host_restart: restartColdStart,
        package_user_local_provider_sync_stable: true,
        package_launchagent_provider_path_parity: true,
        corrupted_dependency_reinstall: true,
        claude_acp_runtime_gate: true,
        claude_acp_transitive_dependency_reinstall: true,
        disk_space_preflight: true,
        p112_public_lifecycle_entry_points: true,
        p112_packaged_lifecycle_scripts: true,
        successful_update_cleanup: true,
        path_decoy_npm_unexecuted: true,
        failed_activation_rollback: true,
        successful_rollback_cleanup: true,
      })}\n`
    );
  } finally {
    rmSync(testRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
