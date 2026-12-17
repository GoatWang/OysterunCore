// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildNodeNpmChildEnvironment,
  getNodeNpmRuntimeIdentityPath,
  loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle,
  resolveNodeNpmRuntimeIdentity,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p125-node-toolchain-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeExecutable(path, source) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source, "utf8");
  chmodSync(path, 0o755);
}

function materializeAliasedHomebrewToolchain(root, npmVersion = "11.6.2") {
  const realPrefix = join(root, "Cellar", "node", "25.6.1");
  const homebrewPrefix = join(root, "homebrew");
  const alternatePrefix = join(root, "alternate-homebrew");
  const realNode = join(realPrefix, "bin", "node");
  const realNpm = join(realPrefix, "lib", "node_modules", "npm", "bin", "npm-cli.js");
  mkdirSync(dirname(realNode), { recursive: true });
  mkdirSync(dirname(realNpm), { recursive: true });
  symlinkSync(process.execPath, realNode);
  writeFileSync(realNpm, `process.stdout.write(${JSON.stringify(npmVersion)} + "\\n");\n`);
  symlinkSync(realPrefix, homebrewPrefix, "dir");
  symlinkSync(realPrefix, alternatePrefix, "dir");
  return {
    nodeBin: join(homebrewPrefix, "bin", "node"),
    npmCli: join(homebrewPrefix, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    alternateNodeBin: join(alternatePrefix, "bin", "node"),
    alternateNpmCli: join(
      alternatePrefix,
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js"
    ),
  };
}

function activeIdentityEnv(identity, configDir, extra = {}) {
  return {
    ...process.env,
    OYSTERUN_NODE_BIN: identity.node_path,
    OYSTERUN_NPM_CLI: identity.npm_cli_path,
    OYSTERUN_NODE_NPM_IDENTITY_PATH: getNodeNpmRuntimeIdentityPath(configDir),
    OYSTERUN_NODE_NPM_IDENTITY_DIGEST: identity.toolchain_identity_digest,
    ...extra,
  };
}

test("P125 Homebrew prefix npm stays valid while invocation symlinks and active env are strict", (t) => {
  const root = tempRoot(t);
  const configDir = join(root, "config");
  const toolchain = materializeAliasedHomebrewToolchain(root);
  const identity = resolveNodeNpmRuntimeIdentity({
    nodeBin: toolchain.nodeBin,
    npmCli: toolchain.npmCli,
  });
  const alternateIdentity = resolveNodeNpmRuntimeIdentity({
    nodeBin: toolchain.alternateNodeBin,
    npmCli: toolchain.alternateNpmCli,
  });
  assert.equal(identity.node_realpath, alternateIdentity.node_realpath);
  assert.equal(identity.npm_cli_realpath, alternateIdentity.npm_cli_realpath);
  assert.notEqual(
    identity.node_path,
    alternateIdentity.node_path,
    "fixture must have two invocation Node paths for one real binary"
  );
  assert.notEqual(
    identity.toolchain_identity_digest,
    alternateIdentity.toolchain_identity_digest,
    "invocation Node/npm paths must participate in the runtime digest"
  );
  writeNodeNpmRuntimeIdentity(configDir, identity);

  const activeBundle = loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({
    configDir,
    packageRoot: repoRoot,
    env: activeIdentityEnv(identity, configDir),
  });
  assert.equal(activeBundle.node_path, identity.node_path);
  assert.equal(activeBundle.npm_cli_path, identity.npm_cli_path);
  assert.equal(activeBundle.node_realpath, realpathSync(process.execPath));
  assert.equal(activeBundle.package_manifest_sha256.length, 64);
  assert.equal(Object.isFrozen(activeBundle), true);
  assert.equal(Object.isFrozen(activeBundle.active_host_identity), true);

  assert.throws(
    () =>
      loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({
        configDir,
        packageRoot: repoRoot,
        env: { ...process.env },
      }),
    /OYSTERUN_NODE_NPM_IDENTITY_PATH|OYSTERUN_NODE_BIN|OYSTERUN_NPM_CLI/
  );
  assert.throws(
    () =>
      loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({
        configDir,
        packageRoot: repoRoot,
        env: activeIdentityEnv(identity, configDir, {
          OYSTERUN_NODE_BIN: alternateIdentity.node_path,
        }),
      }),
    /OYSTERUN_NODE_BIN/
  );
  // P659: the running Host's starting digest is evidence, not a gate (a
  // compatible identity refresh after it started changes it legitimately).
  const staleDigestBundle = loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({
    configDir,
    packageRoot: repoRoot,
    env: activeIdentityEnv(identity, configDir, {
      OYSTERUN_NODE_NPM_IDENTITY_DIGEST: alternateIdentity.toolchain_identity_digest,
    }),
  });
  assert.equal(staleDigestBundle.active_host_identity.env_identity_digest, alternateIdentity.toolchain_identity_digest);
  assert.equal(staleDigestBundle.toolchain_identity_digest, identity.toolchain_identity_digest);
  assert.throws(
    () =>
      loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({
        configDir,
        packageRoot: repoRoot,
        env: activeIdentityEnv(identity, configDir),
        processInfo: {
          ...process,
          version: `${process.version}-p125-mismatch`,
          versions: {
            ...process.versions,
            modules: `${process.versions.modules}-p125-mismatch`,
          },
        },
      }),
    /process mismatch: version|process mismatch: abi/
  );
});

test("P125 actual child spawn receives the persisted invocation bundle despite PATH decoys", (t) => {
  const root = tempRoot(t);
  const configDir = join(root, "config");
  const toolchain = materializeAliasedHomebrewToolchain(root, "10.9.7");
  const decoyDir = join(root, "decoy", "bin");
  const decoyReceipt = join(root, "decoy-executed");
  const childReceipt = join(root, "child-receipt.json");
  writeExecutable(
    join(decoyDir, "node"),
    `#!/bin/sh\nprintf node > ${JSON.stringify(decoyReceipt)}\nexit 91\n`
  );
  writeExecutable(
    join(decoyDir, "npm"),
    `#!/bin/sh\nprintf npm > ${JSON.stringify(decoyReceipt)}\nexit 92\n`
  );
  const identity = resolveNodeNpmRuntimeIdentity({
    nodeBin: toolchain.nodeBin,
    npmCli: toolchain.npmCli,
    env: { ...process.env, PATH: `${decoyDir}:${process.env.PATH || ""}` },
  });
  writeNodeNpmRuntimeIdentity(configDir, identity);
  const bundle = loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({
    configDir,
    packageRoot: repoRoot,
    env: activeIdentityEnv(identity, configDir, {
      PATH: `${decoyDir}:${process.env.PATH || ""}`,
    }),
  });
  const childEnv = buildNodeNpmChildEnvironment(bundle, {
    ...process.env,
    PATH: `${decoyDir}:${process.env.PATH || ""}`,
  });
  const child = spawnSync(
    bundle.node_path,
    [
      "--input-type=module",
      "--eval",
      `
        import { realpathSync, writeFileSync } from "node:fs";
        writeFileSync(process.argv[1], JSON.stringify({
          exec_path: process.execPath,
          exec_realpath: realpathSync(process.execPath),
          node_env: process.env.OYSTERUN_NODE_BIN,
          npm_env: process.env.OYSTERUN_NPM_CLI,
          digest_env: process.env.OYSTERUN_NODE_NPM_IDENTITY_DIGEST,
          path_first: String(process.env.PATH || "").split(":")[0]
        }, null, 2));
      `,
      childReceipt,
    ],
    {
      cwd: repoRoot,
      env: childEnv,
      encoding: "utf8",
      stdio: "pipe",
    }
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(existsSync(decoyReceipt), false, "PATH-first decoy node/npm executed");
  const observed = JSON.parse(readFileSync(childReceipt, "utf8"));
  assert.equal(observed.exec_realpath, bundle.node_realpath);
  assert.equal(observed.node_env, bundle.node_path);
  assert.equal(observed.npm_env, bundle.npm_cli_path);
  assert.equal(observed.digest_env, bundle.toolchain_identity_digest);
  assert.equal(observed.path_first, dirname(bundle.node_path));
});

test("P125 lifecycle consumers use the active bundle before startup, restart-prepare, migration and runner spawn", () => {
  const server = readFileSync(join(repoRoot, "host-service", "server.mjs"), "utf8");
  const setup = readFileSync(join(repoRoot, "host-service", "setup.mjs"), "utf8");
  const install = readFileSync(
    join(repoRoot, "tool_scripts", "install_oysterun_launch_agents.sh"),
    "utf8"
  );
  const common = readFileSync(
    join(repoRoot, "tool_scripts", "oysterun_service_common.sh"),
    "utf8"
  );
  const start = readFileSync(join(repoRoot, "tool_scripts", "start_oysterun.sh"), "utf8");
  const runHost = readFileSync(
    join(repoRoot, "tool_scripts", "run_oysterun_host.sh"),
    "utf8"
  );
  const release = readFileSync(
    join(repoRoot, "tool_scripts", "oysterun_release_service.sh"),
    "utf8"
  );

  const startupCheck = server.indexOf("const STARTUP_NODE_NPM_LIFECYCLE_TOOLCHAIN");
  const listen = server.indexOf("server.listen(PORT");
  assert.ok(startupCheck >= 0 && startupCheck < listen);
  assert.doesNotMatch(server, /nodeBin: process\.execPath/);
  assert.doesNotMatch(server, /const nodeBin = process\.execPath/);
  assert.match(server, /function loadActiveHostLifecycleToolchainBundle\(\)/);
  assert.match(server, /resolveOysterunUpdateRestartRunner\(toolchain\)/);
  assert.match(server, /P117_RECOVERY_PLANNING_STATUSES\.has\(operation\.status\)/);
  assert.doesNotMatch(
    server,
    /if \(operation\.status === "update_recovery_required"\) \{\s*try \{\s*identity = loadActiveHostLifecycleToolchainBundle/
  );

  const restartPrepareRoute = server.slice(
    server.indexOf('path === "/admin/restart-prepare"'),
    server.indexOf("// ── Shared local/dashboard Host lifecycle transaction control")
  );
  assert.match(restartPrepareRoute, /prepareHostRestartRestoreAfterLifecyclePreflight/);
  const prepareWithPreflight = server.slice(
    server.indexOf("function prepareHostRestartRestoreAfterLifecyclePreflight"),
    server.indexOf("function buildHostRuntimeMetadataStatus")
  );
  assert.match(prepareWithPreflight, /loadActiveHostLifecycleToolchainBundle\(\)/);
  assert.match(prepareWithPreflight, /runCompleteHostLifecyclePreflight\(\{ toolchain \}\)/);
  assert.ok(
    prepareWithPreflight.indexOf("runCompleteHostLifecyclePreflight") <
      prepareWithPreflight.indexOf("return prepareHostRestartRestore")
  );

  assert.match(
    setup,
    /if \(serviceAlreadyRunning\) \{\s*runReleaseService\("restart", \["--restore-sessions"\]/
  );
  const activation = setup.slice(setup.indexOf("async function maybeInstallOrStartReleaseService"), setup.indexOf("async function maybeInstallOrStartReleaseService") + 4000);
  assert.ok(activation.indexOf("if (opts.deferServiceActivation)") < activation.indexOf('runReleaseService("restart"'));
  assert.ok(
    install.indexOf('preflight_host_restart_readiness "${running_host_pid}"') <
      install.indexOf('resolve_host_node_npm_runtime_identity write "${NODE_BIN}"')
  );
  // P226 exercises rendered arguments/environment and rollback directly.
  // This wiring check follows the shared renderer rather than obsolete inline XML.
  assert.match(install, /render_macos_launch_agent_definition "\$\{plist_path\}" install "\$\{launch_agent_path\}"/);
  // P659: the structural plist assertion was replaced by the renderer-driven
  // field comparison; custom-stack --port and OYSTERUN_STACKS_DIR are owned
  // fields of the render it compares against.
  const renderer = readFileSync(join(repoRoot, "host-service", "service-definition-migration.mjs"), "utf8");
  assert.match(renderer, /bundle\.host\.stack_kind === "custom" \? \["--port", String\(bundle\.host\.port\)\]/);
  assert.match(renderer, /environment\.OYSTERUN_STACKS_DIR = dirname\(bundle\.host\.stack_root\)/);
  assert.match(common, /module\.compareServiceDefinitionFields\(/);
  assert.match(common, /OYSTERUN_SERVICE_RENDER_STACK_KIND="\$\{STACK_KIND\}"/);
  assert.match(common, /load_host_node_npm_lifecycle_bundle\(\)/);
  for (const source of [start, runHost, release]) {
    assert.match(source, /load_host_node_npm_lifecycle_bundle verify-persisted/);
  }
});
