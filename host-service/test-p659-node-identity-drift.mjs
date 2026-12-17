// P659 (E4 row 2, Owner D2 2026-11-24): Node/npm drift under a persisted
// Host identity. Same platform, architecture and module ABI -> the identity
// is refreshed, audited and every caller continues (including the launchd
// launch path); a changed ABI or a missing Node -> one refusal naming the
// field with the reinstall fix. Helper scripts never take node from the
// caller's PATH once an identity exists.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// Namespace import, so this file also runs per case against an unmodified Beta.
import * as runtimeIdentity from "./node-npm-runtime-identity.mjs";

const {
  loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle,
  loadVerifiedNodeNpmLifecycleToolchainBundle,
  readNodeNpmRuntimeIdentity,
  resolveNodeNpmRuntimeIdentity,
  verifyPersistedNodeNpmRuntimeIdentityAuthoritatively,
  writeNodeNpmRuntimeIdentity,
} = runtimeIdentity;
const reconcilePersistedNodeNpmRuntimeIdentity = (...args) => runtimeIdentity.reconcilePersistedNodeNpmRuntimeIdentity(...args);

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const commonPath = join(root, "tool_scripts", "oysterun_service_common.sh");

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExecutable(path, source) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
  chmodSync(path, 0o755);
}

function hostConfig(t) {
  const dir = tempDir(t, "p659-node-");
  const configDir = join(dir, "stacks", "p659node", "host");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.json"), '{"port":17660}\n');
  return { dir, configDir };
}

// Wraps the real probes and rewrites only what the drift changes.
function probeRewriter({ version, abi, npmVersion } = {}) {
  return (command, args, options) => {
    const result = spawnSync(command, args, options);
    if (result.status !== 0) return result;
    if (args[0] === "-e") {
      const probe = JSON.parse(result.stdout);
      if (version) probe.version = version;
      if (abi) probe.abi = abi;
      return { ...result, stdout: JSON.stringify(probe) };
    }
    if (npmVersion && args.at(-1) === "--version") return { ...result, stdout: `${npmVersion}\n` };
    return result;
  };
}

// A Homebrew-like layout: <opt>/bin -> <version>/bin, so the recorded node
// path stays while its real path moves at an upgrade.
function versionedNode(dir, name) {
  const runtimeRoot = dirname(dirname(process.execPath));
  const prefix = join(dir, "Cellar", name);
  mkdirSync(join(prefix, "bin"), { recursive: true });
  try {
    linkSync(process.execPath, join(prefix, "bin", "node"));
  } catch {
    cpSync(process.execPath, join(prefix, "bin", "node"));
  }
  chmodSync(join(prefix, "bin", "node"), 0o755);
  cpSync(join(runtimeRoot, "lib", "node_modules", "npm"), join(prefix, "lib", "node_modules", "npm"), { recursive: true });
  return prefix;
}

function pointOpt(dir, prefix) {
  const opt = join(dir, "opt-node");
  rmSync(opt, { force: true, recursive: true });
  symlinkSync(prefix, opt);
  return join(opt, "bin", "node");
}

function bash(env, body) {
  return spawnSync("/bin/bash", ["-c", `set -euo pipefail\nsource "$COMMON_PATH"\n${body}`], {
    cwd: root, encoding: "utf8", env: { LC_ALL: "C", COMMON_PATH: commonPath, ...env },
  });
}

test("D6 Node patch upgrade, same ABI: identity refreshed and audited by every verifying caller", (t) => {
  const { configDir } = hostConfig(t);
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(configDir, identity);
  const upgraded = probeRewriter({ version: "v22.99.0" });
  const reconciled = reconcilePersistedNodeNpmRuntimeIdentity({ configDir, spawnSyncFn: upgraded });
  assert.deepEqual(reconciled.refreshed_fields, ["node_version", "toolchain_identity_digest"]);
  const stored = readNodeNpmRuntimeIdentity(configDir);
  assert.equal(stored.node_version, "v22.99.0");
  assert.equal(stored.node_path, identity.node_path, "the recorded Node path never changes");
  assert.notEqual(stored.toolchain_identity_digest, identity.toolchain_identity_digest);
  // Next verification: nothing left to refresh.
  assert.deepEqual(reconcilePersistedNodeNpmRuntimeIdentity({ configDir, spawnSyncFn: upgraded }).refreshed_fields, []);
  // Storage lifecycle, retained holder and recovery verify through the same function.
  assert.equal(verifyPersistedNodeNpmRuntimeIdentityAuthoritatively({ configDir, spawnSyncFn: upgraded }).node_version, "v22.99.0");
});

