import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeAtomicJsonFile } from "./atomic-file.mjs";

export const NODE_NPM_RUNTIME_IDENTITY_SCHEMA_VERSION = 1;
export const NODE_NPM_RUNTIME_IDENTITY_FILENAME =
  "node-npm-runtime-identity.json";
export const NODE_NPM_LIFECYCLE_TOOLCHAIN_BUNDLE_SCHEMA_VERSION = 1;

const DEFAULT_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CANONICAL_LIFECYCLE_SYSTEM_PATHS = Object.freeze([
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
]);

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function requireAbsoluteFile(path, label) {
  const normalized = normalizeString(path);
  if (!normalized || !isAbsolute(normalized)) {
    throw new Error(`${label} must be an absolute path`);
  }
  if (!existsSync(normalized)) {
    throw new Error(`${label} does not exist: ${normalized}`);
  }
  const stats = lstatSync(normalized);
  if (!stats.isFile() && !stats.isSymbolicLink()) {
    throw new Error(`${label} must be a regular file or symlink: ${normalized}`);
  }
  const realpath = realpathSync(normalized);
  if (!lstatSync(realpath).isFile()) {
    throw new Error(`${label} must resolve to a regular file: ${normalized}`);
  }
  return { path: resolve(normalized), realpath };
}

function isPathInside(parent, child) {
  const relation = relative(parent, child);
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

function runProbe(spawnSyncFn, command, args, env, label) {
  const result = spawnSyncFn(command, args, {
    encoding: "utf8",
    env,
    stdio: "pipe",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = `${result.stdout || ""}${result.stderr || ""}`.trim();
    throw new Error(
      `${label} failed with status ${result.status}${detail ? `: ${detail}` : ""}`
    );
  }
  return String(result.stdout || "").trim();
}

function buildCandidatePaths(nodePath, nodeRealpath, explicitNpmCli) {
  const candidates = [];
  const push = (path, source) => {
    if (!path || candidates.some((entry) => entry.path === path)) return;
    candidates.push({ path, source });
  };
  if (explicitNpmCli) push(explicitNpmCli, "service_override");
  for (const nodeCandidate of [nodePath, nodeRealpath]) {
    const binDir = dirname(nodeCandidate);
    const prefix = dirname(binDir);
    push(join(prefix, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "node_prefix");
    push(join(binDir, "npm"), "node_sibling");
    push(join(binDir, "npm-cli.js"), "node_sibling");
  }
  return candidates;
}

function digestIdentity(identity) {
  const canonical = {
    schema_version: identity.schema_version,
    node_path: identity.node_path,
    node_realpath: identity.node_realpath,
    node_version: identity.node_version,
    node_abi: identity.node_abi,
    npm_cli_path: identity.npm_cli_path,
    npm_cli_realpath: identity.npm_cli_realpath,
    npm_version: identity.npm_version,
    platform: identity.platform,
    architecture: identity.architecture,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function buildNodeNpmChildEnvironment(identity, baseEnv = process.env) {
  const childEnv = { ...baseEnv };
  for (const key of [
    "NODE_PATH",
    "NODE_OPTIONS",
    "NVM_BIN",
    "NVM_DIR",
    "NVM_INC",
    "VOLTA_HOME",
    "ASDF_DIR",
    "ASDF_DATA_DIR",
    "MISE_CONFIG_DIR",
    "MISE_DATA_DIR",
    "COREPACK_HOME",
    "npm_config_prefix",
    "NPM_CONFIG_PREFIX",
    "npm_config_userconfig",
    "NPM_CONFIG_USERCONFIG",
    "npm_execpath",
    "npm_node_execpath",
    "NODE",
  ]) {
    delete childEnv[key];
  }
  const nodeDirectory = dirname(identity.node_path);
  const pathEntries = [];
  const seen = new Set();
  const appendPath = (entry) => {
    const normalized = normalizeString(entry);
    if (!normalized || normalized.includes(":") || seen.has(normalized)) return;
    seen.add(normalized);
    pathEntries.push(normalized);
  };
  appendPath(nodeDirectory);
  for (const entry of String(baseEnv.PATH || "").split(":")) {
    appendPath(entry);
  }
  for (const entry of CANONICAL_LIFECYCLE_SYSTEM_PATHS) appendPath(entry);
  return {
    ...childEnv,
    PATH: pathEntries.join(":"),
    NODE: identity.node_path,
    npm_node_execpath: identity.node_path,
    npm_execpath: identity.npm_cli_path,
    OYSTERUN_BOOTSTRAP_NODE_BIN: identity.node_path,
    OYSTERUN_NODE_BIN: identity.node_path,
    OYSTERUN_NPM_CLI: identity.npm_cli_path,
    OYSTERUN_NODE_NPM_IDENTITY_DIGEST: identity.toolchain_identity_digest,
  };
}

export function buildBoundedNodeNpmProvenance(identity) {
  const boundedPath = (path) => ({
    basename: basename(path),
    sha256_12: createHash("sha256").update(path).digest("hex").slice(0, 12),
  });
  return {
    node_version: identity.node_version,
    node_abi: identity.node_abi,
    npm_version: identity.npm_version,
    node_invocation_path_bounded: boundedPath(identity.node_path),
    node_path_bounded: boundedPath(identity.node_realpath),
    npm_cli_invocation_path_bounded: boundedPath(identity.npm_cli_path),
    npm_cli_path_bounded: boundedPath(identity.npm_cli_realpath),
    toolchain_identity_digest: identity.toolchain_identity_digest,
  };
}

export function resolveNodeNpmRuntimeIdentity({
  nodeBin = process.execPath,
  npmCli = null,
  env = process.env,
  spawnSyncFn = spawnSync,
  now = () => new Date().toISOString(),
} = {}) {
  const node = requireAbsoluteFile(nodeBin, "authoritative Node executable");
  const nodeProbeSource = [
    "const fs=require('fs');",
    "process.stdout.write(JSON.stringify({",
    "exec_path:process.execPath,",
    "exec_realpath:fs.realpathSync(process.execPath),",
    "version:process.version,",
    "abi:process.versions.modules,",
    "platform:process.platform,",
    "architecture:process.arch",
    "}));",
  ].join("");
  const nodeProbeRaw = runProbe(
    spawnSyncFn,
    node.path,
    ["-e", nodeProbeSource],
    env,
    "authoritative Node probe"
  );
  let nodeProbe;
  try {
    nodeProbe = JSON.parse(nodeProbeRaw);
  } catch {
    throw new Error("authoritative Node probe returned invalid JSON");
  }
  if (realpathSync(nodeProbe.exec_realpath) !== node.realpath) {
    throw new Error("authoritative Node probe executable provenance mismatch");
  }

  const declaredNodeRoot = dirname(dirname(node.path));
  const allowedRoots = [
    declaredNodeRoot,
    realpathSync(declaredNodeRoot),
    dirname(dirname(node.realpath)),
  ];
  const failures = [];
  let selected = null;
  for (const candidate of buildCandidatePaths(node.path, node.realpath, npmCli)) {
    try {
      const checked = requireAbsoluteFile(candidate.path, "npm CLI entrypoint");
      if (!allowedRoots.some((root) => isPathInside(root, checked.realpath))) {
        throw new Error(
          `npm CLI resolves outside the authoritative Node installation: ${checked.realpath}`
        );
      }
      const provisional = {
        node_path: node.path,
        npm_cli_path: checked.path,
        toolchain_identity_digest: "pending",
      };
      const childEnv = buildNodeNpmChildEnvironment(provisional, env);
      const npmVersion = runProbe(
        spawnSyncFn,
        node.path,
        [checked.path, "--version"],
        childEnv,
        "matching npm probe"
      );
      if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(npmVersion)) {
        throw new Error(`matching npm probe returned invalid version: ${npmVersion}`);
      }
      selected = { ...checked, source: candidate.source, npmVersion };
      break;
    } catch (error) {
      failures.push(`${candidate.source}: ${error.message}`);
    }
  }
  if (!selected) {
    const error = new Error(
      `matching npm CLI for ${node.path} could not be resolved; reinstall the Host service with the intended Node/npm installation`
    );
    error.code = "OYSTERUN_NPM_IDENTITY_FAILED";
    error.failures = failures;
    throw error;
  }

  const identity = {
    schema_version: NODE_NPM_RUNTIME_IDENTITY_SCHEMA_VERSION,
    node_path: node.path,
    node_realpath: node.realpath,
    node_version: nodeProbe.version,
    node_abi: String(nodeProbe.abi),
    npm_cli_path: selected.path,
    npm_cli_realpath: selected.realpath,
    npm_version: selected.npmVersion,
    npm_resolution_source: selected.source,
    platform: nodeProbe.platform,
    architecture: nodeProbe.architecture,
    resolved_at: now(),
  };
  identity.toolchain_identity_digest = digestIdentity(identity);
  return identity;
}

export function getNodeNpmRuntimeIdentityPath(configDir) {
  const normalized = normalizeString(configDir);
  if (!normalized || !isAbsolute(normalized)) {
    throw new Error("Host config directory must be absolute");
  }
  return join(resolve(normalized), NODE_NPM_RUNTIME_IDENTITY_FILENAME);
}

export function writeNodeNpmRuntimeIdentity(configDir, identity) {
  const path = getNodeNpmRuntimeIdentityPath(configDir);
  mkdirSync(dirname(path), { recursive: true });
  writeAtomicJsonFile(path, identity);
  return { path, identity };
}

export function readNodeNpmRuntimeIdentity(configDir) {
  const path = getNodeNpmRuntimeIdentityPath(configDir);
  if (!existsSync(path)) {
    const error = new Error(`Host Node/npm runtime identity is missing: ${path}`);
    error.code = "OYSTERUN_RUNTIME_IDENTITY_MISSING";
    throw error;
  }
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Host Node/npm runtime identity is invalid: ${path}`);
  }
  return parsed;
}

export function assertNodeNpmRuntimeIdentityMatches(expected, observed) {
  for (const field of [
    "schema_version",
    "node_path",
    "node_realpath",
    "node_version",
    "node_abi",
    "npm_cli_path",
    "npm_cli_realpath",
    "npm_version",
    "platform",
    "architecture",
    "toolchain_identity_digest",
  ]) {
    if (expected[field] !== observed[field]) {
      const error = new Error(`Host Node/npm runtime identity mismatch: ${field}`);
      error.code = "OYSTERUN_RUNTIME_IDENTITY_MISMATCH";
      error.field = field;
      throw error;
    }
  }
  return observed;
}

function assertPersistedIdentityDigest(identity) {
  const expectedDigest = digestIdentity(identity);
  if (identity.toolchain_identity_digest !== expectedDigest) {
    const error = new Error("Host Node/npm runtime identity digest is stale or forged");
    error.code = "OYSTERUN_RUNTIME_IDENTITY_MISMATCH";
    error.field = "toolchain_identity_digest";
    throw error;
  }
}

function requireEnvironmentPath(env, key, expectedPath) {
  const value = normalizeString(env?.[key]);
  if (!value) {
    const error = new Error(`Active Host Node/npm environment is missing ${key}`);
    error.code = "OYSTERUN_RUNTIME_IDENTITY_MISSING";
    error.field = key;
    throw error;
  }
  if (resolve(value) !== resolve(expectedPath)) {
    const error = new Error(`Active Host Node/npm environment mismatch: ${key}`);
    error.code = "OYSTERUN_RUNTIME_IDENTITY_MISMATCH";
    error.field = key;
    error.expected = expectedPath;
    error.observed = value;
    throw error;
  }
  return resolve(value);
}

function requireEnvironmentValue(env, key, expectedValue) {
  const value = normalizeString(env?.[key]);
  if (!value) {
    const error = new Error(`Active Host Node/npm environment is missing ${key}`);
    error.code = "OYSTERUN_RUNTIME_IDENTITY_MISSING";
    error.field = key;
    throw error;
  }
  if (value !== expectedValue) {
    const error = new Error(`Active Host Node/npm environment mismatch: ${key}`);
    error.code = "OYSTERUN_RUNTIME_IDENTITY_MISMATCH";
    error.field = key;
    error.expected = expectedValue;
    error.observed = value;
    throw error;
  }
  return value;
}

function buildProcessRuntimeIdentity(processInfo = process) {
  const execPath = normalizeString(processInfo.execPath);
  if (!execPath || !existsSync(execPath)) {
    throw new Error("Active Host process executable is unavailable");
  }
  const versions = processInfo.versions || {};
  return {
    pid: Number.isInteger(processInfo.pid) ? processInfo.pid : null,
    exec_path: resolve(execPath),
    exec_realpath: realpathSync(execPath),
    version: normalizeString(processInfo.version),
    abi: normalizeString(versions.modules || processInfo.node_abi),
    platform: normalizeString(processInfo.platform),
    architecture: normalizeString(processInfo.arch || processInfo.architecture),
  };
}

function assertActiveHostProcessMatches(identity, processIdentity) {
  const comparisons = [
    ["exec_realpath", identity.node_realpath],
    ["version", identity.node_version],
    ["abi", identity.node_abi],
    ["platform", identity.platform],
    ["architecture", identity.architecture],
  ];
  for (const [field, expected] of comparisons) {
    if (processIdentity[field] !== expected) {
      const error = new Error(`Active Host Node/npm process mismatch: ${field}`);
      error.code = "OYSTERUN_RUNTIME_IDENTITY_MISMATCH";
      error.field = field;
      error.expected = expected;
      error.observed = processIdentity[field];
      throw error;
    }
  }
}

function derivePackagePrefix(packageRoot) {
  const root = resolve(packageRoot);
  const nodeModules = dirname(root);
  const lib = dirname(nodeModules);
  if (
    basename(root) === "oysterun" &&
    basename(nodeModules) === "node_modules" &&
    basename(lib) === "lib"
  ) {
    return dirname(lib);
  }
  return dirname(root);
}

function buildPackageIdentity(packageRoot = DEFAULT_PACKAGE_ROOT) {
  const root = resolve(packageRoot);
  const manifestPath = join(root, "package.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Oysterun package manifest is missing: ${manifestPath}`);
  }
  const manifestRaw = readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(manifestRaw);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`Oysterun package manifest is invalid: ${manifestPath}`);
  }
  return {
    package_prefix: derivePackagePrefix(root),
    package_root: root,
    package_realpath: realpathSync(root),
    package_manifest_path: manifestPath,
    package_manifest_sha256: createHash("sha256")
      .update(manifestRaw)
      .digest("hex"),
    package_name: normalizeString(manifest.name),
    package_version: normalizeString(manifest.version),
  };
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function buildLifecycleToolchainBundle({
  identity,
  identityPath,
  packageRoot = DEFAULT_PACKAGE_ROOT,
  activeHostIdentity = null,
}) {
  const packageIdentity = buildPackageIdentity(packageRoot);
  return deepFreeze({
    schema_version: NODE_NPM_LIFECYCLE_TOOLCHAIN_BUNDLE_SCHEMA_VERSION,
    identity_path: identityPath,
    active_host_verified: Boolean(activeHostIdentity),
    node_path: identity.node_path,
    node_realpath: identity.node_realpath,
    node_version: identity.node_version,
    node_abi: identity.node_abi,
    npm_cli_path: identity.npm_cli_path,
    npm_cli_realpath: identity.npm_cli_realpath,
    npm_version: identity.npm_version,
    npm_resolution_source: identity.npm_resolution_source,
    platform: identity.platform,
    architecture: identity.architecture,
    toolchain_identity_digest: identity.toolchain_identity_digest,
    ...packageIdentity,
    active_host_identity: activeHostIdentity,
    persisted_identity: { ...identity },
  });
}

export function loadVerifiedNodeNpmLifecycleToolchainBundle({
  configDir,
  packageRoot = DEFAULT_PACKAGE_ROOT,
  env = process.env,
  spawnSyncFn = spawnSync,
  requireActiveHost = false,
  processInfo = process,
} = {}) {
  const identityPath = getNodeNpmRuntimeIdentityPath(configDir);
  const expected = readNodeNpmRuntimeIdentity(configDir);
  assertPersistedIdentityDigest(expected);
  const observed = resolveNodeNpmRuntimeIdentity({
    nodeBin: expected.node_path,
    npmCli: expected.npm_cli_path,
    env,
    spawnSyncFn,
  });
  const identity = assertNodeNpmRuntimeIdentityMatches(expected, observed);

  let activeHostIdentity = null;
  if (requireActiveHost) {
    const envIdentityPath = requireEnvironmentPath(
      env,
      "OYSTERUN_NODE_NPM_IDENTITY_PATH",
      identityPath
    );
    const envNodePath = requireEnvironmentPath(
      env,
      "OYSTERUN_NODE_BIN",
      identity.node_path
    );
    const envNpmCliPath = requireEnvironmentPath(
      env,
      "OYSTERUN_NPM_CLI",
      identity.npm_cli_path
    );
    const envDigest = requireEnvironmentValue(
      env,
      "OYSTERUN_NODE_NPM_IDENTITY_DIGEST",
      identity.toolchain_identity_digest
    );
    const processIdentity = buildProcessRuntimeIdentity(processInfo);
    assertActiveHostProcessMatches(identity, processIdentity);
    activeHostIdentity = {
      identity_path: identityPath,
      env_identity_path: envIdentityPath,
      env_node_path: envNodePath,
      env_npm_cli_path: envNpmCliPath,
      env_identity_digest: envDigest,
      process: processIdentity,
    };
  }

  return buildLifecycleToolchainBundle({
    identity,
    identityPath,
    packageRoot,
    activeHostIdentity,
  });
}

export function loadVerifiedActiveHostNodeNpmLifecycleToolchainBundle(
  options = {}
) {
  return loadVerifiedNodeNpmLifecycleToolchainBundle({
    ...options,
    requireActiveHost: true,
  });
}

export function verifyPersistedNodeNpmRuntimeIdentity({
  configDir,
  nodeBin = process.execPath,
  npmCli = null,
  env = process.env,
  spawnSyncFn = spawnSync,
} = {}) {
  const expected = readNodeNpmRuntimeIdentity(configDir);
  const observed = resolveNodeNpmRuntimeIdentity({
    nodeBin,
    npmCli: npmCli || expected.npm_cli_path,
    env,
    spawnSyncFn,
  });
  return assertNodeNpmRuntimeIdentityMatches(expected, observed);
}

export function verifyPersistedNodeNpmRuntimeIdentityAuthoritatively({
  configDir,
  env = process.env,
  spawnSyncFn = spawnSync,
} = {}) {
  const expected = readNodeNpmRuntimeIdentity(configDir);
  return verifyPersistedNodeNpmRuntimeIdentity({
    configDir,
    nodeBin: expected.node_path,
    npmCli: expected.npm_cli_path,
    env,
    spawnSyncFn,
  });
}

function parseCliArgs(argv) {
  const args = { mode: "verify", printField: "npm_cli_path" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write") {
      args.mode = "write";
      continue;
    }
    if (arg === "--ensure") {
      args.mode = "ensure";
      continue;
    }
    if (arg === "--verify") {
      args.mode = "verify";
      continue;
    }
    if (arg === "--verify-persisted") {
      args.mode = "verify-persisted";
      continue;
    }
    if (arg === "--active-host") {
      args.active_host = true;
      continue;
    }
    if (["--node-bin", "--npm-cli", "--config-dir", "--print-field"].includes(arg)) {
      args[arg.slice(2).replaceAll("-", "_")] = argv[++index] || null;
      continue;
    }
    throw new Error(`unsupported Node/npm identity argument: ${arg}`);
  }
  if (!args.config_dir) {
    throw new Error("--config-dir is required");
  }
  if (args.mode !== "verify-persisted" && !args.node_bin) {
    throw new Error("--node-bin is required");
  }
  return args;
}

