import { hostStoragePath } from "./storage-layout.mjs";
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
    // A manual `npm install -g` deletes the running Host's working folder, and npm cannot start from a deleted one.
    cwd: dirname(command),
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
  return hostStoragePath(resolve(normalized), NODE_NPM_RUNTIME_IDENTITY_FILENAME);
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

// P659 (Owner D2 2026-11-24): the real property is that the persisted Node
// still runs the installed native modules: same platform, architecture and
// module ABI, the Node executable present and a runnable npm next to it.
// Exact version, real path, npm version/path and the digest are machine
// details that change with an ordinary Node patch upgrade or `npm i -g npm`.
export const NODE_NPM_RUNTIME_COMPATIBILITY_FIELDS = Object.freeze(["platform", "architecture", "node_abi"]);
const NODE_NPM_RUNTIME_REFRESHABLE_FIELDS = Object.freeze([
  "schema_version", "node_realpath", "node_version", "npm_cli_path", "npm_cli_realpath",
  "npm_version", "toolchain_identity_digest",
]);

export function nodeNpmRuntimeReinstallFix(packageRoot = DEFAULT_PACKAGE_ROOT) {
  let channel = "";
  try {
    const version = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")).version || "";
    if (/-beta\./.test(version)) channel = " --channel beta";
  } catch {
    // The fix text is still valid without a channel.
  }
  return `curl -fsSL https://oysterun.com/install.sh | bash -s --${channel} --reinstall`;
}

function incompatibleRuntimeError(field, message, packageRoot) {
  const fix = nodeNpmRuntimeReinstallFix(packageRoot);
  const error = new Error(`${message} (field ${field}); fix: ${fix}`);
  error.code = "OYSTERUN_RUNTIME_IDENTITY_INCOMPATIBLE";
  error.field = field;
  error.fix = fix;
  return error;
}

// Re-resolves the persisted identity from its own Node path. Compatible
// changes are written back atomically and reported in refreshed_fields so the
// caller can audit them; an incompatible change refuses with the field name.
export function reconcilePersistedNodeNpmRuntimeIdentity({
  configDir,
  env = process.env,
  spawnSyncFn = spawnSync,
  packageRoot = DEFAULT_PACKAGE_ROOT,
  write = true,
} = {}) {
  const expected = readNodeNpmRuntimeIdentity(configDir);
  const nodePath = normalizeString(expected.node_path);
  if (!nodePath || !isAbsolute(nodePath) || !existsSync(nodePath)) {
    throw incompatibleRuntimeError("node_path", "The Node.js recorded for this Host is missing", packageRoot);
  }
  let observed;
  try {
    observed = resolveNodeNpmRuntimeIdentity({
      nodeBin: nodePath,
      npmCli: expected.npm_cli_path,
      env,
      spawnSyncFn,
    });
  } catch (error) {
    if (error.code === "OYSTERUN_NPM_IDENTITY_FAILED") {
      throw incompatibleRuntimeError("npm_cli_path", "No runnable npm was found next to the Node.js recorded for this Host", packageRoot);
    }
    throw incompatibleRuntimeError("node_path", `The Node.js recorded for this Host cannot run: ${error.message}`, packageRoot);
  }
  for (const field of NODE_NPM_RUNTIME_COMPATIBILITY_FIELDS) {
    if (expected[field] !== observed[field]) {
      throw incompatibleRuntimeError(field,
        "The Node.js recorded for this Host changed compatibility level; its native modules must be reinstalled", packageRoot);
    }
  }
  let digestStale = false;
  try {
    assertPersistedIdentityDigest(expected);
  } catch {
    digestStale = true;
  }
  const refreshedFields = NODE_NPM_RUNTIME_REFRESHABLE_FIELDS.filter((field) =>
    expected[field] !== observed[field] || (field === "toolchain_identity_digest" && digestStale));
  if (refreshedFields.length === 0) {
    return { identity: expected, refreshed_fields: [] };
  }
  if (write) writeNodeNpmRuntimeIdentity(configDir, observed);
  return { identity: observed, refreshed_fields: refreshedFields };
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
  // P659: a running Host started before a same-ABI Node patch upgrade keeps
  // its older executable in memory; only the compatibility level must match.
  const comparisons = [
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
  refreshedFields = [],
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
    refreshed_fields: [...refreshedFields],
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
  const { identity, refreshed_fields: refreshedFields } = reconcilePersistedNodeNpmRuntimeIdentity({
    configDir,
    env,
    spawnSyncFn,
    packageRoot,
  });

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
    // P659: the running Host's npm path and identity digest are evidence of
    // the toolchain it started with, not a gate: a compatible refresh after
    // it started changes them legitimately.
    const processIdentity = buildProcessRuntimeIdentity(processInfo);
    assertActiveHostProcessMatches(identity, processIdentity);
    activeHostIdentity = {
      identity_path: identityPath,
      env_identity_path: envIdentityPath,
      env_node_path: envNodePath,
      env_npm_cli_path: normalizeString(env?.OYSTERUN_NPM_CLI),
      env_identity_digest: normalizeString(env?.OYSTERUN_NODE_NPM_IDENTITY_DIGEST),
      process: processIdentity,
    };
  }

  return buildLifecycleToolchainBundle({
    identity,
    identityPath,
    packageRoot,
    activeHostIdentity,
    refreshedFields,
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
  return reconcilePersistedNodeNpmRuntimeIdentity({ configDir, env, spawnSyncFn }).identity;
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
    `refreshed_fields=${bundle.refreshed_fields.join(",")}`,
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