test("D6 running Host started before the upgrade: active-Host verification needs only the same ABI", (t) => {
  const { configDir } = hostConfig(t);
  const identity = resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath });
  writeNodeNpmRuntimeIdentity(configDir, identity);
  const env = {
    ...process.env,
    OYSTERUN_NODE_NPM_IDENTITY_PATH: join(configDir, "state", "installation", "node-npm-runtime-identity.json"),
    OYSTERUN_NODE_BIN: identity.node_path,
    OYSTERUN_NPM_CLI: identity.npm_cli_path,
    OYSTERUN_NODE_NPM_IDENTITY_DIGEST: identity.toolchain_identity_digest,
  };
  // The identity file sits where the storage layout puts it.
  env.OYSTERUN_NODE_NPM_IDENTITY_PATH = loadVerifiedNodeNpmLifecycleToolchainBundle({ configDir, packageRoot: root }).identity_path;
  const runningOldPatch = { ...process, version: "v22.0.1", execPath: process.execPath, versions: process.versions, pid: process.pid, platform: process.platform, arch: process.arch };
  const bundle = loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({
    configDir, packageRoot: root, env, processInfo: runningOldPatch, spawnSyncFn: probeRewriter({ version: "v22.99.0" }),
  });
  assert.deepEqual(bundle.refreshed_fields, ["node_version", "toolchain_identity_digest"]);
  assert.equal(bundle.active_host_identity.env_identity_digest, identity.toolchain_identity_digest, "kept as evidence");
  const otherAbi = { ...runningOldPatch, versions: { ...process.versions, modules: "1" } };
  assert.throws(() => loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle({ configDir, packageRoot: root, env, processInfo: otherAbi }),
    (error) => error.field === "abi");
});

test("D8 npm i -g npm: npm version change refreshes, never refuses", (t) => {
  const { configDir } = hostConfig(t);
  writeNodeNpmRuntimeIdentity(configDir, resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath }));
  const result = reconcilePersistedNodeNpmRuntimeIdentity({ configDir, spawnSyncFn: probeRewriter({ npmVersion: "99.1.0" }) });
  assert.deepEqual(result.refreshed_fields, ["npm_version", "toolchain_identity_digest"]);
});

test("D7 Node ABI change or Node removed: one refusal naming the field with the reinstall fix; identity untouched", (t) => {
  const { configDir } = hostConfig(t);
  writeNodeNpmRuntimeIdentity(configDir, resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath }));
  const before = readFileSync(loadVerifiedNodeNpmLifecycleToolchainBundle({ configDir, packageRoot: root }).identity_path, "utf8");
  for (const drift of [{ abi: "999" }]) {
    assert.throws(() => reconcilePersistedNodeNpmRuntimeIdentity({ configDir, spawnSyncFn: probeRewriter(drift) }), (error) =>
      error.code === "OYSTERUN_RUNTIME_IDENTITY_INCOMPATIBLE" && error.field === "node_abi" &&
      /install\.sh \| bash -s -- (--channel beta )?--reinstall/.test(error.message));
  }
  const identityPath = loadVerifiedNodeNpmLifecycleToolchainBundle({ configDir, packageRoot: root }).identity_path;
  assert.equal(readFileSync(identityPath, "utf8"), before);
  writeFileSync(identityPath, before.replace(JSON.stringify(process.execPath), JSON.stringify("/nonexistent/p659/bin/node")));
  assert.throws(() => reconcilePersistedNodeNpmRuntimeIdentity({ configDir }), (error) =>
    error.field === "node_path" && /--reinstall/.test(error.fix));
});