function formatLifecycleBundleEnv(bundle) {
  return [
    `node_path=${bundle.node_path}`,
    `npm_cli_path=${bundle.npm_cli_path}`,
    `toolchain_identity_digest=${bundle.toolchain_identity_digest}`,
    `identity_path=${bundle.identity_path}`,
    `node_realpath=${bundle.node_realpath}`,
    `npm_cli_realpath=${bundle.npm_cli_realpath}`,
    `node_version=${bundle.node_version}`,
    `node_abi=${bundle.node_abi}`,
    `npm_version=${bundle.npm_version}`,
    `package_root=${bundle.package_root}`,
    `package_prefix=${bundle.package_prefix}`,
    `package_manifest_sha256=${bundle.package_manifest_sha256}`,
  ].join("\n");
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  let identity;
  if (
    args.print_field === "lifecycle_bundle_json" ||
    args.print_field === "lifecycle_bundle_env"
  ) {
    const bundle = loadVerifiedNodeNpmLifecycleToolchainBundle({
      configDir: args.config_dir,
      requireActiveHost: args.active_host === true,
    });
    process.stdout.write(
      args.print_field === "lifecycle_bundle_json"
        ? `${JSON.stringify(bundle, null, 2)}\n`
        : `${formatLifecycleBundleEnv(bundle)}\n`
    );
    return;
  }
  if (args.mode === "write") {
    identity = resolveNodeNpmRuntimeIdentity({
      nodeBin: args.node_bin,
      npmCli: args.npm_cli,
    });
    writeNodeNpmRuntimeIdentity(args.config_dir, identity);
  } else if (args.mode === "ensure") {
    const path = getNodeNpmRuntimeIdentityPath(args.config_dir);
    if (existsSync(path)) {
      identity = verifyPersistedNodeNpmRuntimeIdentity({
        configDir: args.config_dir,
        nodeBin: args.node_bin,
        npmCli: args.npm_cli,
      });
    } else {
      identity = resolveNodeNpmRuntimeIdentity({
        nodeBin: args.node_bin,
        npmCli: args.npm_cli,
      });
      writeNodeNpmRuntimeIdentity(args.config_dir, identity);
    }
  } else if (args.mode === "verify-persisted") {
    identity = verifyPersistedNodeNpmRuntimeIdentityAuthoritatively({
      configDir: args.config_dir,
    });
  } else {
    identity = verifyPersistedNodeNpmRuntimeIdentity({
      configDir: args.config_dir,
      nodeBin: args.node_bin,
      npmCli: args.npm_cli,
    });
  }
  if (!(args.print_field in identity)) {
    throw new Error(`unknown Node/npm identity field: ${args.print_field}`);
  }
  process.stdout.write(`${identity[args.print_field]}\n`);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`[oysterun-runtime-identity] ${error.message}\n`);
    process.exitCode = 1;
  }
}
