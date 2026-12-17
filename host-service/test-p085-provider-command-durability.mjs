#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";
import {
  buildProviderCommandConfigUpdates,
  buildProviderLaunchPath,
  getProviderCommandIntent,
  resolveProviderCommand,
  resolveProviderCommands,
} from "./provider-command-detection.mjs";
import { isProviderCommandAvailable } from "./provider-registry.mjs";
import { serviceDefinitionLaunchPathEntries } from "./service-definition-migration.mjs";

const hostDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(hostDir);

function makeExecutable(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\nexit 0\n", "utf8");
  chmodSync(path, 0o755);
  return path;
}

function assertResolved(result, expectedCommand, expectedSource) {
  assert.equal(result.status, "resolved");
  assert.equal(result.command, expectedCommand);
  assert.equal(result.source, expectedSource);
  assert.equal(result.executable, true);
}

const root = mkdtempSync(join(tmpdir(), "oysterun-p085-"));
try {
  const pathBin = join(root, "path-bin");
  const pathClaude = makeExecutable(join(pathBin, "claude"));
  const pathCodex = makeExecutable(join(pathBin, "codex"));
  assertResolved(
    resolveProviderCommand("claude", {
      env: { HOME: root, PATH: pathBin },
      configuredIntent: "auto",
    }),
    pathClaude,
    "path"
  );
  assertResolved(
    resolveProviderCommand("codex", {
      env: { HOME: root, PATH: pathBin },
      configuredIntent: "auto",
    }),
    pathCodex,
    "path"
  );

  const homebrewBin = join(root, "homebrew-bin");
  const usrLocalBin = join(root, "usr-local-bin");
  const fallbackClaude = makeExecutable(join(homebrewBin, "claude"));
  const fallbackCodex = makeExecutable(join(usrLocalBin, "codex"));
  const fallbackDirectories = [
    { directory: homebrewBin, source: "homebrew_bin" },
    { directory: usrLocalBin, source: "usr_local_bin" },
  ];
  assertResolved(
    resolveProviderCommand("claude", {
      env: { HOME: root, PATH: "" },
      configuredIntent: "auto",
      fallbackDirectories,
    }),
    fallbackClaude,
    "homebrew_bin"
  );
  assertResolved(
    resolveProviderCommand("codex", {
      env: { HOME: root, PATH: "" },
      configuredIntent: "auto",
      fallbackDirectories,
    }),
    fallbackCodex,
    "usr_local_bin"
  );

  const homeLocalClaude = makeExecutable(
    join(root, ".local", "bin", "claude")
  );
  const homeBinCodex = makeExecutable(join(root, "bin", "codex"));
  assertResolved(
    resolveProviderCommand("claude", {
      env: { HOME: root, PATH: "" },
      configuredIntent: "auto",
      fallbackDirectories: [
        {
          directory: join(root, ".local", "bin"),
          source: "home_local_bin",
        },
        { directory: join(root, "bin"), source: "home_bin" },
      ],
    }),
    homeLocalClaude,
    "home_local_bin"
  );
  assertResolved(
    resolveProviderCommand("codex", {
      env: { HOME: root, PATH: "" },
      configuredIntent: "auto",
      fallbackDirectories: [
        {
          directory: join(root, ".local", "bin"),
          source: "home_local_bin",
        },
        { directory: join(root, "bin"), source: "home_bin" },
      ],
    }),
    homeBinCodex,
    "home_bin"
  );

  const symlinkDir = join(root, "symlinks");
  const symlinkTarget = makeExecutable(join(root, "targets", "claude-real"));
  mkdirSync(symlinkDir, { recursive: true });
  const workingSymlink = join(symlinkDir, "claude");
  symlinkSync(symlinkTarget, workingSymlink);
  assertResolved(
    resolveProviderCommand("claude", {
      env: { HOME: root, PATH: symlinkDir },
      configuredIntent: "auto",
    }),
    workingSymlink,
    "path"
  );
  rmSync(workingSymlink);
  symlinkSync(join(root, "missing-target"), workingSymlink);
  assert.equal(
    resolveProviderCommand("claude", {
      env: { HOME: join(root, "empty-home"), PATH: symlinkDir },
      configuredIntent: "auto",
      fallbackDirectories: [],
    }).status,
    "not_found"
  );

  const shellMarker = join(root, "shell-marker");
  assert.throws(
    () =>
      resolveProviderCommand(`claude;touch ${shellMarker}`, {
        env: { HOME: root, PATH: pathBin },
      }),
    /Unsupported provider command/
  );
  assert.equal(existsSync(shellMarker), false);

  assert.equal(
    getProviderCommandIntent({ claude_command: "claude" }, "claude"),
    "auto",
    "legacy bare provider command names must remain auto-owned"
  );
  assert.equal(
    getProviderCommandIntent({ claude_command: homeLocalClaude }, "claude"),
    "manual",
    "legacy absolute provider commands must remain preservation-first manual values"
  );

  const preservedManual = {
    claude_command: join(root, "missing-manual-claude"),
    codex_command: null,
    grok_command: null,
    agy_command: null,
    opencode_command: null,
    provider_command_intent: {
      claude: "manual",
      codex: "auto",
      xai: "auto",
      agy: "auto",
      opencode: "auto",
    },
  };
  const preservedResolutions = resolveProviderCommands(preservedManual, {
    env: { HOME: join(root, "no-fallback-home"), PATH: "" },
    fallbackDirectories: [],
  });
  assert.equal(
    preservedResolutions.claude.status,
    "invalid_configured_path"
  );
  assert.deepEqual(
    buildProviderCommandConfigUpdates(preservedManual, preservedResolutions),
    preservedManual
  );

  const autoConfig = {
    claude_command: null,
    codex_command: null,
    grok_command: null,
    provider_command_intent: {
      claude: "auto",
      codex: "disabled",
      xai: "auto",
    },
  };
  const autoResolutions = resolveProviderCommands(autoConfig, {
    env: { HOME: root, PATH: "" },
  });
  const autoUpdates = buildProviderCommandConfigUpdates(
    autoConfig,
    autoResolutions
  );
  assert.equal(autoUpdates.claude_command, homeLocalClaude);
  assert.equal(autoUpdates.codex_command, null);
  assert.equal(autoUpdates.grok_command, null);
  assert.equal(autoUpdates.provider_command_intent.codex, "disabled");
  assert.equal(isProviderCommandAvailable(autoUpdates, "claude"), true);
  assert.equal(isProviderCommandAvailable(autoUpdates, "codex"), false);

  const launchPath = buildProviderLaunchPath({
    config: autoUpdates,
    env: { HOME: root, PATH: "" },
    nodeBin: process.execPath,
  });
  const launchDirectories = launchPath.split(":");
  assert.equal(launchDirectories[0], dirname(process.execPath));
  assert.equal(
    launchDirectories.filter((entry) => entry === dirname(homeLocalClaude))
      .length,
    1
  );
  assert.equal(launchPath.includes("password"), false);
  // P659 supersedes P085 requirement 3: the service definition no longer
  // lists provider folders (they froze the definition and blocked restart,
  // H37). The P085 outcome is kept because run_oysterun_host.sh resolves this
  // launch PATH at every launch and exports it before starting the Host.
  assert.equal(serviceDefinitionLaunchPathEntries(process.execPath).includes(dirname(homeLocalClaude)), false);
  const hostLauncher = readFileSync(join(repoRoot, "tool_scripts", "run_oysterun_host.sh"), "utf8");
  assert.match(hostLauncher, /LAUNCH_PATH="\$\(build_launch_path "\$\{NODE_BIN\}" "\$\{CONFIG_PATH\}"\)"/);
  assert.match(hostLauncher, /export PATH="\$\{LAUNCH_PATH\}"/);

  const resolverSymlink = join(root, "provider-resolver-link.mjs");
  const resolverCliConfig = join(root, "provider-resolver-config.json");
  symlinkSync(
    join(hostDir, "provider-command-detection.mjs"),
    resolverSymlink
  );
  writeFileSync(
    resolverCliConfig,
    `${JSON.stringify(autoUpdates, null, 2)}\n`,
    "utf8"
  );
  const resolverCli = spawnSync(
    process.execPath,
    [
      resolverSymlink,
      "--print-launch-path",
      "--config-path",
      resolverCliConfig,
      "--node-bin",
      process.execPath,
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, HOME: root, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    }
  );
  assert.equal(resolverCli.status, 0, resolverCli.stderr);
  assert.equal(
    resolverCli.stdout,
    launchPath,
    "CLI invocation through a filesystem alias must preserve LaunchAgent PATH output"
  );

  const setupSource = readFileSync(join(hostDir, "setup.mjs"), "utf8");
  assert.equal(
    (setupSource.match(/\.\.\.providerCommandUpdates/g) || []).length,
    2,
    "both Managed persistence branches (registered and pending) must use the merge helper (P296 removed the Direct paths)"
  );
  assert.equal(
    setupSource.includes("claude_command: detectedCommands.claude_command"),
    false
  );
  assert.equal(
    setupSource.includes("codex_command: detectedCommands.codex_command"),
    false
  );
  assert.equal(
    setupSource.includes("grok_command: detectedCommands.grok_command"),
    false
  );
  assert.equal(
    setupSource.includes("disabled (not detected)"),
    false,
    "missing auto-detection must not be presented as an explicit disable"
  );

  const configDir = join(root, "stack", "host");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, "config.json"),
    `${JSON.stringify(autoConfig, null, 2)}\n`,
    "utf8"
  );
  const syncEnv = {
    ...process.env,
    HOME: root,
    PATH: "/usr/bin:/bin",
    OYSTERUN_CONFIG_DIR: configDir,
    OYSTERUN_PORT: "39085",
  };
  const syncArgs = [join(repoRoot, "tool_scripts", "sync_host_stack_config.mjs")];
  const firstSync = spawnSync(process.execPath, syncArgs, {
    cwd: repoRoot,
    env: syncEnv,
    encoding: "utf8",
  });
  assert.equal(firstSync.status, 0, firstSync.stderr);
  const firstConfigBytes = readFileSync(join(configDir, "config.json"), "utf8");
  const firstConfig = JSON.parse(firstConfigBytes);
  assert.equal(firstConfig.claude_command, homeLocalClaude);
  assert.equal(firstConfig.provider_command_intent.claude, "auto");
  assert.equal(firstConfig.codex_command, null);
  assert.equal(firstConfig.provider_command_intent.codex, "disabled");
  assert.equal(firstConfig.grok_command, null);
  assert.equal(firstConfig.provider_command_intent.xai, "auto");
  const secondSync = spawnSync(process.execPath, syncArgs, {
    cwd: repoRoot,
    env: syncEnv,
    encoding: "utf8",
  });
  assert.equal(secondSync.status, 0, secondSync.stderr);
  assert.equal(
    readFileSync(join(configDir, "config.json"), "utf8"),
    firstConfigBytes,
    "second stack sync must be byte-stable"
  );

  const installerSource = readFileSync(
    join(repoRoot, "tool_scripts", "install_oysterun_launch_agents.sh"),
    "utf8"
  );
  const commonSource = readFileSync(
    join(repoRoot, "tool_scripts", "oysterun_service_common.sh"),
    "utf8"
  );
  assert.match(installerSource, /build_launch_path/);
  assert.doesNotMatch(installerSource, /LAUNCH_AGENT_PATH=.*homebrew/);
  assert.match(
    commonSource,
    /provider-command-detection\.mjs[\s\S]*--print-launch-path/
  );

  console.log(
    JSON.stringify({
      status: "pass",
      tests: 18,
      resolver_contract: "home-relative_without_shell_interpolation",
      restart_sync_second_pass_stable: true,
      release_setup_branches: 4,
      provider_auth_decoupling: "covered_by_p039_regression",
    })
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