test("D6 real binaries: the recorded Node path moves to a new real path; the shared shell loader refreshes and audits", (t) => {
  const { dir, configDir } = hostConfig(t);
  const nodeA = versionedNode(dir, "22.a");
  const nodeB = versionedNode(dir, "22.b");
  const nodePath = pointOpt(dir, nodeA);
  writeNodeNpmRuntimeIdentity(configDir, resolveNodeNpmRuntimeIdentity({ nodeBin: nodePath }));
  pointOpt(dir, nodeB);
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: join(dir, "home"),
    TMPDIR: `${dir}/`,
    OYSTERUN_STACKS_DIR: join(dir, "stacks"),
    OYSTERUN_BOOTSTRAP_NODE_BIN: process.execPath,
  };
  // load_host_node_npm_lifecycle_bundle is what start_oysterun.sh,
  // run_oysterun_host.sh (every launchd launch), the restart preflight and
  // the storage layout run first.
  const result = bash(env, `STACK_NAME=p659node
HOST_PORT_OVERRIDE=17660
configure_stack_runtime
load_host_node_npm_lifecycle_bundle verify-persisted "$OYSTERUN_BOOTSTRAP_NODE_BIN"
printf 'refreshed=%s node=%s\\n' "$NODE_NPM_BUNDLE_REFRESHED_FIELDS" "$NODE_NPM_BUNDLE_NODE_PATH"`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /refreshed=node_realpath,npm_cli_realpath,toolchain_identity_digest node=/);
  assert.ok(result.stdout.includes(`node=${nodePath}`));
  const audit = readFileSync(join(dir, "stacks", "p659node", "logs", "service-control.jsonl"), "utf8");
  assert.match(audit, /"action":"runtime_identity_refresh","outcome":"done","detail":"fields=node_realpath,npm_cli_realpath,toolchain_identity_digest"/);
  assert.equal(readNodeNpmRuntimeIdentity(configDir).node_realpath, realpathSync(join(nodeB, "bin", "node")));
});

test("D5/C7 decoy newer node first on PATH: helper Node comes from the recorded identity, PATH only before one exists", (t) => {
  const { dir, configDir } = hostConfig(t);
  const decoyReceipt = join(dir, "decoy-ran");
  writeExecutable(join(dir, "decoy", "node"), `#!/bin/sh\nprintf ran >> ${JSON.stringify(decoyReceipt)}\nexit 97\n`);
  const env = { PATH: `${join(dir, "decoy")}:/usr/bin:/bin`, HOME: join(dir, "home"), OYSTERUN_STACKS_DIR: join(dir, "stacks") };
  const before = bash(env, `CONFIG_DIR=${JSON.stringify(configDir)}\nresolve_bootstrap_node_command_path`);
  assert.equal(before.stdout, join(dir, "decoy", "node"), "first install from a checkout: PATH is the only source");
  writeNodeNpmRuntimeIdentity(configDir, resolveNodeNpmRuntimeIdentity({ nodeBin: process.execPath }));
  const after = bash(env, `CONFIG_DIR=${JSON.stringify(configDir)}
resolve_bootstrap_node_command_path
printf '\\n'
resolve_node_command_path`);
  assert.equal(after.status, 0, after.stderr);
  assert.deepEqual(after.stdout.trim().split("\n"), [process.execPath, process.execPath]);
  assert.equal(existsSync(decoyReceipt), false, "the decoy node never ran");
  const missing = join(dir, "stacks", "gone", "host");
  mkdirSync(join(missing, "state", "installation"), { recursive: true });
  writeFileSync(join(missing, "state", "installation", "node-npm-runtime-identity.json"), '{\n  "node_path": "/nonexistent/p659/node"\n}\n');
  const refused = bash(env, `CONFIG_DIR=${JSON.stringify(missing)}\nresolve_bootstrap_node_command_path`);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Node\.js recorded for this Host is missing/);
});

test("E3 install: a Node whose ABI cannot load the native modules is refused with the reinstall fix", (t) => {
  const dir = tempDir(t, "p659-native-");
  const loaded = bash({ PATH: "/usr/bin:/bin", HOME: dir }, `ROOT_DIR=${JSON.stringify(root)}
assert_package_native_modules_load ${JSON.stringify(process.execPath)}`);
  assert.equal(loaded.status, 0, loaded.stderr);
  const otherAbi = join(dir, "node24", "node");
  writeExecutable(otherAbi, `#!/bin/sh
echo "Error: The module better_sqlite3.node was compiled against a different Node.js version using NODE_MODULE_VERSION 127. This version of Node.js requires NODE_MODULE_VERSION 137." >&2
exit 1
`);
  const refused = bash({ PATH: "/usr/bin:/bin", HOME: dir }, `ROOT_DIR=${JSON.stringify(root)}
assert_package_native_modules_load ${JSON.stringify(otherAbi)}`);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /code=incompatible_runtime field=node_abi/);
  assert.match(refused.stderr, /fix: curl -fsSL https:\/\/oysterun\.com\/install\.sh \| bash -s -- (--channel beta )?--reinstall/);
  const installer = readFileSync(join(root, "tool_scripts", "install_oysterun_launch_agents.sh"), "utf8");
  assert.ok(installer.indexOf("assert_package_native_modules_load") < installer.indexOf("resolve_host_node_npm_runtime_identity write"),
    "the check runs before the identity is written");
});
